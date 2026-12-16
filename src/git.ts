import { execFile } from "node:child_process";
import { promisify } from "node:util";

export type Worktree = {
  path: string;
  branch: string | null;
  head: string;
  bare: boolean;
  locked: boolean;
  detached: boolean;
};

export type RepoStatus = {
  branch: string | null;
  upstream: string | null;
  ahead: number;
  behind: number;
  modified: number;
  untracked: number;
  conflicted: number;
};

export function parseWorktreeList(out: string): Worktree[] {
  const blocks = out.split(/\n\n+/).map((b) => b.trim()).filter(Boolean);
  return blocks.map((block) => {
    const wt: Worktree = { path: "", branch: null, head: "", bare: false, locked: false, detached: false };
    for (const line of block.split("\n")) {
      if (line.startsWith("worktree ")) wt.path = line.slice("worktree ".length);
      else if (line.startsWith("HEAD ")) wt.head = line.slice("HEAD ".length, "HEAD ".length + 7);
      else if (line.startsWith("branch refs/heads/")) wt.branch = line.slice("branch refs/heads/".length);
      else if (line === "bare") wt.bare = true;
      else if (line === "detached") wt.detached = true;
      else if (line === "locked" || line.startsWith("locked ")) wt.locked = true;
    }
    return wt;
  });
}

export function parseStatusV2(out: string): RepoStatus {
  const s: RepoStatus = { branch: null, upstream: null, ahead: 0, behind: 0, modified: 0, untracked: 0, conflicted: 0 };
  for (const line of out.split("\n")) {
    if (line.startsWith("# branch.head ")) {
      const head = line.slice("# branch.head ".length);
      s.branch = head === "(detached)" ? null : head;
    } else if (line.startsWith("# branch.upstream ")) {
      s.upstream = line.slice("# branch.upstream ".length);
    } else if (line.startsWith("# branch.ab ")) {
      const [a, b] = line.slice("# branch.ab ".length).split(" ");
      s.ahead = Math.abs(Number(a)) || 0;
      s.behind = Math.abs(Number(b)) || 0;
    } else if (line.startsWith("u ")) {
      s.conflicted += 1;
    } else if (line.startsWith("1 ") || line.startsWith("2 ")) {
      s.modified += 1;
    } else if (line.startsWith("? ")) {
      s.untracked += 1;
    }
  }
  return s;
}

const run = promisify(execFile);

async function git(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await run("git", ["-C", cwd, ...args], { maxBuffer: 16 * 1024 * 1024 });
  return stdout;
}

export async function readRepo(path: string): Promise<{ status: RepoStatus; worktrees: Worktree[] }> {
  const [statusOut, wtOut] = await Promise.all([
    git(path, ["status", "--porcelain=v2", "--branch"]),
    git(path, ["worktree", "list", "--porcelain"]),
  ]);
  return { status: parseStatusV2(statusOut), worktrees: parseWorktreeList(wtOut) };
}

const MAX_DIFF_BYTES = 512 * 1024;

export async function readDiff(path: string): Promise<{ diff: string; untracked: string[]; truncated: boolean }> {
  const [diffOut, untrackedOut] = await Promise.all([
    git(path, ["diff", "HEAD", "--no-color", "--no-ext-diff"]).catch(() => git(path, ["diff", "--no-color", "--no-ext-diff"]).catch(() => "")),
    git(path, ["ls-files", "--others", "--exclude-standard"]).catch(() => ""),
  ]);
  const truncated = Buffer.byteLength(diffOut) > MAX_DIFF_BYTES;
  return {
    diff: truncated ? diffOut.slice(0, MAX_DIFF_BYTES) : diffOut,
    untracked: untrackedOut.split("\n").filter(Boolean),
    truncated,
  };
}
