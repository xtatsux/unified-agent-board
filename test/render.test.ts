import { test } from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error 型定義のないブラウザ用 ES モジュール
import * as r from "../public/render.js";

const NOW = 1_800_000_000_000;
const card = (over: object = {}) => ({
  id: "a1", name: "chief", title: "ログイン修正", role: "chief", source: "claude", status: "idle", section: "idle", reason: "",
  approvals: [], turns: 0, toolCount: 0, planDone: 0, planTotal: 0, lastTool: null, lastActivityAt: NOW - 60_000,
  createdAt: NOW - 3_600_000, turnStartedAt: null, ...over,
});
const project = (agents: object[] = [], over: object = {}) => ({ path: "/work/web", name: "web", agents, ...over });

test("esc は特殊文字をエスケープする", () => {
  assert.equal(r.esc(`<b>"x"</b>`), "&lt;b&gt;&quot;x&quot;&lt;/b&gt;");
});

test("setIfChanged は同じ内容なら DOM を書き換えない", () => {
  const el = { innerHTML: "", dataset: {} as Record<string, string> };
  assert.equal(r.setIfChanged(el, "<p>a</p>"), true);
  assert.equal(r.setIfChanged(el, "<p>a</p>"), false);
  assert.equal(r.setIfChanged(el, "<p>b</p>"), true);
});

test("経過時間を日本語で短く表示する", () => {
  assert.equal(r.formatElapsed(20_000), "1分未満");
  assert.equal(r.formatElapsed(5 * 60_000), "5分");
  assert.equal(r.formatElapsed(3 * 3_600_000 + 5 * 60_000), "3時間");
  assert.equal(r.formatElapsed(2 * 86_400_000), "2日");
});

test("相対時刻を「N 分前」の形で出す", () => {
  assert.equal(r.formatAgo(NOW - 30_000, NOW), "1分未満前");
  assert.equal(r.formatAgo(NOW - 21 * 3_600_000, NOW), "21時間前");
});

test("プロジェクトの色は名前から決まり、同じ名前なら同じ色", () => {
  assert.equal(r.projectColor("web"), r.projectColor("web"));
  assert.match(r.projectColor("web"), /^#[0-9a-f]{6}$/i);
});

test("受信箱は要対応のエージェントだけを、プロジェクト名つきで出す", () => {
  const html = r.renderInbox([
    project([card({ section: "needs_you", reason: "you: 承認 — Write x", title: "要対応のタスク" }), card({ id: "a2", section: "working", title: "作業中のタスク" })]),
  ], NOW);
  assert.match(html, /要対応のタスク/);
  assert.doesNotMatch(html, /作業中のタスク/);
  assert.match(html, /承認 — Write x/);
  assert.match(html, /data-agent="a1"/);
});

test("プロジェクト木は状態アイコンと件数を出す", () => {
  const html = r.renderTree([project([card({ section: "needs_you" }), card({ id: "a2", section: "working" }), card({ id: "a3", section: "working" })])], "/work/web", "a1");
  assert.match(html, /data-path="\/work\/web"/);
  assert.match(html, /›1/);
  assert.match(html, /✱2/);
  assert.match(html, /class="item sel"/);
});

test("カンバンは 4 列で、完了は件数のみ多くても先頭を表示する", () => {
  const agents = [
    card({ id: "n", section: "needs_you", reason: "you: 指示待ち" }),
    card({ id: "w", section: "working", lastTool: { title: "Bash(git status)", status: "in_progress", startedAt: NOW - 120_000 } }),
    card({ id: "i", section: "idle" }),
    ...Array.from({ length: 30 }, (_, i) => card({ id: "d" + i, section: "done" })),
  ];
  const html = r.renderBoard([project(agents)], NOW, { doneLimit: 20 });
  for (const label of ["要対応", "作業中", "待機", "完了"]) assert.match(html, new RegExp(label));
  assert.match(html, /Bash\(git status\)/);
  assert.match(html, /指示待ち/);
  assert.equal((html.match(/data-agent="d\d+"/g) ?? []).length, 20);
  assert.match(html, /完了[^<]*<span[^>]*>30</);
});

test("カードにはプロジェクト名・タイトル・plan の進みが出る", () => {
  const html = r.renderBoard([project([card({ section: "working", planDone: 2, planTotal: 5 })])], NOW, {});
  assert.match(html, /ログイン修正/);
  assert.match(html, /<\/span>web /);
  assert.match(html, /2\/5/);
});

test("会話ではツール実行を折りたたみ、件数と状態を出す", () => {
  const tool = (id: string, status: string) => ({ kind: "tool", toolCallId: id, title: `Bash(${id})`, toolKind: "execute", status, rawInput: { command: "ls" }, text: "out", diffs: [], parentToolUseId: null, startedAt: NOW, updatedAt: NOW });
  const html = r.renderConversation({
    transcript: [{ kind: "user", text: "やって" }, tool("a", "completed"), tool("b", "in_progress"), { kind: "agent", text: "完了しました" }],
    approvals: [],
  });
  assert.match(html, /ツールの実行を表示 \(2 件\)/);
  assert.match(html, /<details/);
  assert.match(html, /やって/);
  assert.match(html, /完了しました/);
  assert.match(html, /Bash\(a\)/);
});

test("会話内の diff は追加行と削除行が区別できる", () => {
  const entry = { kind: "tool", toolCallId: "t", title: "Edit f", toolKind: "edit", status: "completed", rawInput: null, text: "", diffs: [{ path: "/f.txt", oldText: "one\ntwo", newText: "one\nthree" }], parentToolUseId: null, startedAt: NOW, updatedAt: NOW };
  const html = r.renderConversation({ transcript: [entry], approvals: [] });
  assert.match(html, /\/f\.txt/);
  assert.match(html, /class="add"[^>]*>\+three/);
  assert.match(html, /class="del"[^>]*>-two/);
});

test("承認要求は選択肢ごとのボタンと拒否ボタンになり、ユーザー入力は無害化される", () => {
  const html = r.renderConversation({
    transcript: [{ kind: "user", text: "<script>alert(1)</script>" }],
    approvals: [{ requestId: 7, title: "Write x", options: [{ optionId: "allow-once", name: "Allow", kind: "allow_once" }] }],
  });
  assert.match(html, /data-req="7" data-opt="allow-once"/);
  assert.match(html, /data-opt="">拒否/);
  assert.doesNotMatch(html, /<script>/);
});

test("git diff は行頭の記号で色分けする", () => {
  const html = r.renderGitDiff("diff --git a/a b/a\n--- a/a\n+++ b/a\n@@ -1 +1 @@\n-one\n+two\n context", ["new.txt"], false);
  assert.match(html, /class="del"[^>]*>-one/);
  assert.match(html, /class="add"[^>]*>\+two/);
  assert.match(html, /class="hunk"[^>]*>@@/);
  assert.match(html, /未追跡/);
  assert.match(html, /new\.txt/);
});

test("差分がないときはその旨を出す", () => {
  assert.match(r.renderGitDiff("", [], false), /差分はありません/);
  assert.match(r.renderGitDiff("x", [], true), /省略/);
});

test("タイムラインは plan の表と実行状況を出す", () => {
  const html = r.renderTimeline({
    status: "working", turnStartedAt: NOW - 5 * 60_000, createdAt: NOW - 3_600_000, toolCount: 7,
    plan: [{ content: "調査", status: "completed", priority: "medium" }, { content: "実装", status: "in_progress", priority: "medium" }, { content: "確認", status: "pending", priority: "medium" }],
    usage: { used: 250_000, size: 1_000_000 },
  }, NOW);
  assert.match(html, /調査/);
  assert.match(html, /進行中/);
  assert.match(html, /1 \/ 3/);
  assert.match(html, /25%/);
  assert.match(html, /5分/);
});

test("plan がない（CoCo など）ときは表の代わりに説明を出す", () => {
  const html = r.renderTimeline({ status: "idle", turnStartedAt: null, createdAt: NOW, toolCount: 0, plan: [], usage: null }, NOW);
  assert.match(html, /タスク表はありません/);
});

test("ステータスバーはモデル・モード・実行中ツールを出す", () => {
  const html = r.renderStatusBar({ model: "opus", mode: "default", sessionId: "390b933e-xxxx", status: "working", turnStartedAt: NOW - 90_000, lastTool: { title: "Bash(ls)", status: "in_progress", startedAt: NOW - 30_000 } }, NOW);
  assert.match(html, /opus/);
  assert.match(html, /default/);
  assert.match(html, /390b933e/);
  assert.match(html, /Bash\(ls\)/);
});

test("エージェント未選択のステータスバーは空でも壊れない", () => {
  assert.equal(typeof r.renderStatusBar(null, NOW), "string");
});

const listing = (over: object = {}) => ({
  path: "/Users/me/work",
  parent: "/Users/me",
  truncated: false,
  dirs: [
    { name: "alpha", path: "/Users/me/work/alpha", isGit: true, registered: false },
    { name: "beta", path: "/Users/me/work/beta", isGit: false, registered: true },
  ],
  ...over,
});

test("ディレクトリ選択は、現在のパスと上へ戻る操作と各フォルダを出す", () => {
  const html = r.renderDirBrowser(listing());
  assert.match(html, /data-dir="\/Users\/me"[^>]*>[^<]*上へ/);
  assert.match(html, /data-dir="\/Users\/me\/work\/alpha"/);
  assert.match(html, /data-dir="\/Users\/me\/work\/beta"/);
});

test("git リポジトリには印が付き、登録済みは登録済みと表示する", () => {
  const html = r.renderDirBrowser(listing());
  assert.match(html, /alpha[\s\S]*?git/);
  assert.match(html, /beta[\s\S]*?登録済み/);
});

test("ルートでは上へ戻る操作を出さない", () => {
  assert.doesNotMatch(r.renderDirBrowser(listing({ parent: null, path: "/" })), /上へ/);
});

test("サブフォルダがないときと、打ち切られたときの案内を出す", () => {
  assert.match(r.renderDirBrowser(listing({ dirs: [] })), /フォルダはありません/);
  assert.match(r.renderDirBrowser(listing({ truncated: true })), /一部のみ/);
});

test("フォルダ名・パスは無害化される", () => {
  const html = r.renderDirBrowser(listing({ dirs: [{ name: "<img src=x onerror=1>", path: '/x"><script>', isGit: false, registered: false }] }));
  assert.doesNotMatch(html, /<img src=x/);
  assert.doesNotMatch(html, /<script>/);
});

test("パンくずは各階層に移動できる", () => {
  const html = r.renderDirCrumbs("/Users/me/work");
  assert.match(html, /data-dir="\/"/);
  assert.match(html, /data-dir="\/Users"/);
  assert.match(html, /data-dir="\/Users\/me"/);
  assert.match(html, /data-dir="\/Users\/me\/work"/);
});

test("完了列のカードには「戻す」ボタンがあり、カードは入れ子のリンクにならない", () => {
  const html = r.renderBoard([project([card({ id: "d1", section: "done", status: "done", completedAt: NOW - 60_000 })])], NOW, {});
  assert.match(html, /data-reopen="d1"/);
  assert.match(html, /戻す/);
  assert.doesNotMatch(html, /<a[^>]*class="card"[^>]*>[\s\S]*?<button/);
  assert.match(html, /<a[^>]*href="#\/agents\/d1"/);
});

test("完了以外の列のカードには「戻す」を出さない", () => {
  const html = r.renderBoard([project([card({ id: "w1", section: "working" }), card({ id: "n1", section: "needs_you" })])], NOW, {});
  assert.doesNotMatch(html, /data-reopen/);
});

test("中断やエラーで止まったカードには「再開」を出す", () => {
  const html = r.renderBoard([project([card({ id: "e1", section: "needs_you", status: "error", reason: "you: エラー確認" })])], NOW, {});
  assert.match(html, /data-reopen="e1"[^>]*>再開/);
});

test("完了を戻すボタンの文言は、完了したものと中断されたもので分ける", () => {
  assert.equal(r.reopenLabel({ status: "done", completedAt: 1 }), "完了を戻す");
  assert.equal(r.reopenLabel({ status: "done", completedAt: null }), "再開");
  assert.equal(r.reopenLabel({ status: "error", completedAt: null }), "再開");
  assert.equal(r.reopenLabel({ status: "idle", completedAt: null }), null);
  assert.equal(r.reopenLabel({ status: "working", completedAt: null }), null);
});

test("完了直後のトーストは、元に戻す操作を持つ", () => {
  const html = r.renderToast({ message: "完了にしました", agentId: "a9" });
  assert.match(html, /完了にしました/);
  assert.match(html, /data-undo="a9"/);
  assert.match(html, /元に戻す/);
});

test("トーストのメッセージは無害化される", () => {
  assert.doesNotMatch(r.renderToast({ message: "<script>x</script>", agentId: "a" }), /<script>/);
});

test("トーストがないときは空文字", () => {
  assert.equal(r.renderToast(null), "");
});

test("子エージェントの一覧は、名前・状態・区分を出し、無いときは出さない", () => {
  const html = r.renderChildren([
    { id: "k1", name: "調査担当", status: "idle", section: "needs_you", reason: "you: 指示待ち" },
    { id: "k2", name: "実装担当", status: "working", section: "working", reason: "" },
  ]);
  assert.match(html, /調査担当/);
  assert.match(html, /実装担当/);
  assert.match(html, /data-agent="k1"/);
  assert.equal(r.renderChildren([]), "");
});

test("子の名前は無害化される", () => {
  assert.doesNotMatch(r.renderChildren([{ id: "x", name: "<img onerror=1>", status: "idle", section: "idle", reason: "" }]), /<img/);
});

test("役割バッジは chief と worker を区別する", () => {
  assert.match(r.renderRoleBadge("chief"), /class="role chief"[^>]*>chief</);
  assert.match(r.renderRoleBadge("worker"), /class="role worker"[^>]*>worker</);
});

test("カードに役割バッジが出て、worker には親の chief 名が出る", () => {
  const boss = card({ id: "boss", name: "boss-e2e", role: "chief", title: "全体の指揮", section: "working" });
  const kid = card({ id: "kid", name: "kid", role: "worker", title: "調査", section: "working", parentId: "boss" });
  const html = r.renderBoard([project([boss, kid])], NOW, {});
  assert.match(html, /class="role chief"/);
  assert.match(html, /class="role worker"/);
  assert.match(html, /親[^<]*boss-e2e/);
});

test("親を持たない worker には親の表示を出さない", () => {
  const html = r.renderBoard([project([card({ id: "w", role: "worker", section: "working" })])], NOW, {});
  assert.doesNotMatch(html, /親/);
});

test("プロジェクト木は chief に印を付ける", () => {
  const html = r.renderTree([project([card({ id: "boss", role: "chief", section: "working" }), card({ id: "w", role: "worker", section: "working" })])], null, null);
  assert.match(html, /data-agent="boss"[^>]*>[\s\S]*?class="role chief"/);
  assert.equal((html.match(/class="role chief"/g) ?? []).length, 1);
});

test("子の一覧の各行に worker バッジが出る", () => {
  assert.match(r.renderChildren([{ id: "k", name: "kid", status: "idle", section: "idle", reason: "", role: "worker" }]), /class="role worker"/);
});

test("chief に使える種別は Claude Code だけ", () => {
  assert.equal(r.canBeChief("claude"), true);
  assert.equal(r.canBeChief("coco"), false);
});
