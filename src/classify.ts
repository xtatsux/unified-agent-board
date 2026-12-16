export type AgentState = "working" | "blocked" | "idle" | "done" | "error";

export type AgentView = {
  id: string;
  name: string;
  state: AgentState;
  waiting: string | null;
  reviewDecision: "CHANGES_REQUESTED" | "APPROVED" | "REVIEW_REQUIRED" | null;
  turns?: number;
};

export type Section = "needs_you" | "waiting" | "working" | "idle" | "done";

export type Classification = { section: Section; reason: string };

export function classify(agent: AgentView): Classification {
  if (agent.state === "blocked") return { section: "needs_you", reason: "you: 確認" };
  if (agent.state === "error") return { section: "needs_you", reason: "you: エラー確認" };
  if (agent.state === "done") return { section: "done", reason: "" };
  if (agent.waiting) return { section: "waiting", reason: agent.waiting };
  if (agent.state === "working") return { section: "working", reason: "" };
  if (agent.reviewDecision === "CHANGES_REQUESTED") return { section: "needs_you", reason: "you: 指示" };
  if ((agent.turns ?? 0) > 0) return { section: "needs_you", reason: "you: 指示待ち" };
  return { section: "idle", reason: "" };
}
