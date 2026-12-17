import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createAgentManager } from "../src/acp-agent.ts";
import { createStore } from "../src/store.ts";

const fake = fileURLToPath(new URL("./fixtures/fake-acp-agent.mjs", import.meta.url));

const waitFor = async (cond: () => boolean, timeout = 3000) => {
  const start = Date.now();
  while (!cond()) {
    if (Date.now() - start > timeout) throw new Error("timeout");
    await new Promise((r) => setTimeout(r, 20));
  }
};

const start = async (m: ReturnType<typeof createAgentManager>, mode = "default") => {
  const a = m.start({ name: "a", source: "test", cwd: process.cwd(), command: process.execPath, args: [fake], role: "worker", mode });
  await m.ready(a.id);
  return a;
};

test("起動時に指定モードを設定してから指示を受け付ける", async () => {
  const m = createAgentManager();
  const agent = await start(m);
  assert.equal(agent.status, "idle");
  await m.prompt(agent.id, "hello");
  await waitFor(() => m.get(agent.id)?.status === "idle" && m.get(agent.id)!.transcript.some((e) => e.text.includes("mode=default")));
  m.stop(agent.id);
});

test("承認要求が来ると blocked になり、許可すると再開する", async () => {
  const m = createAgentManager();
  const agent = await start(m);
  const turn = m.prompt(agent.id, "NEEDS_APPROVAL");
  await waitFor(() => m.get(agent.id)?.status === "blocked");
  const [req] = m.get(agent.id)!.approvals;
  assert.equal(req?.title, "Write /tmp/x.txt");
  m.approve(agent.id, req!.requestId, "allow");
  await turn;
  assert.ok(m.get(agent.id)!.transcript.some((e) => e.text === "decision:selected:allow"));
  assert.equal(m.get(agent.id)?.status, "idle");
  m.stop(agent.id);
});

test("キャンセル（拒否）で cancelled を返す", async () => {
  const m = createAgentManager();
  const agent = await start(m);
  const turn = m.prompt(agent.id, "NEEDS_APPROVAL");
  await waitFor(() => m.get(agent.id)?.status === "blocked");
  m.approve(agent.id, m.get(agent.id)!.approvals[0]!.requestId, null);
  await turn;
  assert.ok(m.get(agent.id)!.transcript.some((e) => e.text === "decision:cancelled:"));
  m.stop(agent.id);
});

test("auto モードでは承認要求なしに完了する", async () => {
  const m = createAgentManager();
  const agent = await start(m, "auto");
  await m.prompt(agent.id, "NEEDS_APPROVAL");
  assert.equal(m.get(agent.id)?.approvals.length, 0);
  assert.ok(m.get(agent.id)!.transcript.some((e) => e.text.includes("mode=auto")));
  m.stop(agent.id);
});

test("提示されていない選択肢での応答は拒否する", async () => {
  const m = createAgentManager();
  const agent = await start(m);
  const turn = m.prompt(agent.id, "NEEDS_APPROVAL");
  try {
    await waitFor(() => m.get(agent.id)?.status === "blocked");
    const req = m.get(agent.id)!.approvals[0]!;
    assert.throws(() => m.approve(agent.id, req.requestId, "bogus"), /選択肢/);
    assert.equal(m.get(agent.id)?.approvals.length, 1);
  } finally {
    const left = m.get(agent.id)?.approvals[0];
    if (left) m.approve(agent.id, left.requestId, null);
    await turn;
    m.stop(agent.id);
  }
});

test("modes がなく configOptions に mode がある場合は set_config_option で設定する", async () => {
  const m = createAgentManager();
  const agent = m.start({ name: "c", source: "test", cwd: process.cwd(), command: process.execPath, args: [fake, "config"], role: "worker", mode: "standard" });
  await m.ready(agent.id);
  const turn = m.prompt(agent.id, "NEEDS_APPROVAL");
  try {
    await waitFor(() => m.get(agent.id)?.status === "blocked");
    assert.equal(m.get(agent.id)?.approvals.length, 1);
  } finally {
    const left = m.get(agent.id)?.approvals[0];
    if (left) m.approve(agent.id, left.requestId, null);
    await turn;
    m.stop(agent.id);
  }
});

test("どちらの方式でも指定モードが使えないときは理由を会話欄に残す", async () => {
  const m = createAgentManager();
  const agent = m.start({ name: "c", source: "test", cwd: process.cwd(), command: process.execPath, args: [fake, "config"], role: "worker", mode: "nonexistent" });
  await m.ready(agent.id);
  assert.ok(m.get(agent.id)!.transcript.some((e) => e.kind === "system" && e.text.includes("nonexistent")));
  m.stop(agent.id);
});

test("start は初期化を待たずに starting のエージェントを返す", async () => {
  const m = createAgentManager();
  const agent = m.start({ name: "a", source: "test", cwd: process.cwd(), command: process.execPath, args: [fake], role: "worker", mode: "default" });
  assert.equal(agent.status, "starting");
  assert.equal(m.list().length, 1);
  await m.ready(agent.id);
  assert.equal(m.get(agent.id)?.status, "idle");
  m.stop(agent.id);
});

test("初期化前に送った指示は、初期化完了後に実行される", async () => {
  const m = createAgentManager();
  const agent = m.start({ name: "a", source: "test", cwd: process.cwd(), command: process.execPath, args: [fake], role: "worker", mode: "default" });
  await m.prompt(agent.id, "early");
  assert.ok(m.get(agent.id)!.transcript.some((e) => e.text.includes("echo:early")));
  m.stop(agent.id);
});

test("起動に失敗したら error と理由を残し、プロセスは落ちない", async () => {
  const m = createAgentManager();
  const agent = m.start({ name: "bad", source: "test", cwd: process.cwd(), command: "/nonexistent-binary-xyz", args: [], role: "worker", mode: "default" });
  await assert.rejects(m.ready(agent.id));
  assert.equal(m.get(agent.id)?.status, "error");
  assert.ok(m.get(agent.id)!.transcript.some((e) => e.kind === "system" && e.text.includes("起動に失敗")));
});

test("tool_call_update を toolCallId で統合し、diff・親子・状態を保持する", async () => {
  const m = createAgentManager();
  const agent = await start(m, "auto");
  await m.prompt(agent.id, "TOOLS");
  const tools = m.get(agent.id)!.transcript.filter((e) => e.kind === "tool");
  assert.equal(tools.length, 2);
  const edit = tools.find((e) => e.kind === "tool" && e.toolCallId === "t-edit");
  assert.ok(edit && edit.kind === "tool");
  assert.equal(edit.status, "completed");
  assert.equal(edit.toolKind, "edit");
  assert.equal(edit.parentToolUseId, "t-parent");
  assert.deepEqual(edit.diffs, [{ path: "/tmp/a.txt", oldText: null, newText: "hello" }]);
  m.stop(agent.id);
});

test("plan と使用量とモデルを保持する", async () => {
  const m = createAgentManager();
  const agent = await start(m, "auto");
  await m.prompt(agent.id, "TOOLS");
  const v = m.get(agent.id)!;
  assert.deepEqual(v.plan.map((p) => [p.content, p.status]), [["step one", "in_progress"], ["step two", "pending"]]);
  assert.deepEqual(v.usage, { used: 250, size: 1000 });
  m.stop(agent.id);
});

test("最初の依頼がタイトルになり、ターンの時刻が記録される", async () => {
  const m = createAgentManager();
  const agent = await start(m, "auto");
  assert.equal(m.get(agent.id)?.title, null);
  await m.prompt(agent.id, "最初の依頼です");
  const v = m.get(agent.id)!;
  assert.equal(v.title, "最初の依頼です");
  assert.equal(v.turns, 1);
  assert.ok(v.turnStartedAt === null && v.lastTurnEndedAt !== null);
  m.stop(agent.id);
});

const launch = (extra: string[] = [], mode = "default") => ({ command: process.execPath, args: [fake, ...extra], mode });

test("完了にすると completedAt が付き、プロセスが止まる", async () => {
  const m = createAgentManager();
  const agent = await start(m, "auto");
  m.complete(agent.id);
  const v = m.get(agent.id)!;
  assert.equal(v.status, "done");
  assert.ok(typeof v.completedAt === "number");
  await waitFor(() => v.exitCode !== undefined);
});

test("完了を戻すと、同じセッションを再開して指示待ちに戻る", async () => {
  const m = createAgentManager();
  const agent = await start(m, "auto");
  await m.prompt(agent.id, "first");
  const sessionBefore = m.get(agent.id)!.sessionId;
  m.complete(agent.id);
  await waitFor(() => m.get(agent.id)!.exitCode !== undefined);

  const reopened = m.reopen(agent.id, launch());
  assert.equal(reopened.status, "starting");
  await m.ready(agent.id);
  const v = m.get(agent.id)!;
  assert.equal(v.status, "idle");
  assert.equal(v.completedAt, null);
  assert.equal(v.sessionId, sessionBefore);
  assert.equal(v.exitCode, undefined);
  assert.ok(v.transcript.some((e) => e.kind === "agent" && e.text.includes("echo:first")), "会話は保たれる");

  await m.prompt(agent.id, "second");
  assert.ok(m.get(agent.id)!.transcript.some((e) => e.kind === "agent" && e.text.includes("echo:second")));
  m.stop(agent.id);
});

test("再開後も、指定したモード（承認を求める設定）が設定し直される", async () => {
  const m = createAgentManager();
  const agent = await start(m, "default");
  m.complete(agent.id);
  await waitFor(() => m.get(agent.id)!.exitCode !== undefined);
  m.reopen(agent.id, launch([], "default"));
  await m.ready(agent.id);
  const turn = m.prompt(agent.id, "NEEDS_APPROVAL");
  try {
    await waitFor(() => m.get(agent.id)?.status === "blocked");
    assert.equal(m.get(agent.id)?.approvals.length, 1);
  } finally {
    const left = m.get(agent.id)?.approvals[0];
    if (left) m.approve(agent.id, left.requestId, null);
    await turn;
    m.stop(agent.id);
  }
});

test("再開できないときは error と理由を残し、完了のままにはしない", async () => {
  const m = createAgentManager();
  const agent = await start(m, "auto");
  m.complete(agent.id);
  await waitFor(() => m.get(agent.id)!.exitCode !== undefined);
  m.reopen(agent.id, launch(["no-resume"]));
  await assert.rejects(m.ready(agent.id), /session not found/);
  const v = m.get(agent.id)!;
  assert.equal(v.status, "error");
  assert.ok(v.transcript.some((e) => e.kind === "system" && e.text.includes("再開に失敗")));
});

test("動いているエージェントの再開要求は何もせず現状を返す", async () => {
  const m = createAgentManager();
  const agent = await start(m, "auto");
  const v = m.reopen(agent.id, launch());
  assert.equal(v.status, "idle");
  assert.equal(m.list().length, 1);
  m.stop(agent.id);
});

test("再起動で中断されたエージェントも、再開で復帰できる", async () => {
  const dir = mkdtempSync(join(tmpdir(), "uab-reopen-"));
  const store = createStore(dir);
  const first = createAgentManager({ store, saveDelayMs: 5 });
  const a = first.start({ name: "p", source: "test", cwd: process.cwd(), command: process.execPath, args: [fake], role: "worker", mode: "auto" });
  await first.ready(a.id);
  await first.prompt(a.id, "before restart");
  await new Promise((r) => setTimeout(r, 60));

  const second = createAgentManager({ store: createStore(dir) });
  assert.equal(second.get(a.id)?.status, "done");
  assert.equal(second.get(a.id)?.completedAt, null);
  second.reopen(a.id, launch([], "auto"));
  await second.ready(a.id);
  assert.equal(second.get(a.id)?.status, "idle");
  assert.ok(second.get(a.id)!.transcript.some((e) => e.kind === "agent" && e.text.includes("echo:before restart")));
  second.stop(a.id);
  first.stop(a.id);
});

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

test("SIGTERM を無視するエージェントも、停止すると最終的に終了させる", async () => {
  const m = createAgentManager({ killGraceMs: 150 });
  const a = m.start({ name: "stubborn", source: "test", cwd: process.cwd(), command: process.execPath, args: [fake, "ignore-term"], role: "worker", mode: "auto" });
  await m.ready(a.id);
  const pid = m.pid(a.id)!;
  assert.ok(alive(pid));
  m.stop(a.id);
  await waitFor(() => !alive(pid), 3000);
});

test("shutdown は配下のすべてのプロセスを止める", async () => {
  const m = createAgentManager({ killGraceMs: 150 });
  const a = m.start({ name: "a", source: "test", cwd: process.cwd(), command: process.execPath, args: [fake, "ignore-term"], role: "worker", mode: "auto" });
  const b = m.start({ name: "b", source: "test", cwd: process.cwd(), command: process.execPath, args: [fake], role: "worker", mode: "auto" });
  await Promise.all([m.ready(a.id), m.ready(b.id)]);
  const pids = [m.pid(a.id)!, m.pid(b.id)!];
  await m.shutdown();
  for (const pid of pids) assert.equal(alive(pid), false, `pid ${pid} が残っている`);
});

test("完了後に再開しても、古いプロセスは残らない", async () => {
  const m = createAgentManager({ killGraceMs: 150 });
  const a = m.start({ name: "a", source: "test", cwd: process.cwd(), command: process.execPath, args: [fake, "ignore-term"], role: "worker", mode: "auto" });
  await m.ready(a.id);
  const oldPid = m.pid(a.id)!;
  m.complete(a.id);
  await waitFor(() => !alive(oldPid), 3000);
  m.reopen(a.id, launch(["ignore-term"], "auto"));
  await m.ready(a.id);
  assert.notEqual(m.pid(a.id), oldPid);
  await m.shutdown();
});

test("再開に失敗したとき、起動したプロセスは終了させる（孤児を残さない）", async () => {
  const m = createAgentManager({ killGraceMs: 150 });
  const agent = await start(m, "auto");
  m.complete(agent.id);
  await waitFor(() => m.get(agent.id)!.exitCode !== undefined);
  m.reopen(agent.id, launch(["no-resume", "ignore-term"]));
  const pid = m.pid(agent.id)!;
  await assert.rejects(m.ready(agent.id));
  await waitFor(() => !alive(pid), 3000);
});

test("初期化に失敗したときも、起動したプロセスは終了させる", async () => {
  const m = createAgentManager({ killGraceMs: 150 });
  const a = m.start({ name: "bad", source: "test", cwd: process.cwd(), command: process.execPath, args: [fake, "no-new"], role: "worker", mode: "auto" });
  const pid = m.pid(a.id)!;
  await assert.rejects(m.ready(a.id));
  assert.equal(m.get(a.id)?.status, "error");
  await waitFor(() => !alive(pid), 3000);
});

test("復元された（プロセスのない）エージェントへの送信は、落ちずに再開を促すエラーになる", async () => {
  const dir = mkdtempSync(join(tmpdir(), "uab-restored-"));
  const store = createStore(dir);
  for (const status of ["error", "done", "idle"] as const) {
    store.save({
      id: `r-${status}`, name: "n", cwd: process.cwd(), role: "worker", source: "claude", status, sessionId: "s", approvals: [],
      transcript: [{ kind: "user", text: "hi" }], title: "hi", plan: [], usage: null, model: null, mode: null, turns: 1,
      turnStartedAt: null, lastTurnEndedAt: 1, completedAt: null, parentId: null, createdAt: 1, exitCode: 0, lastActivityAt: 1,
    });
  }
  const m = createAgentManager({ store: createStore(dir) });
  for (const status of ["error", "done", "idle"]) {
    const id = `r-${status}`;
    await assert.rejects(m.prompt(id, "hello"), /再開/, `${status} の復元エージェント`);
    const v = m.get(id)!;
    assert.equal(v.transcript.filter((e) => e.kind === "user" && e.text === "hello").length, 0, "送れなかった指示は会話に残さない");
    assert.equal(v.transcript.some((e) => e.kind === "system" && e.text.includes("Cannot read")), false);
  }
});

test("復元されたエージェントは、エラーで止まっていたものも「再開」が必要な状態になる", () => {
  const dir = mkdtempSync(join(tmpdir(), "uab-restored2-"));
  createStore(dir).save({
    id: "r1", name: "n", cwd: process.cwd(), role: "worker", source: "claude", status: "error", sessionId: "s", approvals: [],
    transcript: [], title: null, plan: [], usage: null, model: null, mode: null, turns: 1,
    turnStartedAt: null, lastTurnEndedAt: 1, completedAt: null, parentId: null, createdAt: 1, exitCode: 0, lastActivityAt: 1,
  });
  const m = createAgentManager({ store: createStore(dir) });
  assert.equal(m.isLive("r1"), false);
});

test("動いているエージェントは isLive が真", async () => {
  const m = createAgentManager();
  const a = await start(m, "auto");
  assert.equal(m.isLive(a.id), true);
  await m.shutdown();
  assert.equal(m.isLive(a.id), false);
});

const childOf = (m: ReturnType<typeof createAgentManager>, parentId: string | null, name: string, mode = "auto") =>
  m.start({ name, source: "test", cwd: process.cwd(), command: process.execPath, args: [fake], role: "worker", mode, parentId });

test("子は親の ID を記録する", async () => {
  const m = createAgentManager();
  const parent = await start(m, "auto");
  const child = childOf(m, parent.id, "kid");
  assert.equal(child.parentId, parent.id);
  await m.ready(child.id);
  m.stop(child.id);
  m.stop(parent.id);
});

test("子が応答を終えると、親の会話に通知が届く（親が待機中なら即時）", async () => {
  const m = createAgentManager();
  const parent = await start(m, "auto");
  const child = childOf(m, parent.id, "kid");
  await m.ready(child.id);
  await m.prompt(child.id, "hi");
  await waitFor(() => m.get(parent.id)!.transcript.some((e) => e.kind === "user" && e.text.includes("子エージェント「kid」")));
  const note = m.get(parent.id)!.transcript.find((e) => e.kind === "user" && e.text.includes("子エージェント「kid」"))!;
  assert.ok(note.text.includes("echo:hi"), "通知に子の最後の応答を含む");
  m.stop(child.id);
  m.stop(parent.id);
});

test("親が作業中（承認待ち）の間の通知は保留され、親のターン終了後に届く", async () => {
  const m = createAgentManager();
  const parent = await start(m, "default");
  const turn = m.prompt(parent.id, "NEEDS_APPROVAL");
  await waitFor(() => m.get(parent.id)?.status === "blocked");
  const child = childOf(m, parent.id, "late");
  await m.ready(child.id);
  await m.prompt(child.id, "hi");
  assert.equal(m.get(parent.id)!.transcript.some((e) => e.text.includes("子エージェント「late」")), false, "まだ届かない");
  const req = m.get(parent.id)!.approvals[0]!;
  m.approve(parent.id, req.requestId, null);
  await turn;
  await waitFor(() => m.get(parent.id)!.transcript.some((e) => e.text.includes("子エージェント「late」")));
  m.stop(child.id);
  m.stop(parent.id);
});

test("親子は保存から復元しても保たれ、古い保存（parentId なし）は null になる", async () => {
  const dir = mkdtempSync(join(tmpdir(), "uab-parent-"));
  const first = createAgentManager({ store: createStore(dir), saveDelayMs: 5 });
  const parent = await start(first, "auto");
  const child = childOf(first, parent.id, "kid");
  await first.ready(child.id);
  await new Promise((r) => setTimeout(r, 60));
  const second = createAgentManager({ store: createStore(dir) });
  assert.equal(second.get(child.id)?.parentId, parent.id);
  assert.equal(second.get(parent.id)?.parentId, null);
  await first.shutdown();
});

test("ボード管理の ACP プロセスには Herdr の環境変数を渡さない", async () => {
  const previous = process.env.HC_TERMINAL_ID;
  const previousHerdr = process.env.HERDR_SESSION_ID;
  process.env.HC_TERMINAL_ID = "t-herdr";
  process.env.HERDR_SESSION_ID = "herdr-session";
  try {
    const m = createAgentManager();
    const a = m.start({ name: "env", source: "test", cwd: process.cwd(), command: process.execPath, args: [fake, "SHOW_ENV"], role: "worker", mode: "auto" });
    await m.ready(a.id);
    await m.prompt(a.id, "SHOW_ENV");
    const output = m.get(a.id)!.transcript.filter((e) => e.kind === "agent").map((e) => e.text).join("");
    assert.match(output, /HOME=/);
    assert.doesNotMatch(output, /HC_TERMINAL_ID=/);
    assert.doesNotMatch(output, /HERDR_SESSION_ID=/);
    m.stop(a.id);
  } finally {
    if (previous === undefined) delete process.env.HC_TERMINAL_ID;
    else process.env.HC_TERMINAL_ID = previous;
    if (previousHerdr === undefined) delete process.env.HERDR_SESSION_ID;
    else process.env.HERDR_SESSION_ID = previousHerdr;
  }
});

test("再開時も Herdr の環境変数を渡さない", async () => {
  const previous = process.env.HC_TERMINAL_ID;
  process.env.HC_TERMINAL_ID = "t-herdr";
  try {
    const m = createAgentManager();
    const a = await start(m, "auto");
    await m.prompt(a.id, "first");
    m.complete(a.id);
    await waitFor(() => m.get(a.id)!.exitCode !== undefined);
    m.reopen(a.id, launch(["SHOW_ENV"], "auto"));
    await m.ready(a.id);
    await m.prompt(a.id, "SHOW_ENV");
    const output = m.get(a.id)!.transcript.filter((e) => e.kind === "agent").map((e) => e.text).join("");
    assert.doesNotMatch(output, /HC_TERMINAL_ID=/);
    m.stop(a.id);
  } finally {
    if (previous === undefined) delete process.env.HC_TERMINAL_ID;
    else process.env.HC_TERMINAL_ID = previous;
  }
});
