import { EnvironmentId, RunId, RuntimeRequestId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import { scopeThreadRef, scopedThreadKey } from "../environment/scoped.ts";
import { threadKey } from "./entities.ts";
import { presentThreadShell, type EnvironmentThreadShell } from "./models.ts";
import { v2ThreadShell } from "./orchestrationV2TestFixtures.ts";
import {
  SIDEBAR_CHILD_DEFAULT_VISIBLE_LIMIT,
  buildSidebarChildThreadsByParent,
  classifySidebarChildKind,
  isParentChildrenCollapsedByDefault,
  resolveParentChildPresentation,
  sidebarParentCollapseStorageKey,
  toggleSidebarParentCollapseKey,
} from "./sidebarChildThreads.ts";

const envA = EnvironmentId.make("env-a");
const envB = EnvironmentId.make("env-b");

function makeShell(
  id: string,
  options: {
    readonly environmentId?: EnvironmentId | undefined;
    readonly source?: Partial<OrchestrationV2ThreadShell> | undefined;
    readonly overrides?: Partial<EnvironmentThreadShell> | undefined;
  } = {},
): EnvironmentThreadShell {
  const threadId = ThreadId.make(id);
  const environmentId = options.environmentId ?? envA;
  const raw: OrchestrationV2ThreadShell = {
    ...v2ThreadShell,
    id: threadId,
    title: id,
    lineage: {
      rootThreadId: threadId,
      parentThreadId: null,
      relationshipToParent: null,
    },
    ...options.source,
  };
  return {
    ...presentThreadShell(environmentId, raw),
    ...options.overrides,
  };
}

function makeSubagent(
  id: string,
  parentId: string,
  options: {
    readonly environmentId?: EnvironmentId;
    readonly rootId?: string;
    readonly providerNative?: boolean;
    readonly updatedAt?: string;
    readonly source?: Partial<OrchestrationV2ThreadShell>;
    readonly overrides?: Partial<EnvironmentThreadShell>;
  } = {},
): EnvironmentThreadShell {
  const updatedAt = options.updatedAt
    ? DateTime.makeUnsafe(options.updatedAt)
    : v2ThreadShell.updatedAt;
  return makeShell(id, {
    environmentId: options.environmentId,
    source: {
      creationSource: options.providerNative ? "provider" : "mcp",
      lineage: {
        rootThreadId: ThreadId.make(options.rootId ?? parentId),
        parentThreadId: ThreadId.make(parentId),
        relationshipToParent: "subagent",
      },
      updatedAt,
      ...options.source,
    },
    overrides: options.overrides,
  });
}

function makeSideChat(
  id: string,
  parentId: string,
  options: {
    readonly environmentId?: EnvironmentId;
    readonly updatedAt?: string;
    readonly source?: Partial<OrchestrationV2ThreadShell>;
    readonly overrides?: Partial<EnvironmentThreadShell>;
  } = {},
): EnvironmentThreadShell {
  const updatedAt = options.updatedAt
    ? DateTime.makeUnsafe(options.updatedAt)
    : v2ThreadShell.updatedAt;
  return makeShell(id, {
    environmentId: options.environmentId,
    source: {
      lineage: {
        rootThreadId: ThreadId.make(parentId),
        parentThreadId: ThreadId.make(parentId),
        relationshipToParent: "fork",
        sideChat: true,
      },
      updatedAt,
      ...options.source,
    },
    overrides: options.overrides,
  });
}

function keyOf(thread: Pick<EnvironmentThreadShell, "environmentId" | "id">): string {
  return scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
}

describe("classifySidebarChildKind", () => {
  it("classifies side chats, subagents, provider subagents, delegated tasks, and listed threads", () => {
    const root = makeShell("root");
    const fork = makeShell("fork", {
      source: {
        lineage: {
          rootThreadId: root.id,
          parentThreadId: root.id,
          relationshipToParent: "fork",
        },
      },
    });
    const sideChat = makeSideChat("side-chat", "root");
    const orphanSideChat = makeShell("orphan-side-chat", {
      source: {
        lineage: {
          rootThreadId: ThreadId.make("orphan-side-chat"),
          parentThreadId: null,
          relationshipToParent: null,
          sideChat: true,
        },
      },
    });
    const subagent = makeSubagent("sub", "root");
    const providerSubagent = makeSubagent("provider-sub", "root", { providerNative: true });
    const delegated = makeShell("delegated", {
      environmentId: envB,
      source: {
        delegatedFrom: { environmentId: envA, threadId: root.id, title: "Root" },
      },
    });
    const workflowStep = makeShell("wf-step", {
      source: {
        lineage: {
          rootThreadId: root.id,
          parentThreadId: root.id,
          relationshipToParent: null,
          workflowStep: true,
        },
      },
    });

    expect(classifySidebarChildKind(root)).toBeNull();
    expect(classifySidebarChildKind(fork)).toBeNull();
    expect(classifySidebarChildKind(orphanSideChat)).toBeNull();
    expect(classifySidebarChildKind(workflowStep)).toBeNull();
    expect(classifySidebarChildKind(sideChat)).toBe("side-chat");
    expect(classifySidebarChildKind(subagent)).toBe("subagent");
    expect(classifySidebarChildKind(providerSubagent)).toBe("provider-subagent");
    expect(classifySidebarChildKind(delegated)).toBe("subagent");

    // Also supports passing top-level creationSource directly.
    expect(
      classifySidebarChildKind({
        lineage: {
          rootThreadId: root.id,
          parentThreadId: root.id,
          relationshipToParent: "subagent",
        },
        creationSource: "provider",
        delegatedFrom: null,
      }),
    ).toBe("provider-subagent");
  });
});

describe("buildSidebarChildThreadsByParent", () => {
  it("groups direct children and flattens nested sub-subagents under the nearest listed ancestor", () => {
    const root = makeShell("root");
    const sub1 = makeSubagent("sub-1", "root");
    const sub2 = makeSubagent("sub-2", "sub-1", { rootId: "root" });
    const sub3 = makeSubagent("sub-3", "sub-2", { rootId: "root" });
    const sideChat = makeSideChat("side-1", "root");
    const sideChatSub = makeSubagent("side-sub", "side-1", { rootId: "root" });
    const fork = makeShell("fork-1", {
      source: {
        lineage: {
          rootThreadId: root.id,
          parentThreadId: root.id,
          relationshipToParent: "fork",
        },
      },
    });
    const forkSub = makeSubagent("fork-sub", "fork-1", { rootId: "root" });

    const byParent = buildSidebarChildThreadsByParent([
      root,
      sub1,
      sub2,
      sub3,
      sideChat,
      sideChatSub,
      fork,
      forkSub,
    ]);

    expect(byParent.get(keyOf(root))?.map((thread) => thread.id)).toEqual([
      sub1.id,
      sub2.id,
      sub3.id,
      sideChat.id,
      sideChatSub.id,
    ]);
    expect(byParent.get(keyOf(fork))?.map((thread) => thread.id)).toEqual([forkSub.id]);
    expect(byParent.size).toBe(2);
  });

  it("skips archived children, children of archived roots, orphans, workflow steps, and cycles", () => {
    const root = makeShell("root");
    const archivedChild = makeSubagent("archived-child", "root", {
      source: { archivedAt: DateTime.makeUnsafe("2026-06-20T01:00:00.000Z") },
    });
    const archivedIntermediate = makeSubagent("archived-mid", "root", {
      source: { archivedAt: DateTime.makeUnsafe("2026-06-20T01:00:00.000Z") },
    });
    const livingGrandchild = makeSubagent("living-grandchild", "archived-mid", { rootId: "root" });

    const archivedRoot = makeShell("archived-root", {
      source: { archivedAt: DateTime.makeUnsafe("2026-06-20T01:00:00.000Z") },
    });
    const childOfArchivedRoot = makeSubagent("child-of-archived-root", "archived-root");
    const orphan = makeSubagent("orphan", "missing-parent");
    const selfCycle = makeSubagent("self-cycle", "self-cycle");
    const cycleA = makeSubagent("cycle-a", "cycle-b");
    const cycleB = makeSubagent("cycle-b", "cycle-a");
    const workflowStep = makeShell("workflow-step", {
      source: {
        lineage: {
          rootThreadId: root.id,
          parentThreadId: root.id,
          relationshipToParent: null,
          workflowStep: true,
        },
      },
    });

    const byParent = buildSidebarChildThreadsByParent([
      root,
      archivedChild,
      archivedIntermediate,
      livingGrandchild,
      archivedRoot,
      childOfArchivedRoot,
      orphan,
      selfCycle,
      cycleA,
      cycleB,
      workflowStep,
    ]);

    expect(byParent.get(keyOf(root))?.map((thread) => thread.id)).toEqual([livingGrandchild.id]);
    expect(byParent.has(keyOf(archivedRoot))).toBe(false);
    expect(byParent.size).toBe(1);
  });

  it("handles cross-environment delegated tasks based on delegatedUnderParent", () => {
    const root = makeShell("root", { environmentId: envA });
    const delegated = makeShell("delegated", {
      environmentId: envB,
      source: {
        delegatedFrom: { environmentId: envA, threadId: root.id, title: "Root" },
      },
    });
    const delegatedSub = makeSubagent("delegated-sub", "delegated", { environmentId: envB });

    // Without delegatedUnderParent: delegated stays listed, so delegatedSub groups under delegated.
    const withoutSet = buildSidebarChildThreadsByParent([root, delegated, delegatedSub]);
    expect(withoutSet.has(keyOf(root))).toBe(false);
    expect(withoutSet.get(keyOf(delegated))?.map((thread) => thread.id)).toEqual([delegatedSub.id]);

    // With delegatedUnderParent: both delegated and its nested subagent flatten under root.
    const underParent = new Set([threadKey({ environmentId: envB, threadId: delegated.id })]);
    const withSet = buildSidebarChildThreadsByParent([root, delegated, delegatedSub], underParent);
    expect(withSet.get(keyOf(root))?.map((thread) => thread.id)).toEqual([
      delegated.id,
      delegatedSub.id,
    ]);
    expect(withSet.has(keyOf(delegated))).toBe(false);
  });
});

describe("collapse helpers", () => {
  it("defaults snoozed and settled parents to collapsed and scopes their storage keys", () => {
    expect(isParentChildrenCollapsedByDefault("pinned")).toBe(false);
    expect(isParentChildrenCollapsedByDefault("active")).toBe(false);
    expect(isParentChildrenCollapsedByDefault("working")).toBe(false);
    expect(isParentChildrenCollapsedByDefault("snoozed")).toBe(true);
    expect(isParentChildrenCollapsedByDefault("settled")).toBe(true);

    expect(sidebarParentCollapseStorageKey("active", "env-a:p1")).toBe("env-a:p1");
    expect(sidebarParentCollapseStorageKey("pinned", "env-a:p1")).toBe("env-a:p1");
    expect(sidebarParentCollapseStorageKey("working", "env-a:p1")).toBe("env-a:p1");
    expect(sidebarParentCollapseStorageKey("snoozed", "env-a:p1")).toBe("snoozed:env-a:p1");
    expect(sidebarParentCollapseStorageKey("settled", "env-a:p1")).toBe("settled:env-a:p1");
  });

  it("toggles storage keys immutably and bounds storage by maxEntries", () => {
    const initial: ReadonlyArray<string> = ["env-a:p1", "env-a:p2"];
    const added = toggleSidebarParentCollapseKey(initial, "settled", "env-a:p3", 3);
    expect(added).toEqual(["env-a:p1", "env-a:p2", "settled:env-a:p3"]);
    expect(initial).toEqual(["env-a:p1", "env-a:p2"]);

    const bounded = toggleSidebarParentCollapseKey(added, "active", "env-a:p4", 3);
    expect(bounded).toEqual(["env-a:p2", "settled:env-a:p3", "env-a:p4"]);

    const removed = toggleSidebarParentCollapseKey(bounded, "settled", "env-a:p3", 3);
    expect(removed).toEqual(["env-a:p2", "env-a:p4"]);

    expect(toggleSidebarParentCollapseKey(initial, "active", "env-a:p9", 0)).toEqual([]);
  });
});

describe("resolveParentChildPresentation", () => {
  const parent = makeShell("parent");
  const parentKey = keyOf(parent);

  it("orders auto-expanded children by tier (attention, active subagent, side-chat/forced) then activity desc", () => {
    const attentionFailed = makeSubagent("attn-failed", "parent", {
      updatedAt: "2026-06-20T01:00:00.000Z",
      source: {
        status: "failed",
        latestRunId: RunId.make("run-fail"),
        latestRunCompletedAt: DateTime.makeUnsafe("2026-06-20T01:00:00.000Z"),
      },
    });
    const attentionInput = makeSideChat("attn-input", "parent", {
      updatedAt: "2026-06-20T02:00:00.000Z",
      source: {
        status: "running",
        activityRunStatus: "running",
        latestRunId: RunId.make("run-input"),
        pendingRuntimeRequest: {
          id: RuntimeRequestId.make("req-1"),
          kind: "user_input",
          createdAt: DateTime.makeUnsafe("2026-06-20T02:00:00.000Z"),
        },
      },
    });
    const activeWorking = makeSubagent("active-working", "parent", {
      updatedAt: "2026-06-20T03:00:00.000Z",
      source: {
        status: "running",
        activityRunStatus: "running",
        latestRunId: RunId.make("run-work"),
      },
    });
    const activeProvider = makeSubagent("active-provider", "parent", {
      providerNative: true,
      updatedAt: "2026-06-20T04:00:00.000Z",
      source: {
        status: "idle",
        activityRunStatus: "running",
      },
    });
    const sideChatWorking = makeSideChat("side-working", "parent", {
      updatedAt: "2026-06-20T05:00:00.000Z",
      source: {
        status: "running",
        activityRunStatus: "running",
        latestRunId: RunId.make("run-side"),
      },
    });
    const sideChatIdle = makeSideChat("side-idle", "parent", {
      updatedAt: "2026-06-20T03:30:00.000Z",
    });
    const completedNew = makeSubagent("done-new", "parent", {
      updatedAt: "2026-06-20T06:00:00.000Z",
      source: { status: "completed", latestRunId: RunId.make("run-done-new") },
    });
    const completedOld = makeSubagent("done-old", "parent", {
      updatedAt: "2026-06-20T00:30:00.000Z",
      source: { status: "completed", latestRunId: RunId.make("run-done-old") },
    });

    const presentation = resolveParentChildPresentation({
      parentKey,
      children: [
        completedOld,
        sideChatIdle,
        activeWorking,
        attentionFailed,
        completedNew,
        sideChatWorking,
        activeProvider,
        attentionInput,
      ],
      section: "active",
      manuallyToggledCollapsed: false,
      overflowExpanded: true,
      completedExpanded: false,
    });

    expect(presentation.isParentCollapsed).toBe(false);
    expect(presentation.totalCount).toBe(8);
    expect(presentation.visibleChildren.map((entry) => entry.thread.id)).toEqual([
      attentionInput.id,
      attentionFailed.id,
      activeProvider.id,
      activeWorking.id,
      sideChatWorking.id,
      sideChatIdle.id,
    ]);
    expect(presentation.completedChildren.map((entry) => entry.thread.id)).toEqual([
      completedNew.id,
      completedOld.id,
    ]);
    expect(presentation.collapsedCompletedCount).toBe(2);
    expect(presentation.overflowCount).toBe(0);
    expect(presentation.hideParentSubagentsBadge).toBe(true);
  });

  it("caps auto-expanded rows at visibleLimit, expands on overflow, and always includes forcedRevealChildKey", () => {
    const children = Array.from({ length: 6 }, (_, index) =>
      makeSideChat(`side-${index + 1}`, "parent", {
        updatedAt: `2026-06-20T0${index + 1}:00:00.000Z`,
      }),
    );

    const capped = resolveParentChildPresentation({
      parentKey,
      children,
      section: "active",
      manuallyToggledCollapsed: false,
      overflowExpanded: false,
      completedExpanded: false,
    });
    expect(SIDEBAR_CHILD_DEFAULT_VISIBLE_LIMIT).toBe(4);
    expect(capped.visibleChildren.map((entry) => entry.thread.id)).toEqual([
      "side-6",
      "side-5",
      "side-4",
      "side-3",
    ]);
    expect(capped.overflowCount).toBe(2);

    // Forced reveal of an item beyond the cap appends it and adjusts overflowCount.
    const forced = resolveParentChildPresentation({
      parentKey,
      children,
      section: "active",
      manuallyToggledCollapsed: false,
      overflowExpanded: false,
      completedExpanded: false,
      forcedRevealChildKey: keyOf(children[0]!),
    });
    expect(forced.visibleChildren.map((entry) => entry.thread.id)).toEqual([
      "side-6",
      "side-5",
      "side-4",
      "side-3",
      "side-1",
    ]);
    expect(forced.overflowCount).toBe(1);

    // Expanding overflow shows all auto-expanded rows.
    const expanded = resolveParentChildPresentation({
      parentKey,
      children,
      section: "active",
      manuallyToggledCollapsed: false,
      overflowExpanded: true,
      completedExpanded: false,
    });
    expect(expanded.visibleChildren).toHaveLength(6);
    expect(expanded.overflowCount).toBe(0);
  });

  it("hides completed subagents until completedExpanded or forcedRevealChildKey", () => {
    const activeSub = makeSubagent("active-sub", "parent", {
      updatedAt: "2026-06-20T05:00:00.000Z",
      source: { status: "running", activityRunStatus: "running", latestRunId: RunId.make("r1") },
    });
    const done1 = makeSubagent("done-1", "parent", {
      updatedAt: "2026-06-20T04:00:00.000Z",
      source: { status: "completed", latestRunId: RunId.make("r2") },
    });
    const doneOffline = makeSubagent("done-offline", "parent", {
      updatedAt: "2026-06-20T03:00:00.000Z",
      source: { status: "running", activityRunStatus: "running", latestRunId: RunId.make("r3") },
      overrides: { connectionPhase: "offline" },
    });

    const collapsedCompleted = resolveParentChildPresentation({
      parentKey,
      children: [activeSub, done1, doneOffline],
      section: "active",
      manuallyToggledCollapsed: false,
      overflowExpanded: false,
      completedExpanded: false,
    });
    expect(collapsedCompleted.visibleChildren.map((entry) => entry.thread.id)).toEqual([
      "active-sub",
    ]);
    expect(collapsedCompleted.completedChildren.map((entry) => entry.thread.id)).toEqual([
      "done-1",
      "done-offline",
    ]);
    expect(collapsedCompleted.collapsedCompletedCount).toBe(2);

    const expandedCompleted = resolveParentChildPresentation({
      parentKey,
      children: [activeSub, done1, doneOffline],
      section: "active",
      manuallyToggledCollapsed: false,
      overflowExpanded: false,
      completedExpanded: true,
    });
    expect(expandedCompleted.visibleChildren.map((entry) => entry.thread.id)).toEqual([
      "active-sub",
      "done-1",
      "done-offline",
    ]);
    expect(expandedCompleted.collapsedCompletedCount).toBe(2);

    const forcedCompleted = resolveParentChildPresentation({
      parentKey,
      children: [activeSub, done1, doneOffline],
      section: "active",
      manuallyToggledCollapsed: false,
      overflowExpanded: false,
      completedExpanded: false,
      forcedRevealChildKey: keyOf(doneOffline),
    });
    expect(forcedCompleted.visibleChildren.map((entry) => entry.thread.id)).toEqual([
      "active-sub",
      "done-offline",
    ]);
    expect(forcedCompleted.completedChildren.map((entry) => entry.thread.id)).toEqual(["done-1"]);
    expect(forcedCompleted.collapsedCompletedCount).toBe(1);
  });

  it("respects default section collapse, manual toggle, and temporary forced-reveal expansion", () => {
    const sub = makeSubagent("sub-1", "parent", {
      updatedAt: "2026-06-20T04:00:00.000Z",
      source: { status: "completed", latestRunId: RunId.make("r1") },
    });
    const side = makeSideChat("side-1", "parent", {
      updatedAt: "2026-06-20T05:00:00.000Z",
    });

    // Settled defaults to collapsed.
    const settledDefault = resolveParentChildPresentation({
      parentKey,
      children: [sub, side],
      section: "settled",
      manuallyToggledCollapsed: false,
      overflowExpanded: false,
      completedExpanded: false,
    });
    expect(settledDefault.isParentCollapsed).toBe(true);
    expect(settledDefault.visibleChildren).toEqual([]);
    expect(settledDefault.overflowCount).toBe(0);
    expect(settledDefault.collapsedCompletedCount).toBe(0);
    expect(settledDefault.hideParentSubagentsBadge).toBe(false);
    expect(settledDefault.totalCount).toBe(2);

    // Unrelated forcedRevealChildKey does not expand a collapsed parent.
    const settledUnrelatedForced = resolveParentChildPresentation({
      parentKey,
      children: [sub, side],
      section: "settled",
      manuallyToggledCollapsed: false,
      overflowExpanded: false,
      completedExpanded: false,
      forcedRevealChildKey: "env-a:unrelated-thread",
    });
    expect(settledUnrelatedForced.isParentCollapsed).toBe(true);

    // Forced reveal of one of this parent's children temporarily expands it.
    const settledForced = resolveParentChildPresentation({
      parentKey,
      children: [sub, side],
      section: "settled",
      manuallyToggledCollapsed: false,
      overflowExpanded: false,
      completedExpanded: false,
      forcedRevealChildKey: keyOf(sub),
    });
    expect(settledForced.isParentCollapsed).toBe(false);
    expect(settledForced.visibleChildren.map((entry) => entry.thread.id)).toEqual([
      side.id,
      sub.id,
    ]);
    expect(settledForced.hideParentSubagentsBadge).toBe(true);

    // Manual toggle expands settled, and collapses active.
    const settledToggled = resolveParentChildPresentation({
      parentKey,
      children: [sub, side],
      section: "settled",
      manuallyToggledCollapsed: true,
      overflowExpanded: false,
      completedExpanded: false,
    });
    expect(settledToggled.isParentCollapsed).toBe(false);
    expect(settledToggled.visibleChildren.map((entry) => entry.thread.id)).toEqual([side.id]);

    const activeToggled = resolveParentChildPresentation({
      parentKey,
      children: [sub, side],
      section: "active",
      manuallyToggledCollapsed: true,
      overflowExpanded: false,
      completedExpanded: false,
    });
    expect(activeToggled.isParentCollapsed).toBe(true);
    expect(activeToggled.visibleChildren).toEqual([]);
    expect(activeToggled.hideParentSubagentsBadge).toBe(false);
  });

  it("classifies all attention and active statuses and breaks timestamp ties by key", () => {
    const t = "2026-06-20T05:00:00.000Z";
    const approval = makeSubagent("b-approval", "parent", {
      updatedAt: t,
      source: {
        status: "running",
        activityRunStatus: "running",
        latestRunId: RunId.make("r-a"),
        pendingRuntimeRequest: {
          id: RuntimeRequestId.make("req-a"),
          kind: "command",
          createdAt: DateTime.makeUnsafe(t),
        },
      },
    });
    const limited = makeSubagent("a-limited", "parent", {
      updatedAt: t,
      source: {
        status: "failed",
        lastErrorClass: "usage_limit",
        latestRunId: RunId.make("r-l"),
      },
    });
    const request = makeSubagent("c-request", "parent", {
      updatedAt: t,
      source: { pendingGuestMessageCount: 1 },
    });
    const action = makeSubagent("d-action", "parent", {
      updatedAt: t,
      source: {
        status: "completed",
        latestRunId: RunId.make("r-d"),
        latestRunCompletedAt: DateTime.makeUnsafe(t),
        latestRunPermissionDenied: true,
      },
    });
    const preparing = makeSubagent("e-preparing", "parent", {
      updatedAt: t,
      source: {
        status: "preparing",
        activityRunStatus: "preparing",
        latestRunId: RunId.make("r-p"),
      },
    });
    const waiting = makeSubagent("f-waiting", "parent", {
      updatedAt: t,
      source: {
        status: "completed",
        latestRunId: RunId.make("r-w"),
        pendingBackgroundTasks: [{ taskId: "bg-1", kind: "command", awaited: true }],
      },
    });

    const presentation = resolveParentChildPresentation({
      parentKey,
      children: [waiting, request, preparing, action, approval, limited],
      section: "active",
      manuallyToggledCollapsed: false,
      overflowExpanded: true,
      completedExpanded: false,
    });

    expect(
      presentation.visibleChildren.map((entry) => [
        entry.thread.id,
        entry.status,
        entry.needsAttention,
        entry.isActive,
      ]),
    ).toEqual([
      ["a-limited", "limited", true, false],
      ["b-approval", "approval", true, false],
      ["c-request", "request", true, false],
      ["d-action", "action", true, false],
      ["e-preparing", "preparing", false, true],
      ["f-waiting", "waiting", false, true],
    ]);
  });

  it("keeps hideParentSubagentsBadge false when there are no children", () => {
    const empty = resolveParentChildPresentation({
      parentKey,
      children: [],
      section: "active",
      manuallyToggledCollapsed: false,
      overflowExpanded: false,
      completedExpanded: false,
    });
    expect(empty.totalCount).toBe(0);
    expect(empty.visibleChildren).toEqual([]);
    expect(empty.hideParentSubagentsBadge).toBe(false);
  });
});
