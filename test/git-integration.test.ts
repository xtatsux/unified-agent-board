import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readRepo } from "../src/git.ts";

test("実リポジトリの未コミット変更と worktree を読む", async () => {
  const dir = mkdtempSync(join(tmpdir(), "uab-git-"));
  const g = (...a: string[]) => execFileSync("git", ["-C", dir, ...a], { stdio: "pipe" });
  g("init", "-q", "-b", "main");
  g("config", "user.email", "t@example.com");
  g("config", "user.name", "t");
  writeFileSync(join(dir, "a.txt"), "1");
  g("add", ".");
  g("commit", "-q", "-m", "init");
  writeFileSync(join(dir, "a.txt"), "2");
  writeFileSync(join(dir, "new.txt"), "x");
  g("worktree", "add", "-q", "-b", "feature/y", join(dir, "..", "wt-" + Date.now()));

  const { status, worktrees } = await readRepo(dir);
  assert.equal(status.branch, "main");
  assert.equal(status.modified, 1);
  assert.equal(status.untracked, 1);
  assert.equal(worktrees.length, 2);
  assert.ok(worktrees.some((w) => w.branch === "feature/y"));
});
