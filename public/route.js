export function parseHash(hash) {
  const raw = String(hash ?? "").replace(/^#/, "");
  if (raw.startsWith("token=")) {
    const token = new URLSearchParams(raw).get("token") ?? "";
    return { token, route: { view: "board" } };
  }
  const m = raw.match(/^\/agents\/([A-Za-z0-9_-]+)(?:\/(diff))?$/);
  if (m) return { token: null, route: { view: "agent", id: m[1], tab: m[2] === "diff" ? "diff" : "conversation" } };
  return { token: null, route: { view: "board" } };
}

export const hashFor = (route) => (route.view === "agent" ? `#/agents/${route.id}${route.tab === "diff" ? "/diff" : ""}` : "#/");
