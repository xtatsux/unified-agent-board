import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { listDirs } from "../src/fs-browse.ts";

const tree = () => {
  const root = mkdtempSync(join(tmpdir(), "uab-fs-"));
  mkdirSync(join(root, "beta"));
  mkdirSync(join(root, "alpha", ".git"), { recursive: true });
  mkdirSync(join(root, ".hidden"));
  writeFileSync(join(root, "file.txt"), "x");
  return root;
};

test("サブディレクトリだけを名前順で返し、ファイルと隠しディレクトリは除く", async () => {
  const root = tree();
  const r = await listDirs(root, { registered: [] });
  assert.deepEqual(r.dirs.map((d) => d.name), ["alpha", "beta"]);
  assert.equal(r.path, root);
});

test("git リポジトリには印が付き、登録済みのものも分かる", async () => {
  const root = tree();
  const r = await listDirs(root, { registered: [join(root, "beta")] });
  const byName = Object.fromEntries(r.dirs.map((d) => [d.name, d]));
  assert.equal(byName.alpha?.isGit, true);
  assert.equal(byName.beta?.isGit, false);
  assert.equal(byName.beta?.registered, true);
  assert.equal(byName.alpha?.registered, false);
});

test("親ディレクトリを返し、ルートでは親が null", async () => {
  const root = tree();
  assert.equal((await listDirs(join(root, "alpha"), { registered: [] })).parent, root);
  assert.equal((await listDirs("/", { registered: [] })).parent, null);
});

test("隠しディレクトリの表示を切り替えられる", async () => {
  const root = tree();
  const r = await listDirs(root, { registered: [], showHidden: true });
  assert.ok(r.dirs.some((d) => d.name === ".hidden"));
});

test("シンボリックリンクのディレクトリも辿れるが、壊れたリンクは無視する", async () => {
  const root = tree();
  symlinkSync(join(root, "beta"), join(root, "link-to-beta"));
  symlinkSync(join(root, "nowhere"), join(root, "broken"));
  const names = (await listDirs(root, { registered: [] })).dirs.map((d) => d.name);
  assert.ok(names.includes("link-to-beta"));
  assert.equal(names.includes("broken"), false);
});

test("相対パス・存在しないパス・ファイルは拒否する", async () => {
  const root = tree();
  await assert.rejects(listDirs("relative/path", { registered: [] }), /絶対パス/);
  await assert.rejects(listDirs(join(root, "missing"), { registered: [] }), /ありません/);
  await assert.rejects(listDirs(join(root, "file.txt"), { registered: [] }), /ディレクトリ/);
});

test("エントリが多いときは上限で打ち切り、そのことを知らせる", async () => {
  const root = mkdtempSync(join(tmpdir(), "uab-fs-many-"));
  for (let i = 0; i < 12; i++) mkdirSync(join(root, `d${String(i).padStart(2, "0")}`));
  const r = await listDirs(root, { registered: [], limit: 5 });
  assert.equal(r.dirs.length, 5);
  assert.equal(r.truncated, true);
});
