import { mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { AgentView } from "./acp-agent.ts";

export type Store = {
  save(view: AgentView): void;
  remove(id: string): void;
  loadAll(): AgentView[];
};

const SAFE_ID = /^[A-Za-z0-9_-]+$/;

const looksLikeAgent = (v: unknown): v is AgentView => {
  const o = v as Partial<AgentView> | null;
  return !!o && typeof o.id === "string" && SAFE_ID.test(o.id) && typeof o.cwd === "string" && Array.isArray(o.transcript) && typeof o.status === "string";
};

export function createStore(dir: string): Store {
  const pathOf = (id: string) => {
    if (!SAFE_ID.test(id)) throw new Error(`不正な ID です: ${id}`);
    return join(dir, `${id}.json`);
  };

  return {
    save(view) {
      const file = pathOf(view.id);
      mkdirSync(dir, { recursive: true });
      const tmp = `${file}.tmp`;
      writeFileSync(tmp, JSON.stringify(view));
      renameSync(tmp, file);
    },
    remove(id) {
      rmSync(pathOf(id), { force: true });
    },
    loadAll() {
      let names: string[];
      try {
        names = readdirSync(dir).filter((n) => n.endsWith(".json"));
      } catch {
        return [];
      }
      const out: AgentView[] = [];
      for (const name of names) {
        try {
          const parsed: unknown = JSON.parse(readFileSync(join(dir, name), "utf8"));
          if (looksLikeAgent(parsed)) out.push(parsed);
        } catch {
          continue;
        }
      }
      return out.sort((a, b) => a.createdAt - b.createdAt);
    },
  };
}
