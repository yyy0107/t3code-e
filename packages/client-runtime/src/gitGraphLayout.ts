import type { GitGraphCommit, GitGraphRef, GitGraphWorktree } from "@t3tools/contracts/gitGraph";

const GIT_GRAPH_PALETTE = [
  "#3b82f6",
  "#10b981",
  "#f59e0b",
  "#8b5cf6",
  "#ec4899",
  "#06b6d4",
  "#f97316",
  "#84cc16",
] as const;

export interface GitGraphLaneSegment {
  readonly lane: number;
  readonly colorIndex: number;
}

export interface GitGraphLaneEdge {
  readonly fromLane: number;
  readonly toLane: number;
  readonly colorIndex: number;
}

export interface GitGraphLayoutRow {
  readonly id: string;
  readonly kind: "working-tree" | "commit";
  readonly commit: GitGraphCommit | null;
  readonly lane: number;
  readonly colorIndex: number;
  readonly isHead: boolean;
  readonly isMerge: boolean;
  readonly passThroughLanes: ReadonlyArray<GitGraphLaneSegment>;
  readonly incomingEdges: ReadonlyArray<GitGraphLaneEdge>;
  readonly outgoingEdges: ReadonlyArray<GitGraphLaneEdge>;
}

export interface GitGraphLayout {
  readonly maxLanes: number;
  readonly rows: ReadonlyArray<GitGraphLayoutRow>;
}

interface ActiveLane {
  readonly expectedSha: string;
  readonly colorIndex: number;
}

function nextFreeColorIndex(used: ReadonlySet<number>, counter: { value: number }): number {
  for (let offset = 0; offset < GIT_GRAPH_PALETTE.length; offset += 1) {
    const candidate = (counter.value + offset) % GIT_GRAPH_PALETTE.length;
    if (!used.has(candidate)) {
      counter.value = (candidate + 1) % GIT_GRAPH_PALETTE.length;
      return candidate;
    }
  }
  const fallback = counter.value % GIT_GRAPH_PALETTE.length;
  counter.value = (counter.value + 1) % GIT_GRAPH_PALETTE.length;
  return fallback;
}

function firstFreeSlot(lanes: ReadonlyArray<ActiveLane | null>): number {
  const emptyIndex = lanes.findIndex((slot) => slot === null);
  return emptyIndex >= 0 ? emptyIndex : lanes.length;
}

function trimTrailingEmptyLanes(lanes: Array<ActiveLane | null>): void {
  while (lanes.length > 0 && lanes[lanes.length - 1] === null) {
    lanes.pop();
  }
}

/**
 * Computes deterministic swimlane columns and incoming/outgoing edges for a
 * topologically ordered commit list (plus an optional uncommitted changes row).
 */
export function computeGitGraphLayout(input: {
  readonly commits: ReadonlyArray<GitGraphCommit>;
  readonly headSha: string | null;
  readonly showWorkingTreeRow?: boolean;
}): GitGraphLayout {
  const rows: GitGraphLayoutRow[] = [];
  const activeLanes: Array<ActiveLane | null> = [];
  const colorCounter = { value: 0 };
  let maxLanes = 1;

  if (input.showWorkingTreeRow) {
    const wtColor = 0;
    const outgoingEdges: GitGraphLaneEdge[] = [];
    if (input.headSha) {
      activeLanes.push({ expectedSha: input.headSha, colorIndex: wtColor });
      outgoingEdges.push({ fromLane: 0, toLane: 0, colorIndex: wtColor });
      colorCounter.value = 1;
    }
    rows.push({
      id: "__working_tree__",
      kind: "working-tree",
      commit: null,
      lane: 0,
      colorIndex: wtColor,
      isHead: false,
      isMerge: false,
      passThroughLanes: [],
      incomingEdges: [],
      outgoingEdges,
    });
  }

  for (const commit of input.commits) {
    const matchingLaneIndices: number[] = [];
    for (let i = 0; i < activeLanes.length; i += 1) {
      if (activeLanes[i]?.expectedSha === commit.sha) {
        matchingLaneIndices.push(i);
      }
    }

    let commitLane: number;
    let commitColor: number;
    const incomingEdges: GitGraphLaneEdge[] = [];

    if (matchingLaneIndices.length > 0) {
      commitLane = matchingLaneIndices[0]!;
      commitColor = activeLanes[commitLane]!.colorIndex;
      for (const laneIdx of matchingLaneIndices) {
        const entry = activeLanes[laneIdx]!;
        incomingEdges.push({
          fromLane: laneIdx,
          toLane: commitLane,
          colorIndex: entry.colorIndex,
        });
        activeLanes[laneIdx] = null;
      }
    } else {
      const usedColors = new Set<number>();
      for (const slot of activeLanes) {
        if (slot) usedColors.add(slot.colorIndex);
      }
      commitLane = firstFreeSlot(activeLanes);
      commitColor = nextFreeColorIndex(usedColors, colorCounter);
      if (commitLane === activeLanes.length) {
        activeLanes.push(null);
      }
    }

    const passThroughLanes: GitGraphLaneSegment[] = [];
    for (let i = 0; i < activeLanes.length; i += 1) {
      const slot = activeLanes[i];
      if (slot != null && i !== commitLane) {
        passThroughLanes.push({ lane: i, colorIndex: slot.colorIndex });
      }
    }

    const outgoingEdges: GitGraphLaneEdge[] = [];
    const parents = commit.parents;

    if (parents.length > 0) {
      const firstParent = parents[0]!;
      const existingFirstParentLane = activeLanes.findIndex(
        (slot) => slot?.expectedSha === firstParent,
      );
      if (existingFirstParentLane >= 0 && existingFirstParentLane < commitLane) {
        outgoingEdges.push({
          fromLane: commitLane,
          toLane: existingFirstParentLane,
          colorIndex: commitColor,
        });
      } else {
        activeLanes[commitLane] = { expectedSha: firstParent, colorIndex: commitColor };
        outgoingEdges.push({
          fromLane: commitLane,
          toLane: commitLane,
          colorIndex: commitColor,
        });
      }

      for (let p = 1; p < parents.length; p += 1) {
        const parentSha = parents[p]!;
        const existingLane = activeLanes.findIndex((slot) => slot?.expectedSha === parentSha);
        if (existingLane >= 0) {
          outgoingEdges.push({
            fromLane: commitLane,
            toLane: existingLane,
            colorIndex: activeLanes[existingLane]!.colorIndex,
          });
        } else {
          const usedColors = new Set<number>();
          for (const slot of activeLanes) {
            if (slot) usedColors.add(slot.colorIndex);
          }
          const newLane = firstFreeSlot(activeLanes);
          const newColor = nextFreeColorIndex(usedColors, colorCounter);
          if (newLane === activeLanes.length) {
            activeLanes.push({ expectedSha: parentSha, colorIndex: newColor });
          } else {
            activeLanes[newLane] = { expectedSha: parentSha, colorIndex: newColor };
          }
          outgoingEdges.push({
            fromLane: commitLane,
            toLane: newLane,
            colorIndex: newColor,
          });
        }
      }
    }

    maxLanes = Math.max(
      maxLanes,
      commitLane + 1,
      activeLanes.length,
      ...incomingEdges.map((edge) => Math.max(edge.fromLane, edge.toLane) + 1),
      ...outgoingEdges.map((edge) => Math.max(edge.fromLane, edge.toLane) + 1),
    );

    trimTrailingEmptyLanes(activeLanes);

    rows.push({
      id: commit.sha,
      kind: "commit",
      commit,
      lane: commitLane,
      colorIndex: commitColor,
      isHead: input.headSha === commit.sha,
      isMerge: parents.length > 1,
      passThroughLanes,
      incomingEdges,
      outgoingEdges,
    });
  }

  return { maxLanes, rows };
}

export interface GitGraphThreadLinkCandidate {
  readonly id: string;
  readonly title: string;
  readonly branch: string | null;
  readonly worktreePath: string | null;
}

export interface GitGraphThreadBadge {
  readonly threadId: string;
  readonly title: string;
  readonly branch: string | null;
  readonly worktreePath: string | null;
}

function normalizePathKey(value: string): string {
  return value.replace(/\\/g, "/").replace(/\/+$/, "");
}

/**
 * Matches threads belonging to a project onto commits via their worktree path or branch ref.
 */
export function matchThreadsToCommits(input: {
  readonly refs: ReadonlyArray<GitGraphRef>;
  readonly worktrees: ReadonlyArray<GitGraphWorktree>;
  readonly threads: ReadonlyArray<GitGraphThreadLinkCandidate>;
}): ReadonlyMap<string, ReadonlyArray<GitGraphThreadBadge>> {
  const byCommit = new Map<string, GitGraphThreadBadge[]>();
  const shaByBranch = new Map<string, string>();
  const shaByWorktreePath = new Map<string, string>();

  for (const ref of input.refs) {
    if (ref.kind === "local" && !shaByBranch.has(ref.name)) {
      shaByBranch.set(ref.name, ref.commitSha);
    }
    if (ref.worktreePath) {
      shaByWorktreePath.set(normalizePathKey(ref.worktreePath), ref.commitSha);
    }
  }

  for (const wt of input.worktrees) {
    if (wt.headSha) {
      shaByWorktreePath.set(normalizePathKey(wt.path), wt.headSha);
    }
  }

  for (const thread of input.threads) {
    let commitSha: string | undefined;
    if (thread.worktreePath) {
      commitSha = shaByWorktreePath.get(normalizePathKey(thread.worktreePath));
    }
    if (!commitSha && thread.branch) {
      commitSha = shaByBranch.get(thread.branch);
    }
    if (!commitSha) continue;

    const existing = byCommit.get(commitSha);
    const badge: GitGraphThreadBadge = {
      threadId: thread.id,
      title: thread.title,
      branch: thread.branch,
      worktreePath: thread.worktreePath,
    };
    if (existing) {
      if (!existing.some((entry) => entry.threadId === thread.id)) {
        existing.push(badge);
      }
    } else {
      byCommit.set(commitSha, [badge]);
    }
  }

  return byCommit;
}

export function getGitGraphLaneColor(colorIndex: number): string {
  return GIT_GRAPH_PALETTE[Math.abs(colorIndex) % GIT_GRAPH_PALETTE.length]!;
}

/** Highest lane column touched by a single row (1-based), optionally clamped. */
export function gitGraphRowLaneCount(row: GitGraphLayoutRow, maxLanes?: number): number {
  let highest = row.lane;
  for (const segment of row.passThroughLanes) {
    if (segment.lane > highest) highest = segment.lane;
  }
  for (const edge of row.incomingEdges) {
    if (edge.fromLane > highest) highest = edge.fromLane;
    if (edge.toLane > highest) highest = edge.toLane;
  }
  for (const edge of row.outgoingEdges) {
    if (edge.fromLane > highest) highest = edge.fromLane;
    if (edge.toLane > highest) highest = edge.toLane;
  }
  const count = Math.max(1, highest + 1);
  return maxLanes === undefined ? count : Math.min(count, maxLanes);
}

/** Collapses standalone HEAD when a current local branch already carries the HEAD indicator. */
export function visibleGitGraphRefs(refs: ReadonlyArray<GitGraphRef>): ReadonlyArray<GitGraphRef> {
  const hasCurrentBranch = refs.some((ref) => ref.kind === "local" && ref.isCurrent);
  return refs.filter((ref) => !(hasCurrentBranch && ref.kind === "head"));
}

export const GIT_GRAPH_ALL_REFS_VALUE = "__all__";

/**
 * Picks the default local ref when no explicit ref filter is set:
 * local `main` first, then local `master`, otherwise `null` (all refs).
 */
export function resolveDefaultGitGraphRef(refs: ReadonlyArray<GitGraphRef>): string | null {
  let hasMaster = false;
  for (const ref of refs) {
    if (ref.kind !== "local") continue;
    if (ref.name === "main") return "main";
    if (ref.name === "master") hasMaster = true;
  }
  return hasMaster ? "master" : null;
}

export function buildGitGraphLogRefFilterInput(selectedRefFilter: string | null | undefined): {
  readonly refFilter?: string;
  readonly defaultToLocalMain?: true;
} {
  if (selectedRefFilter === GIT_GRAPH_ALL_REFS_VALUE) {
    return {};
  }
  if (selectedRefFilter) {
    return { refFilter: selectedRefFilter };
  }
  return { defaultToLocalMain: true };
}

export interface GitGraphRefFilterState {
  readonly defaultRef: string | null;
  readonly displayedRefFilter: string | undefined;
  readonly isCustomRefFilter: boolean;
}

export function resolveGitGraphRefFilterState(input: {
  readonly selectedRefFilter: string | null | undefined;
  readonly refs: ReadonlyArray<GitGraphRef>;
}): GitGraphRefFilterState {
  const defaultRef = resolveDefaultGitGraphRef(input.refs);
  if (input.selectedRefFilter === GIT_GRAPH_ALL_REFS_VALUE) {
    return {
      defaultRef,
      displayedRefFilter: undefined,
      isCustomRefFilter: defaultRef !== null,
    };
  }
  if (input.selectedRefFilter) {
    return {
      defaultRef,
      displayedRefFilter: input.selectedRefFilter,
      isCustomRefFilter: input.selectedRefFilter !== defaultRef,
    };
  }
  return {
    defaultRef,
    displayedRefFilter: defaultRef ?? undefined,
    isCustomRefFilter: false,
  };
}

export function normalizeGitGraphRefFilterSelection(
  nextValue: string | null | undefined,
  defaultRef: string | null,
): string | undefined {
  if (!nextValue) return undefined;
  if (nextValue === GIT_GRAPH_ALL_REFS_VALUE) {
    return defaultRef === null ? undefined : GIT_GRAPH_ALL_REFS_VALUE;
  }
  return nextValue === defaultRef ? undefined : nextValue;
}
