import {
  createLocalAgentActivity,
  type LocalAgentActivityInput,
} from "@t3tools/client-runtime/state/local-agent-activity";
import type { AgentAwarenessPhase, AgentAwarenessState } from "@t3tools/shared/agentAwareness";

const RUNNING_LIFETIME_MS = 2 * 60 * 60 * 1000;
const MAX_ACTIVITY_LINES = 5;

const STATUS_LABEL_FOR_PHASE: Readonly<Record<AgentAwarenessPhase, string>> = {
  starting: "Connecting",
  running: "Working",
  waiting_for_approval: "Approval",
  waiting_for_input: "Input",
  stale: "Waiting",
  completed: "Done",
  failed: "Failed",
};

export interface AndroidLocalNotificationSnapshotInput extends LocalAgentActivityInput {
  readonly liveActivitiesEnabled: boolean;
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

type Activity = ReturnType<ReturnType<typeof createLocalAgentActivity>["observe"]>;

function activityView(activity: Activity, enabled: boolean) {
  const hero = activity.rows[0];
  if (!enabled || !hero) return null;
  return {
    active: activity.activeCount > 0,
    activeCount: activity.activeCount,
    attentionCount: activity.attentionCount,
    phase: hero.phase,
    path: hero.deepLink,
    lines: activity.rows.slice(0, MAX_ACTIVITY_LINES).map((row) => ({
      environmentId: row.environmentId,
      threadId: row.threadId,
      phase: row.phase,
      text: [
        STATUS_LABEL_FOR_PHASE[row.phase],
        sanitizeLinePart(row.threadTitle) || "Thread",
        sanitizeLinePart(row.projectTitle),
      ].join("\t"),
    })),
  };
}

function activityFields(
  view: ReturnType<typeof activityView>,
  nowMs: number,
  terminalDeadline: number | null,
) {
  const fields: Record<string, string> = {
    active: String(view?.active ?? false),
    activity_expires_at: String(
      view?.active ? nowMs + RUNNING_LIFETIME_MS : view ? terminalDeadline : 0,
    ),
  };
  if (view) {
    fields.activity_phase = view.phase;
    fields.activity_active_count = String(view.activeCount);
    fields.activity_attention_count = String(view.attentionCount);
    fields.activity_path = view.path;
    for (const [index, line] of view.lines.entries()) fields[`activity_line_${index}`] = line.text;
  }
  return fields;
}

export function createAndroidLocalNotificationTracker() {
  const activity = createLocalAgentActivity();
  let previous: string | null = null;
  let lastEmittedMs = 0;

  return {
    nextDeadlineMs: activity.nextDeadlineMs,
    reset() {
      activity.reset();
      previous = null;
    },
    invalidateView() {
      previous = "";
    },
    observe(input: AndroidLocalNotificationSnapshotInput): ReadonlyArray<Record<string, string>> {
      const snapshot = activity.observe(input);
      const view = activityView(snapshot, input.liveActivitiesEnabled);
      const fingerprint = view === null ? null : JSON.stringify(view);
      if (fingerprint === previous && snapshot.alerts.length === 0) return [];
      previous = fingerprint;
      const fields = activityFields(view, input.nowMs, snapshot.terminalDeadline);
      const payload = () => {
        lastEmittedMs = Math.max(input.nowMs, lastEmittedMs + 1);
        return { t3_kind: "agent_activity", updated_at: String(lastEmittedMs), ...fields };
      };
      if (!snapshot.alerts.length) return [payload()];
      return snapshot.alerts.map(({ id, state, key }) => ({
        ...payload(),
        alert_id: id,
        alert_title: state.headline,
        alert_body: alertBodyFor(state),
        alert_path: state.deepLink,
        alert_group: key,
      }));
    },
  };
}
