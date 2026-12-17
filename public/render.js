const ESC = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
export const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ESC[c]);

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

export function formatElapsed(ms) {
  if (ms < MIN) return "1分未満";
  if (ms < HOUR) return `${Math.floor(ms / MIN)}分`;
  if (ms < DAY) return `${Math.floor(ms / HOUR)}時間`;
  return `${Math.floor(ms / DAY)}日`;
}

export const formatAgo = (at, now) => `${formatElapsed(Math.max(0, now - at))}前`;

const PALETTE = ["#3b6ea8", "#7a4fc0", "#8a5a1f", "#1f7a5a", "#b04a6a", "#4a7a8a", "#a06a2a", "#5a5ab0"];
export function projectColor(name) {
  let h = 0;
  for (const ch of String(name)) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return PALETTE[h % PALETTE.length];
}

const STATUS_LABEL = { starting: "起動中", working: "作業中", blocked: "承認待ち", idle: "待機", error: "エラー", done: "完了" };
const SECTION_ICON = { needs_you: "›", working: "✱", idle: "○", done: "✓", waiting: "…" };

export function setIfChanged(el, html) {
  if (!el || el.dataset.html === html) return false;
  el.innerHTML = html;
  el.dataset.html = html;
  return true;
}

export const canBeChief = (source) => source === "claude";

export function renderRoleBadge(role) {
  return role === "chief" ? `<span class="role chief">chief</span>` : `<span class="role worker">worker</span>`;
}

const allAgents = (overview) => overview.flatMap((p) => p.agents.map((a) => ({ ...a, project: p })));
const cardTitle = (a) => a.title || a.name;
const reasonLabel = (reason) => String(reason ?? "").replace(/^you:\s*/, "");

export function renderInbox(overview, now) {
  const items = allAgents(overview).filter((a) => a.section === "needs_you");
  if (items.length === 0) return `<div class="muted pad">対応が必要なものはありません</div>`;
  return items
    .map(
      (a) => `<a class="inbox-item" href="#/agents/${esc(a.id)}" data-agent="${esc(a.id)}">
        <div class="inbox-title">${esc(cardTitle(a))}</div>
        <div class="inbox-meta"><span class="dot" style="background:${projectColor(a.project.name)}"></span>${esc(a.project.name)} <span class="muted">${esc(reasonLabel(a.reason))} · ${esc(formatAgo(a.lastActivityAt, now))}</span></div>
      </a>`,
    )
    .join("");
}

export function renderTree(overview, selectedPath, selectedAgent) {
  return overview
    .map((p) => {
      const count = (section) => p.agents.filter((a) => a.section === section).length;
      const needs = count("needs_you");
      const working = count("working");
      const counts = `${needs ? `<span class="needs">›${needs}</span>` : ""}${working ? ` <span class="working">✱${working}</span>` : ""}`;
      const items = p.agents
        .filter((a) => a.section !== "done")
        .map((a) => `<a class="item ${a.id === selectedAgent ? "sel" : ""}" href="#/agents/${esc(a.id)}" data-agent="${esc(a.id)}"><span class="icon ${esc(a.section)}">${SECTION_ICON[a.section] ?? "○"}</span>${a.role === "chief" ? renderRoleBadge("chief") + " " : ""}${esc(cardTitle(a))}</a>`)
        .join("");
      return `<div class="proj ${p.path === selectedPath ? "sel" : ""}" data-path="${esc(p.path)}"><span class="dot" style="background:${projectColor(p.name)}"></span><b>${esc(p.name)}</b><span class="counts">${counts}</span></div>${items}`;
    })
    .join("");
}

const COLUMNS = [
  ["needs_you", "要対応"],
  ["working", "作業中"],
  ["idle", "待機"],
  ["done", "完了"],
];

export function reopenLabel(a) {
  if (a.status === "done") return a.completedAt ? "完了を戻す" : "再開";
  if (a.status === "error") return "再開";
  return null;
}

export function renderToast(toast) {
  if (!toast) return "";
  return `<span class="toast-msg">${esc(toast.message)}</span><button data-undo="${esc(toast.agentId)}">元に戻す</button><button class="toast-close" data-toast-close aria-label="閉じる">×</button>`;
}

function renderCard(a, now, parentName) {
  const tool = a.lastTool
    ? `<div class="tool-line ${a.lastTool.status === "in_progress" ? "live" : ""}"><span class="mono">${esc(a.lastTool.title)}</span>${a.lastTool.status === "in_progress" ? ` <span class="muted">${esc(formatElapsed(now - a.lastTool.startedAt))}</span>` : ""}</div>`
    : "";
  const plan = a.planTotal ? `<div class="plan-line"><span class="bar"><i style="width:${Math.round((a.planDone / a.planTotal) * 100)}%"></i></span> ${a.planDone}/${a.planTotal}</div>` : "";
  const footer =
    a.section === "needs_you"
      ? `<div class="foot"><span class="need-label">${esc(reasonLabel(a.reason) || "確認")}</span> <span class="muted">${esc(formatAgo(a.lastActivityAt, now))}</span></div>`
      : a.section === "done"
        ? `<div class="foot"><span class="ok">✓ 完了 ${esc(formatAgo(a.lastActivityAt, now))}</span></div>`
        : a.section === "working"
          ? `<div class="foot muted">${esc(STATUS_LABEL[a.status] ?? a.status)}${a.turnStartedAt ? " " + esc(formatElapsed(now - a.turnStartedAt)) : ""}</div>`
          : "";
  const label = reopenLabel(a);
  const action = label ? `<div class="card-actions"><button class="reopen" data-reopen="${esc(a.id)}">${esc(label === "完了を戻す" ? "戻す" : label)}</button></div>` : "";
  return `<div class="card" data-agent="${esc(a.id)}">
    <a class="card-title" href="#/agents/${esc(a.id)}">${esc(cardTitle(a))}</a>
    <div class="card-proj"><span class="dot" style="background:${projectColor(a.project.name)}"></span>${esc(a.project.name)} ${renderRoleBadge(a.role)}${parentName ? ` <span class="muted">親: ${esc(parentName)}</span>` : ""}</div>
    ${tool}${plan}${footer}${action}
  </div>`;
}

export function renderBoard(overview, now, opts = {}) {
  const doneLimit = opts.doneLimit ?? 20;
  const agents = allAgents(overview);
  const nameById = new Map(agents.map((a) => [a.id, a.name]));
  return COLUMNS.map(([key, label]) => {
    const list = agents.filter((a) => a.section === key || (key === "working" && a.section === "waiting"));
    const sorted = [...list].sort((a, b) => b.lastActivityAt - a.lastActivityAt);
    const shown = key === "done" ? sorted.slice(0, doneLimit) : sorted;
    const body = shown.length ? shown.map((a) => renderCard(a, now, a.parentId ? nameById.get(a.parentId) : null)).join("") : `<div class="muted empty">なし</div>`;
    return `<section class="col ${key}"><h3>${label} <span class="count">${list.length}</span></h3>${body}</section>`;
  }).join("");
}

function lineDiff(oldText, newText) {
  const a = oldText === null ? [] : oldText.split("\n");
  const b = newText.split("\n");
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  return [...a.slice(start, endA).map((t) => ({ t: "del", text: t })), ...b.slice(start, endB).map((t) => ({ t: "add", text: t }))];
}

function renderEntryDiff(d) {
  const lines = lineDiff(d.oldText, d.newText)
    .map((l) => `<div class="${l.t}">${l.t === "add" ? "+" : "-"}${esc(l.text)}</div>`)
    .join("");
  return `<div class="diff"><div class="diff-path mono">${esc(d.path)}${d.oldText === null ? ' <span class="muted">（新規）</span>' : ""}</div>${lines}</div>`;
}

function renderTool(e) {
  const input = e.rawInput && typeof e.rawInput === "object" ? JSON.stringify(e.rawInput, null, 1) : e.rawInput ? String(e.rawInput) : "";
  const result = e.text ? `<pre class="tool-out">${esc(e.text)}</pre>` : "";
  const body = e.diffs.length ? e.diffs.map(renderEntryDiff).join("") : result;
  const mark = e.status === "completed" ? "✓" : e.status === "failed" ? "✗" : e.status === "in_progress" ? "⠋" : "·";
  return `<details class="tool ${esc(e.status)}"><summary><span class="mark">${mark}</span> <span class="mono">${esc(e.title)}</span></summary>${input ? `<pre class="tool-in">${esc(input)}</pre>` : ""}${body}</details>`;
}

function renderApprovals(approvals) {
  return approvals
    .map(
      (r) => `<div class="approval"><div>承認要求: <b>${esc(r.title)}</b></div>${r.options
        .map((o) => `<button data-req="${r.requestId}" data-opt="${esc(o.optionId)}">${esc(o.name)}</button>`)
        .join(" ")} <button class="deny" data-req="${r.requestId}" data-opt="">拒否</button></div>`,
    )
    .join("");
}

export function renderConversation({ transcript, approvals }) {
  const out = [];
  let run = [];
  const flush = () => {
    if (run.length === 0) return;
    out.push(`<details class="tool-run"><summary>ツールの実行を表示 (${run.length} 件)</summary>${run.map(renderTool).join("")}</details>`);
    run = [];
  };
  for (const e of transcript) {
    if (e.kind === "tool") {
      run.push(e);
      continue;
    }
    flush();
    if (e.kind === "user") out.push(`<div class="msg user"><div class="who">あなた</div>${esc(e.text)}</div>`);
    else if (e.kind === "agent") out.push(`<div class="msg agent"><div class="who">AI</div>${esc(e.text)}</div>`);
    else out.push(`<div class="msg system">${esc(e.text)}</div>`);
  }
  flush();
  return `${out.join("")}${renderApprovals(approvals)}`;
}

export function renderGitDiff(diff, untracked, truncated) {
  if (!diff && untracked.length === 0) return `<div class="muted pad">差分はありません</div>`;
  const lines = diff
    .split("\n")
    .map((line) => {
      const cls = line.startsWith("@@") ? "hunk" : line.startsWith("+++") || line.startsWith("---") || line.startsWith("diff ") ? "file" : line.startsWith("+") ? "add" : line.startsWith("-") ? "del" : "ctx";
      return `<div class="${cls}">${esc(line) || "&nbsp;"}</div>`;
    })
    .join("");
  const extra = untracked.length ? `<div class="untracked"><b>未追跡</b>${untracked.map((f) => `<div class="mono">${esc(f)}</div>`).join("")}</div>` : "";
  const note = truncated ? `<div class="muted pad">サイズが大きいため、後半を省略しました</div>` : "";
  return `<div class="gitdiff">${lines}</div>${extra}${note}`;
}

const PLAN_LABEL = { completed: "完了", in_progress: "進行中", pending: "未着手" };

export function renderTimeline(a, now) {
  const elapsed = a.turnStartedAt ? formatElapsed(now - a.turnStartedAt) : "—";
  const total = a.plan.length;
  const done = a.plan.filter((p) => p.status === "completed").length;
  const ctx = a.usage ? `${Math.round((a.usage.used / a.usage.size) * 100)}%` : "—";
  const rows = [
    ["状態", STATUS_LABEL[a.status] ?? a.status],
    ["今のターン", elapsed],
    ["稼働", formatElapsed(now - a.createdAt)],
    ["ツール実行", `${a.toolCount} 件`],
    ["コンテキスト", ctx],
  ];
  const table = rows.map(([k, v]) => `<div class="kv"><span class="muted">${k}</span><span>${esc(v)}</span></div>`).join("");
  const plan = total
    ? `<div class="kv"><span class="muted">進み</span><span>${done} / ${total}</span></div>
       <table class="plan"><tr><th>タスク</th><th>状態</th></tr>${a.plan.map((p) => `<tr class="${esc(p.status)}"><td>${esc(p.content)}</td><td>${esc(PLAN_LABEL[p.status] ?? p.status)}</td></tr>`).join("")}</table>`
    : `<div class="muted pad">このエージェントはタスク表を出していません（タスク表はありません）</div>`;
  return `<h3>タイムライン</h3>${table}${plan}`;
}

export function renderStatusBar(a, now) {
  if (!a) return `<span class="muted">エージェント未選択</span>`;
  const parts = [];
  if (a.model) parts.push(esc(a.model));
  if (a.mode) parts.push(esc(a.mode));
  if (a.sessionId) parts.push(`sid:${esc(String(a.sessionId).slice(0, 8))}`);
  if (a.lastTool && a.lastTool.status === "in_progress") parts.push(`<span class="working">✱ ${esc(a.lastTool.title)} (${esc(formatElapsed(now - a.lastTool.startedAt))})</span>`);
  else parts.push(esc(STATUS_LABEL[a.status] ?? a.status));
  if (a.turnStartedAt) parts.push(`今のターン ${esc(formatElapsed(now - a.turnStartedAt))}`);
  return parts.join(` <span class="sep">¦</span> `);
}

export function renderDirCrumbs(path) {
  const parts = String(path).split("/").filter(Boolean);
  const crumbs = [`<a href="#" class="crumb-link" data-dir="/">/</a>`];
  let acc = "";
  for (const part of parts) {
    acc += `/${part}`;
    crumbs.push(`<a href="#" class="crumb-link" data-dir="${esc(acc)}">${esc(part)}</a>`);
  }
  return crumbs.join('<span class="muted">›</span>');
}

export function renderDirBrowser(listing) {
  const up = listing.parent ? `<a href="#" class="dir up" data-dir="${esc(listing.parent)}">↑ 上へ</a>` : "";
  const rows = listing.dirs
    .map((d) => {
      const badges = `${d.isGit ? '<span class="badge-git">git</span>' : ""}${d.registered ? '<span class="badge-reg">登録済み</span>' : ""}`;
      return `<a href="#" class="dir" data-dir="${esc(d.path)}"><span class="folder">📁</span><span class="dir-name">${esc(d.name)}</span>${badges}</a>`;
    })
    .join("");
  const empty = listing.dirs.length === 0 ? `<div class="muted pad">フォルダはありません</div>` : "";
  const note = listing.truncated ? `<div class="muted pad">一部のみ表示しています</div>` : "";
  return `${up}${rows}${empty}${note}`;
}

export function renderChildren(children) {
  if (!children || children.length === 0) return "";
  const rows = children
    .map((c) => `<a class="child-row" href="#/agents/${esc(c.id)}" data-agent="${esc(c.id)}"><span class="icon ${esc(c.section)}">${SECTION_ICON[c.section] ?? "○"}</span>${renderRoleBadge(c.role ?? "worker")} ${esc(c.name)} <span class="muted">${esc(STATUS_LABEL[c.status] ?? c.status)}${c.reason ? " · " + esc(reasonLabel(c.reason)) : ""}</span></a>`)
    .join("");
  return `<div class="children"><div class="children-title">子エージェント (${children.length})</div>${rows}</div>`;
}
