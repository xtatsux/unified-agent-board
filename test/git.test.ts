import { test } from "node:test";
import assert from "node:assert/strict";
import { parseWorktreeList, parseStatusV2 } from "../src/git.ts";

test("worktree list を worktree 単位に分ける", () => {
  const out = [
    "worktree /repo",
    "HEAD 1111111111111111111111111111111111111111",
    "branch refs/heads/main",
    "",
    "worktree /repo-wt/feature",
    "HEAD 2222222222222222222222222222222222222222",
    "branch refs/heads/feature/x",
    "locked",
    "",
  ].join("\n");
  assert.deepEqual(parseWorktreeList(out), [
    { path: "/repo", branch: "main", head: "1111111", bare: false, locked: false, detached: false },
    { path: "/repo-wt/feature", branch: "feature/x", head: "2222222", bare: false, locked: true, detached: false },
  ]);
});

test("detached HEAD と bare を判定する", () => {
  const out = ["worktree /a", "HEAD 3333333333333333333333333333333333333333", "detached", "", "worktree /b.git", "bare", ""].join("\n");
  const [a, b] = parseWorktreeList(out);
  assert.equal(a?.detached, true);
  assert.equal(a?.branch, null);
  assert.equal(b?.bare, true);
});

test("status v2 から変更数・ahead/behind を読む", () => {
  const out = [
    "# branch.oid abc",
    "# branch.head main",
    "# branch.upstream origin/main",
    "# branch.ab +2 -1",
    "1 .M N... 100644 100644 100644 a b src/a.ts",
    "? new.txt",
    "u UU N... 100644 100644 100644 100644 a b c conflict.ts",
  ].join("\n");
  assert.deepEqual(parseStatusV2(out), {
    branch: "main",
    upstream: "origin/main",
    ahead: 2,
    behind: 1,
    modified: 1,
    untracked: 1,
    conflicted: 1,
  });
});

test("upstream がなければ ahead/behind は 0", () => {
  const s = parseStatusV2(["# branch.oid (initial)", "# branch.head main"].join("\n"));
  assert.equal(s.upstream, null);
  assert.equal(s.ahead, 0);
  assert.equal(s.behind, 0);
});
