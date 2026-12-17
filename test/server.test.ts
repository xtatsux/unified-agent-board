import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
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
  const app = createApp({ token: "t0k", registry, agents, claudeProjectsRoot: join(dir, "none"), claudeCommand: process.execPath, claudeArgs: [fake], mcpUrl: "http://127.0.0.1:1/mcp" });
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
  id: "x", name: "x", cwd: "/", role: "worker", source: "claude", status: "idle", sessionId: "s", approvals: [], transcript: [],
  title: null, plan: [], usage: null, model: null, mode: null, turns: 0, turnStartedAt: null, lastTurnEndedAt: null, completedAt: null, parentId: null, createdAt: 0,
  exitCode: undefined, lastActivityAt: 0, ...over,
});

test("状態と承認の有無から画面のセクションを決める", () => {
  assert.equal(toSection(view({ status: "working" })).section, "working");
  assert.equal(toSection(view({ status: "starting" })).section, "working");
  assert.equal(toSection(view({ status: "idle", turns: 0 })).section, "idle");
  assert.equal(toSection(view({ status: "blocked" })).section, "needs_you");
  assert.equal(toSection(view({ status: "error" })).section, "needs_you");
  assert.equal(toSection(view({ status: "done" })).section, "done");
  assert.equal(toSection(view({ status: "working", approvals: [{ requestId: 1, title: "Write x", options: [] }] })).reason, "you: 承認 — Write x");
});

test("ターンを終えて待機中のエージェントは「指示待ち」として要対応に入る", () => {
  const r = toSection(view({ status: "idle", turns: 1 }));
  assert.equal(r.section, "needs_you");
  assert.equal(r.reason, "you: 指示待ち");
});

test("画面用の静的ファイルはトークンなしで配信され、API は保護されたまま", async () => {
  const { base, close } = await setup();
  try {
    for (const name of ["render.js", "route.js", "app.js", "style.css"]) {
      const res = await fetch(`${base}/${name}`);
      assert.equal(res.status, 200, name);
    }
    assert.match((await fetch(`${base}/render.js`)).headers.get("content-type") ?? "", /javascript/);
    assert.match((await fetch(`${base}/style.css`)).headers.get("content-type") ?? "", /css/);
    assert.equal((await fetch(`${base}/api/overview`)).status, 401);
    assert.equal((await fetch(`${base}/..%2Fpackage.json`)).status, 404);
    assert.equal((await fetch(`${base}/package.json`)).status, 404);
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

test("完了にすると完了セクションに移り、プロセスは止まる", async () => {
  const { base, project, close, agents } = await setup();
  try {
    await fetch(`${base}/api/projects`, { method: "POST", headers: auth, body: JSON.stringify({ path: project }) });
    const a = (await (await fetch(`${base}/api/agents`, { method: "POST", headers: auth, body: JSON.stringify({ projectPath: project, source: "claude", role: "worker", name: "fin" }) })).json()) as { id: string };
    await agents.ready(a.id);
    const res = await fetch(`${base}/api/agents/${a.id}/complete`, { method: "POST", headers: auth });
    assert.equal(res.status, 204);
    const after = (await (await fetch(`${base}/api/agents/${a.id}`, { headers: auth })).json()) as { section: string; status: string };
    assert.equal(after.section, "done");
    assert.equal(after.status, "done");
    assert.equal((await fetch(`${base}/api/agents/nope/complete`, { method: "POST", headers: auth })).status, 404);
  } finally {
    await close();
  }
});

test("overview は軽量で、会話本文や git 状態を含まない", async () => {
  const { base, project, close, agents } = await setup();
  try {
    await fetch(`${base}/api/projects`, { method: "POST", headers: auth, body: JSON.stringify({ path: project }) });
    const a = (await (await fetch(`${base}/api/agents`, { method: "POST", headers: auth, body: JSON.stringify({ projectPath: project, source: "claude", role: "worker", name: "ov" }) })).json()) as { id: string };
    await agents.ready(a.id);
    await agents.prompt(a.id, "secret transcript text");
    const ov = (await (await fetch(`${base}/api/overview`, { headers: auth })).json()) as { path: string; agents: Record<string, unknown>[]; repo?: unknown; sessions?: unknown }[];
    const p = ov.find((x) => x.path === project)!;
    assert.equal("repo" in p, false);
    assert.equal("sessions" in p, false);
    const card = p.agents[0]!;
    assert.equal(card.title, "secret transcript text");
    assert.equal("transcript" in card, false);
    assert.equal("approvals" in card, true);
    agents.stop(a.id);
  } finally {
    await close();
  }
});

test("プロジェクトの git 状態と diff を返す", async () => {
  const { base, project, close } = await setup();
  try {
    const sh = (...a: string[]) => execFileSync("git", ["-C", project, ...a], { stdio: "pipe" });
    sh("init", "-q", "-b", "main");
    sh("config", "user.email", "t@example.com");
    sh("config", "user.name", "t");
    writeFileSync(join(project, "a.txt"), "one\n");
    sh("add", ".");
    sh("commit", "-q", "-m", "init");
    writeFileSync(join(project, "a.txt"), "two\n");
    writeFileSync(join(project, "new.txt"), "x");
    await fetch(`${base}/api/projects`, { method: "POST", headers: auth, body: JSON.stringify({ path: project }) });
    const q = encodeURIComponent(project);
    const git = (await (await fetch(`${base}/api/projects/git?path=${q}`, { headers: auth })).json()) as { status: { branch: string; modified: number; untracked: number } };
    assert.equal(git.status.branch, "main");
    assert.equal(git.status.modified, 1);
    const diff = (await (await fetch(`${base}/api/projects/diff?path=${q}`, { headers: auth })).json()) as { diff: string; untracked: string[]; truncated: boolean };
    assert.match(diff.diff, /-one/);
    assert.match(diff.diff, /\+two/);
    assert.deepEqual(diff.untracked, ["new.txt"]);
    assert.equal(diff.truncated, false);
    assert.equal((await fetch(`${base}/api/projects/git?path=${encodeURIComponent("/etc")}`, { headers: auth })).status, 404);
  } finally {
    await close();
  }
});

test("ディレクトリ一覧 API はトークン必須で、登録済みの印と親を返す", async () => {
  const { base, project, close } = await setup();
  try {
    const parent = join(project, "..");
    const q = encodeURIComponent(parent);
    assert.equal((await fetch(`${base}/api/fs/dirs?path=${q}`)).status, 401);

    await fetch(`${base}/api/projects`, { method: "POST", headers: auth, body: JSON.stringify({ path: project }) });
    const res = await fetch(`${base}/api/fs/dirs?path=${q}`, { headers: auth });
    assert.equal(res.status, 200);
    const body = (await res.json()) as { dirs: { name: string; registered: boolean }[]; parent: string | null };
    const entry = body.dirs.find((d) => d.name === "webapp");
    assert.equal(entry?.registered, true);
    assert.ok(body.parent);
  } finally {
    await close();
  }
});

test("パス省略時はホームディレクトリを返し、不正なパスは 400", async () => {
  const { base, close } = await setup();
  try {
    const home = (await (await fetch(`${base}/api/fs/dirs`, { headers: auth })).json()) as { path: string };
    assert.equal(home.path, (await import("node:os")).homedir());
    assert.equal((await fetch(`${base}/api/fs/dirs?path=relative`, { headers: auth })).status, 400);
    assert.equal((await fetch(`${base}/api/fs/dirs?path=${encodeURIComponent("/no/such/dir/xyz")}`, { headers: auth })).status, 400);
  } finally {
    await close();
  }
});

test("隠しディレクトリは hidden=1 のときだけ出る", async () => {
  const { base, project, close } = await setup();
  try {
    mkdirSync(join(project, ".secret"));
    const q = encodeURIComponent(project);
    const plain = (await (await fetch(`${base}/api/fs/dirs?path=${q}`, { headers: auth })).json()) as { dirs: { name: string }[] };
    assert.equal(plain.dirs.some((d) => d.name === ".secret"), false);
    const withHidden = (await (await fetch(`${base}/api/fs/dirs?path=${q}&hidden=1`, { headers: auth })).json()) as { dirs: { name: string }[] };
    assert.equal(withHidden.dirs.some((d) => d.name === ".secret"), true);
  } finally {
    await close();
  }
});

test("完了を戻す API は、同じエージェントを指示待ちに戻し、完了時刻を消す", async () => {
  const { base, project, close, agents } = await setup();
  try {
    await fetch(`${base}/api/projects`, { method: "POST", headers: auth, body: JSON.stringify({ path: project }) });
    const a = (await (await fetch(`${base}/api/agents`, { method: "POST", headers: auth, body: JSON.stringify({ projectPath: project, source: "claude", role: "worker", name: "undo" }) })).json()) as { id: string };
    await agents.ready(a.id);
    await agents.prompt(a.id, "hello");
    await fetch(`${base}/api/agents/${a.id}/complete`, { method: "POST", headers: auth });
    const done = (await (await fetch(`${base}/api/agents/${a.id}`, { headers: auth })).json()) as { section: string; completedAt: number | null };
    assert.equal(done.section, "done");
    assert.ok(done.completedAt);

    const res = await fetch(`${base}/api/agents/${a.id}/reopen`, { method: "POST", headers: auth });
    assert.equal(res.status, 200);
    const reopened = (await res.json()) as { id: string; status: string };
    assert.equal(reopened.id, a.id);
    await agents.ready(a.id);
    const back = (await (await fetch(`${base}/api/agents/${a.id}`, { headers: auth })).json()) as { section: string; reason: string; completedAt: number | null; status: string };
    assert.equal(back.status, "idle");
    assert.equal(back.completedAt, null);
    assert.equal(back.section, "needs_you");
    assert.equal(back.reason, "you: 指示待ち");
    await agents.shutdown();
  } finally {
    await close();
  }
});

test("存在しないエージェントの再開は 404", async () => {
  const { base, close } = await setup();
  try {
    assert.equal((await fetch(`${base}/api/agents/nope/reopen`, { method: "POST", headers: auth })).status, 404);
  } finally {
    await close();
  }
});

test("overview のカードに完了時刻が含まれる（完了列の「戻す」に使う）", async () => {
  const { base, project, close, agents } = await setup();
  try {
    await fetch(`${base}/api/projects`, { method: "POST", headers: auth, body: JSON.stringify({ path: project }) });
    const a = (await (await fetch(`${base}/api/agents`, { method: "POST", headers: auth, body: JSON.stringify({ projectPath: project, source: "claude", role: "worker", name: "c" }) })).json()) as { id: string };
    await agents.ready(a.id);
    await fetch(`${base}/api/agents/${a.id}/complete`, { method: "POST", headers: auth });
    const ov = (await (await fetch(`${base}/api/overview`, { headers: auth })).json()) as { agents: { completedAt: number | null }[] }[];
    assert.ok(ov[0]!.agents[0]!.completedAt);
    await agents.shutdown();
  } finally {
    await close();
  }
});

test("停止しているエージェントへの送信は 409 で、画面用に live=false を返す", async () => {
  const { base, project, close, agents } = await setup();
  try {
    await fetch(`${base}/api/projects`, { method: "POST", headers: auth, body: JSON.stringify({ path: project }) });
    const a = (await (await fetch(`${base}/api/agents`, { method: "POST", headers: auth, body: JSON.stringify({ projectPath: project, source: "claude", role: "worker", name: "stopped" }) })).json()) as { id: string };
    await agents.ready(a.id);
    const live = (await (await fetch(`${base}/api/agents/${a.id}`, { headers: auth })).json()) as { live: boolean };
    assert.equal(live.live, true);
    await agents.shutdown();
    const res = await fetch(`${base}/api/agents/${a.id}/input`, { method: "POST", headers: auth, body: JSON.stringify({ text: "x" }) });
    assert.equal(res.status, 409);
    assert.match(((await res.json()) as { error: string }).error, /再開/);
    const after = (await (await fetch(`${base}/api/agents/${a.id}`, { headers: auth })).json()) as { live: boolean };
    assert.equal(after.live, false);
  } finally {
    await close();
  }
});

const mcpCall = (base: string, token: string | null, body: unknown) =>
  fetch(`${base}/mcp`, {
    method: "POST",
    headers: { "content-type": "application/json", ...(token ? { "x-uab-mcp-token": token } : {}) },
    body: JSON.stringify(body),
  });

const transcriptMcp = (text: string) => {
  const m = text.match(/mcp:(.*)$/);
  return m ? (JSON.parse(m[1]!) as { headers: { name: string; value: string }[] }[]) : null;
};

test("chief は MCP 接続先とトークンを受け取り、子を起動できる（子は親の下に記録される）", async () => {
  const { base, project, close, agents } = await setup();
  try {
    await fetch(`${base}/api/projects`, { method: "POST", headers: auth, body: JSON.stringify({ path: project }) });
    const chief = (await (await fetch(`${base}/api/agents`, { method: "POST", headers: auth, body: JSON.stringify({ projectPath: project, source: "claude", role: "chief", name: "boss" }) })).json()) as { id: string };
    await agents.ready(chief.id);
    await agents.prompt(chief.id, "SHOW_MCP");
    const servers = transcriptMcp(agents.get(chief.id)!.transcript.map((e) => e.text).join("\n"));
    assert.ok(servers && servers.length === 1, "chief に MCP サーバが渡される");
    const token = servers[0]!.headers.find((h) => h.name === "x-uab-mcp-token")!.value;
    assert.ok(token.length >= 20);

    assert.equal((await mcpCall(base, null, { jsonrpc: "2.0", id: 1, method: "tools/list" })).status, 401);
    assert.equal((await mcpCall(base, "wrong-token", { jsonrpc: "2.0", id: 1, method: "tools/list" })).status, 401);

    const spawned = (await (await mcpCall(base, token, { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "spawn_agent", arguments: { source: "claude", name: "kid", prompt: "SHOW_MCP" } } })).json()) as { result: { content: { text: string }[]; isError?: boolean } };
    assert.equal(spawned.result.isError, undefined);
    assert.match(spawned.result.content[0]!.text, /kid/);
    const child = agents.list().find((a) => a.name === "kid")!;
    assert.equal(child.parentId, chief.id);
    assert.equal(child.cwd, project);

    const listed = (await (await mcpCall(base, token, { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "list_children", arguments: {} } })).json()) as { result: { content: { text: string }[] } };
    assert.match(listed.result.content[0]!.text, /kid/);
    await agents.shutdown();
  } finally {
    await close();
  }
});

test("chief 以外（worker）には MCP サーバを渡さない", async () => {
  const { base, project, close, agents } = await setup();
  try {
    await fetch(`${base}/api/projects`, { method: "POST", headers: auth, body: JSON.stringify({ path: project }) });
    const w = (await (await fetch(`${base}/api/agents`, { method: "POST", headers: auth, body: JSON.stringify({ projectPath: project, source: "claude", role: "worker", name: "w" }) })).json()) as { id: string };
    await agents.ready(w.id);
    await agents.prompt(w.id, "SHOW_MCP");
    assert.deepEqual(transcriptMcp(agents.get(w.id)!.transcript.map((e) => e.text).join("\n")), []);
    await agents.shutdown();
  } finally {
    await close();
  }
});

test("子エージェントの起動は、プロジェクト外の親を許さない（親は chief のみ）", async () => {
  const { base, project, close, agents } = await setup();
  try {
    await fetch(`${base}/api/projects`, { method: "POST", headers: auth, body: JSON.stringify({ path: project }) });
    const w = (await (await fetch(`${base}/api/agents`, { method: "POST", headers: auth, body: JSON.stringify({ projectPath: project, source: "claude", role: "worker", name: "w" }) })).json()) as { id: string };
    await agents.ready(w.id);
    assert.equal((await mcpCall(base, "anything", { jsonrpc: "2.0", id: 1, method: "tools/list" })).status, 401);
    await agents.shutdown();
  } finally {
    await close();
  }
});

test("ボード自身のツールの承認では、永続許可（今後は確認しない）を出さず、選んでも拒否する", async () => {
  const { base, project, close, agents } = await setup();
  try {
    await fetch(`${base}/api/projects`, { method: "POST", headers: auth, body: JSON.stringify({ path: project }) });
    const a = (await (await fetch(`${base}/api/agents`, { method: "POST", headers: auth, body: JSON.stringify({ projectPath: project, source: "claude", role: "chief", name: "guard" }) })).json()) as { id: string };
    await agents.ready(a.id);
    const turn = agents.prompt(a.id, "MCP_APPROVAL");
    const view = async () => (await (await fetch(`${base}/api/agents/${a.id}`, { headers: auth })).json()) as { approvals: { requestId: number; options: { optionId: string; kind: string }[] }[] };
    for (let i = 0; i < 50 && (await view()).approvals.length === 0; i++) await new Promise((r) => setTimeout(r, 40));
    const approval = (await view()).approvals[0]!;
    assert.deepEqual(approval.options.map((o) => o.optionId), ["allow-once", "reject"], "永続許可の選択肢は画面に出さない");

    const forced = await fetch(`${base}/api/agents/${a.id}/approve`, { method: "POST", headers: auth, body: JSON.stringify({ requestId: approval.requestId, optionId: "allow-with-updates" }) });
    assert.equal(forced.status, 400);
    assert.match(((await forced.json()) as { error: string }).error, /永続/);
    assert.equal((await view()).approvals.length, 1, "拒否した後も承認要求は残る");

    const ok = await fetch(`${base}/api/agents/${a.id}/approve`, { method: "POST", headers: auth, body: JSON.stringify({ requestId: approval.requestId, optionId: "allow-once" }) });
    assert.equal(ok.status, 204);
    await turn;
    assert.ok(agents.get(a.id)!.transcript.some((e) => e.kind === "agent" && e.text === "decision:selected:allow-once"));
    await agents.shutdown();
  } finally {
    await close();
  }
});

test("ボード以外のツールの永続許可は、これまでどおり選べる", async () => {
  const { base, project, close, agents } = await setup();
  try {
    await fetch(`${base}/api/projects`, { method: "POST", headers: auth, body: JSON.stringify({ path: project }) });
    const a = (await (await fetch(`${base}/api/agents`, { method: "POST", headers: auth, body: JSON.stringify({ projectPath: project, source: "claude", role: "worker", name: "plain" }) })).json()) as { id: string };
    await agents.ready(a.id);
    const turn = agents.prompt(a.id, "NEEDS_APPROVAL");
    for (let i = 0; i < 50 && agents.get(a.id)!.approvals.length === 0; i++) await new Promise((r) => setTimeout(r, 40));
    const view = (await (await fetch(`${base}/api/agents/${a.id}`, { headers: auth })).json()) as { approvals: { options: { optionId: string }[] }[] };
    assert.ok(view.approvals[0]!.options.some((o) => o.optionId === "allow"));
    agents.approve(a.id, agents.get(a.id)!.approvals[0]!.requestId, null);
    await turn;
    await agents.shutdown();
  } finally {
    await close();
  }
});

test("CoCo を chief として起動する要求は 400 で拒否し、プロセスは起動しない", async () => {
  const { base, project, close, agents } = await setup();
  try {
    await fetch(`${base}/api/projects`, { method: "POST", headers: auth, body: JSON.stringify({ path: project }) });
    const res = await fetch(`${base}/api/agents`, { method: "POST", headers: auth, body: JSON.stringify({ projectPath: project, source: "coco", role: "chief", name: "nope" }) });
    assert.equal(res.status, 400);
    assert.match(((await res.json()) as { error: string }).error, /chief は Claude Code/);
    assert.equal(agents.list().length, 0);
  } finally {
    await close();
  }
});

test("chief の指示は Herdr ではなくボードの MCP を使うよう明示する", async () => {
  const { base, project, close, agents } = await setup();
  try {
    await fetch(`${base}/api/projects`, { method: "POST", headers: auth, body: JSON.stringify({ path: project }) });
    const a = (await (await fetch(`${base}/api/agents`, { method: "POST", headers: auth, body: JSON.stringify({ projectPath: project, source: "claude", role: "chief", name: "prompt-check", prompt: "確認だけしてください" }) })).json()) as { id: string };
    await agents.ready(a.id);
    const user = agents.get(a.id)!.transcript.find((e) => e.kind === "user");
    assert.ok(user && user.text.includes("spawn_agent"));
    assert.match(user.text, /hc|herdr/i);
    assert.match(user.text, /使わない|禁止/);
    await agents.shutdown();
  } finally {
    await close();
  }
});
