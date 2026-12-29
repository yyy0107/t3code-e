import { EnvironmentId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { describe, expect, it } from "vite-plus/test";

import { scopeThreadRef, scopedThreadKey } from "../environment/scoped.ts";
import { threadKey } from "./entities.ts";
import { type EnvironmentThreadShell, presentThreadShell } from "./models.ts";
import { v2Now, v2ThreadShell } from "./orchestrationV2TestFixtures.ts";
import {
  EMPTY_SIDEBAR_CHILD_THREADS,
  createSidebarChildThreadsByParentAtom,
  sameSidebarChildThreadsMap,
} from "./sidebarChildThreadsAtom.ts";
import { quietThreadShellList } from "./threadShell.ts";

const environmentId = EnvironmentId.make("environment-v2");
const remoteEnvironmentId = EnvironmentId.make("remote-environment-v2");

function makeShell(
  id: string,
  overrides: Partial<OrchestrationV2ThreadShell> = {},
  envId: EnvironmentId = environmentId,
): EnvironmentThreadShell {
  const threadId = ThreadId.make(id);
  return presentThreadShell(envId, {
    ...v2ThreadShell,
    id: threadId,
    title: id,
    lineage: {
      rootThreadId: threadId,
      parentThreadId: null,
      relationshipToParent: null,
    },
    ...overrides,
  });
}

function makeSubagentShell(
  id: string,
  parentId: string,
  overrides: Partial<OrchestrationV2ThreadShell> = {},
  envId: EnvironmentId = environmentId,
): EnvironmentThreadShell {
  const parentThreadId = ThreadId.make(parentId);
  return makeShell(
    id,
    {
      lineage: {
        rootThreadId: parentThreadId,
        parentThreadId,
        relationshipToParent: "subagent",
      },
      ...overrides,
    },
    envId,
  );
}

describe("EMPTY_SIDEBAR_CHILD_THREADS", () => {
  it("is a frozen empty array", () => {
    expect(EMPTY_SIDEBAR_CHILD_THREADS).toEqual([]);
    expect(Object.isFrozen(EMPTY_SIDEBAR_CHILD_THREADS)).toBe(true);
  });
});

describe("sameSidebarChildThreadsMap", () => {
  it("compares map sizes, keys, and per-key array element references", () => {
    const childA1 = makeSubagentShell("child-a1", "parent-a");
    const childA2 = makeSubagentShell("child-a2", "parent-a");
    const childB1 = makeSubagentShell("child-b1", "parent-b");
    const childA1Clone = makeSubagentShell("child-a1", "parent-a");

    const mapA = new Map<string, ReadonlyArray<EnvironmentThreadShell>>([
      ["a", [childA1, childA2]],
      ["b", [childB1]],
    ]);
    const mapSameDifferentOrder = new Map<string, ReadonlyArray<EnvironmentThreadShell>>([
      ["b", [childB1]],
      ["a", [childA1, childA2]],
    ]);

    expect(sameSidebarChildThreadsMap(mapA, mapA)).toBe(true);
    expect(sameSidebarChildThreadsMap(mapA, mapSameDifferentOrder)).toBe(true);
    expect(sameSidebarChildThreadsMap(new Map(), new Map())).toBe(true);

    // Different map sizes
    expect(sameSidebarChildThreadsMap(mapA, new Map([["a", [childA1, childA2]]]))).toBe(false);

    // Same size, different keys
    expect(
      sameSidebarChildThreadsMap(
        mapA,
        new Map([
          ["a", [childA1, childA2]],
          ["c", [childB1]],
        ]),
      ),
    ).toBe(false);

    // Different per-key element order
    expect(
      sameSidebarChildThreadsMap(
        mapA,
        new Map([
          ["a", [childA2, childA1]],
          ["b", [childB1]],
        ]),
      ),
    ).toBe(false);

    // Different per-key element length
    expect(
      sameSidebarChildThreadsMap(
        mapA,
        new Map([
          ["a", [childA1]],
          ["b", [childB1]],
        ]),
      ),
    ).toBe(false);

    // Replaced element object reference even with identical fields
    expect(
      sameSidebarChildThreadsMap(
        mapA,
        new Map([
          ["a", [childA1Clone, childA2]],
          ["b", [childB1]],
        ]),
      ),
    ).toBe(false);
  });
});

describe("createSidebarChildThreadsByParentAtom", () => {
  it("retains the map reference and skips subscriber notifications when unrelated threads change", () => {
    const parentA = makeShell("parent-a");
    const childA1 = makeSubagentShell("child-a1", "parent-a");
    const unrelated = makeShell("unrelated");

    const threadShellsAtom = Atom.make<ReadonlyArray<EnvironmentThreadShell>>([
      parentA,
      childA1,
      unrelated,
    ]);
    const delegatedUnderParentAtom = Atom.make<ReadonlySet<string>>(new Set<string>());
    const childThreadsByParentAtom = createSidebarChildThreadsByParentAtom({
      threadShellsAtom,
      delegatedUnderParentAtom,
    });

    const registry = AtomRegistry.make();
    const notifications: Array<ReadonlyMap<string, ReadonlyArray<EnvironmentThreadShell>>> = [];
    const unsubscribe = registry.subscribe(childThreadsByParentAtom, (value) => {
      notifications.push(value);
    });

    try {
      const initial = registry.get(childThreadsByParentAtom);
      const parentAKey = scopedThreadKey(scopeThreadRef(environmentId, parentA.id));
      expect(initial.get(parentAKey)).toEqual([childA1]);
      expect(notifications).toHaveLength(0);

      // Update an unrelated top-level thread and emit a new delegated set with no relevant change.
      const unrelatedUpdated = makeShell("unrelated", { title: "Updated unrelated" });
      const anotherUnrelated = makeShell("unrelated-2");
      registry.set(threadShellsAtom, [parentA, childA1, unrelatedUpdated, anotherUnrelated]);
      registry.set(delegatedUnderParentAtom, new Set(["unused\u0000key"]));

      expect(registry.get(childThreadsByParentAtom)).toBe(initial);
      expect(notifications).toHaveLength(0);
    } finally {
      unsubscribe();
      registry.dispose();
    }
  });

  it("retains per-parent array references for unchanged parents when another parent changes", () => {
    const parentA = makeShell("parent-a");
    const parentB = makeShell("parent-b");
    const childA1 = makeSubagentShell("child-a1", "parent-a");
    const childB1 = makeSubagentShell("child-b1", "parent-b");

    const threadShellsAtom = Atom.make<ReadonlyArray<EnvironmentThreadShell>>([
      parentA,
      parentB,
      childA1,
      childB1,
    ]);
    const delegatedUnderParentAtom = Atom.make<ReadonlySet<string>>(new Set<string>());
    const childThreadsByParentAtom = createSidebarChildThreadsByParentAtom({
      threadShellsAtom,
      delegatedUnderParentAtom,
    });

    const registry = AtomRegistry.make();
    const notifications: Array<ReadonlyMap<string, ReadonlyArray<EnvironmentThreadShell>>> = [];
    const unsubscribe = registry.subscribe(childThreadsByParentAtom, (value) => {
      notifications.push(value);
    });

    try {
      const parentAKey = scopedThreadKey(scopeThreadRef(environmentId, parentA.id));
      const parentBKey = scopedThreadKey(scopeThreadRef(environmentId, parentB.id));

      const initial = registry.get(childThreadsByParentAtom);
      const initialParentAChildren = initial.get(parentAKey);
      const initialParentBChildren = initial.get(parentBKey);
      expect(initialParentAChildren).toEqual([childA1]);
      expect(initialParentBChildren).toEqual([childB1]);

      // Add a second child under parent B while parent A's child reference is unchanged.
      const childB2 = makeSubagentShell("child-b2", "parent-b");
      registry.set(threadShellsAtom, [parentA, parentB, childA1, childB1, childB2]);

      const afterAdd = registry.get(childThreadsByParentAtom);
      expect(afterAdd).not.toBe(initial);
      expect(afterAdd.get(parentAKey)).toBe(initialParentAChildren);
      expect(afterAdd.get(parentBKey)).not.toBe(initialParentBChildren);
      expect(afterAdd.get(parentBKey)).toEqual([childB1, childB2]);
      expect(notifications).toHaveLength(1);

      // Remove all children and verify a stable empty map reference.
      registry.set(threadShellsAtom, [parentA, parentB]);
      const emptyFirst = registry.get(childThreadsByParentAtom);
      expect(emptyFirst.size).toBe(0);
      expect(notifications).toHaveLength(2);

      registry.set(threadShellsAtom, [parentA]);
      expect(registry.get(childThreadsByParentAtom)).toBe(emptyFirst);
      expect(notifications).toHaveLength(2);
    } finally {
      unsubscribe();
      registry.dispose();
    }
  });

  it("reacts to delegatedUnderParentAtom changes while preserving unchanged parent arrays", () => {
    const parentA = makeShell("parent-a");
    const parentB = makeShell("parent-b");
    const childB1 = makeSubagentShell("child-b1", "parent-b");
    const delegatedChild = makeShell(
      "delegated-a1",
      {
        delegatedFrom: { environmentId, threadId: parentA.id, title: parentA.title },
      },
      remoteEnvironmentId,
    );
    const delegatedKey = threadKey({
      environmentId: remoteEnvironmentId,
      threadId: delegatedChild.id,
    });

    const threadShellsAtom = Atom.make<ReadonlyArray<EnvironmentThreadShell>>([
      parentA,
      parentB,
      childB1,
      delegatedChild,
    ]);
    const delegatedUnderParentAtom = Atom.make<ReadonlySet<string>>(new Set<string>());
    const childThreadsByParentAtom = createSidebarChildThreadsByParentAtom({
      threadShellsAtom,
      delegatedUnderParentAtom,
    });

    const registry = AtomRegistry.make();
    const dispose = registry.mount(childThreadsByParentAtom);

    try {
      const parentAKey = scopedThreadKey(scopeThreadRef(environmentId, parentA.id));
      const parentBKey = scopedThreadKey(scopeThreadRef(environmentId, parentB.id));

      const before = registry.get(childThreadsByParentAtom);
      expect(before.get(parentAKey)).toBeUndefined();
      const parentBChildrenBefore = before.get(parentBKey);
      expect(parentBChildrenBefore).toEqual([childB1]);

      registry.set(delegatedUnderParentAtom, new Set([delegatedKey]));

      const after = registry.get(childThreadsByParentAtom);
      expect(after).not.toBe(before);
      expect(after.get(parentAKey)).toEqual([delegatedChild]);
      expect(after.get(parentBKey)).toBe(parentBChildrenBefore);
    } finally {
      dispose();
      registry.dispose();
    }
  });

  it("suppresses streaming tick churn on running subagents when paired with quietThreadShellList", () => {
    const runId = RunId.make("run-subagent");
    const parentA = makeShell("parent-a");
    const runningChild = makeSubagentShell("child-running", "parent-a", {
      status: "running",
      activeRunId: runId,
      latestRunId: runId,
      activityRunStatus: "running",
      itemCount: 2,
      visibleItemCount: 2,
      updatedAt: v2Now,
    });

    const liveShellsAtom = Atom.make<ReadonlyArray<EnvironmentThreadShell>>([
      parentA,
      runningChild,
    ]);
    const quietShellsAtom = quietThreadShellList(liveShellsAtom);
    const delegatedUnderParentAtom = Atom.make<ReadonlySet<string>>(new Set<string>());
    const childThreadsByParentAtom = createSidebarChildThreadsByParentAtom({
      threadShellsAtom: quietShellsAtom,
      delegatedUnderParentAtom,
    });

    const registry = AtomRegistry.make();
    let notificationCount = 0;
    const unsubscribe = registry.subscribe(childThreadsByParentAtom, () => {
      notificationCount += 1;
    });

    try {
      const before = registry.get(childThreadsByParentAtom);
      const parentAKey = scopedThreadKey(scopeThreadRef(environmentId, parentA.id));
      expect(before.get(parentAKey)).toEqual([runningChild]);

      // Streaming tick updates counts and timestamp on the running subagent.
      const streamedChild = makeSubagentShell("child-running", "parent-a", {
        status: "running",
        activeRunId: runId,
        latestRunId: runId,
        activityRunStatus: "running",
        itemCount: 3,
        visibleItemCount: 3,
        updatedAt: DateTime.add(v2Now, { seconds: 2 }),
      });
      registry.set(liveShellsAtom, [parentA, streamedChild]);

      expect(registry.get(childThreadsByParentAtom)).toBe(before);
      expect(notificationCount).toBe(0);

      // A title change or status change still propagates.
      const completedChild = makeSubagentShell("child-running", "parent-a", {
        status: "completed",
        activeRunId: null,
        latestRunId: runId,
        activityRunStatus: null,
        itemCount: 3,
        visibleItemCount: 3,
        updatedAt: DateTime.add(v2Now, { seconds: 5 }),
      });
      registry.set(liveShellsAtom, [parentA, completedChild]);

      const after = registry.get(childThreadsByParentAtom);
      expect(after).not.toBe(before);
      expect(after.get(parentAKey)).toEqual([completedChild]);
      expect(notificationCount).toBe(1);
    } finally {
      unsubscribe();
      registry.dispose();
    }
  });
});
