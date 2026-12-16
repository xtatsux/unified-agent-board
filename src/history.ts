import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

export type SessionSummary = {
  id: string;
  source: "claude";
  updatedAt: string;
  firstPrompt: string | null;
  turns: number;
};

export function encodeClaudeProjectDir(cwd: string): string {
  return cwd.replace(/[/.]/g, "-");
}

export function listClaudeSessions(claudeProjectsRoot: string, cwd: string): SessionSummary[] {
  const dir = join(claudeProjectsRoot, encodeClaudeProjectDir(cwd));
  let files: string[];
  try {
    files = readdirSync(dir).filter((f) => f.endsWith(".jsonl"));
  } catch {
    return [];
  }
  return files
    .map((f) => summarize(join(dir, f), f.replace(/\.jsonl$/, "")))
    .sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1));
}

function summarize(file: string, id: string): SessionSummary {
  const lines = readFileSync(file, "utf8").split("\n").filter(Boolean);
  let firstPrompt: string | null = null;
  let turns = 0;
  for (const line of lines) {
    let rec: { type?: string; message?: { role?: string; content?: unknown } };
    try {
      rec = JSON.parse(line);
    } catch {
      continue;
    }
    if (rec.type !== "user" && rec.type !== "assistant") continue;
    turns += 1;
    if (rec.type === "user" && firstPrompt === null) {
      const c = rec.message?.content;
      const text = typeof c === "string" ? c : Array.isArray(c) ? textOf(c) : "";
      if (text) firstPrompt = text.slice(0, 120);
    }
  }
  return { id, source: "claude", updatedAt: statSync(file).mtime.toISOString(), firstPrompt, turns };
}

function textOf(parts: unknown[]): string {
  for (const p of parts) {
    if (p && typeof p === "object" && (p as { type?: string }).type === "text") {
      return String((p as { text?: unknown }).text ?? "");
    }
  }
  return "";
}
