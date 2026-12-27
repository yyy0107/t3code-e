import {
  presentThreadShell,
  type EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/models";
import { previewThreads } from "@t3tools/client-runtime/thread-row-preview-threads";
import {
  EnvironmentId,
  ProjectId,
  RuntimeRequestId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import { createAndroidLocalNotificationTracker } from "./androidLocalNotifications.ts";

const base = previewThreads({
  environmentId: EnvironmentId.make("env-1"),
  providerInstanceId: ProviderInstanceId.make("codex"),
  now: Date.parse("2026-12-27T04:00:00Z"),
  random: null,
})[0]!.thread.source;

function makeThreadShell(overrides: {
  readonly environmentId?: string;
  readonly id?: string;
  readonly projectId?: string;
  readonly title?: string;
  readonly status?: "idle" | "running" | "completed" | "failed";
  readonly pendingApprovalId?: string | null;
  readonly pendingInputId?: string | null;
  readonly updatedAtIso?: string;
  readonly snoozedAt?: string;
  readonly snoozedUntil?: string;
}): EnvironmentThreadShell {
  const updatedAt = DateTime.makeUnsafe(overrides.updatedAtIso ?? "2026-12-27T04:00:00.000Z");
  const status = overrides.status ?? "idle";
  const requestId = overrides.pendingApprovalId ?? overrides.pendingInputId;
  return presentThreadShell(EnvironmentId.make(overrides.environmentId ?? "env-1"), {
    ...base,
    id: ThreadId.make(overrides.id ?? "thread-1"),
    projectId: ProjectId.make(overrides.projectId ?? "proj-1"),
    title: overrides.title ?? "Fix build",
    status,
    activeRunId: status === "running" ? base.latestRunId : null,
    latestRunCompletedAt: status === "failed" || status === "completed" ? updatedAt : null,
    pendingRuntimeRequest: requestId
      ? {
          id: RuntimeRequestId.make(requestId),
          kind: overrides.pendingApprovalId ? "dynamic_tool_call" : "user_input",
          createdAt: updatedAt,
        }
      : null,
    snoozedAt: overrides.snoozedAt ? DateTime.makeUnsafe(overrides.snoozedAt) : null,
    snoozedUntil: overrides.snoozedUntil ? DateTime.makeUnsafe(overrides.snoozedUntil) : null,
    updatedAt,
  });
}

describe("createAndroidLocalNotificationTracker", () => {
  const envId = EnvironmentId.make("env-1");
  const liveEnvironmentIds = new Set<EnvironmentId>([envId]);
  const projectTitlesByKey = new Map([["env-1:proj-1", "t3code"]]);

  it("refreshes hidden totals and visible projects once without replaying alerts", () => {
    const tracker = createAndroidLocalNotificationTracker();
    const threads = Array.from({ length: 8 }, (_, index) =>
      makeThreadShell({ id: `t-${index}`, pendingInputId: `q-${index}` }),
    );
    const input = {
      threads,
      projectTitlesByKey,
      liveEnvironmentIds,
      notificationsOnlyWhenNeeded: true,
      liveActivitiesEnabled: true,
      nowMs: 1_000,
    };
    const initial = tracker.observe(input);
    expect(initial).toMatchObject([{ activity_active_count: "8", activity_attention_count: "8" }]);
    expect(initial[0]).not.toHaveProperty("activity_line_5");
    expect(initial[0]).not.toHaveProperty("alert_id");
    expect(tracker.observe({ ...input, nowMs: 2_000 })).toEqual([]);

    const six = { ...input, threads: threads.slice(0, 6), nowMs: 2_000 };
    const removed = tracker.observe(six);
    expect(removed).toMatchObject([{ activity_active_count: "6", activity_attention_count: "6" }]);
    expect(removed[0]).not.toHaveProperty("alert_id");
    const running = {
      ...six,
      threads: [...threads.slice(0, 5), makeThreadShell({ id: "t-5", status: "running" })],
    };
    const cleared = tracker.observe(running);
    expect(cleared).toMatchObject([
      { activity_active_count: "6", activity_attention_count: "5", updated_at: "2001" },
    ]);
    expect(cleared[0]).not.toHaveProperty("alert_id");

    const renamed = {
      ...running,
      projectTitlesByKey: new Map([["env-1:proj-1", "工具|A\nB"]]),
    };
    const update = tracker.observe(renamed);
    expect(update).toMatchObject([
      { activity_line_0: "Input\tFix build\t工具|A B", updated_at: "2002" },
    ]);
    expect(update[0]).not.toHaveProperty("alert_id");
    expect(tracker.observe(renamed)).toEqual([]);
    const disabled = { ...renamed, liveActivitiesEnabled: false };
    expect(tracker.observe(disabled)).toEqual([
      { t3_kind: "agent_activity", updated_at: "2003", active: "false", activity_expires_at: "0" },
    ]);
    expect(tracker.observe(disabled)).toEqual([]);
    expect(tracker.observe({ ...six, liveActivitiesEnabled: false })).toMatchObject([
      { active: "false", alert_path: "/threads/env-1/t-5" },
    ]);
  });

  const snapshot = {
    projectTitlesByKey,
    liveEnvironmentIds,
    notificationsOnlyWhenNeeded: false,
    liveActivitiesEnabled: true,
    nowMs: Date.parse("2026-12-27T04:01:00Z"),
  };

  it("observes hidden runs so a failure wakes and alerts once, but a late success stays silent", () => {
    const tracker = createAndroidLocalNotificationTracker();
    const snooze = { snoozedAt: "2026-12-27T04:00:00Z", snoozedUntil: "2026-12-27T05:00:00Z" };
    const run = makeThreadShell({ ...snooze, status: "running" });
    const failed = makeThreadShell({
      ...snooze,
      status: "failed",
      updatedAtIso: "2026-12-27T04:05:00Z",
    });
    const late = makeThreadShell({
      ...snooze,
      id: "late",
      status: "completed",
      updatedAtIso: "2026-12-27T04:06:00Z",
    });
    const other = makeThreadShell({ ...snooze, id: "late", status: "running" });
    expect(tracker.observe({ ...snapshot, threads: [run, other] })).toEqual([]);
    const input = {
      ...snapshot,
      threads: [failed, other],
      nowMs: Date.parse("2026-12-27T04:07:00Z"),
    };
    expect(tracker.observe(input)).toMatchObject([
      { activity_phase: "failed", alert_path: "/threads/env-1/thread-1" },
    ]);
    expect(tracker.observe(input)).toEqual([]);
    expect(
      tracker.observe({ ...snapshot, threads: [late], nowMs: Date.parse(snooze.snoozedUntil) }),
    ).toEqual([
      {
        t3_kind: "agent_activity",
        active: "false",
        activity_expires_at: "0",
        updated_at: String(Date.parse(snooze.snoozedUntil)),
      },
    ]);
  });

  it("updates counts below the five-line preview and never repeats an alert for a rename", () => {
    const tracker = createAndroidLocalNotificationTracker();
    const first = Array.from({ length: 5 }, (_, i) =>
      makeThreadShell({ id: String(i), status: "running", pendingApprovalId: String(i) }),
    );
    const sixth = makeThreadShell({ status: "running", updatedAtIso: "2026-12-27T03:59:00Z" });
    const waiting = makeThreadShell({
      status: "running",
      updatedAtIso: "2026-12-27T03:59:00Z",
      pendingInputId: "ask",
    });
    const frames = [first, [...first, sixth], [...first, waiting], [...first, sixth], first];
    const payloads = frames.flatMap((threads) => tracker.observe({ ...snapshot, threads }));
    expect(
      payloads.map((p) => [p.activity_active_count, p.activity_attention_count, p.alert_path]),
    ).toEqual([
      ["5", "5", undefined],
      ["6", "5", undefined],
      ["6", "6", "/threads/env-1/thread-1"],
      ["6", "5", undefined],
      ["5", "5", undefined],
    ]);
    for (const [i, payload] of payloads.entries()) {
      expect(payload.updated_at).toBe(String(snapshot.nowMs + i));
      expect(payload.activity_path).toBe("/threads/env-1/0");
      expect(payload.activity_line_4).toBe("Approval\tFix build\tt3code");
      expect(payload.activity_line_5).toBeUndefined();
    }
    const rename = {
      ...snapshot,
      threads: first,
      projectTitlesByKey: new Map([["env-1:proj-1", "New\tname"]]),
    };
    const [changed] = tracker.observe(rename);
    expect(changed?.activity_line_0).toBe("Approval\tFix build\tNew name");
    expect(changed?.alert_id).toBeUndefined();
    expect(tracker.observe({ ...rename, nowMs: snapshot.nowMs + 1000 })).toEqual([]);
    expect(tracker.observe({ ...rename, liveActivitiesEnabled: false })).toMatchObject([
      { activity_expires_at: "0" },
    ]);
    expect(tracker.observe({ ...rename, liveActivitiesEnabled: false })).toEqual([]);
  });

  it("restores an old question silently at its deadline and reseeds only disconnected environments", () => {
    const tracker = createAndroidLocalNotificationTracker();
    const snooze = { snoozedAt: "2026-12-27T04:00:00Z", snoozedUntil: "2026-12-27T05:00:00Z" };
    const question = makeThreadShell({ ...snooze, pendingInputId: "q", status: "running" });
    expect(tracker.observe({ ...snapshot, threads: [question] })).toEqual([]);
    const nowMs = Date.parse(snooze.snoozedUntil);
    expect(tracker.nextDeadlineMs()).toBe(nowMs);
    const [wake] = tracker.observe({ ...snapshot, threads: [question], nowMs });
    expect(wake?.activity_attention_count).toBe("1");
    expect(wake?.alert_id).toBeUndefined();
    expect(tracker.nextDeadlineMs()).toBeNull();
    const other = makeThreadShell({ environmentId: "env-2", status: "running" });
    const both = new Set([envId, other.environmentId]);
    tracker.observe({
      ...snapshot,
      liveEnvironmentIds: new Set([other.environmentId]),
      threads: [question, other],
      nowMs,
    });
    const failed = makeThreadShell({ environmentId: "env-2", status: "failed" });
    const reconnected = {
      ...snapshot,
      liveEnvironmentIds: both,
      threads: [question, failed],
      nowMs,
    };
    expect(tracker.observe(reconnected)).toMatchObject([{ alert_path: "/threads/env-2/thread-1" }]);
    expect(tracker.nextDeadlineMs()).toBe(nowMs + 300_000);
    const [removed] = tracker.observe({ ...reconnected, threads: [question] });
    expect(removed?.activity_line_1).toBeUndefined();
    expect(tracker.nextDeadlineMs()).toBeNull();
  });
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
