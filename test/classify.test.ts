import { test } from "node:test";
import assert from "node:assert/strict";
import { classify } from "../src/classify.ts";

const base = { id: "a", name: "a", state: "idle" as const, waiting: null, reviewDecision: null };

test("blocked と error は NEEDS YOU、done は完了", () => {
  assert.equal(classify({ ...base, state: "blocked" }).section, "needs_you");
  assert.equal(classify({ ...base, state: "error" }).section, "needs_you");
  assert.equal(classify({ ...base, state: "done" }).section, "done");
});

test("1 ターン以上終えた待機中は「指示待ち」、未着手の待機は IDLE", () => {
  assert.equal(classify({ ...base, state: "idle", turns: 1 }).reason, "you: 指示待ち");
  assert.equal(classify({ ...base, state: "idle", turns: 0 }).section, "idle");
});

test("waiting ラベルがあれば WAITING ON OTHERS", () => {
  const r = classify({ ...base, state: "idle", waiting: "sam: review" });
  assert.equal(r.section, "waiting");
  assert.equal(r.reason, "sam: review");
});

test("working は WORKING、それ以外は IDLE", () => {
  assert.equal(classify({ ...base, state: "working" }).section, "working");
  assert.equal(classify(base).section, "idle");
});

test("idle でレビュー変更依頼があれば NEEDS YOU", () => {
  const r = classify({ ...base, state: "idle", reviewDecision: "CHANGES_REQUESTED" });
  assert.equal(r.section, "needs_you");
  assert.equal(r.reason, "you: 指示");
});

test("waiting ラベルは PR 由来の判定より優先", () => {
  const r = classify({ ...base, state: "idle", waiting: "chief: 方針", reviewDecision: "CHANGES_REQUESTED" });
  assert.equal(r.section, "waiting");
});
