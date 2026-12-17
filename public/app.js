import { renderInbox, renderTree, renderBoard, renderConversation, renderGitDiff, renderTimeline, renderStatusBar, renderDirBrowser, renderDirCrumbs, renderToast, reopenLabel, renderChildren, renderRoleBadge, canBeChief, setIfChanged } from "/render.js";
import { parseHash, hashFor } from "/route.js";

const $ = (id) => document.getElementById(id);
const TOKEN_KEY = "uab-token";

let overview = [];
let selectedProject = null;
let route = { view: "board" };
let detail = null;
let startForm = null;

function initToken() {
  const parsed = parseHash(location.hash);
  if (parsed.token) {
    sessionStorage.setItem(TOKEN_KEY, parsed.token);
    history.replaceState(null, "", location.pathname + hashFor(parsed.route));
  }
  return sessionStorage.getItem(TOKEN_KEY) ?? "";
}
const token = initToken();

async function api(path, opts = {}) {
  const res = await fetch(path, { ...opts, headers: { "x-uab-token": token, "content-type": "application/json" } });
  if (res.status === 204 || res.status === 202) return null;
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);
  return body;
}

const showError = (e) => { $("err").textContent = e ? String(e.message ?? e) : ""; };
const post = (path, body) => api(path, { method: "POST", body: JSON.stringify(body ?? {}) });

function applyRoute() {
  route = parseHash(location.hash).route;
  $("boardView").hidden = route.view !== "board";
  $("agentView").hidden = route.view !== "agent";
  $("shell").classList.toggle("has-timeline", route.view === "agent");
  $("navBoard").classList.toggle("sel", route.view === "board");
  if (route.view === "agent") {
    $("tabConv").classList.toggle("sel", route.tab === "conversation");
    $("tabDiff").classList.toggle("sel", route.tab === "diff");
    $("tabConv").setAttribute("href", hashFor({ ...route, tab: "conversation" }));
    $("tabDiff").setAttribute("href", hashFor({ ...route, tab: "diff" }));
    $("agentBody").dataset.html = "";
  } else {
    detail = null;
  }
  renderAll();
  if (route.view === "agent") refreshDetail();
}

function findCard(id) {
  for (const p of overview) {
    const a = p.agents.find((x) => x.id === id);
    if (a) return { ...a, project: p };
  }
  return null;
}

function renderAll() {
  const now = Date.now();
  const agentId = route.view === "agent" ? route.id : null;
  setIfChanged($("inbox"), renderInbox(overview, now));
  setIfChanged($("tree"), renderTree(overview, selectedProject, agentId));
  const count = overview.flatMap((p) => p.agents).filter((a) => a.section === "needs_you").length;
  $("inboxCount").hidden = count === 0;
  $("inboxCount").textContent = String(count);
  if (route.view === "board") renderBoardView(now);
  renderStatus(now);
}

function renderBoardView(now) {
  const form = selectedProject ? startFormHtml() : `<div class="pad muted">左のプロジェクトを選ぶと、そこでエージェントを起動できます。</div>`;
  if (!$("boardHead")) {
    $("boardView").insertAdjacentHTML("afterbegin", `<div id="boardHead" class="pad"></div>`);
  }
  if (setIfChanged($("boardHead"), form)) bindStartForm();
  setIfChanged($("board"), renderBoard(overview, now, { doneLimit: 20 }));
}

function startFormHtml() {
  const p = overview.find((x) => x.path === selectedProject);
  if (!p) return "";
  return `<div class="startform"><b>${p.name}</b> <span class="muted">${p.path}</span><br>
    <select id="sfSource"><option value="claude">Claude Code</option><option value="coco">CoCo</option></select>
    <select id="sfRole"><option value="chief">chief（Claude Code のみ）</option><option value="worker">worker</option></select>
    <input id="sfName" placeholder="名前（省略可）">
    <input id="sfPrompt" placeholder="最初の指示（省略可）" style="width:280px">
    <button class="primary" id="sfStart">起動</button></div>`;
}

function syncRoleOptions() {
  const chief = $("sfRole").querySelector('option[value="chief"]');
  const ok = canBeChief($("sfSource").value);
  chief.disabled = !ok;
  if (!ok && $("sfRole").value === "chief") $("sfRole").value = "worker";
  $("sfRole").title = ok ? "" : "CoCo は chief にできません。worker として起動します";
}

function bindStartForm() {
  const btn = $("sfStart");
  if (!btn) return;
  $("sfSource").addEventListener("change", syncRoleOptions);
  syncRoleOptions();
  btn.addEventListener("click", async () => {
    btn.disabled = true;
    try {
      const a = await post("/api/agents", {
        projectPath: selectedProject,
        source: $("sfSource").value,
        role: $("sfRole").value,
        name: $("sfName").value || undefined,
        prompt: $("sfPrompt").value || undefined,
      });
      location.hash = hashFor({ view: "agent", id: a.id, tab: "conversation" });
    } catch (err) {
      showError(err);
    }
    btn.disabled = false;
  });
}

function renderStatus(now) {
  const card = route.view === "agent" ? findCard(route.id) : null;
  const merged = card && detail && detail.id === card.id ? { ...card, ...detail } : card;
  setIfChanged($("statusbar"), renderStatusBar(merged, now));
}

async function refreshOverview() {
  try {
    overview = await api("/api/overview");
    showError(null);
  } catch (e) {
    showError(e);
    return;
  }
  if (selectedProject && !overview.some((p) => p.path === selectedProject)) selectedProject = null;
  renderAll();
}

async function refreshDetail() {
  if (route.view !== "agent") return;
  const id = route.id;
  let a;
  try {
    a = await api(`/api/agents/${id}`);
  } catch {
    $("crumb").textContent = "エージェントが見つかりません";
    setIfChanged($("agentBody"), `<div class="pending-note">このエージェントは存在しません。</div>`);
    return;
  }
  if (route.view !== "agent" || route.id !== id) return;
  detail = a;
  const card = findCard(id);
  $("crumb").textContent = `${card ? card.project.name : ""} / ${a.title || a.name}`;
  setIfChanged($("crumbRole"), renderRoleBadge(a.role));
  const finished = a.status === "done" || a.status === "starting" || a.status === "error";
  const reopenText = reopenLabel(a);
  $("composer").hidden = !a.live || a.status === "starting";
  $("complete").hidden = a.status === "done";
  $("cancel").hidden = finished;
  $("reopen").hidden = !reopenText && a.live;
  $("reopen").textContent = reopenText ?? "再開";
  const body = $("agentBody");
  const scroller = $("main");
  const nearBottom = scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 80;
  let changed;
  if (route.tab === "diff") {
    const project = card ? card.project.path : a.cwd;
    const git = await api(`/api/projects/diff?path=${encodeURIComponent(project)}`).catch(() => ({ diff: "", untracked: [], truncated: false }));
    changed = setIfChanged(body, renderGitDiff(git.diff, git.untracked, git.truncated));
  } else {
    changed = setIfChanged(body, renderConversation(a));
  }
  const children = overview.flatMap((p) => p.agents).filter((c) => c.parentId === a.id);
  setIfChanged($("agentChildren"), renderChildren(children));
  setIfChanged($("timeline"), renderTimeline({ ...a, toolCount: a.transcript.filter((e) => e.kind === "tool").length }, Date.now()));
  if (changed && nearBottom && route.tab === "conversation") scroller.scrollTop = scroller.scrollHeight;
  renderStatus(Date.now());
}

$("tree").addEventListener("click", (e) => {
  const proj = e.target.closest(".proj");
  if (!proj) return;
  selectedProject = proj.dataset.path;
  if (route.view !== "board") location.hash = "#/";
  else renderAll();
});

$("agentBody").addEventListener("click", async (e) => {
  const btn = e.target.closest("[data-req]");
  if (!btn || route.view !== "agent") return;
  btn.disabled = true;
  try {
    await post(`/api/agents/${route.id}/approve`, { requestId: Number(btn.dataset.req), optionId: btn.dataset.opt || null });
  } catch (err) {
    showError(err);
  }
  refreshDetail();
});

async function send() {
  const input = $("txt");
  const text = input.value.trim();
  if (!text || route.view !== "agent") return;
  input.value = "";
  try {
    await post(`/api/agents/${route.id}/input`, { text });
  } catch (err) {
    showError(err);
  }
  refreshDetail();
}
$("send").addEventListener("click", send);
$("txt").addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.isComposing) send();
});
$("cancel").addEventListener("click", () => route.view === "agent" && post(`/api/agents/${route.id}/cancel`).catch(showError));
let toastTimer = null;
function showToast(toast) {
  clearTimeout(toastTimer);
  const el = $("toast");
  el.hidden = !toast;
  el.innerHTML = renderToast(toast);
  if (toast) toastTimer = setTimeout(() => showToast(null), 10_000);
}

async function reopenAgent(id) {
  try {
    await post(`/api/agents/${id}/reopen`);
    showError(null);
  } catch (err) {
    showError(err);
  }
  await refreshOverview();
  if (route.view === "agent" && route.id === id) refreshDetail();
}

$("complete").addEventListener("click", async () => {
  if (route.view !== "agent") return;
  const id = route.id;
  await post(`/api/agents/${id}/complete`).catch(showError);
  location.hash = "#/";
  showToast({ message: "完了にしました", agentId: id });
  refreshOverview();
});

$("reopen").addEventListener("click", () => route.view === "agent" && reopenAgent(route.id));

$("toast").addEventListener("click", async (e) => {
  if (e.target.closest("[data-toast-close]")) return showToast(null);
  const undo = e.target.closest("[data-undo]");
  if (!undo) return;
  showToast(null);
  await reopenAgent(undo.dataset.undo);
});

$("board").addEventListener("click", (e) => {
  const reopen = e.target.closest("[data-reopen]");
  if (reopen) {
    e.preventDefault();
    reopen.disabled = true;
    reopenAgent(reopen.dataset.reopen);
    return;
  }
  if (e.target.closest("a")) return;
  const card = e.target.closest(".card[data-agent]");
  if (card) location.hash = hashFor({ view: "agent", id: card.dataset.agent, tab: "conversation" });
});

let dirListing = null;

async function loadDir(path) {
  const q = new URLSearchParams();
  if (path) q.set("path", path);
  if ($("dirHidden").checked) q.set("hidden", "1");
  try {
    dirListing = await api(`/api/fs/dirs?${q}`);
    $("dirErr").textContent = "";
  } catch (err) {
    $("dirErr").textContent = err.message;
    return;
  }
  $("dirPath").value = dirListing.path;
  setIfChanged($("dirCrumbs"), renderDirCrumbs(dirListing.path));
  setIfChanged($("dirList"), renderDirBrowser(dirListing));
  const alreadyRegistered = overview.some((p) => p.path === dirListing.path);
  $("dirRegister").disabled = alreadyRegistered;
  $("dirRegister").textContent = alreadyRegistered ? "登録済みです" : "このフォルダを登録";
}

function openDirModal() {
  $("dirModal").hidden = false;
  loadDir(dirListing ? dirListing.path : "");
  $("dirPath").focus();
}
function closeDirModal() {
  $("dirModal").hidden = true;
}

$("openAdd").addEventListener("click", openDirModal);
$("dirCancel").addEventListener("click", closeDirModal);
$("dirModal").addEventListener("click", (e) => { if (e.target === $("dirModal")) closeDirModal(); });
document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !$("dirModal").hidden) closeDirModal(); });
$("dirHidden").addEventListener("change", () => loadDir($("dirPath").value));
$("dirPath").addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.isComposing) loadDir($("dirPath").value.trim()); });
$("dirModal").addEventListener("click", (e) => {
  const link = e.target.closest("[data-dir]");
  if (!link) return;
  e.preventDefault();
  loadDir(link.dataset.dir);
});
$("dirRegister").addEventListener("click", async () => {
  if (!dirListing) return;
  $("dirRegister").disabled = true;
  try {
    const p = await post("/api/projects", { path: dirListing.path });
    selectedProject = p.path;
    closeDirModal();
    if (route.view !== "board") location.hash = "#/";
    showError(null);
  } catch (err) {
    $("dirErr").textContent = err.message;
    $("dirRegister").disabled = false;
    return;
  }
  refreshOverview();
});

window.addEventListener("hashchange", applyRoute);

applyRoute();
refreshOverview();
setInterval(refreshOverview, 3000);
setInterval(() => { if (route.view === "agent") refreshDetail(); }, 1500);
