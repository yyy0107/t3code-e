import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";

import { scopeThreadRef, scopedThreadKey } from "./environment/scoped.ts";
import { type SideThreadKind, sideThreadKindOf } from "./sideThread.ts";
import {
  type EnvironmentThreadShell,
  type ThreadStructureRuntime,
  threadRuntimeIsActive,
} from "./state/models.ts";

export interface SidebarHighlightState {
  readonly primaryHighlightKey: string | null;
  readonly secondaryHighlightKey: string | null;
  readonly forceExpandParentKey: string | null;
  readonly forceRevealChildKey: string | null;
}

export type ChildThreadContextAction = "open-panel" | "open-main" | "rename" | "stop" | "archive";

// Accepts both EnvironmentThreadShell (which keeps creationSource/status on `source`)
// and flat shell projections that expose those fields directly.
export type ChildThreadActionTarget = Pick<EnvironmentThreadShell, "lineage"> & {
  readonly creationSource?: OrchestrationV2ThreadShell["creationSource"] | undefined;
  readonly delegatedFrom?: EnvironmentThreadShell["delegatedFrom"] | undefined;
  readonly runtime?: ThreadStructureRuntime | null | undefined;
  readonly status?: OrchestrationV2ThreadShell["status"] | "active" | undefined;
  readonly source?:
    | Partial<Pick<OrchestrationV2ThreadShell, "creationSource" | "status">>
    | undefined;
};

const ACTIVE_CHILD_STATUSES: ReadonlySet<string> = new Set([
  "active",
  "preparing",
  "queued",
  "starting",
  "running",
  "waiting",
]);

export function buildChildToParentKeyMap(
  childrenByParent: ReadonlyMap<
    string,
    ReadonlyArray<Pick<EnvironmentThreadShell, "environmentId" | "id">>
  >,
): ReadonlyMap<string, string> {
  const childToParent = new Map<string, string>();
  for (const [parentKey, children] of childrenByParent) {
    for (const child of children) {
      childToParent.set(scopedThreadKey(scopeThreadRef(child.environmentId, child.id)), parentKey);
    }
  }
  return childToParent;
}

export function resolveSidebarHighlightState(input: {
  readonly routeThreadKey: string | null;
  readonly rightPanelThreadKey: string | null;
  readonly childToParentKey: ReadonlyMap<string, string>;
}): SidebarHighlightState {
  const { routeThreadKey, rightPanelThreadKey, childToParentKey } = input;

  if (routeThreadKey !== null && childToParentKey.has(routeThreadKey)) {
    return {
      primaryHighlightKey: routeThreadKey,
      secondaryHighlightKey: null,
      forceExpandParentKey: childToParentKey.get(routeThreadKey) ?? null,
      forceRevealChildKey: routeThreadKey,
    };
  }

  if (
    routeThreadKey !== null &&
    rightPanelThreadKey !== null &&
    childToParentKey.get(rightPanelThreadKey) === routeThreadKey
  ) {
    return {
      primaryHighlightKey: routeThreadKey,
      secondaryHighlightKey: rightPanelThreadKey,
      forceExpandParentKey: routeThreadKey,
      forceRevealChildKey: rightPanelThreadKey,
    };
  }

  if (rightPanelThreadKey !== null && childToParentKey.has(rightPanelThreadKey)) {
    return {
      primaryHighlightKey: routeThreadKey,
      secondaryHighlightKey: rightPanelThreadKey,
      forceExpandParentKey: childToParentKey.get(rightPanelThreadKey) ?? null,
      forceRevealChildKey: rightPanelThreadKey,
    };
  }

  return {
    primaryHighlightKey: routeThreadKey,
    secondaryHighlightKey: null,
    forceExpandParentKey: null,
    forceRevealChildKey: null,
  };
}

function childThreadKindOf(
  child: ChildThreadActionTarget,
): Exclude<SideThreadKind, "linked"> | null {
  const creationSource = child.creationSource ?? child.source?.creationSource;
  const kind = sideThreadKindOf(
    creationSource === undefined
      ? { lineage: child.lineage }
      : { lineage: child.lineage, creationSource },
  );
  if (kind !== null) {
    return kind;
  }
  return child.delegatedFrom != null ? "subagent" : null;
}

function isChildThreadActive(child: ChildThreadActionTarget): boolean {
  if (threadRuntimeIsActive(child.runtime)) {
    return true;
  }
  if (child.status !== undefined) {
    return ACTIVE_CHILD_STATUSES.has(child.status);
  }
  if (child.runtime != null) {
    return false;
  }
  const sourceStatus = child.source?.status;
  return sourceStatus !== undefined && ACTIVE_CHILD_STATUSES.has(sourceStatus);
}

export function canPerformChildThreadAction(
  child: ChildThreadActionTarget,
  action: ChildThreadContextAction,
): boolean {
  if (action === "open-panel" || action === "open-main") {
    return true;
  }
  const kind = childThreadKindOf(child);
  if (kind !== "side-chat" && kind !== "subagent") {
    return false;
  }
  switch (action) {
    case "rename":
    case "archive":
      return true;
    case "stop":
      return isChildThreadActive(child);
  }
}
