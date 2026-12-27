import type { RelayAgentActivityAggregateState } from "@t3tools/contracts/relay";
import { agentActivityAttentionCount, isAttentionPhase } from "@t3tools/shared/agentActivity";
import type { AgentAwarenessPhase, AgentAwarenessState } from "@t3tools/shared/agentAwareness";

export function agentActivitySummary(
  aggregate: RelayAgentActivityAggregateState,
  staleLabel?: string,
) {
  if (staleLabel === undefined) {
    return { ...aggregate, attentionCount: agentActivityAttentionCount(aggregate) };
  }
  return {
    ...aggregate,
    attentionCount: 0,
    subtitle: staleLabel,
    activities: aggregate.activities.map((row) =>
      row.phase === "completed" || row.phase === "failed"
        ? row
        : { ...row, phase: "stale" as const, status: staleLabel },
    ),
  };
}

const STATUS_LABEL_FOR_PHASE: Readonly<Record<AgentAwarenessPhase, string>> = {
  starting: "Connecting",
  running: "Working",
  waiting_for_approval: "Approval",
  waiting_for_input: "Input",
  stale: "Waiting",
  completed: "Done",
  failed: "Failed",
};

function sanitizeLinePart(value: string): string {
  return value.replace(/[\t\r\n]+/gu, " ").trim();
}

/** Only stable display fields belong here. Timestamps and alerts are assigned on delivery. */
export function androidActivitySummary(rows: ReadonlyArray<AgentAwarenessState>) {
  const hero = rows[0];
  if (!hero) return null;
  let activeCount = 0;
  let attentionCount = 0;
  for (const { phase } of rows) {
    if (phase !== "completed" && phase !== "failed") activeCount++;
    if (isAttentionPhase(phase)) attentionCount++;
  }
  return {
    activeCount,
    attentionCount,
    phase: hero.phase,
    path: hero.deepLink,
    lines: rows.slice(0, 5).map((row) => ({
      environmentId: row.environmentId,
      threadId: row.threadId,
      text: [
        STATUS_LABEL_FOR_PHASE[row.phase],
        sanitizeLinePart(row.threadTitle) || "Thread",
        sanitizeLinePart(row.projectTitle),
      ].join("\t"),
    })),
  };
}
