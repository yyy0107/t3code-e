import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { resolveThreadAlertKinds } from "@t3tools/client-runtime/state/thread-alert-kinds";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  type AgentAwarenessPhase,
  type AgentAwarenessState,
  projectThreadAwarenessV2,
} from "@t3tools/shared/agentAwareness";

const RUNNING_LIFETIME_MS = 2 * 60 * 60 * 1000;
const TERMINAL_LIFETIME_MS = 5 * 60 * 1000;
const MAX_ACTIVITY_LINES = 5;

const ACTIVE_PHASES: ReadonlySet<AgentAwarenessPhase> = new Set([
  "starting",
  "running",
  "waiting_for_approval",
  "waiting_for_input",
  "stale",
]);

const PHASE_PRIORITY: Readonly<Record<AgentAwarenessPhase, number>> = {
  waiting_for_approval: 0,
  waiting_for_input: 1,
  running: 2,
  starting: 3,
  stale: 4,
  failed: 5,
  completed: 6,
};

const STATUS_LABEL_FOR_PHASE: Readonly<Record<AgentAwarenessPhase, string>> = {
  starting: "Connecting",
  running: "Working",
  waiting_for_approval: "Approval",
  waiting_for_input: "Input",
  stale: "Waiting",
  completed: "Done",
  failed: "Failed",
};

interface PriorThreadState {
  readonly phase: AgentAwarenessPhase;
  readonly waitKey: string | null;
}

interface PendingAlert {
  readonly alertId: string;
  readonly title: string;
  readonly body: string;
  readonly path: string;
  readonly group: string;
}

export interface AndroidLocalNotificationSnapshotInput {
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly projectTitlesByKey: ReadonlyMap<string, string>;
  readonly liveEnvironmentIds: ReadonlySet<EnvironmentId>;
  readonly notificationsOnlyWhenNeeded: boolean;
  readonly liveActivitiesEnabled: boolean;
  readonly nowMs: number;
}

function threadScopedKey(environmentId: string, threadId: string): string {
  return `${environmentId}:${threadId}`;
}

function isSnoozedAt(thread: EnvironmentThreadShell, nowMs: number): boolean {
  if (!thread.snoozedUntil) return false;
  const untilMs = Date.parse(thread.snoozedUntil);
  return Number.isFinite(untilMs) && untilMs > nowMs;
}

function waitIdentityFor(thread: EnvironmentThreadShell): string | null {
  const req = thread.source.pendingRuntimeRequest;
  if (req !== null && req.kind !== "auth_refresh") {
    return `req:${req.id}`;
  }
  if (thread.pendingSubagentRequest) {
    return `sub:${thread.pendingSubagentRequest}:${thread.updatedAt}`;
  }
  const waitingTask = thread.pendingBackgroundTasks.find((task) => task.needsUserAction === true);
  if (waitingTask) {
    return `bg:${waitingTask.taskId}:${waitingTask.needsUserActionAt ?? ""}`;
  }
  return null;
}

function isActivePhase(phase: AgentAwarenessPhase): boolean {
  return ACTIVE_PHASES.has(phase);
}

function isAttentionPhase(phase: AgentAwarenessPhase): boolean {
  return phase === "waiting_for_approval" || phase === "waiting_for_input";
}

function alertTitleFor(state: AgentAwarenessState): string {
  return state.headline;
}

function alertBodyFor(state: AgentAwarenessState): string {
  const title = state.threadTitle.trim();
  const project = state.projectTitle.trim();
  if (title && project && title !== project) return `${title} · ${project}`;
  return title || project || state.detail || state.headline;
}

function sanitizeLinePart(value: string): string {
  return value.replace(/[\t\r\n]+/gu, " ").trim();
}

function buildActivityFields(
  rows: ReadonlyArray<AgentAwarenessState>,
  nowMs: number,
  liveActivitiesEnabled: boolean,
): Record<string, string> {
  if (!liveActivitiesEnabled || rows.length === 0) {
    return {
      active: "false",
      activity_expires_at: "0",
    };
  }
  const activeCount = rows.filter((row) => isActivePhase(row.phase)).length;
  const attentionCount = rows.filter((row) => isAttentionPhase(row.phase)).length;
  const active = activeCount > 0;
  const hero = rows[0]!;
  const expiresAt = active ? nowMs + RUNNING_LIFETIME_MS : nowMs + TERMINAL_LIFETIME_MS;
  const fields: Record<string, string> = {
    active: active ? "true" : "false",
    activity_phase: hero.phase,
    activity_active_count: String(activeCount),
    activity_attention_count: String(attentionCount),
    activity_path: hero.deepLink,
    activity_expires_at: String(expiresAt),
  };
  for (const [index, row] of rows.slice(0, MAX_ACTIVITY_LINES).entries()) {
    const status = STATUS_LABEL_FOR_PHASE[row.phase];
    const title = sanitizeLinePart(row.threadTitle) || "Thread";
    const project = sanitizeLinePart(row.projectTitle);
    fields[`activity_line_${index}`] = `${status}\t${title}\t${project}`;
  }
  return fields;
}

function activityFingerprint(
  rows: ReadonlyArray<AgentAwarenessState>,
  liveActivitiesEnabled: boolean,
): string {
  if (!liveActivitiesEnabled || rows.length === 0) return "empty";
  return rows
    .slice(0, MAX_ACTIVITY_LINES)
    .map((row) => `${row.environmentId}:${row.threadId}:${row.phase}:${row.threadTitle}`)
    .join("|");
}

/**
 * Tracks live thread transitions across connected environments and produces Android
 * `T3AgentNotifications.receiveLocal` payloads for alerts and ongoing Live Updates.
 */
export function createAndroidLocalNotificationTracker() {
  const seededEnvironments = new Set<EnvironmentId>();
  const priorByThread = new Map<string, PriorThreadState>();
  const recentTerminalByThread = new Map<
    string,
    { readonly state: AgentAwarenessState; readonly expiresAtMs: number }
  >();
  let lastActivityFingerprint = "empty";
  let lastEmittedMs = 0;

  const nextTimestamp = (nowMs: number): string => {
    const next = Math.max(nowMs, lastEmittedMs + 1);
    lastEmittedMs = next;
    return String(next);
  };

  return {
    reset(): void {
      seededEnvironments.clear();
      priorByThread.clear();
      recentTerminalByThread.clear();
      lastActivityFingerprint = "empty";
    },

    observe(input: AndroidLocalNotificationSnapshotInput): ReadonlyArray<Record<string, string>> {
      const {
        threads,
        projectTitlesByKey,
        liveEnvironmentIds,
        notificationsOnlyWhenNeeded,
        liveActivitiesEnabled,
        nowMs,
      } = input;

      for (const envId of seededEnvironments) {
        if (!liveEnvironmentIds.has(envId)) {
          seededEnvironments.delete(envId);
          for (const key of priorByThread.keys()) {
            if (key.startsWith(`${envId}:`)) priorByThread.delete(key);
          }
        }
      }

      for (const [key, entry] of recentTerminalByThread) {
        if (entry.expiresAtMs <= nowMs) recentTerminalByThread.delete(key);
      }

      const alertKinds = resolveThreadAlertKinds(notificationsOnlyWhenNeeded);
      const nextPriorByEnv = new Map<EnvironmentId, Map<string, PriorThreadState>>();
      for (const envId of liveEnvironmentIds) {
        nextPriorByEnv.set(envId, new Map());
      }

      const activeStates: AgentAwarenessState[] = [];
      const alerts: PendingAlert[] = [];

      for (const thread of threads) {
        if (!liveEnvironmentIds.has(thread.environmentId)) continue;
        if (thread.archivedAt !== null || thread.deletedAt !== null) continue;
        if (isSnoozedAt(thread, nowMs)) continue;

        const projectKey = `${thread.environmentId}:${thread.projectId}`;
        const projectTitle = projectTitlesByKey.get(projectKey) ?? "";
        const subagentRequest =
          thread.pendingSubagentRequest == null
            ? null
            : {
                requestId: `${thread.pendingSubagentRequest}:${thread.updatedAt}`,
                updatedAt: thread.source.updatedAt,
                waitsForInput: thread.pendingSubagentRequest === "user_input",
              };

        const state = projectThreadAwarenessV2({
          environmentId: thread.environmentId,
          project: { title: projectTitle },
          thread: thread.source,
          pendingSubagentRequest: subagentRequest,
        });

        const key = threadScopedKey(thread.environmentId, thread.id);
        const envNext = nextPriorByEnv.get(thread.environmentId)!;
        const wasSeeded = seededEnvironments.has(thread.environmentId);
        const prior = priorByThread.get(key);

        if (state === null) {
          recentTerminalByThread.delete(key);
          continue;
        }

        const waitKey = waitIdentityFor(thread);
        envNext.set(key, { phase: state.phase, waitKey });

        if (isActivePhase(state.phase)) {
          recentTerminalByThread.delete(key);
          activeStates.push(state);
        }

        if (!wasSeeded) continue;

        let shouldAlert = false;
        if (state.phase === "waiting_for_approval") {
          shouldAlert =
            alertKinds.notifyOnApproval &&
            (prior?.phase !== "waiting_for_approval" || prior.waitKey !== waitKey);
        } else if (state.phase === "waiting_for_input") {
          shouldAlert =
            alertKinds.notifyOnInput &&
            (prior?.phase !== "waiting_for_input" || prior.waitKey !== waitKey);
        } else if (state.phase === "completed") {
          const movedFromActive = prior !== undefined && isActivePhase(prior.phase);
          if (movedFromActive) {
            recentTerminalByThread.set(key, {
              state,
              expiresAtMs: nowMs + TERMINAL_LIFETIME_MS,
            });
            shouldAlert = alertKinds.notifyOnCompletion;
          }
        } else if (state.phase === "failed") {
          const movedFromActive = prior !== undefined && isActivePhase(prior.phase);
          if (movedFromActive) {
            recentTerminalByThread.set(key, {
              state,
              expiresAtMs: nowMs + TERMINAL_LIFETIME_MS,
            });
            shouldAlert = alertKinds.notifyOnFailure;
          }
        }

        if (shouldAlert) {
          alerts.push({
            alertId: `${key}:${state.phase}:${waitKey ?? state.updatedAt}`,
            title: alertTitleFor(state),
            body: alertBodyFor(state),
            path: state.deepLink,
            group: key,
          });
        }
      }

      for (const [envId, envNext] of nextPriorByEnv) {
        for (const key of priorByThread.keys()) {
          if (key.startsWith(`${envId}:`) && !envNext.has(key)) {
            priorByThread.delete(key);
          }
        }
        for (const [key, value] of envNext) {
          priorByThread.set(key, value);
        }
        seededEnvironments.add(envId);
      }

      const activityRows: AgentAwarenessState[] = [
        ...activeStates,
        ...[...recentTerminalByThread.values()].map((entry) => entry.state),
      ].sort((left, right) => {
        const prio = PHASE_PRIORITY[left.phase] - PHASE_PRIORITY[right.phase];
        if (prio !== 0) return prio;
        return right.updatedAt.localeCompare(left.updatedAt);
      });

      const fingerprint = activityFingerprint(activityRows, liveActivitiesEnabled);
      const activityChanged = fingerprint !== lastActivityFingerprint;
      if (!activityChanged && alerts.length === 0) {
        return [];
      }
      lastActivityFingerprint = fingerprint;

      const baseActivity = buildActivityFields(activityRows, nowMs, liveActivitiesEnabled);
      if (alerts.length === 0) {
        return [{ t3_kind: "agent_activity", updated_at: nextTimestamp(nowMs), ...baseActivity }];
      }

      return alerts.map((alert) => ({
        t3_kind: "agent_activity",
        updated_at: nextTimestamp(nowMs),
        ...baseActivity,
        alert_id: alert.alertId,
        alert_title: alert.title,
        alert_body: alert.body,
        alert_path: alert.path,
        alert_group: alert.group,
      }));
    },
  };
}
