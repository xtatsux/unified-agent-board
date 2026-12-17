export type ChildRef = { id: string; name: string };
export type ChildView = { id: string; name: string; status: string; section: string };

export type McpDeps = {
  spawnChild(args: { source: "claude" | "coco"; name?: string; prompt?: string }): Promise<ChildRef>;
  listChildren(): ChildView[];
};

type Request = { jsonrpc?: string; id?: number | string | null; method?: string; params?: Record<string, unknown> };
type Response = { jsonrpc: "2.0"; id: number | string | null; result?: unknown; error?: { code: number; message: string } };

const TOOLS = [
  {
    name: "spawn_agent",
    description: "このプロジェクトに子エージェントを起動します。子の応答が終わると、その内容が会話に届きます。",
    inputSchema: {
      type: "object",
      properties: {
        source: { type: "string", enum: ["claude", "coco"] },
        name: { type: "string" },
        prompt: { type: "string" },
      },
      required: ["source"],
    },
  },
  {
    name: "list_children",
    description: "このエージェントが起動した子エージェントの状態を一覧します。",
    inputSchema: { type: "object", properties: {} },
  },
];

const text = (value: unknown, isError = false) => ({
  content: [{ type: "text", text: typeof value === "string" ? value : JSON.stringify(value) }],
  ...(isError ? { isError: true } : {}),
});

const rpcError = (id: Request["id"], code: number, message: string): Response => ({ jsonrpc: "2.0", id: id ?? null, error: { code, message } });

export function createMcpHandler(deps: McpDeps) {
  const callTool = async (name: string, args: Record<string, unknown>) => {
    if (name === "spawn_agent") {
      const source = args.source;
      if (source !== "claude" && source !== "coco") return text("source は claude か coco を指定してください", true);
      try {
        const child = await deps.spawnChild({
          source,
          ...(typeof args.name === "string" ? { name: args.name } : {}),
          ...(typeof args.prompt === "string" ? { prompt: args.prompt } : {}),
        });
        return text(`子エージェントを起動しました: ${child.name} (id=${child.id})`);
      } catch (e) {
        return text((e as Error).message, true);
      }
    }
    if (name === "list_children") return text(deps.listChildren());
    return text(`未知のツールです: ${name}`, true);
  };

  return {
    async handle(msg: Request): Promise<Response | null> {
      if (msg.jsonrpc !== "2.0" || typeof msg.method !== "string") return rpcError(msg.id, -32600, "Invalid Request");
      const isNotification = msg.id === undefined;
      const params = msg.params ?? {};
      switch (msg.method) {
        case "initialize":
          return { jsonrpc: "2.0", id: msg.id ?? null, result: { protocolVersion: "2025-03-26", capabilities: { tools: {} }, serverInfo: { name: "unified-agent-board", version: "0.1.0" } } };
        case "tools/list":
          return { jsonrpc: "2.0", id: msg.id ?? null, result: { tools: TOOLS } };
        case "tools/call":
          return { jsonrpc: "2.0", id: msg.id ?? null, result: await callTool(String(params.name ?? ""), (params.arguments as Record<string, unknown>) ?? {}) };
        default:
          if (isNotification) return null;
          return rpcError(msg.id, -32601, `Method not found: ${msg.method}`);
      }
    },
  };
}
