import { test } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { createAgentManager } from "../src/acp-agent.ts";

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
