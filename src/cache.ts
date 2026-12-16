export type TtlCache<T> = {
  get(key: string, load: () => Promise<T>): Promise<T>;
  invalidate(key: string): void;
};

export function createTtlCache<T>(ttlMs: number, now: () => number = Date.now): TtlCache<T> {
  const done = new Map<string, { at: number; value: T }>();
  const inflight = new Map<string, Promise<T>>();

  return {
    async get(key, load) {
      const hit = done.get(key);
      if (hit && now() - hit.at <= ttlMs) return hit.value;
      const running = inflight.get(key);
      if (running) return running;
      const p = load()
        .then((value) => {
          done.set(key, { at: now(), value });
          return value;
        })
        .finally(() => inflight.delete(key));
      inflight.set(key, p);
      return p;
    },
    invalidate(key) {
      done.delete(key);
    },
  };
}
