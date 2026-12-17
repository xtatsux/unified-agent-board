import { test } from "node:test";
import assert from "node:assert/strict";
import { createTtlCache } from "../src/cache.ts";

test("TTL 内は同じキーの結果を再利用する", async () => {
  let calls = 0;
  const cache = createTtlCache<number>(1000, () => 0);
  const load = async () => ++calls;
  assert.equal(await cache.get("k", load), 1);
  assert.equal(await cache.get("k", load), 1);
  assert.equal(calls, 1);
});

test("TTL を過ぎたら再取得する", async () => {
  let now = 0;
  let calls = 0;
  const cache = createTtlCache<number>(1000, () => now);
  const load = async () => ++calls;
  await cache.get("k", load);
  now = 1001;
  assert.equal(await cache.get("k", load), 2);
});

test("同時に来た同じキーの要求は 1 回の取得にまとめる", async () => {
  let calls = 0;
  const cache = createTtlCache<number>(1000, () => 0);
  const load = () => new Promise<number>((r) => setTimeout(() => r(++calls), 20));
  const [a, b] = await Promise.all([cache.get("k", load), cache.get("k", load)]);
  assert.equal(a, b);
  assert.equal(calls, 1);
});

test("取得に失敗した結果は保持しない", async () => {
  let n = 0;
  const cache = createTtlCache<number>(1000, () => 0);
  await assert.rejects(cache.get("k", async () => { n++; throw new Error("x"); }));
  assert.equal(await cache.get("k", async () => 42), 42);
  assert.equal(n, 1);
});
