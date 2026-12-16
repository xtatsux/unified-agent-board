import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createRpc, type Rpc, type RpcMessage } from "./acp-rpc.ts";

export type Role = "chief" | "worker";
export type AgentStatus = "starting" | "working" | "blocked" | "idle" | "error" | "done";

export type Approval = { requestId: number; title: string; options: { optionId: string; name: string; kind: string }[] };
export type Entry = { kind: "user" | "agent" | "tool" | "system"; text: string };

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

export function createAgentManager(): AgentManager {
  const agents = new Map<string, Internal>();

  const touch = (a: AgentView) => {
    a.lastActivityAt = Date.now();
  };

  const appendAgentText = (a: AgentView, text: string) => {
    const last = a.transcript[a.transcript.length - 1];
    if (last && last.kind === "agent") last.text += text;
    else a.transcript.push({ kind: "agent", text });
  };

  const onNotification = (a: Internal, msg: RpcMessage) => {
    if (msg.method !== "session/update") return;
    const update = (msg.params as { update?: Record<string, unknown> })?.update ?? {};
    const kind = update.sessionUpdate;
    if (kind === "agent_message_chunk") {
      const content = update.content as { type?: string; text?: string } | undefined;
      if (content?.type === "text") appendAgentText(a.view, content.text ?? "");
    } else if (kind === "tool_call") {
      a.view.transcript.push({ kind: "tool", text: String(update.title ?? "tool") });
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
        view.transcript.push({ kind: "system", text: `起動に失敗しました: ${reason}` });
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
          view.transcript.push({ kind: "system", text: `モード ${opts.mode} は利用できないため、既定のまま起動しました` });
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
      a.view.transcript.push({ kind: "user", text });
      a.view.status = "working";
      touch(a.view);
      try {
        await a.rpc.request("session/prompt", { sessionId: a.view.sessionId, prompt: [{ type: "text", text }] });
      } catch (e) {
        a.view.transcript.push({ kind: "system", text: (e as Error).message });
        a.view.status = "error";
        return;
      }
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
      if (!a?.view.sessionId) return;
      a.rpc.notify("session/cancel", { sessionId: a.view.sessionId });
    },

    stop(id) {
      const a = agents.get(id);
      if (!a) return;
      a.view.status = "done";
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
