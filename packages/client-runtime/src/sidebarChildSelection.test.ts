import { EnvironmentId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { describe, expect, it } from "vite-plus/test";

import { scopeThreadRef, scopedThreadKey } from "./environment/scoped.ts";
import {
  type ChildThreadActionTarget,
  type ChildThreadContextAction,
  buildChildToParentKeyMap,
  canPerformChildThreadAction,
  resolveSidebarHighlightState,
} from "./sidebarChildSelection.ts";
import type { ThreadRuntimeSummary } from "./state/models.ts";

const envA = EnvironmentId.make("env-a");
const envB = EnvironmentId.make("env-b");
const parentThreadId = ThreadId.make("parent-1");
const otherParentThreadId = ThreadId.make("parent-2");
const childThreadId = ThreadId.make("child-1");
const secondChildThreadId = ThreadId.make("child-2");
const providerInstanceId = ProviderInstanceId.make("provider-1");

const keyOf = (environmentId: EnvironmentId, threadId: ThreadId) =>
  scopedThreadKey(scopeThreadRef(environmentId, threadId));

function makeLineage(
  overrides: Partial<OrchestrationV2ThreadShell["lineage"]> = {},
): OrchestrationV2ThreadShell["lineage"] {
  return {
    rootThreadId: parentThreadId,
    parentThreadId,
    relationshipToParent: null,
    ...overrides,
  };
}

function makeRuntime(status: ThreadRuntimeSummary["status"]): ThreadRuntimeSummary {
  return {
    status,
    activeRunId: status === "idle" ? null : RunId.make("run-1"),
    providerInstanceId,
    providerName: null,
    lastError: null,
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
}

function makeChild(overrides: Partial<ChildThreadActionTarget> = {}): ChildThreadActionTarget {
  return {
    lineage: makeLineage({ relationshipToParent: "subagent" }),
    delegatedFrom: null,
    runtime: null,
    ...overrides,
  };
}

describe("buildChildToParentKeyMap", () => {
  it("returns an empty map when given no parents", () => {
    expect(buildChildToParentKeyMap(new Map())).toEqual(new Map());
  });

  it("maps each child's scoped key to its parent key across environments", () => {
    const parentAKey = keyOf(envA, parentThreadId);
    const parentBKey = keyOf(envB, otherParentThreadId);
    const emptyParentKey = keyOf(envA, ThreadId.make("parent-empty"));

    const map = buildChildToParentKeyMap(
      new Map([
        [
          parentAKey,
          [
            { environmentId: envA, id: childThreadId },
            { environmentId: envA, id: secondChildThreadId },
          ],
        ],
        [parentBKey, [{ environmentId: envB, id: childThreadId }]],
        [emptyParentKey, []],
      ]),
    );

    expect(map.size).toBe(3);
    expect(map.get(keyOf(envA, childThreadId))).toBe(parentAKey);
    expect(map.get(keyOf(envA, secondChildThreadId))).toBe(parentAKey);
    expect(map.get(keyOf(envB, childThreadId))).toBe(parentBKey);
  });
});

describe("resolveSidebarHighlightState", () => {
  const parentAKey = keyOf(envA, parentThreadId);
  const parentBKey = keyOf(envA, otherParentThreadId);
  const childAKey = keyOf(envA, childThreadId);
  const childBKey = keyOf(envA, secondChildThreadId);
  const unrelatedKey = keyOf(envA, ThreadId.make("unrelated"));

  const childToParentKey = buildChildToParentKeyMap(
    new Map([
      [parentAKey, [{ environmentId: envA, id: childThreadId }]],
      [parentBKey, [{ environmentId: envA, id: secondChildThreadId }]],
    ]),
  );

  it("highlights only the child and reveals it under its parent when opened in main view", () => {
    expect(
      resolveSidebarHighlightState({
        routeThreadKey: childAKey,
        rightPanelThreadKey: null,
        childToParentKey,
      }),
    ).toEqual({
      primaryHighlightKey: childAKey,
      secondaryHighlightKey: null,
      forceExpandParentKey: parentAKey,
      forceRevealChildKey: childAKey,
    });
  });

  it("prioritizes the main-view child over right-panel state", () => {
    expect(
      resolveSidebarHighlightState({
        routeThreadKey: childAKey,
        rightPanelThreadKey: childBKey,
        childToParentKey,
      }),
    ).toEqual({
      primaryHighlightKey: childAKey,
      secondaryHighlightKey: null,
      forceExpandParentKey: parentAKey,
      forceRevealChildKey: childAKey,
    });
  });

  it("dual-highlights parent and its own child when the child is open in the right panel", () => {
    expect(
      resolveSidebarHighlightState({
        routeThreadKey: parentAKey,
        rightPanelThreadKey: childAKey,
        childToParentKey,
      }),
    ).toEqual({
      primaryHighlightKey: parentAKey,
      secondaryHighlightKey: childAKey,
      forceExpandParentKey: parentAKey,
      forceRevealChildKey: childAKey,
    });
  });

  it("dual-highlights main thread and right-panel child even when the child belongs to another parent", () => {
    expect(
      resolveSidebarHighlightState({
        routeThreadKey: parentAKey,
        rightPanelThreadKey: childBKey,
        childToParentKey,
      }),
    ).toEqual({
      primaryHighlightKey: parentAKey,
      secondaryHighlightKey: childBKey,
      forceExpandParentKey: parentBKey,
      forceRevealChildKey: childBKey,
    });
  });

  it("reveals a right-panel child when no main route thread is active", () => {
    expect(
      resolveSidebarHighlightState({
        routeThreadKey: null,
        rightPanelThreadKey: childAKey,
        childToParentKey,
      }),
    ).toEqual({
      primaryHighlightKey: null,
      secondaryHighlightKey: childAKey,
      forceExpandParentKey: parentAKey,
      forceRevealChildKey: childAKey,
    });
  });

  it("highlights only the main route thread when no child is open", () => {
    expect(
      resolveSidebarHighlightState({
        routeThreadKey: parentAKey,
        rightPanelThreadKey: null,
        childToParentKey,
      }),
    ).toEqual({
      primaryHighlightKey: parentAKey,
      secondaryHighlightKey: null,
      forceExpandParentKey: null,
      forceRevealChildKey: null,
    });

    expect(
      resolveSidebarHighlightState({
        routeThreadKey: parentAKey,
        rightPanelThreadKey: unrelatedKey,
        childToParentKey,
      }),
    ).toEqual({
      primaryHighlightKey: parentAKey,
      secondaryHighlightKey: null,
      forceExpandParentKey: null,
      forceRevealChildKey: null,
    });
  });

  it("returns all nulls when neither route nor right panel is open", () => {
    expect(
      resolveSidebarHighlightState({
        routeThreadKey: null,
        rightPanelThreadKey: null,
        childToParentKey,
      }),
    ).toEqual({
      primaryHighlightKey: null,
      secondaryHighlightKey: null,
      forceExpandParentKey: null,
      forceRevealChildKey: null,
    });
  });
});

describe("canPerformChildThreadAction", () => {
  const allActions: ReadonlyArray<ChildThreadContextAction> = [
    "open-panel",
    "open-main",
    "rename",
    "stop",
    "archive",
  ];

  it("allows open, rename, and archive on side chats and app subagents, gating stop on activity", () => {
    const sideChatIdle = makeChild({
      lineage: makeLineage({ relationshipToParent: "fork", sideChat: true }),
      creationSource: "web",
      runtime: makeRuntime("idle"),
    });
    const appSubagentIdle = makeChild({
      lineage: makeLineage({ relationshipToParent: "subagent" }),
      creationSource: "mcp",
      runtime: makeRuntime("completed"),
    });

    for (const thread of [sideChatIdle, appSubagentIdle]) {
      expect(canPerformChildThreadAction(thread, "open-panel")).toBe(true);
      expect(canPerformChildThreadAction(thread, "open-main")).toBe(true);
      expect(canPerformChildThreadAction(thread, "rename")).toBe(true);
      expect(canPerformChildThreadAction(thread, "archive")).toBe(true);
      expect(canPerformChildThreadAction(thread, "stop")).toBe(false);
    }
  });

  it("classifies cross-environment delegated threads via delegatedFrom as subagents", () => {
    const delegated = makeChild({
      lineage: {
        rootThreadId: childThreadId,
        parentThreadId: null,
        relationshipToParent: null,
      },
      delegatedFrom: {
        environmentId: envB,
        threadId: parentThreadId,
        title: "Remote parent",
      },
      runtime: makeRuntime("running"),
    });

    for (const action of allActions) {
      expect(canPerformChildThreadAction(delegated, action)).toBe(true);
    }

    expect(
      canPerformChildThreadAction({ ...delegated, runtime: makeRuntime("idle") }, "stop"),
    ).toBe(false);
  });

  it("allows only open actions on read-only provider subagents, even while running", () => {
    const providerSubagentFlat = makeChild({
      lineage: makeLineage({ relationshipToParent: "subagent" }),
      creationSource: "provider",
      runtime: makeRuntime("running"),
      status: "running",
    });
    const providerSubagentShell = makeChild({
      lineage: makeLineage({ relationshipToParent: "subagent" }),
      runtime: makeRuntime("running"),
      source: {
        creationSource: "provider",
        status: "running",
      },
    });

    for (const thread of [providerSubagentFlat, providerSubagentShell]) {
      expect(canPerformChildThreadAction(thread, "open-panel")).toBe(true);
      expect(canPerformChildThreadAction(thread, "open-main")).toBe(true);
      expect(canPerformChildThreadAction(thread, "rename")).toBe(false);
      expect(canPerformChildThreadAction(thread, "stop")).toBe(false);
      expect(canPerformChildThreadAction(thread, "archive")).toBe(false);
    }
  });

  it.each(["preparing", "queued", "starting", "running", "waiting"] as const)(
    "allows stop when runtime status is %s",
    (status) => {
      const child = makeChild({
        lineage: makeLineage({ relationshipToParent: "subagent" }),
        runtime: makeRuntime(status),
      });
      expect(canPerformChildThreadAction(child, "stop")).toBe(true);
    },
  );

  it.each(["idle", "completed", "interrupted", "failed", "cancelled", "rolled_back"] as const)(
    "disallows stop when runtime status is %s",
    (status) => {
      const child = makeChild({
        lineage: makeLineage({ relationshipToParent: "subagent" }),
        runtime: makeRuntime(status),
      });
      expect(canPerformChildThreadAction(child, "stop")).toBe(false);
    },
  );

  it.each(["active", "preparing", "queued", "starting", "running", "waiting"] as const)(
    "allows stop when runtime is absent and status is %s",
    (status) => {
      const child = makeChild({
        lineage: makeLineage({ relationshipToParent: "fork", sideChat: true }),
        runtime: null,
        status,
      });
      expect(canPerformChildThreadAction(child, "stop")).toBe(true);
    },
  );

  it("falls back to source.status only when runtime is null and honors parked-idle runtime", () => {
    const activeFromSource = makeChild({
      lineage: makeLineage({ relationshipToParent: "subagent" }),
      runtime: null,
      source: { creationSource: "mcp", status: "running" },
    });
    const parkedIdleRuntime = makeChild({
      lineage: makeLineage({ relationshipToParent: "subagent" }),
      runtime: makeRuntime("idle"),
      source: { creationSource: "mcp", status: "waiting" },
    });

    expect(canPerformChildThreadAction(activeFromSource, "stop")).toBe(true);
    expect(canPerformChildThreadAction(parkedIdleRuntime, "stop")).toBe(false);
  });

  it("blocks mutating child actions for non-side-thread rows", () => {
    const plainFork = makeChild({
      lineage: makeLineage({ relationshipToParent: "fork" }),
      delegatedFrom: null,
      runtime: makeRuntime("running"),
    });

    expect(canPerformChildThreadAction(plainFork, "open-panel")).toBe(true);
    expect(canPerformChildThreadAction(plainFork, "open-main")).toBe(true);
    expect(canPerformChildThreadAction(plainFork, "rename")).toBe(false);
    expect(canPerformChildThreadAction(plainFork, "stop")).toBe(false);
    expect(canPerformChildThreadAction(plainFork, "archive")).toBe(false);
  });
});
