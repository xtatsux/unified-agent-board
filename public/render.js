const ESC = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
export const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ESC[c]);

const SECTIONS = [
  ["needs_you", "あなたの対応が必要"],
  ["waiting", "他者待ち"],
  ["working", "作業中"],
  ["idle", "待機"],
];

const STATUS_LABEL = { starting: "起動中", working: "作業中", blocked: "承認待ち", idle: "待機", error: "エラー", done: "終了" };

export function renderProjects(overview, selected) {
  return overview
    .map((p) => {
      const needs = p.agents.filter((a) => a.section === "needs_you").length;
      return `<div class="proj ${selected === p.path ? "sel" : ""}" data-path="${esc(p.path)}">${esc(p.name)}${needs ? ` <span class="needs">● ${needs}</span>` : ""}</div>`;
    })
    .join("");
}

export function renderRepo(p) {
  if (!p.repo) return `<div class="muted">Git リポジトリではありません</div>`;
  const s = p.repo.status;
  return `<div class="row">branch: <b>${esc(s.branch ?? "(detached)")}</b> · 変更 ${s.modified} · 未追跡 ${s.untracked} · ahead ${s.ahead} / behind ${s.behind}</div>`;
}

export function renderAgents(p) {
  const rows = SECTIONS.map(([key, label]) => {
    const list = p.agents.filter((a) => a.section === key);
    return `<div class="sec ${key === "needs_you" ? "needs" : ""}">${label} (${list.length})</div>${list
      .map((a) => `<div class="row"><a href="#" data-agent="${esc(a.id)}">${esc(a.name)}</a> <span class="muted">${esc(a.role)} · ${esc(STATUS_LABEL[a.status] ?? a.status)}${a.reason ? " · " + esc(a.reason) : ""}</span></div>`)
      .join("")}`;
  }).join("");
  return p.agents.length ? rows : `<div class="muted">なし</div>`;
}

export function renderWorktrees(p) {
  if (!p.repo) return `<div class="muted">なし</div>`;
  return p.repo.worktrees.map((w) => `<div class="row">${esc(w.branch ?? (w.detached ? "(detached)" : "-"))} <span class="muted">${esc(w.path)}</span></div>`).join("");
}

export function renderSessions(p) {
  return p.sessions.map((s) => `<div class="row">${esc(s.updatedAt.slice(0, 16).replace("T", " "))} · ${esc(s.firstPrompt ?? "(no prompt)")} <span class="muted">${s.turns} turns</span></div>`).join("") || `<div class="muted">セッション履歴なし</div>`;
}

export function renderAgentBody(a) {
  const approvals = a.approvals
    .map(
      (r) => `<div class="approval"><div>承認要求: <b>${esc(r.title)}</b></div>${r.options
        .map((o) => `<button data-req="${r.requestId}" data-opt="${esc(o.optionId)}">${esc(o.name)}</button>`)
        .join(" ")} <button data-req="${r.requestId}" data-opt="">拒否</button></div>`,
    )
    .join("");
  const transcript = a.transcript.map((e) => `<span class="${esc(e.kind)}">${e.kind === "user" ? "&gt; " : ""}${esc(e.text)}</span>\n`).join("");
  return `${approvals}<div class="transcript">${transcript}</div>`;
}

export const agentTitle = (a) => `${a.name} · ${STATUS_LABEL[a.status] ?? a.status}`;

export function setIfChanged(el, html) {
  if (!el || el.dataset.html === html) return false;
  el.innerHTML = html;
  el.dataset.html = html;
  return true;
}
