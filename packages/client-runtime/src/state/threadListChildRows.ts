import type { EnvironmentThreadShell } from "./models.ts";
import {
  SIDEBAR_CHILD_DEFAULT_VISIBLE_LIMIT,
  type SidebarChildThreadEntry,
  type SidebarParentChildPresentation,
} from "./sidebarChildThreads.ts";

export type ThreadListChildRowItem<T extends EnvironmentThreadShell = EnvironmentThreadShell> =
  | {
      readonly kind: "child-thread";
      readonly key: string;
      readonly parentKey: string;
      readonly entry: SidebarChildThreadEntry<T>;
      readonly isLastInParent: boolean;
      readonly highlight: "primary" | "secondary" | null;
    }
  | {
      readonly kind: "child-overflow-toggle";
      readonly key: string;
      readonly parentKey: string;
      readonly hiddenCount: number;
      readonly expanded: boolean;
      readonly isLastInParent: boolean;
    }
  | {
      readonly kind: "child-completed-toggle";
      readonly key: string;
      readonly parentKey: string;
      readonly completedCount: number;
      readonly expanded: boolean;
      readonly isLastInParent: boolean;
    };

export interface ParentChildRowMeta {
  readonly hasChildren: boolean;
  readonly childCount: number;
  readonly isParentCollapsed: boolean;
  readonly hideSubagentsBadge: boolean;
}

const EMPTY_CHILD_ROW_ITEMS: ReadonlyArray<never> = Object.freeze([]);

function resolveChildHighlight(
  entryKey: string,
  primaryHighlightKey: string | null,
  secondaryHighlightKey: string | null,
): "primary" | "secondary" | null {
  if (primaryHighlightKey !== null && entryKey === primaryHighlightKey) {
    return "primary";
  }
  if (secondaryHighlightKey !== null && entryKey === secondaryHighlightKey) {
    return "secondary";
  }
  return null;
}

export function buildParentChildRowItems<T extends EnvironmentThreadShell>(input: {
  readonly presentation: SidebarParentChildPresentation<T>;
  readonly primaryHighlightKey: string | null;
  readonly secondaryHighlightKey: string | null;
  readonly visibleLimit?: number | undefined;
}): {
  readonly parentMeta: ParentChildRowMeta;
  readonly items: ReadonlyArray<ThreadListChildRowItem<T>>;
} {
  const { presentation, primaryHighlightKey, secondaryHighlightKey } = input;
  const parentMeta: ParentChildRowMeta = {
    hasChildren: presentation.totalCount > 0,
    childCount: presentation.totalCount,
    isParentCollapsed: presentation.isParentCollapsed,
    hideSubagentsBadge: presentation.hideParentSubagentsBadge,
  };

  if (presentation.isParentCollapsed || presentation.totalCount === 0) {
    return { parentMeta, items: EMPTY_CHILD_ROW_ITEMS };
  }

  const { parentKey } = presentation;
  const completedKeys = new Set<string>();
  for (const entry of presentation.completedChildren) {
    completedKeys.add(entry.key);
  }

  // resolveParentChildPresentation appends completedChildren into visibleChildren when expanded;
  // strip them here so completed rows render once, directly beneath child-completed-toggle.
  const visibleAutoExpanded =
    completedKeys.size === 0
      ? presentation.visibleChildren
      : presentation.visibleChildren.filter((entry) => !completedKeys.has(entry.key));

  const items: ThreadListChildRowItem<T>[] = [];

  for (const entry of visibleAutoExpanded) {
    items.push({
      kind: "child-thread",
      key: `child:${entry.key}`,
      parentKey,
      entry,
      isLastInParent: false,
      highlight: resolveChildHighlight(entry.key, primaryHighlightKey, secondaryHighlightKey),
    });
  }

  const visibleLimit = Math.max(0, input.visibleLimit ?? SIDEBAR_CHILD_DEFAULT_VISIBLE_LIMIT);
  const totalAutoExpanded = Math.max(
    visibleAutoExpanded.length + presentation.overflowCount,
    presentation.allChildren.length - presentation.completedChildren.length,
  );
  if (
    presentation.overflowCount > 0 ||
    (presentation.isOverflowExpanded && totalAutoExpanded > visibleLimit)
  ) {
    items.push({
      kind: "child-overflow-toggle",
      key: `child-overflow:${parentKey}`,
      parentKey,
      hiddenCount: presentation.overflowCount,
      expanded: presentation.isOverflowExpanded,
      isLastInParent: false,
    });
  }

  const completedCount =
    presentation.collapsedCompletedCount > 0
      ? presentation.collapsedCompletedCount
      : presentation.isCompletedExpanded
        ? presentation.completedChildren.length
        : 0;
  if (completedCount > 0) {
    items.push({
      kind: "child-completed-toggle",
      key: `child-completed:${parentKey}`,
      parentKey,
      completedCount,
      expanded: presentation.isCompletedExpanded,
      isLastInParent: false,
    });
    if (presentation.isCompletedExpanded) {
      for (const entry of presentation.completedChildren) {
        items.push({
          kind: "child-thread",
          key: `child:${entry.key}`,
          parentKey,
          entry,
          isLastInParent: false,
          highlight: resolveChildHighlight(entry.key, primaryHighlightKey, secondaryHighlightKey),
        });
      }
    }
  }

  if (items.length === 0) {
    return { parentMeta, items: EMPTY_CHILD_ROW_ITEMS };
  }

  const lastIndex = items.length - 1;
  items[lastIndex] = { ...items[lastIndex]!, isLastInParent: true };
  return { parentMeta, items };
}
