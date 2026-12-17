import { test } from "node:test";
import assert from "node:assert/strict";
import { createMcpHandler } from "../src/mcp.ts";

const handler = () => {
  const calls: unknown[] = [];
  const h = createMcpHandler({
    spawnChild: async (args) => {
      calls.push(args);
      return { id: "c1", name: String((args as { name?: string }).name ?? "") };
    },
    listChildren: () => [{ id: "c1", name: "kid", status: "idle", section: "needs_you" }],
  });
  return { h, calls };
};

test("initialize はツール機能を宣言する", async () => {
  const { h } = handler();
  const res = (await h.handle({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26" } })) as { result: { capabilities: object; serverInfo: { name: string } } };
  assert.ok(res.result.capabilities && "tools" in res.result.capabilities);
  assert.equal(res.result.serverInfo.name, "unified-agent-board");
});

test("通知（id なし）には応答しない", async () => {
  const { h } = handler();
  assert.equal(await h.handle({ jsonrpc: "2.0", method: "notifications/initialized" }), null);
});

test("tools/list は spawn_agent と list_children を返す", async () => {
  const { h } = handler();
  const res = (await h.handle({ jsonrpc: "2.0", id: 2, method: "tools/list" })) as { result: { tools: { name: string }[] } };
  assert.deepEqual(res.result.tools.map((t) => t.name).sort(), ["list_children", "spawn_agent"]);
});

test("spawn_agent は子の起動を呼び、結果を返す", async () => {
  const { h, calls } = handler();
  const res = (await h.handle({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "spawn_agent", arguments: { source: "claude", name: "kid", prompt: "調べて" } } })) as { result: { content: { text: string }[]; isError?: boolean } };
  assert.equal(res.result.isError, undefined);
  assert.deepEqual(calls, [{ source: "claude", name: "kid", prompt: "調べて" }]);
  assert.match(res.result.content[0]!.text, /c1/);
});

test("spawn_agent の引数が不正なら isError で返す（例外にしない）", async () => {
  const { h } = handler();
  const res = (await h.handle({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "spawn_agent", arguments: { source: "unknown" } } })) as { result: { isError: boolean } };
  assert.equal(res.result.isError, true);
});

test("list_children は子の一覧を返す", async () => {
  const { h } = handler();
  const res = (await h.handle({ jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "list_children", arguments: {} } })) as { result: { content: { text: string }[] } };
  assert.match(res.result.content[0]!.text, /kid/);
});

test("未知のメソッドと未知のツールは JSON-RPC エラー／isError で返す", async () => {
  const { h } = handler();
  const unknown = (await h.handle({ jsonrpc: "2.0", id: 6, method: "nope" })) as { error: { code: number } };
  assert.equal(unknown.error.code, -32601);
  const tool = (await h.handle({ jsonrpc: "2.0", id: 7, method: "tools/call", params: { name: "rm_rf", arguments: {} } })) as { result: { isError: boolean } };
  assert.equal(tool.result.isError, true);
});

test("不正な JSON-RPC（jsonrpc なし）は Invalid Request", async () => {
  const { h } = handler();
  const res = (await h.handle({ id: 8, method: "tools/list" })) as { error: { code: number } };
  assert.equal(res.error.code, -32600);
});
