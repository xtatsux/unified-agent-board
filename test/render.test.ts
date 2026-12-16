import { test } from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error 型定義のないブラウザ用 ES モジュール
import { renderAgents, renderAgentBody, renderProjects, setIfChanged, esc } from "../public/render.js";

const agent = (over: object) => ({ id: "a1", name: "c1", role: "chief", status: "idle", section: "idle", reason: "", approvals: [], transcript: [], ...over });

test("起動中のエージェントも一覧に出て、状態を日本語で表示する", () => {
  const html = renderAgents({ agents: [agent({ status: "starting" })] });
  assert.match(html, /c1/);
  assert.match(html, /起動中/);
});

test("承認待ちの件数がプロジェクト名の横に出る", () => {
  const html = renderProjects([{ path: "/p", name: "p", agents: [agent({ section: "needs_you" }), agent({ id: "a2" })] }], "/p");
  assert.match(html, /● 1/);
});

test("承認要求は選択肢ごとのボタンと拒否ボタンになる", () => {
  const html = renderAgentBody(agent({ approvals: [{ requestId: 7, title: "Write x", options: [{ optionId: "allow-once", name: "Allow" }] }] }));
  assert.match(html, /data-req="7" data-opt="allow-once"/);
  assert.match(html, /data-opt="">拒否/);
});

test("HTML は特殊文字をエスケープする", () => {
  assert.equal(esc(`<b>"x"</b>`), "&lt;b&gt;&quot;x&quot;&lt;/b&gt;");
});

test("同じ内容なら DOM を書き換えない（入力欄のフォーカスを守る）", () => {
  const el = { innerHTML: "", dataset: {} as Record<string, string> };
  assert.equal(setIfChanged(el, "<p>a</p>"), true);
  assert.equal(setIfChanged(el, "<p>a</p>"), false);
  assert.equal(setIfChanged(el, "<p>b</p>"), true);
  assert.equal(el.innerHTML, "<p>b</p>");
});
