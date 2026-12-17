import { createInterface } from "node:readline";

const send = (msg) => process.stdout.write(JSON.stringify(msg) + "\n");
const pendingPrompts = new Map();
if (process.argv.includes("ignore-term")) process.on("SIGTERM", () => {});
const configStyle = process.argv[2] === "config";
const askMode = configStyle ? "standard" : "default";
let mode = "auto";
let lastMcpServers = [];

createInterface({ input: process.stdin }).on("line", (line) => {
  const msg = JSON.parse(line);
  if (msg.id !== undefined && !msg.method) {
    const resolve = pendingPrompts.get(msg.id);
    if (resolve) {
      pendingPrompts.delete(msg.id);
      resolve(msg.result);
    }
    return;
  }
  if (msg.method === "initialize") {
    send({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1, agentCapabilities: {} } });
  } else if (msg.method === "session/new" && process.argv.includes("no-new")) {
    send({ jsonrpc: "2.0", id: msg.id, error: { code: -32603, message: "cannot create session" } });
  } else if (msg.method === "session/new" && false) {
  } else if (msg.method === "session/new") {
    lastMcpServers = msg.params?.mcpServers ?? [];
    const result = configStyle
      ? { sessionId: "s1", configOptions: [{ id: "mode", category: "mode", type: "select", currentValue: "auto", options: [{ value: "standard" }, { value: "auto" }] }] }
      : { sessionId: "s1", modes: { currentModeId: "auto", availableModes: [{ id: "default", name: "Manual" }, { id: "auto", name: "Auto" }] } };
    send({ jsonrpc: "2.0", id: msg.id, result });
  } else if (msg.method === "session/set_config_option") {
    mode = msg.params.value;
    send({ jsonrpc: "2.0", id: msg.id, result: { configOptions: [{ id: "mode", currentValue: mode }] } });
  } else if (msg.method === "session/resume") {
    if (process.argv.includes("no-resume")) {
      send({ jsonrpc: "2.0", id: msg.id, error: { code: -32603, message: "session not found" } });
    } else if (configStyle) {
      send({ jsonrpc: "2.0", id: msg.id, result: { configOptions: [{ id: "mode", category: "mode", type: "select", currentValue: "auto", options: [{ value: "standard" }, { value: "auto" }] }] } });
    } else {
      send({ jsonrpc: "2.0", id: msg.id, result: { sessionId: msg.params.sessionId, modes: { currentModeId: "auto", availableModes: [{ id: "default", name: "Manual" }, { id: "auto", name: "Auto" }] } } });
    }
  } else if (msg.method === "session/set_mode") {
    mode = msg.params.modeId;
    send({ jsonrpc: "2.0", id: msg.id, result: {} });
  } else if (msg.method === "session/prompt") {
    const text = msg.params.prompt[0].text;
    const reply = (t) =>
      send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "s1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: t } } } });
    const update = (u) => send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "s1", update: u } });
    if (text.includes("MCP_APPROVAL")) {
      const reqId = 2000 + msg.id;
      send({
        jsonrpc: "2.0",
        id: reqId,
        method: "session/request_permission",
        params: {
          sessionId: "s1",
          toolCall: { toolCallId: "tm", title: "unified-agent-board: spawn_agent", kind: "other", status: "pending" },
          options: [
            { optionId: "allow-once", kind: "allow_once", name: "Yes" },
            { optionId: "allow-with-updates", kind: "allow_always", name: "Yes, and don't ask again for Spawn Agent commands" },
            { optionId: "reject", kind: "reject_once", name: "No" },
          ],
        },
      });
      pendingPrompts.set(reqId, (result) => {
        reply(`decision:${result.outcome.outcome}:${result.outcome.optionId ?? ""}`);
        send({ jsonrpc: "2.0", id: msg.id, result: { stopReason: "end_turn" } });
      });
    } else if (text.includes("SHOW_ENV")) {
      reply(Object.keys(process.env).filter((k) => /^(HOME|HC_|HERDR_)/.test(k)).sort().map((k) => `${k}=${process.env[k]}`).join("\n"));
      send({ jsonrpc: "2.0", id: msg.id, result: { stopReason: "end_turn" } });
    } else if (text.includes("SHOW_MCP")) {
      reply("mcp:" + JSON.stringify(lastMcpServers));
      send({ jsonrpc: "2.0", id: msg.id, result: { stopReason: "end_turn" } });
    } else if (text.includes("TOOLS")) {
      update({ sessionUpdate: "plan", entries: [{ content: "step one", status: "in_progress", priority: "medium" }, { content: "step two", status: "pending", priority: "medium" }] });
      update({ sessionUpdate: "tool_call", toolCallId: "t-parent", title: "Agent(sub task)", kind: "other", status: "pending", rawInput: { description: "sub task" } });
      update({ sessionUpdate: "tool_call", toolCallId: "t-edit", title: "Write /tmp/a.txt", kind: "edit", status: "pending", rawInput: { file_path: "/tmp/a.txt" }, _meta: { claudeCode: { toolName: "Write", parentToolUseId: "t-parent" } } });
      update({ sessionUpdate: "tool_call_update", toolCallId: "t-edit", status: "in_progress", content: [{ type: "diff", path: "/tmp/a.txt", oldText: null, newText: "hello" }] });
      update({ sessionUpdate: "tool_call_update", toolCallId: "t-edit", status: "completed" });
      update({ sessionUpdate: "usage_update", size: 1000, used: 250 });
      reply("tools-done");
      send({ jsonrpc: "2.0", id: msg.id, result: { stopReason: "end_turn" } });
    } else if (text.includes("NEEDS_APPROVAL") && mode === askMode) {
      const reqId = 1000 + msg.id;
      send({
        jsonrpc: "2.0",
        id: reqId,
        method: "session/request_permission",
        params: {
          sessionId: "s1",
          toolCall: { toolCallId: "t1", title: "Write /tmp/x.txt", kind: "edit", status: "pending" },
          options: [
            { optionId: "allow", kind: "allow_once", name: "Allow" },
            { optionId: "reject", kind: "reject_once", name: "Reject" },
          ],
        },
      });
      pendingPrompts.set(reqId, (result) => {
        reply(`decision:${result.outcome.outcome}:${result.outcome.optionId ?? ""}`);
        send({ jsonrpc: "2.0", id: msg.id, result: { stopReason: "end_turn" } });
      });
    } else {
      reply(`echo:${text}:mode=${mode}`);
      send({ jsonrpc: "2.0", id: msg.id, result: { stopReason: "end_turn" } });
    }
  }
});
