import { readdir, stat } from "node:fs/promises";
import { dirname, isAbsolute, join, resolve } from "node:path";

export type DirEntry = { name: string; path: string; isGit: boolean; registered: boolean };
export type DirListing = { path: string; parent: string | null; dirs: DirEntry[]; truncated: boolean };
export type ListOptions = { registered: string[]; showHidden?: boolean; limit?: number };

const DEFAULT_LIMIT = 500;

const isDirectory = async (path: string) => {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
};

export async function listDirs(input: string, opts: ListOptions): Promise<DirListing> {
  if (!isAbsolute(input)) throw new Error("絶対パスを指定してください");
  const path = resolve(input);
  let info;
  try {
    info = await stat(path);
  } catch {
    throw new Error(`ディレクトリがありません: ${path}`);
  }
  if (!info.isDirectory()) throw new Error(`ディレクトリではありません: ${path}`);

  let names: string[];
  try {
    names = await readdir(path);
  } catch {
    throw new Error(`読み取れません: ${path}`);
  }

  const registered = new Set(opts.registered);
  const limit = opts.limit ?? DEFAULT_LIMIT;
  const candidates = names.filter((n) => opts.showHidden || !n.startsWith(".")).sort((a, b) => a.localeCompare(b));

  const dirs: DirEntry[] = [];
  let truncated = false;
  for (const name of candidates) {
    const full = join(path, name);
    if (!(await isDirectory(full))) continue;
    if (dirs.length >= limit) {
      truncated = true;
      break;
    }
    dirs.push({ name, path: full, isGit: await isDirectory(join(full, ".git")), registered: registered.has(full) });
  }

  const parent = dirname(path);
  return { path, parent: parent === path ? null : parent, dirs, truncated };
}
