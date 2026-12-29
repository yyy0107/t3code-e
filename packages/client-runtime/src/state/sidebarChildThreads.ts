import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import {
  isListedThreadLineage,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts/orchestrationV2";

import { scopeThreadRef, scopedThreadKey } from "../environment/scoped.ts";
import { sideThreadKindOf } from "../sideThread.ts";
import { threadKey } from "./entities.ts";
import type { EnvironmentThreadShell } from "./models.ts";
import type { ThreadListSection } from "./threadList.ts";
import { isShownUnderParent } from "./threadShell.ts";
import { resolveThreadActivityTimestamp, toSortableTimestamp } from "./threadSort.ts";
import { resolveThreadListRowStatus, type ThreadListStatus } from "./threadStatus.ts";

export const SIDEBAR_CHILD_DEFAULT_VISIBLE_LIMIT = 4;

export type SidebarChildThreadKind = "side-chat" | "subagent" | "provider-subagent";

export interface SidebarChildThreadEntry<
  T extends EnvironmentThreadShell = EnvironmentThreadShell,
> {
  readonly key: string;
  readonly parentKey: string;
  readonly thread: T;
  readonly kind: SidebarChildThreadKind;
  readonly status: ThreadListStatus;
  readonly needsAttention: boolean;
  readonly isActive: boolean;
  readonly autoExpanded: boolean;
  readonly activityTimestampMs: number;
}

export interface SidebarParentChildPresentation<
  T extends EnvironmentThreadShell = EnvironmentThreadShell,
> {
  readonly parentKey: string;
  readonly totalCount: number;
  readonly allChildren: ReadonlyArray<SidebarChildThreadEntry<T>>;
  readonly isParentCollapsed: boolean;
  readonly visibleChildren: ReadonlyArray<SidebarChildThreadEntry<T>>;
  readonly overflowCount: number;
  readonly collapsedCompletedCount: number;
  readonly completedChildren: ReadonlyArray<SidebarChildThreadEntry<T>>;
  readonly isOverflowExpanded: boolean;
  readonly isCompletedExpanded: boolean;
  readonly hideParentSubagentsBadge: boolean;
}

export type ClassifySidebarChildKindInput = Pick<EnvironmentThreadShell, "lineage"> & {
  readonly delegatedFrom?: EnvironmentThreadShell["delegatedFrom"] | undefined;
  readonly creationSource?: OrchestrationV2ThreadShell["creationSource"] | undefined;
  readonly source?: Pick<OrchestrationV2ThreadShell, "creationSource"> | undefined;
};

const EMPTY_KEYS: ReadonlySet<string> = new Set();
const EMPTY_CHILD_THREADS_BY_PARENT: ReadonlyMap<string, ReadonlyArray<never>> = new Map();
const EMPTY_ENTRIES: ReadonlyArray<never> = [];

export function classifySidebarChildKind(
  thread: ClassifySidebarChildKindInput,
): SidebarChildThreadKind | null {
  const creationSource = thread.creationSource ?? thread.source?.creationSource;
  const sideKind = sideThreadKindOf({
    lineage: thread.lineage,
    ...(creationSource === undefined ? {} : { creationSource }),
  });
  if (sideKind !== null) {
    return sideKind;
  }
  if (thread.delegatedFrom != null) {
    return "subagent";
  }
  return null;
}

function resolveListedParent<T extends EnvironmentThreadShell>(
  thread: T,
  byKey: ReadonlyMap<string, T>,
  delegatedUnderParent: ReadonlySet<string>,
): T | null {
  const selfKey = threadKey({ environmentId: thread.environmentId, threadId: thread.id });
  const visited = new Set<string>([selfKey]);
  let current: T = thread;

  for (;;) {
    let parentRef: ScopedThreadRef;
    if (!isListedThreadLineage(current.lineage)) {
      if (current.lineage.parentThreadId === null) {
        return null;
      }
      parentRef = {
        environmentId: current.environmentId,
        threadId: current.lineage.parentThreadId,
      };
    } else if (
      current.delegatedFrom != null &&
      delegatedUnderParent.has(
        threadKey({ environmentId: current.environmentId, threadId: current.id }),
      )
    ) {
      parentRef = {
        environmentId: current.delegatedFrom.environmentId,
        threadId: current.delegatedFrom.threadId,
      };
    } else {
      return current === thread || current.archivedAt !== null ? null : current;
    }

    const parentEntityKey = threadKey(parentRef);
    if (visited.has(parentEntityKey)) {
      return null;
    }
    visited.add(parentEntityKey);

    const parent = byKey.get(parentEntityKey);
    if (parent === undefined) {
      return null;
    }

    if (
      parent.archivedAt === null &&
      !isShownUnderParent(parentRef, parent.lineage, delegatedUnderParent)
    ) {
      return parent;
    }
    current = parent;
  }
}

export function buildSidebarChildThreadsByParent<T extends EnvironmentThreadShell>(
  threads: readonly T[],
  delegatedUnderParent: ReadonlySet<string> = EMPTY_KEYS,
): ReadonlyMap<string, ReadonlyArray<T>> {
  if (threads.length === 0) {
    return EMPTY_CHILD_THREADS_BY_PARENT;
  }

  const byKey = new Map<string, T>();
  for (const thread of threads) {
    byKey.set(threadKey({ environmentId: thread.environmentId, threadId: thread.id }), thread);
  }

  const grouped = new Map<string, T[]>();
  for (const thread of threads) {
    if (thread.archivedAt !== null) {
      continue;
    }
    if (classifySidebarChildKind(thread) === null) {
      continue;
    }
    const ref = scopeThreadRef(thread.environmentId, thread.id);
    if (!isShownUnderParent(ref, thread.lineage, delegatedUnderParent)) {
      continue;
    }
    const parent = resolveListedParent(thread, byKey, delegatedUnderParent);
    if (parent === null) {
      continue;
    }
    const parentKey = scopedThreadKey(scopeThreadRef(parent.environmentId, parent.id));
    const siblings = grouped.get(parentKey);
    if (siblings === undefined) {
      grouped.set(parentKey, [thread]);
    } else {
      siblings.push(thread);
    }
  }

  return grouped.size === 0 ? EMPTY_CHILD_THREADS_BY_PARENT : grouped;
}

export function isParentChildrenCollapsedByDefault(section: ThreadListSection): boolean {
  return section === "snoozed" || section === "settled";
}

export function sidebarParentCollapseStorageKey(
  section: ThreadListSection,
  parentKey: string,
): string {
  return isParentChildrenCollapsedByDefault(section) ? `${section}:${parentKey}` : parentKey;
}

export function toggleSidebarParentCollapseKey(
  stored: ReadonlyArray<string>,
  section: ThreadListSection,
  parentKey: string,
  maxEntries = 200,
): ReadonlyArray<string> {
  const key = sidebarParentCollapseStorageKey(section, parentKey);
  if (stored.includes(key)) {
    return stored.filter((entry) => entry !== key);
  }
  if (maxEntries <= 0) {
    return [];
  }
  return [...stored, key].slice(-maxEntries);
}

function isNeedsAttentionStatus(status: ThreadListStatus): boolean {
  switch (status) {
    case "input":
    case "approval":
    case "action":
    case "request":
    case "failed":
    case "limited":
      return true;
    default:
      return false;
  }
}

function isActiveStatus(status: ThreadListStatus): boolean {
  return status === "preparing" || status === "working" || status === "waiting";
}

function autoExpandedTier(entry: SidebarChildThreadEntry): number {
  if (entry.needsAttention) return 0;
  if (entry.isActive && entry.kind !== "side-chat") return 1;
  return 2;
}

function compareByActivityDescThenKey(
  left: SidebarChildThreadEntry,
  right: SidebarChildThreadEntry,
): number {
  return (
    right.activityTimestampMs - left.activityTimestampMs ||
    (left.key < right.key ? -1 : left.key > right.key ? 1 : 0)
  );
}

function compareAutoExpandedEntries(
  left: SidebarChildThreadEntry,
  right: SidebarChildThreadEntry,
): number {
  return (
    autoExpandedTier(left) - autoExpandedTier(right) || compareByActivityDescThenKey(left, right)
  );
}

export function resolveParentChildPresentation<T extends EnvironmentThreadShell>(input: {
  readonly parentKey: string;
  readonly children: ReadonlyArray<T>;
  readonly section: ThreadListSection;
  readonly manuallyToggledCollapsed: boolean;
  readonly overflowExpanded: boolean;
  readonly completedExpanded: boolean;
  readonly forcedRevealChildKey?: string | null | undefined;
  readonly visibleLimit?: number | undefined;
}): SidebarParentChildPresentation<T> {
  const forcedRevealChildKey = input.forcedRevealChildKey ?? null;
  const autoExpandedChildren: SidebarChildThreadEntry<T>[] = [];
  const completedChildren: SidebarChildThreadEntry<T>[] = [];
  let hasForcedRevealChild = false;

  for (const thread of input.children) {
    const key = scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
    if (forcedRevealChildKey !== null && key === forcedRevealChildKey) {
      hasForcedRevealChild = true;
    }
    const kind = classifySidebarChildKind(thread) ?? "subagent";
    const status = resolveThreadListRowStatus(thread);
    const needsAttention = isNeedsAttentionStatus(status);
    const isActive = isActiveStatus(status);
    const autoExpanded =
      kind === "side-chat" ||
      needsAttention ||
      isActive ||
      (forcedRevealChildKey !== null && key === forcedRevealChildKey);
    const activityTimestampMs =
      toSortableTimestamp(resolveThreadActivityTimestamp(thread) ?? thread.createdAt) ?? 0;

    const entry: SidebarChildThreadEntry<T> = {
      key,
      parentKey: input.parentKey,
      thread,
      kind,
      status,
      needsAttention,
      isActive,
      autoExpanded,
      activityTimestampMs,
    };

    if (autoExpanded) {
      autoExpandedChildren.push(entry);
    } else {
      completedChildren.push(entry);
    }
  }

  autoExpandedChildren.sort(compareAutoExpandedEntries);
  completedChildren.sort(compareByActivityDescThenKey);

  const allChildren: ReadonlyArray<SidebarChildThreadEntry<T>> = [
    ...autoExpandedChildren,
    ...completedChildren,
  ];
  const isParentCollapsed =
    isParentChildrenCollapsedByDefault(input.section) !== input.manuallyToggledCollapsed &&
    !hasForcedRevealChild;

  if (isParentCollapsed) {
    return {
      parentKey: input.parentKey,
      totalCount: allChildren.length,
      allChildren,
      isParentCollapsed: true,
      visibleChildren: EMPTY_ENTRIES,
      overflowCount: 0,
      collapsedCompletedCount: 0,
      completedChildren,
      isOverflowExpanded: input.overflowExpanded,
      isCompletedExpanded: input.completedExpanded,
      hideParentSubagentsBadge: false,
    };
  }

  const visibleLimit = Math.max(0, input.visibleLimit ?? SIDEBAR_CHILD_DEFAULT_VISIBLE_LIMIT);
  let visibleAutoExpanded: ReadonlyArray<SidebarChildThreadEntry<T>>;
  if (input.overflowExpanded || autoExpandedChildren.length <= visibleLimit) {
    visibleAutoExpanded = autoExpandedChildren;
  } else {
    const capped = autoExpandedChildren.slice(0, visibleLimit);
    const forcedIndex =
      forcedRevealChildKey === null
        ? -1
        : autoExpandedChildren.findIndex((entry) => entry.key === forcedRevealChildKey);
    visibleAutoExpanded =
      forcedIndex >= visibleLimit ? [...capped, autoExpandedChildren[forcedIndex]!] : capped;
  }

  const overflowCount = autoExpandedChildren.length - visibleAutoExpanded.length;
  const visibleChildren =
    input.completedExpanded && completedChildren.length > 0
      ? [...visibleAutoExpanded, ...completedChildren]
      : visibleAutoExpanded;

  return {
    parentKey: input.parentKey,
    totalCount: allChildren.length,
    allChildren,
    isParentCollapsed: false,
    visibleChildren,
    overflowCount,
    collapsedCompletedCount: completedChildren.length,
    completedChildren,
    isOverflowExpanded: input.overflowExpanded,
    isCompletedExpanded: input.completedExpanded,
    hideParentSubagentsBadge: allChildren.length > 0,
  };
}
