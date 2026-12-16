import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";

export type Project = { path: string; name: string; addedAt: string };

export type Registry = {
  list(): Project[];
  add(path: string): Project;
  remove(path: string): void;
};

export function createRegistry(file: string): Registry {
  const load = (): Project[] => (existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : []);
  const save = (projects: Project[]) => {
    mkdirSync(dirname(file), { recursive: true });
    const tmp = `${file}.tmp`;
    writeFileSync(tmp, JSON.stringify(projects, null, 2));
    renameSync(tmp, file);
  };

  return {
    list: load,
    add(path) {
      const normalized = resolve(path);
      if (!existsSync(normalized) || !statSync(normalized).isDirectory()) {
        throw new Error(`ディレクトリがありません: ${normalized}`);
      }
      const projects = load();
      const existing = projects.find((p) => p.path === normalized);
      if (existing) return existing;
      const project = { path: normalized, name: basename(normalized), addedAt: new Date().toISOString() };
      save([...projects, project]);
      return project;
    },
    remove(path) {
      const normalized = resolve(path);
      save(load().filter((p) => p.path !== normalized));
    },
  };
}
