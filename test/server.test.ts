import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createApp, toSection } from "../src/server.ts";
import { createRegistry } from "../src/registry.ts";
import { createAgentManager, type AgentView } from "../src/acp-agent.ts";

async function setup() {
  const dir = mkdtempSync(join(tmpdir(), "uab-srv-"));
  const project = join(dir, "webapp");
  mkdirSync(project);
  const registry = createRegistry(join(dir, "projects.json"));
  const fake = fileURLToPath(new URL("./fixtures/fake-acp-agent.mjs", import.meta.url));
  const agents = createAgentManager();
  const app = createApp({ token: "t0k", registry, agents, claudeProjectsRoot: join(dir, "none"), claudeCommand: process.execPath, claudeArgs: [fake] });
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((r) => server.once("listening", () => r()));
  const { port } = server.address() as { port: number };
  const base = `http://127.0.0.1:${port}`;
  const close = () => new Promise<void>((r) => server.close(() => r()));
  return { base, project, close, agents };
}

const auth = { "x-uab-token": "t0k", "content-type": "application/json" };

test("トークンがなければ 401", async () => {
  const { base, close } = await setup();
  try {
    assert.equal((await fetch(`${base}/api/projects`)).status, 401);
  } finally {
    await close();
  }
});

test("プロジェクトを登録して一覧に出る", async () => {
  const { base, project, close } = await setup();
  try {
    const post = await fetch(`${base}/api/projects`, { method: "POST", headers: auth, body: JSON.stringify({ path: project }) });
    assert.equal(post.status, 201);
    const list = (await (await fetch(`${base}/api/projects`, { headers: auth })).json()) as { path: string }[];
    assert.deepEqual(list.map((p) => p.path), [project]);
  } finally {
    await close();
  }
});

test("登録されていないプロジェクトへのエージェント起動は 404", async () => {
  const { base, close } = await setup();
  try {
    const res = await fetch(`${base}/api/agents`, { method: "POST", headers: auth, body: JSON.stringify({ projectPath: "/nope", role: "chief", source: "claude" }) });
    assert.equal(res.status, 404);
  } finally {
    await close();
  }
});

const view = (over: Partial<AgentView>): AgentView => ({
  id: "x", name: "x", cwd: "/", role: "worker", source: "claude", status: "idle", sessionId: "s", approvals: [], transcript: [], exitCode: undefined, lastActivityAt: 0, ...over,
});

test("状態と承認の有無から画面のセクションを決める", () => {
  assert.equal(toSection(view({ status: "working" })).section, "working");
  assert.equal(toSection(view({ status: "idle" })).section, "idle");
  assert.equal(toSection(view({ status: "blocked" })).section, "needs_you");
  assert.equal(toSection(view({ status: "error" })).section, "needs_you");
  assert.equal(toSection(view({ status: "done" })).section, "needs_you");
  assert.equal(toSection(view({ status: "working", approvals: [{ requestId: 1, title: "Write x", options: [] }] })).reason, "you: 承認 — Write x");
});

test("描画用スクリプトはトークンなしで配信され、API は保護されたまま", async () => {
  const { base, close } = await setup();
  try {
    const js = await fetch(`${base}/render.js`);
    assert.equal(js.status, 200);
    assert.match(js.headers.get("content-type") ?? "", /javascript/);
    assert.equal((await fetch(`${base}/api/overview`)).status, 401);
    assert.equal((await fetch(`${base}/..%2Fpackage.json`)).status, 404);
  } finally {
    await close();
  }
});

test("起動中の同じエージェントの再送は、新しく作らず既存を返す", async () => {
  const { base, project, close, agents } = await setup();
  try {
    await fetch(`${base}/api/projects`, { method: "POST", headers: auth, body: JSON.stringify({ path: project }) });
    const body = JSON.stringify({ projectPath: project, source: "claude", role: "chief", name: "dup" });
    const a = (await (await fetch(`${base}/api/agents`, { method: "POST", headers: auth, body })).json()) as { id: string; status: string };
    const b = (await (await fetch(`${base}/api/agents`, { method: "POST", headers: auth, body })).json()) as { id: string };
    assert.equal(b.id, a.id);
    assert.equal(agents.list().length, 1);
    await agents.ready(a.id);
    agents.stop(a.id);
  } finally {
    await close();
  }
});

test("名前が違えば別のエージェントとして起動できる", async () => {
  const { base, project, close, agents } = await setup();
  try {
    await fetch(`${base}/api/projects`, { method: "POST", headers: auth, body: JSON.stringify({ path: project }) });
    const mk = (name: string) => fetch(`${base}/api/agents`, { method: "POST", headers: auth, body: JSON.stringify({ projectPath: project, source: "claude", role: "worker", name }) }).then((r) => r.json() as Promise<{ id: string }>);
    const [a, b] = [await mk("one"), await mk("two")];
    assert.notEqual(a.id, b.id);
    await Promise.all([agents.ready(a.id), agents.ready(b.id)]);
    agents.stop(a.id);
    agents.stop(b.id);
  } finally {
    await close();
  }
});
