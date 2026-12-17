import { randomBytes } from "node:crypto";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createAgentManager } from "./acp-agent.ts";
import { createApp } from "./server.ts";
import { createRegistry } from "./registry.ts";
import { createStore } from "./store.ts";

const port = Number(process.env.UAB_PORT ?? 4630);
const stateDir = join(homedir(), ".unified-agent-board");
const token = randomBytes(24).toString("base64url");
const repoRoot = join(fileURLToPath(new URL(".", import.meta.url)), "..");

const agents = createAgentManager({ store: createStore(join(stateDir, "agents")) });

const app = createApp({
  token,
  registry: createRegistry(join(stateDir, "projects.json")),
  agents,
  claudeProjectsRoot: join(homedir(), ".claude", "projects"),
  claudeCommand: join(repoRoot, "node_modules", ".bin", "claude-agent-acp"),
  mcpUrl: `http://127.0.0.1:${port}/mcp`,
});

app.listen(port, "127.0.0.1", () => {
  console.log(`unified-agent-board: http://127.0.0.1:${port}/#token=${token}`);
});

let shuttingDown = false;
const shutdown = async (signal: string) => {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`${signal} を受け取りました。エージェントを停止します`);
  app.close();
  await agents.shutdown();
  process.exit(0);
};
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(signal, () => void shutdown(signal));
