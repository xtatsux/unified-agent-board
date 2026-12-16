import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { createInterface } from "node:readline";

type Pending = { resolve: (v: unknown) => void; reject: (e: Error) => void };

export type RpcMessage = { id?: number; method?: string; params?: unknown; result?: unknown; error?: { message: string } };

export type Rpc = {
  request(method: string, params: unknown): Promise<unknown>;
  notify(method: string, params: unknown): void;
  respond(id: number, result: unknown): void;
  close(): void;
};

export function createRpc(
  child: ChildProcessWithoutNullStreams,
  handlers: { onNotification(msg: RpcMessage): void; onRequest(msg: RpcMessage): void },
): Rpc {
  let nextId = 1;
  const pending = new Map<number, Pending>();
  const write = (msg: object) => child.stdin.write(JSON.stringify(msg) + "\n");

  createInterface({ input: child.stdout }).on("line", (line) => {
    if (!line.trim()) return;
    let msg: RpcMessage;
    try {
      msg = JSON.parse(line);
    } catch {
      return;
    }
    if (msg.method !== undefined && msg.id !== undefined) handlers.onRequest(msg);
    else if (msg.method !== undefined) handlers.onNotification(msg);
    else if (msg.id !== undefined) {
      const p = pending.get(msg.id);
      if (!p) return;
      pending.delete(msg.id);
      if (msg.error) p.reject(new Error(msg.error.message));
      else p.resolve(msg.result);
    }
  });

  const rejectAll = (reason: string) => {
    for (const p of pending.values()) p.reject(new Error(reason));
    pending.clear();
  };
  child.on("exit", () => rejectAll("agent process exited"));
  child.on("error", (e) => rejectAll(e.message));
  child.stdin.on("error", () => {});

  return {
    request(method, params) {
      const id = nextId++;
      return new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject });
        write({ jsonrpc: "2.0", id, method, params });
      });
    },
    notify(method, params) {
      write({ jsonrpc: "2.0", method, params });
    },
    respond(id, result) {
      write({ jsonrpc: "2.0", id, result });
    },
    close() {
      child.stdin.end();
    },
  };
}
