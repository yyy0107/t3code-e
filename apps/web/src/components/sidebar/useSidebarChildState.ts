import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  buildChildToParentKeyMap,
  resolveSidebarHighlightState,
  type SidebarHighlightState,
} from "@t3tools/client-runtime/sidebar-child-selection";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import {
  buildSidebarChildThreadsByParent,
  resolveParentChildPresentation,
  sidebarParentCollapseStorageKey,
  toggleSidebarParentCollapseKey,
  type SidebarParentChildPresentation,
} from "@t3tools/client-runtime/state/sidebar-child-threads";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as Schema from "effect/Schema";
import { useState } from "react";
import { useLocalStorage } from "../../hooks/useLocalStorage";
import { useStableCallback } from "../../hooks/useStableCallback";
import {
  selectActiveRightPanelSurface,
  useRightPanelStore,
  type ThreadRightPanelState,
} from "../../rightPanelStore";
import type { SidebarSection } from "../Sidebar.logic";

const COLLAPSED_CHILD_PARENTS_KEY = "t3code:sidebar:collapsed-child-parents";
const CollapsedChildParentKeys = Schema.Array(Schema.String);
const NO_COLLAPSED_CHILD_PARENTS: ReadonlyArray<string> = [];
const EMPTY_STRING_SET: ReadonlySet<string> = new Set();

function toggleStringSetKey(current: ReadonlySet<string>, key: string): ReadonlySet<string> {
  const next = new Set(current);
  if (next.has(key)) next.delete(key);
  else next.add(key);
  return next;
}

function selectRightPanelThreadKey(
  byThreadKey: Record<string, ThreadRightPanelState>,
  routeThreadRef: ScopedThreadRef | null,
): string | null {
  if (routeThreadRef === null) return null;
  const surface = selectActiveRightPanelSurface(byThreadKey, routeThreadRef);
  if (surface === null) return null;
  if (surface.kind === "thread") {
    return scopedThreadKey(scopeThreadRef(routeThreadRef.environmentId, surface.threadId));
  }
  if (surface.kind === "linked-thread") {
    return scopedThreadKey(scopeThreadRef(surface.environmentId, surface.threadId));
  }
  return null;
}

export interface UseSidebarChildStateInput {
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly delegatedUnderParent: ReadonlySet<string>;
  readonly routeThreadRef: ScopedThreadRef | null;
}

export interface SidebarChildState {
  readonly childrenByParent: ReadonlyMap<string, ReadonlyArray<EnvironmentThreadShell>>;
  readonly childToParentKey: ReadonlyMap<string, string>;
  readonly highlightState: SidebarHighlightState;
  readonly childDisclosureKey: string;
  readonly toggleParentCollapsed: (section: SidebarSection, parentKey: string) => void;
  readonly toggleOverflow: (parentKey: string) => void;
  readonly toggleCompleted: (parentKey: string) => void;
  readonly getParentPresentation: (
    section: SidebarSection,
    parentKey: string,
  ) => SidebarParentChildPresentation | null;
}

export function useSidebarChildState(input: UseSidebarChildStateInput): SidebarChildState {
  const { threads, delegatedUnderParent, routeThreadRef } = input;
  const [storedCollapsedKeys, setStoredCollapsedKeys] = useLocalStorage(
    COLLAPSED_CHILD_PARENTS_KEY,
    NO_COLLAPSED_CHILD_PARENTS,
    CollapsedChildParentKeys,
  );
  const [expandedOverflowParents, setExpandedOverflowParents] =
    useState<ReadonlySet<string>>(EMPTY_STRING_SET);
  const [expandedCompletedParents, setExpandedCompletedParents] =
    useState<ReadonlySet<string>>(EMPTY_STRING_SET);
  const rightPanelThreadKey = useRightPanelStore((state) =>
    selectRightPanelThreadKey(state.byThreadKey, routeThreadRef),
  );

  const routeThreadKey = routeThreadRef === null ? null : scopedThreadKey(routeThreadRef);
  const collapsedKeySet = new Set(storedCollapsedKeys);
  const childrenByParent = buildSidebarChildThreadsByParent(threads, delegatedUnderParent);
  const childToParentKey = buildChildToParentKeyMap(childrenByParent);
  const highlightState = resolveSidebarHighlightState({
    routeThreadKey,
    rightPanelThreadKey,
    childToParentKey,
  });

  const toggleParentCollapsed = useStableCallback(
    (section: SidebarSection, parentKey: string): void => {
      setStoredCollapsedKeys((current) =>
        toggleSidebarParentCollapseKey(current, section, parentKey),
      );
    },
  );

  const toggleOverflow = useStableCallback((parentKey: string): void => {
    setExpandedOverflowParents((current) => toggleStringSetKey(current, parentKey));
  });

  const toggleCompleted = useStableCallback((parentKey: string): void => {
    setExpandedCompletedParents((current) => toggleStringSetKey(current, parentKey));
  });

  const childDisclosureKey = [
    storedCollapsedKeys.join(","),
    [...expandedOverflowParents].sort().join(","),
    [...expandedCompletedParents].sort().join(","),
    highlightState.forceExpandParentKey ?? "",
    highlightState.forceRevealChildKey ?? "",
  ].join("|");

  const getParentPresentation = (
    section: SidebarSection,
    parentKey: string,
  ): SidebarParentChildPresentation | null => {
    const children = childrenByParent.get(parentKey);
    if (children === undefined || children.length === 0) return null;
    const collapseStorageKey = sidebarParentCollapseStorageKey(section, parentKey);
    return resolveParentChildPresentation({
      parentKey,
      children,
      section,
      manuallyToggledCollapsed: collapsedKeySet.has(collapseStorageKey),
      overflowExpanded: expandedOverflowParents.has(parentKey),
      completedExpanded: expandedCompletedParents.has(parentKey),
      forcedRevealChildKey:
        highlightState.forceExpandParentKey === parentKey
          ? highlightState.forceRevealChildKey
          : null,
    });
  };

  return {
    childrenByParent,
    childToParentKey,
    highlightState,
    childDisclosureKey,
    toggleParentCollapsed,
    toggleOverflow,
    toggleCompleted,
    getParentPresentation,
  };
}
