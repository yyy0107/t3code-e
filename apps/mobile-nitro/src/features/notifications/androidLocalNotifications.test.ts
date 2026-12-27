import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import { createAndroidLocalNotificationTracker } from "./androidLocalNotifications.ts";

function makeThreadShell(overrides: {
  readonly environmentId?: string;
  readonly id?: string;
  readonly projectId?: string;
  readonly title?: string;
  readonly status?: "idle" | "running" | "completed" | "failed";
  readonly pendingApprovalId?: string | null;
  readonly pendingInputId?: string | null;
  readonly updatedAtIso?: string;
}): EnvironmentThreadShell {
  const environmentId = (overrides.environmentId ?? "env-1") as EnvironmentId;
  const id = (overrides.id ?? "thread-1") as ThreadId;
  const projectId = (overrides.projectId ?? "proj-1") as ProjectId;
  const updatedAtIso = overrides.updatedAtIso ?? "2026-12-27T04:00:00.000Z";
  const status = overrides.status ?? "idle";
  const pendingRuntimeRequest = overrides.pendingApprovalId
    ? {
        id: overrides.pendingApprovalId,
        kind: "command_approval",
        userOnly: false,
      }
    : overrides.pendingInputId
      ? {
          id: overrides.pendingInputId,
          kind: "user_input",
          userOnly: true,
        }
      : null;

  const source = {
    id,
    projectId,
    title: overrides.title ?? "Fix build",
    status,
    activityRunStatus: status === "running" ? "running" : null,
    delegatedFrom: null,
    lineage: { relationshipToParent: null, parentThreadId: null, sideChat: false },
    latestRunBackgroundWake: false,
    latestRunQuiet: false,
    latestRunStopRequested: false,
    modelSelection: { provider: "codex", model: "gpt-5" },
    pendingBackgroundTasks: [],
    pendingRuntimeRequest,
    settledOverride: null,
    updatedAt: DateTime.makeUnsafe(updatedAtIso),
  } as unknown as EnvironmentThreadShell["source"];

  return {
    environmentId,
    id,
    projectId,
    title: source.title,
    archivedAt: null,
    deletedAt: null,
    snoozedUntil: null,
    updatedAt: updatedAtIso,
    pendingBackgroundTasks: [],
    pendingSubagentRequest: null,
    source,
  } as unknown as EnvironmentThreadShell;
}

describe("createAndroidLocalNotificationTracker", () => {
  const envId = "env-1" as EnvironmentId;
  const liveEnvironmentIds = new Set<EnvironmentId>([envId]);
  const projectTitlesByKey = new Map([["env-1:proj-1", "t3code"]]);

  it("baselines existing threads without firing alerts, then alerts on approval and completion", () => {
    const tracker = createAndroidLocalNotificationTracker();

    // First live snapshot: already completed thread should not alert, running thread starts ongoing card.
    const initial = tracker.observe({
      threads: [
        makeThreadShell({ id: "t-done", title: "Old task", status: "completed" }),
        makeThreadShell({ id: "t-run", title: "Active task", status: "running" }),
      ],
      projectTitlesByKey,
      liveEnvironmentIds,
      notificationsOnlyWhenNeeded: false,
      liveActivitiesEnabled: true,
      nowMs: 1_000,
    });
    expect(initial).toHaveLength(1);
    expect(initial[0]?.alert_id).toBeUndefined();
    expect(initial[0]?.active).toBe("true");
    expect(initial[0]?.activity_line_0).toBe("Working\tActive task\tt3code");

    // Transition into waiting_for_approval fires an alert and updates the ongoing card.
    const approval = tracker.observe({
      threads: [
        makeThreadShell({ id: "t-done", title: "Old task", status: "completed" }),
        makeThreadShell({
          id: "t-run",
          title: "Active task",
          status: "running",
          pendingApprovalId: "req-1",
        }),
      ],
      projectTitlesByKey,
      liveEnvironmentIds,
      notificationsOnlyWhenNeeded: false,
      liveActivitiesEnabled: true,
      nowMs: 2_000,
    });
    expect(approval).toHaveLength(1);
    expect(approval[0]?.alert_title).toBe("Approval needed");
    expect(approval[0]?.alert_body).toBe("Active task · t3code");
    expect(approval[0]?.alert_path).toBe("/threads/env-1/t-run");
    expect(approval[0]?.activity_phase).toBe("waiting_for_approval");

    // Transition to completed alerts when notificationsOnlyWhenNeeded is false.
    const completed = tracker.observe({
      threads: [
        makeThreadShell({ id: "t-done", title: "Old task", status: "completed" }),
        makeThreadShell({ id: "t-run", title: "Active task", status: "completed" }),
      ],
      projectTitlesByKey,
      liveEnvironmentIds,
      notificationsOnlyWhenNeeded: false,
      liveActivitiesEnabled: true,
      nowMs: 3_000,
    });
    expect(completed).toHaveLength(1);
    expect(completed[0]?.alert_title).toBe("Agent finished");
    expect(completed[0]?.active).toBe("false");
  });

  it("suppresses completion alerts when notificationsOnlyWhenNeeded is true", () => {
    const tracker = createAndroidLocalNotificationTracker();

    tracker.observe({
      threads: [makeThreadShell({ id: "t-1", status: "running" })],
      projectTitlesByKey,
      liveEnvironmentIds,
      notificationsOnlyWhenNeeded: true,
      liveActivitiesEnabled: false,
      nowMs: 1_000,
    });

    const completed = tracker.observe({
      threads: [makeThreadShell({ id: "t-1", status: "completed" })],
      projectTitlesByKey,
      liveEnvironmentIds,
      notificationsOnlyWhenNeeded: true,
      liveActivitiesEnabled: false,
      nowMs: 2_000,
    });
    expect(completed).toEqual([]);
  });
});
