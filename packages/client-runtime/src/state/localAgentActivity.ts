import * as DateTime from "effect/DateTime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  backgroundUserWait,
  projectThreadAwarenessV2,
  type AgentAwarenessPhase,
  type AgentAwarenessState,
} from "@t3tools/shared/agentAwareness";
import { scopeThreadRef, scopedThreadKey } from "../environment/scoped.ts";
import { threadKey } from "./entities.ts";
import type { EnvironmentThreadShell } from "./models.ts";
import { resolveThreadAlertKinds } from "./threadAlertKinds.ts";
import { effectiveSnoozed, isIndefiniteSnooze, isSnoozedForNotification } from "./threadSettled.ts";
import { subagentWaitKeys } from "./threadShell.ts";

const TERMINAL_LIFETIME_MS = 5 * 60 * 1000;
const PHASE_PRIORITY: Readonly<Record<AgentAwarenessPhase, number>> = {
  waiting_for_approval: 0,
  waiting_for_input: 1,
  running: 2,
  starting: 3,
  stale: 4,
  failed: 5,
  completed: 6,
};

export interface LocalAgentActivityInput {
  readonly threads: readonly EnvironmentThreadShell[];
  readonly projectTitlesByKey: ReadonlyMap<string, string>;
  readonly liveEnvironmentIds: ReadonlySet<EnvironmentId>;
  readonly notificationsOnlyWhenNeeded: boolean;
  readonly nowMs: number;
}

interface Observation {
  readonly phase: AgentAwarenessPhase;
  readonly waits: readonly string[];
  readonly terminal: string | null;
  readonly expiresAtMs: number | null;
}

const isTerminal = (phase: AgentAwarenessPhase) => phase === "completed" || phase === "failed";

export function createLocalAgentActivity() {
  let seeded = new Set<EnvironmentId>();
  let previous = new Map<string, Observation>();
  let deadline: number | null = null;

  return {
    nextDeadlineMs: () => deadline,
    reset() {
      seeded.clear();
      previous.clear();
      deadline = null;
    },
    observe(input: LocalAgentActivityInput) {
      const { nowMs, liveEnvironmentIds } = input;
      const now = DateTime.formatIso(DateTime.makeUnsafe(nowMs));
      const threads = input.threads.filter(
        (thread) =>
          liveEnvironmentIds.has(thread.environmentId) &&
          thread.archivedAt == null &&
          thread.deletedAt == null,
      );
      const children = threads.some((thread) => thread.pendingSubagentRequest != null)
        ? subagentWaitKeys(threads)
        : null;
      const kinds = resolveThreadAlertKinds(input.notificationsOnlyWhenNeeded);
      const next = new Map<string, Observation>();
      const rows: AgentAwarenessState[] = [];
      const alerts: Array<{ key: string; id: string; state: AgentAwarenessState }> = [];
      let activeCount = 0;
      let attentionCount = 0;
      let terminalDeadline: number | null = null;
      deadline = null;

      for (const thread of threads) {
        const ref = scopeThreadRef(thread.environmentId, thread.id);
        const key = scopedThreadKey(ref);
        if (next.has(key)) continue;
        const { source, pendingSubagentRequest: child } = thread;
        const childIds =
          child == null ? [] : (children?.get(threadKey(ref)) ?? [`${child}:${thread.updatedAt}`]);
        const state = projectThreadAwarenessV2({
          environmentId: thread.environmentId,
          project: {
            title:
              input.projectTitlesByKey.get(`${thread.environmentId}:${thread.projectId}`) ?? "",
          },
          thread: source,
          pendingSubagentRequest:
            child == null
              ? null
              : {
                  requestId: childIds[0]!,
                  updatedAt: source.updatedAt,
                  waitsForInput: child === "user_input",
                },
        });
        if (!state) continue;
        const prior = previous.get(key);
        const { phase } = state;
        const waiting = phase === "waiting_for_approval" || phase === "waiting_for_input";
        const request = source.pendingRuntimeRequest;
        const background = waiting ? backgroundUserWait(source.pendingBackgroundTasks) : null;
        const waits = !waiting
          ? []
          : request && request.kind !== "auth_refresh"
            ? [`req:${request.id}`]
            : background
              ? [background.id]
              : childIds;
        const completedAt = source.latestRunCompletedAt?.epochMilliseconds ?? null;
        const terminal = isTerminal(phase)
          ? JSON.stringify([source.latestRunId, phase, completedAt])
          : (prior?.terminal ?? null);
        // A hidden run still establishes the edge for a later failure. A hidden wait
        // returning at its deadline is the same wait, not a second notification.
        const observed = { phase, waits, terminal, expiresAtMs: null };
        next.set(key, observed);
        if (thread.snoozedUntil != null) {
          if (effectiveSnoozed(thread, { now })) {
            if (!isIndefiniteSnooze(thread.snoozedUntil)) {
              const wake = Date.parse(thread.snoozedUntil);
              deadline = Math.min(deadline ?? wake, wake);
            }
            continue;
          }
          if (phase === "completed" && isSnoozedForNotification(thread, completedAt, now)) continue;
        }

        let alertIdentity: string | undefined;
        if (isTerminal(phase)) {
          const fresh =
            prior &&
            !isTerminal(prior.phase) &&
            (prior.terminal !== terminal || (source.latestRunId == null && completedAt == null));
          const expiry = fresh
            ? nowMs + TERMINAL_LIFETIME_MS
            : prior?.terminal === terminal
              ? prior.expiresAtMs
              : null;
          if (expiry == null || expiry <= nowMs) continue;
          next.set(key, { ...observed, expiresAtMs: expiry });
          terminalDeadline = Math.min(terminalDeadline ?? expiry, expiry);
          if (fresh && (phase === "failed" ? kinds.notifyOnFailure : kinds.notifyOnCompletion)) {
            alertIdentity = source.latestRunId ?? state.updatedAt;
          }
        } else {
          activeCount++;
          if (waiting) {
            attentionCount++;
            if (phase === "waiting_for_input" ? kinds.notifyOnInput : kinds.notifyOnApproval) {
              alertIdentity = waits.find(
                (id) => prior?.phase !== phase || !prior.waits.includes(id),
              );
            }
          }
        }
        rows.push(state);
        if (alertIdentity !== undefined && seeded.has(thread.environmentId)) {
          alerts.push({ key, id: `${key}:${phase}:${alertIdentity}`, state });
        }
      }
      if (terminalDeadline !== null)
        deadline = Math.min(deadline ?? terminalDeadline, terminalDeadline);
      previous = next;
      seeded = new Set(liveEnvironmentIds);
      rows.sort(
        (a, b) =>
          PHASE_PRIORITY[a.phase] - PHASE_PRIORITY[b.phase] ||
          b.updatedAt.localeCompare(a.updatedAt),
      );
      return { rows, alerts, activeCount, attentionCount, terminalDeadline };
    },
  };
}
