import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRegistry } from "../src/registry.ts";

function setup() {
  const dir = mkdtempSync(join(tmpdir(), "uab-reg-"));
  const project = join(dir, "webapp");
  mkdirSync(project);
  const reg = createRegistry(join(dir, "projects.json"));
  return { reg, project, dir };
}

test("プロジェクトを追加して一覧できる", () => {
  const { reg, project } = setup();
  const p = reg.add(project);
  assert.equal(p.path, project);
  assert.equal(p.name, "webapp");
  assert.deepEqual(reg.list().map((x) => x.path), [project]);
});

test("同じパスは重複登録しない", () => {
  const { reg, project } = setup();
  reg.add(project);
  reg.add(project + "/");
  assert.equal(reg.list().length, 1);
});

test("存在しないディレクトリは登録できない", () => {
  const { reg, dir } = setup();
  assert.throws(() => reg.add(join(dir, "missing")), /ディレクトリがありません/);
});

test("削除すると一覧から消え、永続化される", () => {
  const { reg, project, dir } = setup();
  reg.add(project);
  reg.remove(project);
  const again = createRegistry(join(dir, "projects.json"));
  assert.equal(again.list().length, 0);
});
