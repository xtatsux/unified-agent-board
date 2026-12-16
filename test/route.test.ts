import { test } from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error 型定義のないブラウザ用 ES モジュール
import { parseHash, hashFor } from "../public/route.js";

test("#token= から token を取り出し、一覧に遷移する", () => {
  assert.deepEqual(parseHash("#token=abc_DEF-123"), { token: "abc_DEF-123", route: { view: "board" } });
});

test("エージェントの会話と差分のルートを解釈する", () => {
  assert.deepEqual(parseHash("#/agents/a1b2").route, { view: "agent", id: "a1b2", tab: "conversation" });
  assert.deepEqual(parseHash("#/agents/a1b2/diff").route, { view: "agent", id: "a1b2", tab: "diff" });
});

test("解釈できないハッシュは一覧に戻す（パス区切りを含む ID は拒否）", () => {
  assert.deepEqual(parseHash("").route, { view: "board" });
  assert.deepEqual(parseHash("#/agents/../etc").route, { view: "board" });
  assert.deepEqual(parseHash("#/unknown").route, { view: "board" });
});

test("ルートからハッシュを組み立てられ、往復できる", () => {
  for (const route of [{ view: "board" }, { view: "agent", id: "x1", tab: "conversation" }, { view: "agent", id: "x1", tab: "diff" }]) {
    assert.deepEqual(parseHash(hashFor(route)).route, route);
  }
});
