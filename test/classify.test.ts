import { test } from "node:test";
import assert from "node:assert/strict";
import { classify } from "../src/classify.ts";

const base = { id: "a", name: "a", state: "idle" as const, waiting: null, reviewDecision: null };

test("blocked と error と done は NEEDS YOU", () => {
  assert.equal(classify({ ...base, state: "blocked" }).section, "needs_you");
  assert.equal(classify({ ...base, state: "error" }).section, "needs_you");
  assert.equal(classify({ ...base, state: "done" }).section, "needs_you");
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
