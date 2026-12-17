import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { classify, type AgentState, type Section } from "./classify.ts";
import { NOT_LIVE, type AgentManager, type AgentView, type Role } from "./acp-agent.ts";
import { randomBytes, randomUUID } from "node:crypto";
import { createTtlCache } from "./cache.ts";
import { createMcpHandler } from "./mcp.ts";
import { listDirs } from "./fs-browse.ts";
import { readDiff, readRepo } from "./git.ts";
import { listClaudeSessions } from "./history.ts";
import type { Registry } from "./registry.ts";

export type AppDeps = {
  token: string;
  registry: Registry;
  agents: AgentManager;
  claudeProjectsRoot: string;
  claudeCommand: string;
  claudeArgs?: string[];
  cocoCommand?: string;
  mcpUrl: string;
};

export type Source = "claude" | "coco";

const CHIEF_PROMPT =
  "あなたは unified-agent-board が管理する chief-of-staff です。Herdr の chief とは別の存在です。hc、herdr、hc run、hc label、hc send は使わないでください。子エージェントの起動と状態確認は、ボードの MCP ツール spawn_agent と list_children だけを使ってください。子の完了通知はボードが自動的に会話へ届けます。作業は自分では抱え込まず、状況の把握と指示の整理を担当してください。";

const publicDir = join(dirname(fileURLToPath(import.meta.url)), "..", "public");

const STATIC_FILES: Record<string, string> = {
  "/render.js": "text/javascript; charset=utf-8",
  "/route.js": "text/javascript; charset=utf-8",
  "/app.js": "text/javascript; charset=utf-8",
  "/style.css": "text/css; charset=utf-8",
};

export function toSection(v: AgentView): { section: Section; reason: string } {
  const pending = v.approvals[0];
  if (pending) return { section: "needs_you", reason: `you: 承認 — ${pending.title}` };
  const state = (v.status === "starting" ? "working" : v.status) as AgentState;
  return classify({ id: v.id, name: v.name, state, waiting: null, reviewDecision: null, turns: v.turns });
}

export function createApp(deps: AppDeps) {
  const tokenBuf = Buffer.from(deps.token);

  const authorized = (req: IncomingMessage) => {
    const got = req.headers["x-uab-token"];
    if (typeof got !== "string") return false;
    const buf = Buffer.from(got);
    return buf.length === tokenBuf.length && timingSafeEqual(buf, tokenBuf);
  };

  const commandFor = (source: Source) =>
    source === "claude"
      ? { command: deps.claudeCommand, args: deps.claudeArgs ?? [], mode: "default" }
      : { command: deps.cocoCommand ?? "cortex", args: ["acp", "serve"], mode: "standard" };

  // chief だけが MCP で子を起動できる。トークンは chief ごとに発行し、メモリ上のみで保持する。
  const tokenByAgent = new Map<string, string>();
  const agentByToken = new Map<string, string>();
  const mcpServersFor = (agentId: string) => {
    let token = tokenByAgent.get(agentId);
    if (!token) {
      token = randomBytes(24).toString("base64url");
      tokenByAgent.set(agentId, token);
      agentByToken.set(token, agentId);
    }
    return [{ type: "http", name: "unified-agent-board", url: deps.mcpUrl, headers: [{ name: "x-uab-mcp-token", value: token }] }];
  };

  const childrenOf = (parentId: string) => deps.agents.list().filter((a) => a.parentId === parentId);

  const mcpFor = (agentId: string) =>
    createMcpHandler({
      spawnChild: async ({ source, name, prompt }) => {
        const parent = deps.agents.get(agentId);
        if (!parent) throw new Error("親エージェントが見つかりません");
        const { command, args, mode } = commandFor(source);
        const child = deps.agents.start({ name: name || `${source}-child`, source, cwd: parent.cwd, command, args, role: "worker", mode, parentId: agentId });
        if (prompt) fireAndForget(deps.agents.prompt(child.id, prompt));
        return { id: child.id, name: child.name };
      },
      listChildren: () =>
        childrenOf(agentId).map((c) => ({ id: c.id, name: c.name, status: c.status, section: toSection(c).section })),
    });

  // ボード自身のツール（子の起動など）は、毎回の承認を必須にする。永続許可は画面に出さず、API でも拒否する。
  const isBoardTool = (title: string) => /unified-agent-board|spawn_agent|list_children/.test(title);
  const isPersistent = (kind: string) => kind === "allow_always";
  const withoutPersistent = (v: AgentView): AgentView => ({
    ...v,
    approvals: v.approvals.map((r) => (isBoardTool(r.title) ? { ...r, options: r.options.filter((o) => !isPersistent(o.kind)) } : r)),
  });

  const agentView = (raw: AgentView) => {
    const v = withoutPersistent(raw);
    return { ...v, ...toSection(v), live: deps.agents.isLive(v.id) };
  };

  const card = (raw: AgentView) => {
    const v = withoutPersistent(raw);
    const { transcript, plan, ...rest } = v;
    const tools = transcript.filter((e) => e.kind === "tool");
    const lastTool = tools[tools.length - 1];
    return {
      ...rest,
      ...toSection(v),
      live: deps.agents.isLive(v.id),
      toolCount: tools.length,
      planDone: plan.filter((p) => p.status === "completed").length,
      planTotal: plan.length,
      lastTool: lastTool && lastTool.kind === "tool" ? { title: lastTool.title, status: lastTool.status, startedAt: lastTool.startedAt } : null,
    };
  };

  const overview = () => deps.registry.list().map((p) => ({ ...p, agents: deps.agents.list().filter((a) => a.cwd === p.path).map(card) }));

  const gitCache = createTtlCache<Awaited<ReturnType<typeof readRepo>> | null>(10_000);
  const sessionsCache = createTtlCache<ReturnType<typeof listClaudeSessions>>(10_000);
  const registered = (path: string | null) => (path !== null && deps.registry.list().some((p) => p.path === path) ? path : null);

  const readBody = (req: IncomingMessage) =>
    new Promise<Record<string, unknown>>((resolve, reject) => {
      let data = "";
      req.on("data", (c: Buffer) => {
        data += c.toString("utf8");
        if (data.length > 1_000_000) reject(new Error("body too large"));
      });
      req.on("end", () => {
        try {
          resolve(data ? JSON.parse(data) : {});
        } catch (e) {
          reject(e);
        }
      });
      req.on("error", reject);
    });

  const send = (res: ServerResponse, status: number, body: unknown) => {
    res.writeHead(status, { "content-type": "application/json; charset=utf-8" });
    res.end(body === null ? undefined : JSON.stringify(body));
  };

  const fireAndForget = (p: Promise<unknown>) => {
    p.catch(() => {});
  };

  return createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    try {
      if (url.pathname === "/" && req.method === "GET") {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        res.end(readFileSync(join(publicDir, "index.html")));
        return;
      }
      const staticType = STATIC_FILES[url.pathname];
      if (staticType && req.method === "GET") {
        res.writeHead(200, { "content-type": staticType, "cache-control": "no-store" });
        res.end(readFileSync(join(publicDir, url.pathname.slice(1))));
        return;
      }
      if (url.pathname === "/mcp" && req.method === "POST") {
        const token = req.headers["x-uab-mcp-token"];
        const agentId = typeof token === "string" ? agentByToken.get(token) : undefined;
        if (!agentId) return send(res, 401, { error: "unauthorized" });
        const msg = (await readBody(req)) as Parameters<ReturnType<typeof mcpFor>["handle"]>[0];
        const reply = await mcpFor(agentId).handle(msg);
        if (reply === null) {
          res.writeHead(202);
          return res.end();
        }
        return send(res, 200, reply);
      }

      if (!url.pathname.startsWith("/api/")) return send(res, 404, { error: "not found" });
      if (!authorized(req)) return send(res, 401, { error: "unauthorized" });

      if (url.pathname === "/api/overview" && req.method === "GET") return send(res, 200, overview());

      if (url.pathname === "/api/fs/dirs" && req.method === "GET") {
        try {
          const listing = await listDirs(url.searchParams.get("path") || homedir(), {
            registered: deps.registry.list().map((p) => p.path),
            showHidden: url.searchParams.get("hidden") === "1",
          });
          return send(res, 200, listing);
        } catch (e) {
          return send(res, 400, { error: (e as Error).message });
        }
      }

      if (req.method === "GET" && /^\/api\/projects\/(git|diff|sessions)$/.test(url.pathname)) {
        const path = registered(url.searchParams.get("path"));
        if (!path) return send(res, 404, { error: "project not registered" });
        if (url.pathname.endsWith("/git")) return send(res, 200, await gitCache.get(path, () => readRepo(path).catch(() => null)));
        if (url.pathname.endsWith("/diff")) return send(res, 200, await readDiff(path));
        return send(res, 200, await sessionsCache.get(path, async () => listClaudeSessions(deps.claudeProjectsRoot, path).slice(0, 20)));
      }

      if (url.pathname === "/api/projects" && req.method === "GET") return send(res, 200, deps.registry.list());

      if (url.pathname === "/api/projects" && req.method === "POST") {
        const body = await readBody(req);
        try {
          return send(res, 201, deps.registry.add(String(body.path ?? "")));
        } catch (e) {
          return send(res, 400, { error: (e as Error).message });
        }
      }

      if (url.pathname === "/api/projects" && req.method === "DELETE") {
        const body = await readBody(req);
        deps.registry.remove(String(body.path ?? ""));
        return send(res, 204, null);
      }

      if (url.pathname === "/api/agents" && req.method === "POST") {
        const body = await readBody(req);
        const projectPath = String(body.projectPath ?? "");
        if (!deps.registry.list().some((p) => p.path === projectPath)) {
          return send(res, 404, { error: "project not registered" });
        }
        const role: Role = body.role === "chief" ? "chief" : "worker";
        const source: Source = body.source === "coco" ? "coco" : "claude";
        if (role === "chief" && source !== "claude") {
          return send(res, 400, { error: "chief は Claude Code のみ対応です。CoCo は ACP から MCP の接続を受け付けないため、worker として使ってください" });
        }
        const name = String(body.name || role);
        const existing = deps.agents.list().find((a) => a.status === "starting" && a.cwd === projectPath && a.source === source && a.role === role && a.name === name);
        if (existing) return send(res, 201, agentView(existing));
        const { command, args, mode } = commandFor(source);
        const id = randomUUID();
        const view = deps.agents.start({ id, name, source, cwd: projectPath, command, args, role, mode, mcpServers: role === "chief" ? mcpServersFor(id) : [] });
        const prompt = typeof body.prompt === "string" ? body.prompt : "";
        if (prompt) fireAndForget(deps.agents.prompt(view.id, role === "chief" ? `${CHIEF_PROMPT}\n\n${prompt}` : prompt));
        return send(res, 201, agentView(deps.agents.get(view.id) ?? view));
      }

      const m = url.pathname.match(/^\/api\/agents\/([^/]+)(\/(input|approve|cancel|complete|reopen))?$/);
      if (m) {
        const id = m[1] as string;
        const action = m[3];
        const view = deps.agents.get(id);
        if (!view) return send(res, 404, { error: "agent not found" });
        if (action === "input" && req.method === "POST") {
          if (!deps.agents.isLive(id) && view.status !== "starting") return send(res, 409, { error: NOT_LIVE });
          const body = await readBody(req);
          fireAndForget(deps.agents.prompt(id, String(body.text ?? "")));
          return send(res, 202, null);
        }
        if (action === "approve" && req.method === "POST") {
          const body = await readBody(req);
          const optionId = body.optionId === null || body.optionId === undefined ? null : String(body.optionId);
          const pending = view.approvals.find((r) => r.requestId === Number(body.requestId));
          const chosen = pending?.options.find((o) => o.optionId === optionId);
          if (pending && chosen && isBoardTool(pending.title) && isPersistent(chosen.kind)) {
            return send(res, 400, { error: "ボード自身のツールには、永続許可（今後は確認しない）は使えません。毎回の承認を選んでください" });
          }
          try {
            deps.agents.approve(id, Number(body.requestId), optionId);
          } catch (e) {
            return send(res, 404, { error: (e as Error).message });
          }
          return send(res, 204, null);
        }
        if (action === "complete" && req.method === "POST") {
          deps.agents.complete(id);
          return send(res, 204, null);
        }
        if (action === "reopen" && req.method === "POST") {
          const { command, args, mode } = commandFor(view.source === "coco" ? "coco" : "claude");
          const mcpServers = view.role === "chief" ? mcpServersFor(id) : [];
          try {
            return send(res, 200, agentView(deps.agents.reopen(id, { command, args, mode, mcpServers })));
          } catch (e) {
            return send(res, 409, { error: (e as Error).message });
          }
        }
        if (action === "cancel" && req.method === "POST") {
          deps.agents.cancel(id);
          return send(res, 204, null);
        }
        if (!action && req.method === "GET") return send(res, 200, agentView(view));
        if (!action && req.method === "DELETE") {
          deps.agents.stop(id);
          return send(res, 204, null);
        }
      }

      return send(res, 404, { error: "not found" });
    } catch (e) {
      return send(res, 500, { error: (e as Error).message });
    }
  });
}
