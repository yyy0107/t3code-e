import { useAtomValue } from "@effect/atom-react";
import { parseScopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  buildChildToParentKeyMap,
  resolveSidebarHighlightState,
  type SidebarHighlightState,
} from "@t3tools/client-runtime/sidebar-child-selection";
import { createSidebarChildThreadsByParentAtom } from "@t3tools/client-runtime/state/sidebar-child-threads-atom";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { resolveListedAncestorThreadRef } from "@t3tools/client-runtime/state/threads";
import * as Atom from "effect/reactivity/Atom";

import { scopedThreadKey } from "../../lib/scopedEntities";
import { environmentThreadShells } from "../../state/threads";

const NULL_ROW_KEY_ATOM = Atom.make<string | null>(null);

const EMPTY_HIGHLIGHT_STATE: SidebarHighlightState = {
  primaryHighlightKey: null,
  secondaryHighlightKey: null,
  forceExpandParentKey: null,
  forceRevealChildKey: null,
};

const EMPTY_HIGHLIGHT_STATE_ATOM = Atom.make<SidebarHighlightState>(EMPTY_HIGHLIGHT_STATE);

const sidebarChildThreadsByParentAtom = createSidebarChildThreadsByParentAtom({
  threadShellsAtom: environmentThreadShells.quietThreadShellsAtom,
  delegatedUnderParentAtom: environmentThreadShells.delegatedUnderParentAtom,
});

const sidebarChildToParentKeyAtom = Atom.make((get) =>
  buildChildToParentKeyMap(get(sidebarChildThreadsByParentAtom)),
).pipe(Atom.withLabel("mobile:sidebar-child-to-parent-key"));

function sameSidebarHighlightState(
  prev: SidebarHighlightState,
  next: SidebarHighlightState,
): boolean {
  return (
    prev.primaryHighlightKey === next.primaryHighlightKey &&
    prev.secondaryHighlightKey === next.secondaryHighlightKey &&
    prev.forceExpandParentKey === next.forceExpandParentKey &&
    prev.forceRevealChildKey === next.forceRevealChildKey
  );
}

function resolveSidebarRouteThreadKey(
  openThreadKey: string | null,
  threads: ReadonlyArray<EnvironmentThreadShell>,
  childToParentKey: ReadonlyMap<string, string>,
): string | null {
  if (openThreadKey === null) return null;
  // Child threads shown under their parent keep their own row key so full-screen opens highlight them directly.
  if (childToParentKey.has(openThreadKey)) return openThreadKey;
  const openThreadRef = parseScopedThreadKey(openThreadKey);
  if (openThreadRef === null) return openThreadKey;
  const rowRef = resolveListedAncestorThreadRef(openThreadRef, threads);
  return scopedThreadKey(rowRef.environmentId, rowRef.threadId);
}

// Deriving the resolved key inside an atom family avoids subscribing to the full shell list when
// no row is selected (phone portrait) and avoids re-rendering on shell frames that do not change
// the open thread's highlighted sidebar row.
const sidebarRowThreadKeyAtom = Atom.family((openThreadKey: string) =>
  Atom.make((get): string | null =>
    resolveSidebarRouteThreadKey(
      openThreadKey,
      get(environmentThreadShells.quietThreadShellsAtom),
      get(sidebarChildToParentKeyAtom),
    ),
  ),
);

const sidebarThreadHighlightStateAtom = Atom.family((pairKey: string) => {
  const separator = pairKey.indexOf("\u0000");
  const openThreadKey = separator <= 0 ? null : pairKey.slice(0, separator);
  const inspectorThreadKey =
    separator < 0 || separator === pairKey.length - 1 ? null : pairKey.slice(separator + 1);
  return Atom.make((get): SidebarHighlightState => {
    const childToParentKey = get(sidebarChildToParentKeyAtom);
    const routeThreadKey = resolveSidebarRouteThreadKey(
      openThreadKey,
      get(environmentThreadShells.quietThreadShellsAtom),
      childToParentKey,
    );
    return resolveSidebarHighlightState({
      routeThreadKey,
      rightPanelThreadKey: inspectorThreadKey,
      childToParentKey,
    });
  }).pipe(Atom.withEquality(sameSidebarHighlightState));
});

/**
 * Resolves the primary highlighted sidebar row key for an open thread. Sidebar child threads
 * preserve their own key when opened full-screen; other unlisted threads fall back to their
 * nearest listed ancestor.
 */
export function useSidebarRowThreadKey(openThreadKey: string | null): string | null {
  return useAtomValue(
    openThreadKey === null ? NULL_ROW_KEY_ATOM : sidebarRowThreadKeyAtom(openThreadKey),
  );
}

/**
 * Resolves primary (full-screen / detail) and secondary (tablet inspector) highlight keys
 * along with forced parent-expand and child-reveal keys for the sidebar tree.
 */
export function useSidebarThreadHighlightState(
  openThreadKey: string | null,
  inspectorThreadKey: string | null,
): SidebarHighlightState {
  return useAtomValue(
    openThreadKey === null && inspectorThreadKey === null
      ? EMPTY_HIGHLIGHT_STATE_ATOM
      : sidebarThreadHighlightStateAtom(`${openThreadKey ?? ""}\u0000${inspectorThreadKey ?? ""}`),
  );
}
