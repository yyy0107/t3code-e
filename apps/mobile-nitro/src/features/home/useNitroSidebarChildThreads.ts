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
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Atom from "effect/reactivity/Atom";
import { useCallback, useMemo, useState } from "react";

import { t3Platform } from "../../platform/native.ts";
import { appAtomRegistry } from "../../state/registry.ts";

const COLLAPSED_CHILD_PARENTS_FILE = "sidebar-collapsed-child-parents.json";
const NO_COLLAPSED_CHILD_PARENTS: ReadonlyArray<string> = [];
const EMPTY_STRING_SET: ReadonlySet<string> = new Set();

const CollapsedChildParentKeysSchema = Schema.Array(Schema.String);
const decodeCollapsedKeysJson = Schema.decodeUnknownOption(
  Schema.fromJsonString(CollapsedChildParentKeysSchema),
);
const encodeCollapsedKeysJson = Schema.encodeSync(
  Schema.fromJsonString(CollapsedChildParentKeysSchema),
);

function decodeCollapsedKeys(raw: string | undefined): ReadonlyArray<string> {
  if (raw === undefined) return NO_COLLAPSED_CHILD_PARENTS;
  const parsed = decodeCollapsedKeysJson(raw);
  if (Option.isNone(parsed) || parsed.value.length === 0) return NO_COLLAPSED_CHILD_PARENTS;
  const unique = [...new Set(parsed.value.filter((key) => key.length > 0))];
  return unique.length === 0 ? NO_COLLAPSED_CHILD_PARENTS : unique;
}

function readStoredCollapsedChildParents(): ReadonlyArray<string> {
  let raw: string | undefined;
  try {
    raw = t3Platform().readCacheFileSync(COLLAPSED_CHILD_PARENTS_FILE);
  } catch {
    raw = undefined;
  }
  return decodeCollapsedKeys(raw);
}

let collapsedChildParentsAtom: Atom.Writable<ReadonlyArray<string>> | undefined;
let pendingWrite: Promise<void> = Promise.resolve();

// Lazily reads the cache file on first use rather than module import so native bindings are ready.
function getCollapsedChildParentsAtom(): Atom.Writable<ReadonlyArray<string>> {
  if (collapsedChildParentsAtom === undefined) {
    collapsedChildParentsAtom = Atom.make<ReadonlyArray<string>>(
      readStoredCollapsedChildParents(),
    ).pipe(Atom.keepAlive, Atom.withLabel("nitro:sidebar-collapsed-child-parents"));
  }
  return collapsedChildParentsAtom;
}

function persistCollapsedChildParents(next: ReadonlyArray<string>): void {
  const encoded = encodeCollapsedKeysJson(next);
  pendingWrite = pendingWrite
    .then(() => t3Platform().writeCacheFile(COLLAPSED_CHILD_PARENTS_FILE, encoded))
    .catch(() => undefined);
}

function toggleStringSetKey(current: ReadonlySet<string>, key: string): ReadonlySet<string> {
  const next = new Set(current);
  if (next.has(key)) next.delete(key);
  else next.add(key);
  return next;
}

export interface UseNitroSidebarChildThreadsInput {
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly delegatedUnderParent: ReadonlySet<string>;
  readonly activeThreadKey: string | null;
  readonly inspectorThreadKey: string | null;
}

export interface NitroParentChildRows {
  readonly parentMeta: ParentChildRowMeta;
  readonly items: ReadonlyArray<ThreadListChildRowItem>;
}

export interface NitroSidebarChildThreadsState {
  readonly childrenByParent: ReadonlyMap<string, ReadonlyArray<EnvironmentThreadShell>>;
  readonly childToParentKey: ReadonlyMap<string, string>;
  readonly highlightState: SidebarHighlightState;
  readonly expandedOverflowParents: ReadonlySet<string>;
  readonly expandedCompletedParents: ReadonlySet<string>;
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
  ) => NitroParentChildRows | null;
}

export function useNitroSidebarChildThreads(
  input: UseNitroSidebarChildThreadsInput,
): NitroSidebarChildThreadsState {
  const { threads, delegatedUnderParent, activeThreadKey, inspectorThreadKey } = input;
  const storedCollapsedKeys = useAtomValue(getCollapsedChildParentsAtom());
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
        routeThreadKey: activeThreadKey,
        rightPanelThreadKey: inspectorThreadKey,
        childToParentKey,
      }),
    [activeThreadKey, inspectorThreadKey, childToParentKey],
  );

  const toggleParentCollapsed = useCallback(
    (section: ThreadListSection, parentKey: string): void => {
      const atom = getCollapsedChildParentsAtom();
      const next = toggleSidebarParentCollapseKey(appAtomRegistry.get(atom), section, parentKey);
      appAtomRegistry.set(atom, next);
      persistCollapsedChildParents(next);
    },
    [],
  );

  const toggleOverflow = useCallback((parentKey: string): void => {
    setExpandedOverflowParents((current) => toggleStringSetKey(current, parentKey));
  }, []);

  const toggleCompleted = useCallback((parentKey: string): void => {
    setExpandedCompletedParents((current) => toggleStringSetKey(current, parentKey));
  }, []);

  const getParentPresentation = useCallback(
    (section: ThreadListSection, parentKey: string): SidebarParentChildPresentation | null => {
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
    },
    [
      childrenByParent,
      collapsedKeySet,
      expandedOverflowParents,
      expandedCompletedParents,
      highlightState.forceExpandParentKey,
      highlightState.forceRevealChildKey,
    ],
  );

  const getParentChildRows = useCallback(
    (section: ThreadListSection, parentKey: string): NitroParentChildRows | null => {
      const presentation = getParentPresentation(section, parentKey);
      if (presentation === null) return null;
      return buildParentChildRowItems({
        presentation,
        primaryHighlightKey: highlightState.primaryHighlightKey,
        secondaryHighlightKey: highlightState.secondaryHighlightKey,
      });
    },
    [
      getParentPresentation,
      highlightState.primaryHighlightKey,
      highlightState.secondaryHighlightKey,
    ],
  );

  return useMemo(
    () => ({
      childrenByParent,
      childToParentKey,
      highlightState,
      expandedOverflowParents,
      expandedCompletedParents,
      toggleParentCollapsed,
      toggleOverflow,
      toggleCompleted,
      getParentPresentation,
      getParentChildRows,
    }),
    [
      childrenByParent,
      childToParentKey,
      highlightState,
      expandedOverflowParents,
      expandedCompletedParents,
      toggleParentCollapsed,
      toggleOverflow,
      toggleCompleted,
      getParentPresentation,
      getParentChildRows,
    ],
  );
}
