import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { encodeClaudeProjectDir, listClaudeSessions } from "../src/history.ts";

test("cwd を Claude Code のプロジェクトディレクトリ名に変換する", () => {
  assert.equal(encodeClaudeProjectDir("/Users/a/work/my.app"), "-Users-a-work-my-app");
});

test("セッションの最初の依頼と往復数を読む。壊れた行は無視する", () => {
  const root = mkdtempSync(join(tmpdir(), "uab-hist-"));
  const cwd = "/Users/a/work/webapp";
  const dir = join(root, encodeClaudeProjectDir(cwd));
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "s1.jsonl"),
    [
      JSON.stringify({ type: "summary", summary: "x" }),
      JSON.stringify({ type: "user", message: { role: "user", content: "ログインを直して" } }),
      "{broken",
      JSON.stringify({ type: "assistant", message: { role: "assistant", content: [{ type: "text", text: "はい" }] } }),
    ].join("\n"),
  );
  const [s] = listClaudeSessions(root, cwd);
  assert.equal(s?.id, "s1");
  assert.equal(s?.firstPrompt, "ログインを直して");
  assert.equal(s?.turns, 2);
});

test("履歴ディレクトリがなければ空配列", () => {
  assert.deepEqual(listClaudeSessions(join(tmpdir(), "uab-none-" + Date.now()), "/x"), []);
});
