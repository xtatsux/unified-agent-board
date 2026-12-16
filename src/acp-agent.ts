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
  createdAt: number;
  exitCode: number | null | undefined;
  lastActivityAt: number;
};

export type StartOptions = {
  name: string;
  source: string;
  cwd: string;
  command: string;
  args: string[];
  role: Role;
  mode: string;
};

export type AgentManager = {
  start(opts: StartOptions): AgentView;
  ready(id: string): Promise<void>;
  prompt(id: string, text: string): Promise<void>;
  approve(id: string, requestId: number, optionId: string | null): void;
  cancel(id: string): void;
  stop(id: string): void;
  get(id: string): AgentView | undefined;
  list(): AgentView[];
};

type Internal = { view: AgentView; rpc: Rpc; child: ReturnType<typeof spawn>; init: Promise<void> };

export type ManagerOptions = { store?: Store; saveDelayMs?: number };

export function createAgentManager(options: ManagerOptions = {}): AgentManager {
  const agents = new Map<string, Internal>();
  const { store } = options;
  const saveDelay = options.saveDelayMs ?? 500;
  const timers = new Map<string, ReturnType<typeof setTimeout>>();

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
    const restored: AgentView = { ...saved, approvals: [], turnStartedAt: null, exitCode: saved.exitCode ?? null };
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

  return {
    start(opts) {
      const id = randomUUID();
      const child = spawn(opts.command, opts.args, { cwd: opts.cwd, stdio: ["pipe", "pipe", "pipe"] });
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
        createdAt: Date.now(),
        exitCode: undefined,
        lastActivityAt: Date.now(),
      };
      const entry: Internal = { view, child, rpc: undefined as unknown as Rpc, init: Promise.resolve() };
      entry.rpc = createRpc(child, {
        onNotification: (msg) => onNotification(entry, msg),
        onRequest: (msg) => onRequest(entry, msg),
      });
      agents.set(id, entry);

      const fail = (reason: string) => {
        pushEntry(view, { kind: "system", text: `起動に失敗しました: ${reason}` });
        view.status = "error";
      };
      child.on("error", (e) => fail(e.message));
      child.on("exit", (code) => {
        view.exitCode = code;
        if (view.status === "starting") fail(`プロセスが終了しました (code ${code})`);
        else if (view.status !== "done") view.status = code === 0 ? "done" : "error";
      });

      entry.init = (async () => {
        await entry.rpc.request("initialize", { protocolVersion: 1, clientCapabilities: {} });
        const session = (await entry.rpc.request("session/new", { cwd: opts.cwd, mcpServers: [] })) as {
          sessionId: string;
          modes?: { availableModes?: { id: string }[] };
          configOptions?: { id: string; options?: { value: string }[] }[];
        };
        view.sessionId = session.sessionId;
        const modeOption = session.configOptions?.find((o) => o.id === "mode");
        if (session.modes?.availableModes?.some((m) => m.id === opts.mode)) {
          await entry.rpc.request("session/set_mode", { sessionId: session.sessionId, modeId: opts.mode });
        } else if (modeOption?.options?.some((o) => o.value === opts.mode)) {
          await entry.rpc.request("session/set_config_option", { sessionId: session.sessionId, configId: "mode", value: opts.mode });
        } else {
          pushEntry(view, { kind: "system", text: `モード ${opts.mode} は利用できないため、既定のまま起動しました` });
        }
        if (view.status === "starting") view.status = "idle";
      })();
      entry.init.catch((e: Error) => {
        if (view.status === "starting") fail(e.message);
      });
      return view;
    },

    async ready(id) {
      const a = agents.get(id);
      if (!a) throw new Error("agent not found");
      await a.init;
    },

    async prompt(id, text) {
      const a = agents.get(id);
      if (!a) throw new Error("agent not found");
      await a.init;
      if (!a.view.sessionId) throw new Error("agent not ready");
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
      if (!a.child) return;
      a.rpc.close();
      setTimeout(() => {
        if (a.view.exitCode === undefined) a.child.kill("SIGTERM");
      }, 2000).unref();
    },

    get,

    list() {
      return [...agents.values()].map((a) => a.view);
    },
  };
}
