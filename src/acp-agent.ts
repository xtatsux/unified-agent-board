import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createRpc, type Rpc, type RpcMessage } from "./acp-rpc.ts";
import type { Store } from "./store.ts";

export type Role = "chief" | "worker";
export type AgentStatus = "starting" | "working" | "blocked" | "idle" | "error" | "done";

export type Approval = { requestId: number; title: string; options: { optionId: string; name: string; kind: string }[] };
export type Diff = { path: string; oldText: string | null; newText: string };
export type ToolEntry = {
  kind: "tool";
  toolCallId: string;
  title: string;
  toolKind: string;
  status: string;
  rawInput: unknown;
  text: string;
  diffs: Diff[];
  parentToolUseId: string | null;
  startedAt: number;
  updatedAt: number;
};
export type TextEntry = { kind: "user" | "agent" | "system"; text: string };
export type Entry = TextEntry | ToolEntry;
export type PlanItem = { content: string; status: string; priority: string };

export const MAX_TRANSCRIPT = 500;
export const NOT_LIVE = "このエージェントは停止しています。「再開」してから指示を送ってください";

const BOARD_ENV_EXCLUDE = /^(HC_TERMINAL_ID|HC_|HERDR_)/;
export function boardProcessEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(env).filter(([key]) => !BOARD_ENV_EXCLUDE.test(key)));
}
const MAX_TOOL_TEXT = 4000;
const MAX_DIFF_TEXT = 100_000;
const TITLE_LENGTH = 80;

export type AgentView = {
  id: string;
  name: string;
  cwd: string;
  role: Role;
  source: string;
  status: AgentStatus;
  sessionId: string | null;
  approvals: Approval[];
  transcript: Entry[];
  title: string | null;
  plan: PlanItem[];
  usage: { used: number; size: number } | null;
  model: string | null;
  mode: string | null;
  turns: number;
  turnStartedAt: number | null;
  lastTurnEndedAt: number | null;
  completedAt: number | null;
  parentId: string | null;
  createdAt: number;
  exitCode: number | null | undefined;
  lastActivityAt: number;
};

export type StartOptions = {
  id?: string;
  parentId?: string | null;
  mcpServers?: unknown[];
  name: string;
  source: string;
  cwd: string;
  command: string;
  args: string[];
  role: Role;
  mode: string;
};

export type LaunchOptions = { command: string; args: string[]; mode: string; mcpServers?: unknown[] };

export type AgentManager = {
  start(opts: StartOptions): AgentView;
  complete(id: string): void;
  reopen(id: string, launch: LaunchOptions): AgentView;
  pid(id: string): number | undefined;
  isLive(id: string): boolean;
  shutdown(): Promise<void>;
  ready(id: string): Promise<void>;
  prompt(id: string, text: string): Promise<void>;
  approve(id: string, requestId: number, optionId: string | null): void;
  cancel(id: string): void;
  stop(id: string): void;
  get(id: string): AgentView | undefined;
  list(): AgentView[];
};

type Internal = { view: AgentView; rpc: Rpc; child: ReturnType<typeof spawn>; init: Promise<void> };

export type ManagerOptions = { store?: Store; saveDelayMs?: number; killGraceMs?: number };

export function createAgentManager(options: ManagerOptions = {}): AgentManager {
  const agents = new Map<string, Internal>();
  const { store } = options;
  const saveDelay = options.saveDelayMs ?? 500;
  const killGrace = options.killGraceMs ?? 2000;
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  const pendingNotes = new Map<string, string[]>();

  const lastAgentText = (v: AgentView) => {
    for (let i = v.transcript.length - 1; i >= 0; i--) {
      const e = v.transcript[i]!;
      if (e.kind === "agent") return e.text;
    }
    return "";
  };

  const noticeFor = (child: AgentView) =>
    `子エージェント「${child.name}」が応答を終えました。\n${lastAgentText(child).slice(0, 1000)}`;

  const deliverNote = (parentId: string, text: string) => {
    const parent = agents.get(parentId);
    if (!parent) return;
    if (parent.view.status === "idle" && parent.child && !exited(parent.child)) {
      void runPrompt(parentId, text).catch(() => {});
      return;
    }
    const queue = pendingNotes.get(parentId) ?? [];
    queue.push(text);
    pendingNotes.set(parentId, queue);
  };

  const scheduleSave = (view: AgentView) => {
    if (!store || timers.has(view.id)) return;
    const timer = setTimeout(() => {
      timers.delete(view.id);
      try {
        store.save(view);
      } catch {
        return;
      }
    }, saveDelay);
    timer.unref();
    timers.set(view.id, timer);
  };

  const touch = (a: AgentView) => {
    a.lastActivityAt = Date.now();
    scheduleSave(a);
  };

  for (const saved of store?.loadAll() ?? []) {
    const wasLive = saved.status !== "done" && saved.status !== "error";
    const restored: AgentView = { ...saved, approvals: [], turnStartedAt: null, completedAt: saved.completedAt ?? null, parentId: saved.parentId ?? null, exitCode: saved.exitCode ?? null };
    if (wasLive) {
      restored.status = "done";
      restored.transcript = [...restored.transcript, { kind: "system", text: "サーバの再起動により、このエージェントは中断されました" }];
    }
    agents.set(saved.id, { view: restored, rpc: undefined as unknown as Rpc, child: undefined as unknown as ReturnType<typeof spawn>, init: Promise.resolve() });
  }

  const pushEntry = (a: AgentView, entry: Entry) => {
    a.transcript.push(entry);
    if (a.transcript.length > MAX_TRANSCRIPT) a.transcript.splice(0, a.transcript.length - MAX_TRANSCRIPT);
  };

  const appendAgentText = (a: AgentView, text: string) => {
    const last = a.transcript[a.transcript.length - 1];
    if (last && last.kind === "agent") last.text += text;
    else pushEntry(a, { kind: "agent", text });
  };

  type Raw = Record<string, unknown>;

  const readContent = (content: unknown): { text: string; diffs: Diff[] } => {
    const diffs: Diff[] = [];
    let text = "";
    for (const c of Array.isArray(content) ? (content as Raw[]) : []) {
      if (c.type === "diff") {
        diffs.push({
          path: String(c.path ?? ""),
          oldText: typeof c.oldText === "string" ? c.oldText.slice(0, MAX_DIFF_TEXT) : null,
          newText: String(c.newText ?? "").slice(0, MAX_DIFF_TEXT),
        });
      } else if (c.type === "content") {
        const inner = c.content as Raw | undefined;
        if (inner?.type === "text") text += String(inner.text ?? "");
      }
    }
    return { text: text.slice(0, MAX_TOOL_TEXT), diffs };
  };

  const applyToolCall = (a: AgentView, u: Raw) => {
    const id = String(u.toolCallId ?? "");
    if (!id) return;
    const meta = (u._meta as { claudeCode?: { parentToolUseId?: string } } | undefined)?.claudeCode;
    const now = Date.now();
    const { text, diffs } = readContent(u.content);
    const existing = a.transcript.find((e): e is ToolEntry => e.kind === "tool" && e.toolCallId === id);
    if (!existing) {
      pushEntry(a, {
        kind: "tool",
        toolCallId: id,
        title: String(u.title ?? "tool"),
        toolKind: String(u.kind ?? "other"),
        status: String(u.status ?? "pending"),
        rawInput: u.rawInput ?? null,
        text,
        diffs,
        parentToolUseId: meta?.parentToolUseId ?? null,
        startedAt: now,
        updatedAt: now,
      });
      return;
    }
    if (typeof u.title === "string") existing.title = u.title;
    if (typeof u.kind === "string") existing.toolKind = u.kind;
    if (typeof u.status === "string") existing.status = u.status;
    if (u.rawInput !== undefined) existing.rawInput = u.rawInput;
    if (u.content !== undefined) {
      if (text) existing.text = text;
      if (diffs.length > 0) existing.diffs = diffs;
    }
    if (meta?.parentToolUseId) existing.parentToolUseId = meta.parentToolUseId;
    existing.updatedAt = now;
  };

  const onNotification = (a: Internal, msg: RpcMessage) => {
    if (msg.method !== "session/update") return;
    const update = (msg.params as { update?: Record<string, unknown> })?.update ?? {};
    const kind = update.sessionUpdate;
    if (kind === "agent_message_chunk") {
      const content = update.content as { type?: string; text?: string } | undefined;
      if (content?.type === "text") appendAgentText(a.view, content.text ?? "");
    } else if (kind === "tool_call" || kind === "tool_call_update") {
      applyToolCall(a.view, update);
    } else if (kind === "plan") {
      a.view.plan = ((update.entries as Raw[] | undefined) ?? []).map((e) => ({
        content: String(e.content ?? ""),
        status: String(e.status ?? "pending"),
        priority: String(e.priority ?? "medium"),
      }));
    } else if (kind === "usage_update") {
      if (typeof update.used === "number" && typeof update.size === "number") a.view.usage = { used: update.used, size: update.size };
    } else if (kind === "config_option_update") {
      const options = (update.configOptions as { id: string; currentValue?: string }[] | undefined) ?? [];
      const model = options.find((o) => o.id === "model")?.currentValue;
      if (model) a.view.model = model;
      const mode = options.find((o) => o.id === "mode")?.currentValue;
      if (mode) a.view.mode = mode;
    }
    touch(a.view);
  };

  const onRequest = (a: Internal, msg: RpcMessage) => {
    if (msg.method !== "session/request_permission") return;
    const params = msg.params as {
      toolCall?: { title?: string };
      options?: { optionId: string; name: string; kind: string }[];
    };
    a.view.approvals.push({
      requestId: msg.id as number,
      title: params.toolCall?.title ?? "tool",
      options: params.options ?? [],
    });
    a.view.status = "blocked";
    touch(a.view);
  };

  const get = (id: string) => agents.get(id)?.view;

  const runPrompt = async (id: string, text: string): Promise<void> => {
    const a = agents.get(id);
    if (!a) throw new Error("agent not found");
    if (!a.child) throw new Error(NOT_LIVE);
    await a.init;
    if (!a.view.sessionId) throw new Error("agent not ready");
    if (exited(a.child)) throw new Error(NOT_LIVE);
    pushEntry(a.view, { kind: "user", text });
    if (a.view.title === null) a.view.title = text.replace(/\s+/g, " ").trim().slice(0, TITLE_LENGTH) || null;
    a.view.status = "working";
    a.view.turnStartedAt = Date.now();
    touch(a.view);
    try {
      await a.rpc.request("session/prompt", { sessionId: a.view.sessionId, prompt: [{ type: "text", text }] });
    } catch (e) {
      pushEntry(a.view, { kind: "system", text: (e as Error).message });
      a.view.status = "error";
      a.view.turnStartedAt = null;
      return;
    }
    a.view.turns += 1;
    a.view.turnStartedAt = null;
    a.view.lastTurnEndedAt = Date.now();
    a.view.approvals = [];
    if ((a.view.status as AgentStatus) !== "error" && (a.view.status as AgentStatus) !== "done") a.view.status = "idle";
    touch(a.view);
    const queued = pendingNotes.get(id);
    if (queued?.length && a.view.status === "idle") {
      pendingNotes.delete(id);
      void runPrompt(id, queued.join("\n\n")).catch(() => {});
    }
    if (a.view.parentId) deliverNote(a.view.parentId, noticeFor(a.view));
  };

  const exited = (child: ReturnType<typeof spawn>) => child.exitCode !== null || child.signalCode !== null;

  const terminate = (a: Internal): Promise<void> => {
    const child = a.child;
    if (!child || exited(child)) return Promise.resolve();
    return new Promise((resolve) => {
      child.once("exit", () => resolve());
      a.rpc.close();
      setTimeout(() => {
        if (!exited(child)) child.kill("SIGTERM");
      }, 50).unref();
      setTimeout(() => {
        if (!exited(child)) child.kill("SIGKILL");
      }, killGrace).unref();
    });
  };

  const connect = (view: AgentView, launch: LaunchOptions, how: "new" | "resume") => {
    const child = spawn(launch.command, launch.args, { cwd: view.cwd, env: boardProcessEnv(), stdio: ["pipe", "pipe", "pipe"] });
    const entry: Internal = { view, child, rpc: undefined as unknown as Rpc, init: Promise.resolve() };
    entry.rpc = createRpc(child, {
      onNotification: (msg) => onNotification(entry, msg),
      onRequest: (msg) => onRequest(entry, msg),
    });
    agents.set(view.id, entry);

    const label = how === "resume" ? "再開" : "起動";
    const fail = (reason: string) => {
      pushEntry(view, { kind: "system", text: `${label}に失敗しました: ${reason}` });
      view.status = "error";
      touch(view);
      void terminate(entry);
    };
    child.on("error", (e) => fail(e.message));
    child.on("exit", (code) => {
      if (agents.get(view.id) !== entry) return;
      view.exitCode = code;
      if (view.status === "starting") fail(`プロセスが終了しました (code ${code})`);
      else if (view.status !== "done") view.status = code === 0 ? "done" : "error";
      touch(view);
    });

    entry.init = (async () => {
      await entry.rpc.request("initialize", { protocolVersion: 1, clientCapabilities: {} });
      const session = (how === "resume"
        ? await entry.rpc.request("session/resume", { sessionId: view.sessionId, cwd: view.cwd, mcpServers: launch.mcpServers ?? [] })
        : await entry.rpc.request("session/new", { cwd: view.cwd, mcpServers: launch.mcpServers ?? [] })) as {
        sessionId?: string;
        modes?: { availableModes?: { id: string }[] };
        configOptions?: { id: string; options?: { value: string }[] }[];
      };
      if (how === "new") view.sessionId = session.sessionId ?? null;
      const sessionId = view.sessionId as string;
      const modeOption = session.configOptions?.find((o) => o.id === "mode");
      if (session.modes?.availableModes?.some((m) => m.id === launch.mode)) {
        await entry.rpc.request("session/set_mode", { sessionId, modeId: launch.mode });
      } else if (modeOption?.options?.some((o) => o.value === launch.mode)) {
        await entry.rpc.request("session/set_config_option", { sessionId, configId: "mode", value: launch.mode });
      } else {
        pushEntry(view, { kind: "system", text: `モード ${launch.mode} は利用できないため、既定のまま起動しました` });
      }
      if (view.status === "starting") view.status = "idle";
      touch(view);
    })();
    entry.init.catch((e: Error) => {
      if (view.status === "starting") fail(e.message);
    });
    return entry;
  };

  return {
    start(opts) {
      const id = opts.id ?? randomUUID();
      const view: AgentView = {
        id,
        name: opts.name,
        cwd: opts.cwd,
        role: opts.role,
        source: opts.source,
        status: "starting",
        sessionId: null,
        approvals: [],
        transcript: [],
        title: null,
        plan: [],
        usage: null,
        model: null,
        mode: null,
        turns: 0,
        turnStartedAt: null,
        lastTurnEndedAt: null,
        completedAt: null,
        parentId: opts.parentId ?? null,
        createdAt: Date.now(),
        exitCode: undefined,
        lastActivityAt: Date.now(),
      };
      connect(view, { command: opts.command, args: opts.args, mode: opts.mode, mcpServers: opts.mcpServers ?? [] }, "new");
      return view;
    },

    complete(id) {
      const a = agents.get(id);
      if (!a) throw new Error("agent not found");
      a.view.completedAt = Date.now();
      this.stop(id);
    },

    reopen(id, launch) {
      const a = agents.get(id);
      if (!a) throw new Error("agent not found");
      const live = a.child && a.view.exitCode === undefined && a.view.status !== "done" && a.view.status !== "error";
      if (live) {
        a.view.completedAt = null;
        return a.view;
      }
      if (!a.view.sessionId) throw new Error("再開できるセッションがありません");
      const view = a.view;
      view.completedAt = null;
      view.exitCode = undefined;
      view.approvals = [];
      view.status = "starting";
      touch(view);
      connect(view, launch, "resume");
      return view;
    },

    async ready(id) {
      const a = agents.get(id);
      if (!a) throw new Error("agent not found");
      await a.init;
    },

    prompt(id, text) {
      return runPrompt(id, text);
    },

    approve(id, requestId, optionId) {
      const a = agents.get(id);
      if (!a) throw new Error("agent not found");
      const idx = a.view.approvals.findIndex((r) => r.requestId === requestId);
      if (idx < 0) throw new Error("approval not found");
      const approval = a.view.approvals[idx]!;
      if (optionId !== null && !approval.options.some((o) => o.optionId === optionId)) {
        throw new Error(`選択肢 ${optionId} は提示されていません`);
      }
      a.view.approvals.splice(idx, 1);
      if (optionId === null) a.rpc.respond(requestId, { outcome: { outcome: "cancelled" } });
      else a.rpc.respond(requestId, { outcome: { outcome: "selected", optionId } });
      if (a.view.approvals.length === 0) a.view.status = "working";
      touch(a.view);
    },

    cancel(id) {
      const a = agents.get(id);
      if (!a?.child || !a.view.sessionId) return;
      a.rpc.notify("session/cancel", { sessionId: a.view.sessionId });
    },

    stop(id) {
      const a = agents.get(id);
      if (!a) return;
      a.view.status = "done";
      touch(a.view);
      terminate(a);
    },

    pid(id) {
      return agents.get(id)?.child?.pid;
    },

    isLive(id) {
      const a = agents.get(id);
      return !!a?.child && !exited(a.child);
    },

    async shutdown() {
      const running = [...agents.values()].filter((a) => a.child && a.child.exitCode === null && a.child.signalCode === null);
      for (const a of running) a.view.status = "done";
      await Promise.all(running.map((a) => terminate(a)));
      for (const t of timers.values()) clearTimeout(t);
      timers.clear();
      for (const a of agents.values()) {
        try {
          store?.save(a.view);
        } catch {
          continue;
        }
      }
    },

    get,

    list() {
      return [...agents.values()].map((a) => a.view);
    },
  };
}
