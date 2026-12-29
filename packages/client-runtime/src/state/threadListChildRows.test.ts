import { EnvironmentId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import { scopeThreadRef, scopedThreadKey } from "../environment/scoped.ts";
import { presentThreadShell, type EnvironmentThreadShell } from "./models.ts";
import { v2ThreadShell } from "./orchestrationV2TestFixtures.ts";
import { resolveParentChildPresentation } from "./sidebarChildThreads.ts";
import { buildParentChildRowItems } from "./threadListChildRows.ts";

const envA = EnvironmentId.make("env-a");
const parentId = ThreadId.make("parent-1");
const parentKey = scopedThreadKey(scopeThreadRef(envA, parentId));

function childKey(id: string): string {
  return scopedThreadKey(scopeThreadRef(envA, ThreadId.make(id)));
}

function makeSideChat(id: string, updatedAt: string): EnvironmentThreadShell {
  const threadId = ThreadId.make(id);
  const raw: OrchestrationV2ThreadShell = {
    ...v2ThreadShell,
    id: threadId,
    title: id,
    updatedAt: DateTime.makeUnsafe(updatedAt),
    lineage: {
      rootThreadId: parentId,
      parentThreadId: parentId,
      relationshipToParent: "fork",
      sideChat: true,
    },
  };
  return presentThreadShell(envA, raw);
}

function makeSubagent(
  id: string,
  options: {
    readonly updatedAt: string;
    readonly active?: boolean;
  },
): EnvironmentThreadShell {
  const threadId = ThreadId.make(id);
  const raw: OrchestrationV2ThreadShell = {
    ...v2ThreadShell,
    id: threadId,
    title: id,
    updatedAt: DateTime.makeUnsafe(options.updatedAt),
    lineage: {
      rootThreadId: parentId,
      parentThreadId: parentId,
      relationshipToParent: "subagent",
    },
    ...(options.active
      ? {
          status: "running",
          activityRunId: RunId.make(`run-${id}`),
          activityRunStatus: "running",
          activityRunUpdatedAt: DateTime.makeUnsafe(options.updatedAt),
        }
      : {}),
  };
  return presentThreadShell(envA, raw);
}

describe("buildParentChildRowItems", () => {
  it("returns empty items and empty meta when parent has no children", () => {
    const presentation = resolveParentChildPresentation({
      parentKey,
      children: [],
      section: "active",
      manuallyToggledCollapsed: false,
      overflowExpanded: false,
      completedExpanded: false,
    });

    const result = buildParentChildRowItems({
      presentation,
      primaryHighlightKey: null,
      secondaryHighlightKey: null,
    });

    expect(result.parentMeta).toEqual({
      hasChildren: false,
      childCount: 0,
      isParentCollapsed: false,
      hideSubagentsBadge: false,
    });
    expect(result.items).toEqual([]);
  });

  it("returns empty items while preserving child counts when parent is collapsed", () => {
    const children = [
      makeSideChat("side-1", "2026-06-01T00:02:00.000Z"),
      makeSubagent("done-1", { updatedAt: "2026-06-01T00:01:00.000Z" }),
    ];
    const presentation = resolveParentChildPresentation({
      parentKey,
      children,
      section: "active",
      manuallyToggledCollapsed: true,
      overflowExpanded: false,
      completedExpanded: false,
    });

    const result = buildParentChildRowItems({
      presentation,
      primaryHighlightKey: childKey("side-1"),
      secondaryHighlightKey: null,
    });

    expect(result.parentMeta).toEqual({
      hasChildren: true,
      childCount: 2,
      isParentCollapsed: true,
      hideSubagentsBadge: false,
    });
    expect(result.items).toEqual([]);
  });

  it("emits visible auto-expanded rows with highlights and marks strictly the final item as last", () => {
    const children = [
      makeSubagent("run-1", { updatedAt: "2026-06-01T00:03:00.000Z", active: true }),
      makeSideChat("side-1", "2026-06-01T00:02:00.000Z"),
      makeSideChat("side-2", "2026-06-01T00:01:00.000Z"),
    ];
    const presentation = resolveParentChildPresentation({
      parentKey,
      children,
      section: "active",
      manuallyToggledCollapsed: false,
      overflowExpanded: false,
      completedExpanded: false,
    });

    const result = buildParentChildRowItems({
      presentation,
      primaryHighlightKey: childKey("run-1"),
      secondaryHighlightKey: childKey("side-2"),
    });

    expect(result.parentMeta).toEqual({
      hasChildren: true,
      childCount: 3,
      isParentCollapsed: false,
      hideSubagentsBadge: true,
    });
    expect(
      result.items.map((item) =>
        item.kind === "child-thread"
          ? {
              kind: item.kind,
              key: item.key,
              parentKey: item.parentKey,
              entryKey: item.entry.key,
              highlight: item.highlight,
              isLastInParent: item.isLastInParent,
            }
          : item,
      ),
    ).toEqual([
      {
        kind: "child-thread",
        key: `child:${childKey("run-1")}`,
        parentKey,
        entryKey: childKey("run-1"),
        highlight: "primary",
        isLastInParent: false,
      },
      {
        kind: "child-thread",
        key: `child:${childKey("side-1")}`,
        parentKey,
        entryKey: childKey("side-1"),
        highlight: null,
        isLastInParent: false,
      },
      {
        kind: "child-thread",
        key: `child:${childKey("side-2")}`,
        parentKey,
        entryKey: childKey("side-2"),
        highlight: "secondary",
        isLastInParent: true,
      },
    ]);
  });

  it("prefers primary highlight when primary and secondary keys match the same child", () => {
    const presentation = resolveParentChildPresentation({
      parentKey,
      children: [makeSideChat("side-1", "2026-06-01T00:01:00.000Z")],
      section: "active",
      manuallyToggledCollapsed: false,
      overflowExpanded: false,
      completedExpanded: false,
    });

    const result = buildParentChildRowItems({
      presentation,
      primaryHighlightKey: childKey("side-1"),
      secondaryHighlightKey: childKey("side-1"),
    });

    expect(result.items).toHaveLength(1);
    expect(result.items[0]?.kind === "child-thread" && result.items[0].highlight).toBe("primary");
    expect(result.items[0]?.isLastInParent).toBe(true);
  });

  it("emits child-overflow-toggle for collapsed and expanded overflow, and suppresses stale expanded overflow", () => {
    const sixAutoExpanded = Array.from({ length: 6 }, (_, index) =>
      makeSideChat(`side-${index + 1}`, `2026-06-01T00:0${index + 1}:00.000Z`),
    );

    const collapsedOverflow = buildParentChildRowItems({
      presentation: resolveParentChildPresentation({
        parentKey,
        children: sixAutoExpanded,
        section: "active",
        manuallyToggledCollapsed: false,
        overflowExpanded: false,
        completedExpanded: false,
      }),
      primaryHighlightKey: null,
      secondaryHighlightKey: null,
    });

    expect(collapsedOverflow.items.map((item) => [item.kind, item.isLastInParent])).toEqual([
      ["child-thread", false],
      ["child-thread", false],
      ["child-thread", false],
      ["child-thread", false],
      ["child-overflow-toggle", true],
    ]);
    expect(collapsedOverflow.items.at(-1)).toEqual({
      kind: "child-overflow-toggle",
      key: `child-overflow:${parentKey}`,
      parentKey,
      hiddenCount: 2,
      expanded: false,
      isLastInParent: true,
    });

    const expandedOverflow = buildParentChildRowItems({
      presentation: resolveParentChildPresentation({
        parentKey,
        children: sixAutoExpanded,
        section: "active",
        manuallyToggledCollapsed: false,
        overflowExpanded: true,
        completedExpanded: false,
      }),
      primaryHighlightKey: null,
      secondaryHighlightKey: null,
    });

    expect(expandedOverflow.items.map((item) => [item.kind, item.isLastInParent])).toEqual([
      ["child-thread", false],
      ["child-thread", false],
      ["child-thread", false],
      ["child-thread", false],
      ["child-thread", false],
      ["child-thread", false],
      ["child-overflow-toggle", true],
    ]);
    expect(expandedOverflow.items.at(-1)).toEqual({
      kind: "child-overflow-toggle",
      key: `child-overflow:${parentKey}`,
      parentKey,
      hiddenCount: 0,
      expanded: true,
      isLastInParent: true,
    });

    const staleOverflow = buildParentChildRowItems({
      presentation: resolveParentChildPresentation({
        parentKey,
        children: sixAutoExpanded.slice(0, 3),
        section: "active",
        manuallyToggledCollapsed: false,
        overflowExpanded: true,
        completedExpanded: false,
      }),
      primaryHighlightKey: null,
      secondaryHighlightKey: null,
    });

    expect(staleOverflow.items.map((item) => [item.kind, item.isLastInParent])).toEqual([
      ["child-thread", false],
      ["child-thread", false],
      ["child-thread", true],
    ]);
  });

  it("places child-completed-toggle before expanded completed children without duplicating rows", () => {
    const children = [
      ...Array.from({ length: 5 }, (_, index) =>
        makeSideChat(`side-${index + 1}`, `2026-06-01T00:0${index + 1}:00.000Z`),
      ),
      makeSubagent("done-1", { updatedAt: "2026-06-01T00:02:00.000Z" }),
      makeSubagent("done-2", { updatedAt: "2026-06-01T00:01:00.000Z" }),
    ];

    const collapsedCompleted = buildParentChildRowItems({
      presentation: resolveParentChildPresentation({
        parentKey,
        children,
        section: "active",
        manuallyToggledCollapsed: false,
        overflowExpanded: false,
        completedExpanded: false,
      }),
      primaryHighlightKey: null,
      secondaryHighlightKey: null,
    });

    expect(
      collapsedCompleted.items.map((item) => [item.kind, item.key, item.isLastInParent]),
    ).toEqual([
      ["child-thread", `child:${childKey("side-5")}`, false],
      ["child-thread", `child:${childKey("side-4")}`, false],
      ["child-thread", `child:${childKey("side-3")}`, false],
      ["child-thread", `child:${childKey("side-2")}`, false],
      ["child-overflow-toggle", `child-overflow:${parentKey}`, false],
      ["child-completed-toggle", `child-completed:${parentKey}`, true],
    ]);
    expect(collapsedCompleted.items.at(-1)).toEqual({
      kind: "child-completed-toggle",
      key: `child-completed:${parentKey}`,
      parentKey,
      completedCount: 2,
      expanded: false,
      isLastInParent: true,
    });

    const expandedCompleted = buildParentChildRowItems({
      presentation: resolveParentChildPresentation({
        parentKey,
        children,
        section: "active",
        manuallyToggledCollapsed: false,
        overflowExpanded: false,
        completedExpanded: true,
      }),
      primaryHighlightKey: null,
      secondaryHighlightKey: childKey("done-2"),
    });

    expect(
      expandedCompleted.items.map((item) => [
        item.kind,
        item.key,
        item.isLastInParent,
        item.kind === "child-thread" ? item.highlight : null,
      ]),
    ).toEqual([
      ["child-thread", `child:${childKey("side-5")}`, false, null],
      ["child-thread", `child:${childKey("side-4")}`, false, null],
      ["child-thread", `child:${childKey("side-3")}`, false, null],
      ["child-thread", `child:${childKey("side-2")}`, false, null],
      ["child-overflow-toggle", `child-overflow:${parentKey}`, false, null],
      ["child-completed-toggle", `child-completed:${parentKey}`, false, null],
      ["child-thread", `child:${childKey("done-1")}`, false, null],
      ["child-thread", `child:${childKey("done-2")}`, true, "secondary"],
    ]);
    expect(expandedCompleted.items[5]).toEqual({
      kind: "child-completed-toggle",
      key: `child-completed:${parentKey}`,
      parentKey,
      completedCount: 2,
      expanded: true,
      isLastInParent: false,
    });
  });

  it("handles parents with only completed subagents and forced-revealed completed subagents", () => {
    const onlyCompleted = [
      makeSubagent("done-1", { updatedAt: "2026-06-01T00:02:00.000Z" }),
      makeSubagent("done-2", { updatedAt: "2026-06-01T00:01:00.000Z" }),
    ];

    const collapsedOnlyCompleted = buildParentChildRowItems({
      presentation: resolveParentChildPresentation({
        parentKey,
        children: onlyCompleted,
        section: "active",
        manuallyToggledCollapsed: false,
        overflowExpanded: false,
        completedExpanded: false,
      }),
      primaryHighlightKey: null,
      secondaryHighlightKey: null,
    });

    expect(collapsedOnlyCompleted.items).toEqual([
      {
        kind: "child-completed-toggle",
        key: `child-completed:${parentKey}`,
        parentKey,
        completedCount: 2,
        expanded: false,
        isLastInParent: true,
      },
    ]);

    const forcedReveal = buildParentChildRowItems({
      presentation: resolveParentChildPresentation({
        parentKey,
        children: onlyCompleted,
        section: "settled",
        manuallyToggledCollapsed: false,
        overflowExpanded: false,
        completedExpanded: false,
        forcedRevealChildKey: childKey("done-2"),
      }),
      primaryHighlightKey: childKey("done-2"),
      secondaryHighlightKey: null,
    });

    expect(forcedReveal.parentMeta).toEqual({
      hasChildren: true,
      childCount: 2,
      isParentCollapsed: false,
      hideSubagentsBadge: true,
    });
    expect(
      forcedReveal.items.map((item) => [
        item.kind,
        item.key,
        item.isLastInParent,
        item.kind === "child-thread" ? item.highlight : null,
      ]),
    ).toEqual([
      ["child-thread", `child:${childKey("done-2")}`, false, "primary"],
      ["child-completed-toggle", `child-completed:${parentKey}`, true, null],
    ]);
  });
});
