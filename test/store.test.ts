import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createStore } from "../src/store.ts";
import { createAgentManager, type AgentView } from "../src/acp-agent.ts";

const sample = (over: Partial<AgentView> = {}): AgentView => ({
  id: "a1", name: "n", cwd: "/p", role: "worker", source: "claude", status: "idle", sessionId: "s", approvals: [],
  transcript: [{ kind: "user", text: "hi" }], title: "hi", plan: [], usage: null, model: null, mode: null, turns: 1,
  turnStartedAt: null, lastTurnEndedAt: 1, completedAt: null, parentId: null, createdAt: 1, exitCode: undefined, lastActivityAt: 1, ...over,
});

const dir = () => mkdtempSync(join(tmpdir(), "uab-store-"));

test("保存したエージェントを読み戻せる", () => {
  const store = createStore(dir());
  store.save(sample());
  const [loaded] = store.loadAll();
  assert.equal(loaded?.id, "a1");
  assert.equal(loaded?.title, "hi");
  assert.deepEqual(loaded?.transcript, [{ kind: "user", text: "hi" }]);
});

test("同じ ID への保存は上書きし、一時ファイルを残さない", () => {
  const d = dir();
  const store = createStore(d);
  store.save(sample({ title: "one" }));
  store.save(sample({ title: "two" }));
  assert.equal(store.loadAll().length, 1);
  assert.equal(store.loadAll()[0]?.title, "two");
  assert.deepEqual(readdirSync(d), ["a1.json"]);
});

test("壊れたファイルは無視して残りを読む", () => {
  const d = dir();
  const store = createStore(d);
  store.save(sample());
  writeFileSync(join(d, "broken.json"), "{not json");
  writeFileSync(join(d, "wrong-shape.json"), JSON.stringify({ hello: 1 }));
  assert.deepEqual(store.loadAll().map((a) => a.id), ["a1"]);
});

test("削除すると読み戻せない", () => {
  const store = createStore(dir());
  store.save(sample());
  store.remove("a1");
  assert.equal(store.loadAll().length, 0);
});

test("ID にパス区切りを含む保存は拒否する", () => {
  const store = createStore(dir());
  assert.throws(() => store.save(sample({ id: "../evil" })), /不正/);
});

test("再起動後は、動いていたエージェントが中断済みの読み取り専用として復元される", () => {
  const d = dir();
  const store = createStore(d);
  store.save(sample({ status: "working", approvals: [{ requestId: 1, title: "x", options: [] }] }));
  const m = createAgentManager({ store: createStore(d) });
  const restored = m.get("a1");
  assert.equal(restored?.status, "done");
  assert.equal(restored?.approvals.length, 0);
  assert.ok(restored?.transcript.some((e) => e.kind === "system" && e.text.includes("中断")));
  assert.equal(m.list().length, 1);
});

test("変化はストアに自動保存される", async () => {
  const d = dir();
  const m = createAgentManager({ store: createStore(d), saveDelayMs: 10 });
  const fake = new URL("./fixtures/fake-acp-agent.mjs", import.meta.url).pathname;
  const a = m.start({ name: "p", source: "test", cwd: process.cwd(), command: process.execPath, args: [fake], role: "worker", mode: "auto" });
  await m.ready(a.id);
  await m.prompt(a.id, "persist me");
  await new Promise((r) => setTimeout(r, 100));
  const saved = createStore(d).loadAll().find((x) => x.id === a.id);
  assert.equal(saved?.title, "persist me");
  m.stop(a.id);
});
