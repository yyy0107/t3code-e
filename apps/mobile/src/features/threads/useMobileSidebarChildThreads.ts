import { useAtomValue } from "@effect/atom-react";
import {
  buildChildToParentKeyMap,
  resolveSidebarHighlightState,
  type SidebarHighlightState,
} from "@t3tools/client-runtime/sidebar-child-selection";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import {
  buildSidebarChildThreadsByParent,
  resolveParentChildPresentation,
  sidebarParentCollapseStorageKey,
  toggleSidebarParentCollapseKey,
  type SidebarParentChildPresentation,
} from "@t3tools/client-runtime/state/sidebar-child-threads";
import type { ThreadListSection } from "@t3tools/client-runtime/state/thread-list";
import {
  buildParentChildRowItems,
  type ParentChildRowMeta,
  type ThreadListChildRowItem,
} from "@t3tools/client-runtime/state/thread-list-child-rows";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Atom from "effect/reactivity/Atom";
import { useMemo, useState } from "react";

import { writeFileAtomically } from "../../lib/atomic-file";
import { scopedThreadKey } from "../../lib/scopedEntities";
import { SerializedAsyncQueue } from "../../lib/serialized-async-queue";
import { appAtomRegistry } from "../../state/atom-registry";

const COLLAPSED_CHILD_PARENTS_FILE_NAME = "sidebar-collapsed-child-parents.json";
const EMPTY_KEYS: ReadonlyArray<string> = [];
const EMPTY_STRING_SET: ReadonlySet<string> = new Set();

const collapsedChildParentsAtom = Atom.make<ReadonlyArray<string>>(EMPTY_KEYS).pipe(
  Atom.keepAlive,
  Atom.withLabel("mobile:sidebar-collapsed-child-parents"),
);

const hydratedCollapsedChildParentsAtom = Atom.make((get) => {
  void loadCollapsedParents();
  return get(collapsedChildParentsAtom);
}).pipe(Atom.keepAlive, Atom.withLabel("mobile:sidebar-collapsed-child-parents:hydrated"));

const persistenceQueue = new SerializedAsyncQueue();
let loadPromise: Promise<void> | null = null;
// Buffers toggles made before disk hydration completes so neither disk state nor user taps are lost.
let pendingPreLoadToggles: Array<{
  readonly section: ThreadListSection;
  readonly parentKey: string;
}> | null = [];

async function collapsedParentsFile() {
  const { File, Paths } = await import("expo-file-system");
  return new File(Paths.document, COLLAPSED_CHILD_PARENTS_FILE_NAME);
}

function decodeStoredKeys(raw: string): ReadonlyArray<string> {
  if (!raw.trim()) return EMPTY_KEYS;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return EMPTY_KEYS;
    const seen = new Set<string>();
    const keys: string[] = [];
    for (const entry of parsed) {
      if (typeof entry === "string" && entry.length > 0 && !seen.has(entry)) {
        seen.add(entry);
        keys.push(entry);
      }
    }
    return keys;
  } catch {
    return EMPTY_KEYS;
  }
}

function persistCollapsedParents(): Promise<void> {
  return persistenceQueue.run(async () => {
    try {
      const keys = appAtomRegistry.get(collapsedChildParentsAtom);
      await writeFileAtomically(await collapsedParentsFile(), JSON.stringify(keys));
    } catch {
      // Keep in-memory state if local disk persistence is unavailable.
    }
  });
}

function loadCollapsedParents(): Promise<void> {
  if (loadPromise !== null) return loadPromise;
  loadPromise = (async () => {
    try {
      const file = await collapsedParentsFile();
      const stored = file.exists ? decodeStoredKeys(await file.text()) : EMPTY_KEYS;
      const queued = pendingPreLoadToggles ?? [];
      pendingPreLoadToggles = null;
      let merged = stored;
      for (const toggle of queued) {
        merged = toggleSidebarParentCollapseKey(merged, toggle.section, toggle.parentKey);
      }
      if (merged.length > 0 || queued.length > 0) {
        appAtomRegistry.set(collapsedChildParentsAtom, merged);
      }
      if (queued.length > 0) {
        void persistCollapsedParents();
      }
    } catch {
      pendingPreLoadToggles = null;
    }
  })();
  return loadPromise;
}

function toggleParentCollapsed(section: ThreadListSection, parentKey: string): void {
  const current = appAtomRegistry.get(collapsedChildParentsAtom);
  const next = toggleSidebarParentCollapseKey(current, section, parentKey);
  appAtomRegistry.set(collapsedChildParentsAtom, next);
  if (pendingPreLoadToggles !== null) {
    pendingPreLoadToggles.push({ section, parentKey });
    return;
  }
  void persistCollapsedParents();
}

function toggleStringSetKey(current: ReadonlySet<string>, key: string): ReadonlySet<string> {
  const next = new Set(current);
  if (next.has(key)) next.delete(key);
  else next.add(key);
  return next;
}

type NavigationRouteLike = { readonly name: string; readonly params?: object };

/** Extracts the child thread key open in the active Thread route's tablet inspector pane. */
export function selectInspectorThreadKeyFromNavigationState(
  state:
    | {
        readonly index: number;
        readonly routes: ReadonlyArray<NavigationRouteLike>;
      }
    | undefined,
): string | null {
  if (state === undefined) return null;
  const params = state.routes
    .slice(0, state.index + 1)
    .findLast((route) => route.name.startsWith("Thread"))?.params;
  if (!params || !("inspector" in params)) return null;
  const inspector = params.inspector;
  if (
    typeof inspector !== "object" ||
    inspector === null ||
    !("type" in inspector) ||
    (inspector.type !== "thread" && inspector.type !== "linkedThread") ||
    !("environmentId" in inspector) ||
    !("threadId" in inspector) ||
    typeof inspector.environmentId !== "string" ||
    typeof inspector.threadId !== "string"
  ) {
    return null;
  }
  try {
    return scopedThreadKey(
      EnvironmentId.make(inspector.environmentId),
      ThreadId.make(inspector.threadId),
    );
  } catch {
    return null;
  }
}

export interface MobileParentChildRows {
  readonly parentMeta: ParentChildRowMeta;
  readonly items: ReadonlyArray<ThreadListChildRowItem>;
}

export interface UseMobileSidebarChildThreadsInput {
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly delegatedUnderParent: ReadonlySet<string>;
  readonly openThreadKey: string | null;
  readonly inspectorThreadKey: string | null;
}

export interface MobileSidebarChildThreadsState {
  readonly childrenByParent: ReadonlyMap<string, ReadonlyArray<EnvironmentThreadShell>>;
  readonly childToParentKey: ReadonlyMap<string, string>;
  readonly highlightState: SidebarHighlightState;
  readonly toggleParentCollapsed: (section: ThreadListSection, parentKey: string) => void;
  readonly toggleOverflow: (parentKey: string) => void;
  readonly toggleCompleted: (parentKey: string) => void;
  readonly getParentPresentation: (
    section: ThreadListSection,
    parentKey: string,
  ) => SidebarParentChildPresentation | null;
  readonly getParentChildRows: (
    section: ThreadListSection,
    parentKey: string,
  ) => MobileParentChildRows | null;
}

export function useMobileSidebarChildThreads(
  input: UseMobileSidebarChildThreadsInput,
): MobileSidebarChildThreadsState {
  const { threads, delegatedUnderParent, openThreadKey, inspectorThreadKey } = input;
  const storedCollapsedKeys = useAtomValue(hydratedCollapsedChildParentsAtom);
  const [expandedOverflowParents, setExpandedOverflowParents] =
    useState<ReadonlySet<string>>(EMPTY_STRING_SET);
  const [expandedCompletedParents, setExpandedCompletedParents] =
    useState<ReadonlySet<string>>(EMPTY_STRING_SET);

  const collapsedKeySet = useMemo(() => new Set(storedCollapsedKeys), [storedCollapsedKeys]);
  const childrenByParent = useMemo(
    () => buildSidebarChildThreadsByParent(threads, delegatedUnderParent),
    [threads, delegatedUnderParent],
  );
  const childToParentKey = useMemo(
    () => buildChildToParentKeyMap(childrenByParent),
    [childrenByParent],
  );
  const highlightState = useMemo(
    () =>
      resolveSidebarHighlightState({
        routeThreadKey: openThreadKey,
        rightPanelThreadKey: inspectorThreadKey,
        childToParentKey,
      }),
    [openThreadKey, inspectorThreadKey, childToParentKey],
  );

  const toggleOverflow = (parentKey: string): void => {
    setExpandedOverflowParents((current) => toggleStringSetKey(current, parentKey));
  };

  const toggleCompleted = (parentKey: string): void => {
    setExpandedCompletedParents((current) => toggleStringSetKey(current, parentKey));
  };

  const getParentPresentation = (
    section: ThreadListSection,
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

  const getParentChildRows = (
    section: ThreadListSection,
    parentKey: string,
  ): MobileParentChildRows | null => {
    const presentation = getParentPresentation(section, parentKey);
    if (presentation === null) return null;
    return buildParentChildRowItems({
      presentation,
      primaryHighlightKey: highlightState.primaryHighlightKey,
      secondaryHighlightKey: highlightState.secondaryHighlightKey,
    });
  };

  return {
    childrenByParent,
    childToParentKey,
    highlightState,
    toggleParentCollapsed,
    toggleOverflow,
    toggleCompleted,
    getParentPresentation,
    getParentChildRows,
  };
}
