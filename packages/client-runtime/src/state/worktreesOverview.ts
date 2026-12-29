import type { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { PullRequestState } from "@t3tools/contracts/pullRequest";
import { mSource, msg, type M } from "gt-i18n";

import { scopeThreadRef, scopedThreadKey } from "../environment/scoped.ts";
import { threadKey } from "./entities.ts";
import {
  threadRuntimeIsActive,
  type EnvironmentProject,
  type EnvironmentThreadShell,
} from "./models.ts";
import { classifySidebarChildKind, type SidebarChildThreadKind } from "./sidebarChildThreads.ts";
import { effectiveSnoozed } from "./threadSettled.ts";
import { movedThreadCopyKeys } from "./threadShell.ts";
import { resolveThreadActivityTimestamp, toSortableTimestamp } from "./threadSort.ts";
import {
  hasUnseenCompletion,
  resolveThreadAttentionReason,
  resolveThreadLastVisitedAt,
  resolveThreadListRowStatus,
  type AttentionReason,
  type ThreadListStatus,
} from "./threadStatus.ts";

export interface WorktreesOverviewDiskWorktree {
  readonly path: string;
  readonly branch: string | null;
  readonly headSha?: string | null | undefined;
  readonly isMain: boolean;
  readonly isBare: boolean;
  readonly isDetached: boolean;
}

export type WorktreesOverviewFilter = "all" | "running" | "attention" | "idle_worktrees";

export type WorktreesOverviewAgentStatus =
  | "running"
  | "waiting"
  | "attention"
  | "unread"
  | "idle"
  | "error";

export type WorktreesOverviewContentionLevel = "none" | "active" | "running";

export interface WorktreesOverviewOriginParent {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly title: string;
  readonly branch: string | null;
  readonly worktreePath: string | null;
}

export interface WorktreesOverviewPullRequestSummary {
  readonly key: string;
  readonly number: number;
  readonly url: string;
  readonly repository: string;
  readonly title: string | null;
  readonly state: PullRequestState | null;
  readonly isDraft: boolean;
}

export interface WorktreesOverviewAgentRow {
  readonly thread: EnvironmentThreadShell;
  readonly status: WorktreesOverviewAgentStatus;
  readonly rowStatus: ThreadListStatus;
  readonly attentionReason: AttentionReason | null;
  readonly hasUnseenCompletion: boolean;
  readonly isRunning: boolean;
  readonly needsAttention: boolean;
  readonly isSettled: boolean;
  readonly isSubagent: boolean;
  readonly childKind: SidebarChildThreadKind | null;
  readonly originParent: WorktreesOverviewOriginParent | null;
  readonly sharedChildren: readonly WorktreesOverviewAgentRow[];
}

export interface WorktreesOverviewCheckout {
  readonly key: string;
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly projectTitle: string;
  readonly path: string;
  readonly displayName: string;
  readonly isMain: boolean;
  readonly isGitPrimary: boolean;
  readonly isDetached: boolean;
  readonly branch: string | null;
  readonly headSha: string | null;
  readonly existsOnDisk: boolean;
  readonly activeAgents: readonly WorktreesOverviewAgentRow[];
  readonly settledAgents: readonly WorktreesOverviewAgentRow[];
  readonly runningAgentCount: number;
  readonly activeAgentCount: number;
  readonly attentionAgentCount: number;
  readonly boundThreadCount: number;
  readonly isIdleWorktree: boolean;
  readonly hasSharedCheckoutContention: boolean;
  readonly contentionLevel: WorktreesOverviewContentionLevel;
  readonly canSafelyRemove: boolean;
  readonly linkedPullRequests: readonly WorktreesOverviewPullRequestSummary[];
}

export interface WorktreesOverviewProjectGroup {
  readonly key: string;
  readonly environmentId: EnvironmentId;
  readonly project: EnvironmentProject;
  readonly checkouts: readonly WorktreesOverviewCheckout[];
  readonly activeAgentCount: number;
  readonly runningAgentCount: number;
  readonly attentionAgentCount: number;
  readonly linkedWorktreeCount: number;
  readonly idleWorktreeCount: number;
  readonly contentionCheckoutCount: number;
}

export interface WorktreesOverviewSummary {
  readonly totalProjects: number;
  readonly visibleProjects: number;
  readonly totalWorktrees: number;
  readonly linkedWorktrees: number;
  readonly idleWorktrees: number;
  readonly runningAgents: number;
  readonly attentionAgents: number;
  readonly contentionCheckouts: number;
}

export type DiskWorktreesByProject =
  | ReadonlyMap<string, readonly WorktreesOverviewDiskWorktree[]>
  | Readonly<Record<string, readonly WorktreesOverviewDiskWorktree[]>>;

export interface BuildWorktreesOverviewInput {
  readonly projects: readonly EnvironmentProject[];
  readonly threads: readonly EnvironmentThreadShell[];
  readonly diskWorktreesByProject?: DiskWorktreesByProject | undefined;
  readonly filter?: WorktreesOverviewFilter | undefined;
  readonly showAllProjects?: boolean | undefined;
  readonly environmentId?: EnvironmentId | null | undefined;
  readonly projectId?: ProjectId | null | undefined;
  readonly searchQuery?: string | undefined;
  readonly now?: string | undefined;
  readonly localVisits?: Readonly<Record<string, string>> | undefined;
  readonly resolve?: M | undefined;
}

export interface WorktreesOverviewResult {
  readonly groups: readonly WorktreesOverviewProjectGroup[];
  readonly summary: WorktreesOverviewSummary;
}

export interface WorktreesOverviewSiblingAgentRow extends WorktreesOverviewAgentRow {
  readonly isCurrentThread: boolean;
  readonly sharedChildren: readonly WorktreesOverviewSiblingAgentRow[];
}

export interface WorktreesOverviewSiblingCheckout extends WorktreesOverviewCheckout {
  readonly isCurrentCheckout: boolean;
  readonly activeAgents: readonly WorktreesOverviewSiblingAgentRow[];
  readonly settledAgents: readonly WorktreesOverviewSiblingAgentRow[];
}

export interface BuildProjectSiblingWorktreesInput {
  readonly project: EnvironmentProject;
  readonly threads: readonly EnvironmentThreadShell[];
  readonly diskWorktrees?: readonly WorktreesOverviewDiskWorktree[] | undefined;
  readonly currentThreadId?: ThreadId | null | undefined;
  readonly currentWorktreePath?: string | null | undefined;
  readonly now?: string | undefined;
  readonly localVisits?: Readonly<Record<string, string>> | undefined;
  readonly resolve?: M | undefined;
}

export interface ProjectSiblingWorktreesResult {
  readonly project: EnvironmentProject;
  readonly checkouts: readonly WorktreesOverviewSiblingCheckout[];
  readonly currentCheckoutKey: string;
}

const WINDOWS_DRIVE_PREFIX = /^([A-Za-z]):(\\|\/|$)/;
const WINDOWS_UNC_PREFIX = /^\\\\[^\\]/;
const LOCAL_CHECKOUT_LABEL = msg({
  context: "main repository checkout, not a linked worktree",
})`Local`;

export function normalizeCheckoutPath(path: string): string {
  if (path.trim().length === 0) return "";
  const isWindowsDrive = WINDOWS_DRIVE_PREFIX.test(path);
  const isWindowsUnc = WINDOWS_UNC_PREFIX.test(path);

  if (isWindowsDrive || isWindowsUnc) {
    const forward = path.replaceAll("\\", "/");
    let collapsed = isWindowsUnc
      ? `//${forward.slice(2).replace(/\/+/g, "/")}`
      : forward.replace(/\/+/g, "/");
    const driveMatch = WINDOWS_DRIVE_PREFIX.exec(collapsed);
    if (driveMatch !== null) {
      collapsed = `${driveMatch[1]!.toLowerCase()}:${collapsed.slice(2)}`;
    }
    if (collapsed === "//" || /^[a-z]:\/$/.test(collapsed)) {
      return collapsed;
    }
    return collapsed.replace(/\/+$/, "");
  }

  const collapsed = path.replace(/\/+/g, "/");
  if (collapsed === "/") return collapsed;
  return collapsed.replace(/\/+$/, "");
}

export function makeWorktreesOverviewProjectKey(
  environmentId: EnvironmentId,
  projectId: ProjectId,
): string {
  return `${environmentId}:${projectId}`;
}

export function makeWorktreesOverviewCheckoutKey(
  environmentId: EnvironmentId,
  checkoutPath: string,
): string {
  return `${environmentId}:${normalizeCheckoutPath(checkoutPath)}`;
}

function readDiskWorktrees(
  diskWorktreesByProject: DiskWorktreesByProject | undefined,
  projectKey: string,
): readonly WorktreesOverviewDiskWorktree[] {
  if (diskWorktreesByProject === undefined) return [];
  if (diskWorktreesByProject instanceof Map) {
    return diskWorktreesByProject.get(projectKey) ?? [];
  }
  return (
    (diskWorktreesByProject as Readonly<Record<string, readonly WorktreesOverviewDiskWorktree[]>>)[
      projectKey
    ] ?? []
  );
}

function resolveCheckoutDisplayName(
  normalizedPath: string,
  normalizedWorkspaceRoot: string,
  isMain: boolean,
  resolve: M = mSource,
): string {
  if (isMain) return resolve(LOCAL_CHECKOUT_LABEL);
  const prefix = normalizedWorkspaceRoot.endsWith("/")
    ? normalizedWorkspaceRoot
    : `${normalizedWorkspaceRoot}/`;
  if (normalizedWorkspaceRoot.length > 0 && normalizedPath.startsWith(prefix)) {
    let relative = normalizedPath.slice(prefix.length);
    if (relative.startsWith(".worktrees/")) {
      relative = relative.slice(".worktrees/".length);
    } else if (relative.startsWith("worktrees/")) {
      relative = relative.slice("worktrees/".length);
    }
    if (relative.length > 0) return relative;
  }
  const slashIndex = normalizedPath.lastIndexOf("/");
  const basename = slashIndex >= 0 ? normalizedPath.slice(slashIndex + 1) : normalizedPath;
  return basename.length > 0 ? basename : normalizedPath;
}

function resolveCheckoutPathForThread(
  thread: Pick<EnvironmentThreadShell, "environmentId" | "projectId" | "worktreePath">,
  projectByKey: ReadonlyMap<string, EnvironmentProject>,
): string | null {
  if (thread.worktreePath !== null && thread.worktreePath.trim().length > 0) {
    return normalizeCheckoutPath(thread.worktreePath);
  }
  const project = projectByKey.get(
    makeWorktreesOverviewProjectKey(thread.environmentId, thread.projectId),
  );
  return project ? normalizeCheckoutPath(project.workspaceRoot) : null;
}

interface ResolvedEffectiveParent {
  readonly ref: { readonly environmentId: EnvironmentId; readonly threadId: ThreadId };
  readonly parent: EnvironmentThreadShell | null;
  readonly fallbackTitle: string | null;
}

function resolveEffectiveParent(
  thread: EnvironmentThreadShell,
  allThreadsByKey: ReadonlyMap<string, EnvironmentThreadShell>,
): ResolvedEffectiveParent | null {
  const selfKey = threadKey({ environmentId: thread.environmentId, threadId: thread.id });
  const visited = new Set<string>([selfKey]);
  let current: EnvironmentThreadShell = thread;

  for (;;) {
    let nextRef: { readonly environmentId: EnvironmentId; readonly threadId: ThreadId } | null =
      null;
    let fallbackTitle: string | null = null;

    if (
      (current.lineage.relationshipToParent === "subagent" || current.lineage.sideChat === true) &&
      current.lineage.parentThreadId !== null
    ) {
      nextRef = {
        environmentId: current.environmentId,
        threadId: current.lineage.parentThreadId,
      };
    } else if (current.delegatedFrom != null) {
      nextRef = {
        environmentId: current.delegatedFrom.environmentId,
        threadId: current.delegatedFrom.threadId,
      };
      fallbackTitle = current.delegatedFrom.title;
    }

    if (nextRef === null) return null;
    const nextKey = threadKey(nextRef);
    if (visited.has(nextKey)) return null;
    visited.add(nextKey);

    const parent = allThreadsByKey.get(nextKey) ?? null;
    if (parent !== null && parent.lineage.sideChat === true) {
      current = parent;
      continue;
    }
    return { ref: nextRef, parent, fallbackTitle };
  }
}

function agentUrgencyTier(row: WorktreesOverviewAgentRow): number {
  if (row.needsAttention) return 0;
  if (row.isRunning) return 1;
  if (row.status === "unread") return 2;
  return 3;
}

function compareActiveAgentRows(
  left: WorktreesOverviewAgentRow,
  right: WorktreesOverviewAgentRow,
): number {
  const tierDelta = agentUrgencyTier(left) - agentUrgencyTier(right);
  if (tierDelta !== 0) return tierDelta;
  const leftMs = toSortableTimestamp(left.thread.updatedAt) ?? 0;
  const rightMs = toSortableTimestamp(right.thread.updatedAt) ?? 0;
  if (leftMs !== rightMs) return rightMs - leftMs;
  return left.thread.id < right.thread.id ? -1 : left.thread.id > right.thread.id ? 1 : 0;
}

function compareSettledAgentRows(
  left: WorktreesOverviewAgentRow,
  right: WorktreesOverviewAgentRow,
): number {
  const leftMs = toSortableTimestamp(left.thread.settledAt ?? left.thread.updatedAt) ?? 0;
  const rightMs = toSortableTimestamp(right.thread.settledAt ?? right.thread.updatedAt) ?? 0;
  if (leftMs !== rightMs) return rightMs - leftMs;
  return left.thread.id < right.thread.id ? -1 : left.thread.id > right.thread.id ? 1 : 0;
}

function collectRowSubtreeStats(
  rows: readonly WorktreesOverviewAgentRow[],
  parentSettled: boolean,
): {
  runningCount: number;
  activeCount: number;
  attentionCount: number;
  latestActivityMs: number;
} {
  let runningCount = 0;
  let activeCount = 0;
  let attentionCount = 0;
  let latestActivityMs = 0;

  const walk = (row: WorktreesOverviewAgentRow, ancestorSettled: boolean) => {
    const activityMs =
      toSortableTimestamp(resolveThreadActivityTimestamp(row.thread) ?? row.thread.updatedAt) ?? 0;
    if (activityMs > latestActivityMs) latestActivityMs = activityMs;
    if (row.isRunning) runningCount += 1;
    if (row.needsAttention) attentionCount += 1;
    // A completed child under a settled parent should not keep an otherwise settled worktree active.
    const countsAsActive = ancestorSettled
      ? row.isRunning || row.needsAttention
      : !row.isSettled || row.isRunning || row.needsAttention;
    if (countsAsActive) activeCount += 1;

    const childAncestorSettled = ancestorSettled || row.isSettled;
    for (const child of row.sharedChildren) {
      walk(child, childAncestorSettled);
    }
  };

  for (const row of rows) {
    walk(row, parentSettled);
  }
  return { runningCount, activeCount, attentionCount, latestActivityMs };
}

function collectCheckoutPullRequests(
  activeAgents: readonly WorktreesOverviewAgentRow[],
  settledAgents: readonly WorktreesOverviewAgentRow[],
): readonly WorktreesOverviewPullRequestSummary[] {
  const byKey = new Map<string, WorktreesOverviewPullRequestSummary>();

  const ingestThread = (thread: EnvironmentThreadShell) => {
    for (const link of thread.pullRequests) {
      if (link.source === "stack-dismissed") continue;
      const key = link.url.trim().toLowerCase();
      const existing = byKey.get(key);
      const next: WorktreesOverviewPullRequestSummary = {
        key,
        number: link.number,
        url: link.url,
        repository: link.repository,
        title: link.snapshot?.title ?? null,
        state: link.snapshot?.state ?? null,
        isDraft: link.snapshot?.isDraft ?? false,
      };
      if (existing === undefined || (existing.state === null && next.state !== null)) {
        byKey.set(key, next);
      }
    }

    for (const fallback of [thread.linkedPullRequest, thread.branchPullRequest]) {
      if (fallback == null) continue;
      const key = fallback.url.trim().toLowerCase();
      if (byKey.has(key)) continue;
      byKey.set(key, {
        key,
        number: fallback.number,
        url: fallback.url,
        repository: fallback.repository,
        title: null,
        state: null,
        isDraft: false,
      });
    }
  };

  const walk = (row: WorktreesOverviewAgentRow) => {
    ingestThread(row.thread);
    for (const child of row.sharedChildren) {
      walk(child);
    }
  };

  for (const row of activeAgents) walk(row);
  for (const row of settledAgents) walk(row);

  return [...byKey.values()].sort((left, right) => {
    const leftOpen = left.state === "open" || left.state === null ? 0 : 1;
    const rightOpen = right.state === "open" || right.state === null ? 0 : 1;
    if (leftOpen !== rightOpen) return leftOpen - rightOpen;
    if (left.number !== right.number) return left.number - right.number;
    return left.url < right.url ? -1 : left.url > right.url ? 1 : 0;
  });
}

function firstBranchFromRows(rows: readonly WorktreesOverviewAgentRow[]): string | null {
  for (const row of rows) {
    if (row.thread.branch !== null && row.thread.branch.trim().length > 0) {
      return row.thread.branch;
    }
    const childBranch = firstBranchFromRows(row.sharedChildren);
    if (childBranch !== null) return childBranch;
  }
  return null;
}

interface CheckoutBucket {
  readonly key: string;
  readonly normalizedPath: string;
  path: string;
  isMain: boolean;
  isGitPrimary: boolean;
  isDetached: boolean;
  diskBranch: string | null;
  headSha: string | null;
  existsOnDisk: boolean;
  readonly threads: EnvironmentThreadShell[];
}

function hasActiveDescendant(row: WorktreesOverviewAgentRow): boolean {
  for (const child of row.sharedChildren) {
    if (child.isRunning || child.needsAttention || !child.isSettled || hasActiveDescendant(child)) {
      return true;
    }
  }
  return false;
}

interface BuiltCheckoutWithMeta {
  readonly checkout: WorktreesOverviewCheckout;
  readonly latestActivityMs: number;
}

function buildAgentRowForThread(input: {
  readonly thread: EnvironmentThreadShell;
  readonly originParent: WorktreesOverviewOriginParent | null;
  readonly sharedChildren: readonly WorktreesOverviewAgentRow[];
  readonly now?: string | undefined;
  readonly localVisits?: Readonly<Record<string, string>> | undefined;
}): WorktreesOverviewAgentRow {
  const { thread, originParent, sharedChildren, now, localVisits } = input;
  const scopedKey = scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
  const localVisitedAt = localVisits?.[scopedKey];
  const lastVisitedAt = resolveThreadLastVisitedAt(thread.lastVisitedAt, localVisitedAt);
  const visitedRow =
    thread.lastVisitedAt === undefined && lastVisitedAt !== undefined
      ? { ...thread, lastVisitedAt }
      : thread;

  const isSettled = thread.settledOverride === "settled";
  const isSnoozed = now !== undefined && effectiveSnoozed(thread, { now });
  const rowStatus = resolveThreadListRowStatus(visitedRow);
  const rawAttentionReason = isSnoozed
    ? null
    : resolveThreadAttentionReason(thread, {
        settled: isSettled,
        localVisitedAt,
      });
  const unseenCompletion = !isSettled && !isSnoozed && hasUnseenCompletion(visitedRow);
  const isUnread = rawAttentionReason === "unread";
  const needsAttention = rawAttentionReason !== null && rawAttentionReason !== "unread";
  const isRunning =
    rowStatus === "preparing" ||
    rowStatus === "working" ||
    rowStatus === "waiting" ||
    threadRuntimeIsActive(thread.runtime);

  let status: WorktreesOverviewAgentStatus;
  if (rawAttentionReason === "failed" || rawAttentionReason === "limited") {
    status = "error";
  } else if (needsAttention) {
    status = "attention";
  } else if (rowStatus === "waiting") {
    status = "waiting";
  } else if (isRunning) {
    status = "running";
  } else if (isUnread) {
    status = "unread";
  } else {
    status = "idle";
  }

  const childKind = classifySidebarChildKind(thread);
  const isSubagent =
    childKind === "subagent" ||
    childKind === "provider-subagent" ||
    thread.lineage.relationshipToParent === "subagent" ||
    thread.delegatedFrom != null;

  return {
    thread,
    status,
    rowStatus,
    attentionReason: rawAttentionReason,
    hasUnseenCompletion: unseenCompletion,
    isRunning,
    needsAttention,
    isSettled,
    isSubagent,
    childKind,
    originParent,
    sharedChildren,
  };
}

function buildProjectCheckouts(input: {
  readonly project: EnvironmentProject;
  readonly projectThreads: readonly EnvironmentThreadShell[];
  readonly diskWorktrees: readonly WorktreesOverviewDiskWorktree[];
  readonly allThreadsByKey: ReadonlyMap<string, EnvironmentThreadShell>;
  readonly projectByKey: ReadonlyMap<string, EnvironmentProject>;
  readonly boundThreadCountByCheckoutKey: ReadonlyMap<string, number>;
  readonly extraCheckoutPath?: string | null | undefined;
  readonly now?: string | undefined;
  readonly localVisits?: Readonly<Record<string, string>> | undefined;
  readonly resolve?: M | undefined;
}): readonly BuiltCheckoutWithMeta[] {
  const {
    project,
    projectThreads,
    diskWorktrees,
    allThreadsByKey,
    projectByKey,
    boundThreadCountByCheckoutKey,
  } = input;
  const normalizedWorkspaceRoot = normalizeCheckoutPath(project.workspaceRoot);
  const buckets = new Map<string, CheckoutBucket>();

  const ensureBucket = (
    rawPath: string,
    defaults: {
      readonly isMain: boolean;
      readonly isGitPrimary: boolean;
      readonly isDetached: boolean;
      readonly diskBranch: string | null;
      readonly headSha: string | null;
      readonly existsOnDisk: boolean;
    },
  ): CheckoutBucket => {
    const normalizedPath = normalizeCheckoutPath(rawPath);
    const existing = buckets.get(normalizedPath);
    if (existing !== undefined) {
      if (defaults.isMain) existing.isMain = true;
      if (defaults.isGitPrimary) existing.isGitPrimary = true;
      if (defaults.existsOnDisk) existing.existsOnDisk = true;
      if (defaults.isDetached) existing.isDetached = true;
      if (defaults.diskBranch !== null) existing.diskBranch = defaults.diskBranch;
      if (defaults.headSha !== null) existing.headSha = defaults.headSha;
      return existing;
    }
    const bucket: CheckoutBucket = {
      key: `${project.environmentId}:${normalizedPath}`,
      normalizedPath,
      path: rawPath,
      isMain: defaults.isMain,
      isGitPrimary: defaults.isGitPrimary,
      isDetached: defaults.isDetached,
      diskBranch: defaults.diskBranch,
      headSha: defaults.headSha,
      existsOnDisk: defaults.existsOnDisk,
      threads: [],
    };
    buckets.set(normalizedPath, bucket);
    return bucket;
  };

  ensureBucket(project.workspaceRoot, {
    isMain: true,
    isGitPrimary: false,
    isDetached: false,
    diskBranch: null,
    headSha: null,
    existsOnDisk: true,
  });

  for (const diskWorktree of diskWorktrees) {
    if (diskWorktree.isBare) continue;
    const normalizedDiskPath = normalizeCheckoutPath(diskWorktree.path);
    const isMain = normalizedDiskPath === normalizedWorkspaceRoot;
    ensureBucket(diskWorktree.path, {
      isMain,
      isGitPrimary: diskWorktree.isMain,
      isDetached: diskWorktree.isDetached,
      diskBranch: diskWorktree.branch,
      headSha: diskWorktree.headSha ?? null,
      existsOnDisk: true,
    });
  }

  for (const thread of projectThreads) {
    const rawPath =
      thread.worktreePath !== null && thread.worktreePath.trim().length > 0
        ? thread.worktreePath
        : project.workspaceRoot;
    const normalizedPath = normalizeCheckoutPath(rawPath);
    const isMain = normalizedPath === normalizedWorkspaceRoot;
    const bucket = ensureBucket(rawPath, {
      isMain,
      isGitPrimary: false,
      isDetached: false,
      diskBranch: null,
      headSha: null,
      existsOnDisk: isMain,
    });
    bucket.threads.push(thread);
  }

  if (input.extraCheckoutPath != null && input.extraCheckoutPath.trim().length > 0) {
    const normalizedExtra = normalizeCheckoutPath(input.extraCheckoutPath);
    const isMain = normalizedExtra === normalizedWorkspaceRoot;
    ensureBucket(input.extraCheckoutPath, {
      isMain,
      isGitPrimary: false,
      isDetached: false,
      diskBranch: null,
      headSha: null,
      existsOnDisk: isMain,
    });
  }

  const results: BuiltCheckoutWithMeta[] = [];

  for (const bucket of buckets.values()) {
    const bucketThreadByKey = new Map<string, EnvironmentThreadShell>();
    for (const thread of bucket.threads) {
      bucketThreadByKey.set(
        threadKey({ environmentId: thread.environmentId, threadId: thread.id }),
        thread,
      );
    }

    const sharedParentByChildKey = new Map<string, string>();
    const originParentByThreadKey = new Map<string, WorktreesOverviewOriginParent>();

    for (const thread of bucket.threads) {
      const selfKey = threadKey({ environmentId: thread.environmentId, threadId: thread.id });
      const resolvedParent = resolveEffectiveParent(thread, allThreadsByKey);
      if (resolvedParent === null) continue;

      const parentEntityKey = threadKey(resolvedParent.ref);
      const isSameCheckoutParent =
        resolvedParent.ref.environmentId === thread.environmentId &&
        bucketThreadByKey.has(parentEntityKey);

      if (isSameCheckoutParent) {
        sharedParentByChildKey.set(selfKey, parentEntityKey);
        continue;
      }

      const isDifferentEnv = resolvedParent.ref.environmentId !== thread.environmentId;
      const isDifferentProject =
        resolvedParent.parent !== null &&
        (resolvedParent.parent.environmentId !== thread.environmentId ||
          resolvedParent.parent.projectId !== thread.projectId);
      const parentCheckoutPath =
        resolvedParent.parent !== null
          ? resolveCheckoutPathForThread(resolvedParent.parent, projectByKey)
          : null;
      const isDifferentCheckout =
        isDifferentEnv ||
        isDifferentProject ||
        (parentCheckoutPath !== null && parentCheckoutPath !== bucket.normalizedPath);

      if (isDifferentCheckout) {
        if (resolvedParent.parent !== null) {
          originParentByThreadKey.set(selfKey, {
            environmentId: resolvedParent.parent.environmentId,
            threadId: resolvedParent.parent.id,
            title: resolvedParent.parent.title,
            branch: resolvedParent.parent.branch,
            worktreePath: resolvedParent.parent.worktreePath,
          });
        } else if (resolvedParent.fallbackTitle !== null) {
          originParentByThreadKey.set(selfKey, {
            environmentId: resolvedParent.ref.environmentId,
            threadId: resolvedParent.ref.threadId,
            title: resolvedParent.fallbackTitle,
            branch: null,
            worktreePath: null,
          });
        }
      }
    }

    // Break any parent-child cycle inside this checkout so recursion always terminates.
    for (const startKey of bucketThreadByKey.keys()) {
      const visited = new Set<string>([startKey]);
      let prev = startKey;
      let cur = sharedParentByChildKey.get(prev);
      while (cur !== undefined) {
        if (visited.has(cur)) {
          sharedParentByChildKey.delete(prev);
          break;
        }
        visited.add(cur);
        prev = cur;
        cur = sharedParentByChildKey.get(prev);
      }
    }

    const childrenByParentKey = new Map<string, EnvironmentThreadShell[]>();
    const topLevelThreads: EnvironmentThreadShell[] = [];
    for (const thread of bucket.threads) {
      const selfKey = threadKey({ environmentId: thread.environmentId, threadId: thread.id });
      const parentKey = sharedParentByChildKey.get(selfKey);
      if (parentKey === undefined) {
        topLevelThreads.push(thread);
      } else {
        const list = childrenByParentKey.get(parentKey);
        if (list === undefined) childrenByParentKey.set(parentKey, [thread]);
        else list.push(thread);
      }
    }

    const buildTree = (
      thread: EnvironmentThreadShell,
      ancestors: ReadonlySet<string>,
    ): WorktreesOverviewAgentRow => {
      const selfKey = threadKey({ environmentId: thread.environmentId, threadId: thread.id });
      const nextAncestors = new Set(ancestors);
      nextAncestors.add(selfKey);
      const rawChildren = childrenByParentKey.get(selfKey) ?? [];
      const sharedChildren = rawChildren
        .filter(
          (child) =>
            !nextAncestors.has(
              threadKey({ environmentId: child.environmentId, threadId: child.id }),
            ),
        )
        .map((child) => buildTree(child, nextAncestors))
        .sort(compareActiveAgentRows);
      return buildAgentRowForThread({
        thread,
        originParent: originParentByThreadKey.get(selfKey) ?? null,
        sharedChildren,
        now: input.now,
        localVisits: input.localVisits,
      });
    };

    const activeAgents: WorktreesOverviewAgentRow[] = [];
    const settledAgents: WorktreesOverviewAgentRow[] = [];

    for (const thread of topLevelThreads) {
      const row = buildTree(thread, new Set());
      if (row.isSettled && !hasActiveDescendant(row)) settledAgents.push(row);
      else activeAgents.push(row);
    }

    activeAgents.sort(compareActiveAgentRows);
    settledAgents.sort(compareSettledAgentRows);

    const activeStats = collectRowSubtreeStats(activeAgents, false);
    const settledStats = collectRowSubtreeStats(settledAgents, true);
    const runningAgentCount = activeStats.runningCount + settledStats.runningCount;
    const activeAgentCount = activeStats.activeCount + settledStats.activeCount;
    const attentionAgentCount = activeStats.attentionCount + settledStats.attentionCount;
    const latestActivityMs = Math.max(activeStats.latestActivityMs, settledStats.latestActivityMs);
    const boundThreadCount = boundThreadCountByCheckoutKey.get(bucket.key) ?? 0;

    const isIdleWorktree = !bucket.isMain && activeAgentCount === 0;
    const hasSharedCheckoutContention = activeAgentCount >= 2;
    const contentionLevel: WorktreesOverviewContentionLevel =
      runningAgentCount >= 2 ? "running" : activeAgentCount >= 2 ? "active" : "none";
    const canSafelyRemove =
      !bucket.isMain &&
      !bucket.isGitPrimary &&
      runningAgentCount === 0 &&
      boundThreadCount === 0 &&
      bucket.existsOnDisk;

    const branch =
      bucket.diskBranch !== null && bucket.diskBranch.trim().length > 0
        ? bucket.diskBranch
        : bucket.isDetached
          ? null
          : (firstBranchFromRows(activeAgents) ?? firstBranchFromRows(settledAgents));

    const linkedPullRequests = collectCheckoutPullRequests(activeAgents, settledAgents);

    results.push({
      latestActivityMs,
      checkout: {
        key: bucket.key,
        environmentId: project.environmentId,
        projectId: project.id,
        projectTitle: project.title,
        path: bucket.path,
        displayName: resolveCheckoutDisplayName(
          bucket.normalizedPath,
          normalizedWorkspaceRoot,
          bucket.isMain,
          input.resolve,
        ),
        isMain: bucket.isMain,
        isGitPrimary: bucket.isGitPrimary,
        isDetached: bucket.isDetached,
        branch,
        headSha: bucket.headSha,
        existsOnDisk: bucket.existsOnDisk,
        activeAgents,
        settledAgents,
        runningAgentCount,
        activeAgentCount,
        attentionAgentCount,
        boundThreadCount,
        isIdleWorktree,
        hasSharedCheckoutContention,
        contentionLevel,
        canSafelyRemove,
        linkedPullRequests,
      },
    });
  }

  return results;
}

function compareCheckouts(left: BuiltCheckoutWithMeta, right: BuiltCheckoutWithMeta): number {
  if (left.checkout.isMain !== right.checkout.isMain) {
    return left.checkout.isMain ? -1 : 1;
  }
  const leftAttention = left.checkout.attentionAgentCount > 0 ? 1 : 0;
  const rightAttention = right.checkout.attentionAgentCount > 0 ? 1 : 0;
  if (leftAttention !== rightAttention) return rightAttention - leftAttention;

  const leftRunning = left.checkout.runningAgentCount > 0 ? 1 : 0;
  const rightRunning = right.checkout.runningAgentCount > 0 ? 1 : 0;
  if (leftRunning !== rightRunning) return rightRunning - leftRunning;

  const leftActive = left.checkout.activeAgentCount > 0 ? 1 : 0;
  const rightActive = right.checkout.activeAgentCount > 0 ? 1 : 0;
  if (leftActive !== rightActive) return rightActive - leftActive;

  if (left.latestActivityMs !== right.latestActivityMs) {
    return right.latestActivityMs - left.latestActivityMs;
  }

  const nameDelta = left.checkout.displayName.localeCompare(right.checkout.displayName, undefined, {
    sensitivity: "base",
  });
  if (nameDelta !== 0) return nameDelta;
  return left.checkout.key < right.checkout.key
    ? -1
    : left.checkout.key > right.checkout.key
      ? 1
      : 0;
}

function rowMatchesSearch(row: WorktreesOverviewAgentRow, normalizedQuery: string): boolean {
  if (row.thread.title.toLowerCase().includes(normalizedQuery)) return true;
  if (row.thread.branch !== null && row.thread.branch.toLowerCase().includes(normalizedQuery)) {
    return true;
  }
  if (row.originParent !== null && row.originParent.title.toLowerCase().includes(normalizedQuery)) {
    return true;
  }
  return row.sharedChildren.some((child) => rowMatchesSearch(child, normalizedQuery));
}

function checkoutMatchesSearch(
  checkout: WorktreesOverviewCheckout,
  normalizedQuery: string,
): boolean {
  if (checkout.displayName.toLowerCase().includes(normalizedQuery)) return true;
  if (checkout.path.toLowerCase().includes(normalizedQuery)) return true;
  if (checkout.branch !== null && checkout.branch.toLowerCase().includes(normalizedQuery)) {
    return true;
  }
  if (checkout.activeAgents.some((row) => rowMatchesSearch(row, normalizedQuery))) return true;
  if (checkout.settledAgents.some((row) => rowMatchesSearch(row, normalizedQuery))) return true;
  return false;
}

function checkoutMatchesFilter(
  checkout: WorktreesOverviewCheckout,
  filter: WorktreesOverviewFilter,
): boolean {
  switch (filter) {
    case "all":
      return true;
    case "running":
      return checkout.runningAgentCount > 0;
    case "attention":
      return checkout.attentionAgentCount > 0;
    case "idle_worktrees":
      return checkout.isIdleWorktree;
  }
}

function buildProjectGroup(
  project: EnvironmentProject,
  checkouts: readonly WorktreesOverviewCheckout[],
): WorktreesOverviewProjectGroup {
  let activeAgentCount = 0;
  let runningAgentCount = 0;
  let attentionAgentCount = 0;
  let linkedWorktreeCount = 0;
  let idleWorktreeCount = 0;
  let contentionCheckoutCount = 0;

  for (const checkout of checkouts) {
    activeAgentCount += checkout.activeAgentCount;
    runningAgentCount += checkout.runningAgentCount;
    attentionAgentCount += checkout.attentionAgentCount;
    if (!checkout.isMain) linkedWorktreeCount += 1;
    if (checkout.isIdleWorktree) idleWorktreeCount += 1;
    if (checkout.hasSharedCheckoutContention) contentionCheckoutCount += 1;
  }

  return {
    key: makeWorktreesOverviewProjectKey(project.environmentId, project.id),
    environmentId: project.environmentId,
    project,
    checkouts,
    activeAgentCount,
    runningAgentCount,
    attentionAgentCount,
    linkedWorktreeCount,
    idleWorktreeCount,
    contentionCheckoutCount,
  };
}

function compareProjectGroups(
  left: WorktreesOverviewProjectGroup,
  right: WorktreesOverviewProjectGroup,
): number {
  const leftAttention = left.attentionAgentCount > 0 ? 1 : 0;
  const rightAttention = right.attentionAgentCount > 0 ? 1 : 0;
  if (leftAttention !== rightAttention) return rightAttention - leftAttention;

  const leftRunning = left.runningAgentCount > 0 ? 1 : 0;
  const rightRunning = right.runningAgentCount > 0 ? 1 : 0;
  if (leftRunning !== rightRunning) return rightRunning - leftRunning;

  const leftLinked = left.linkedWorktreeCount > 0 ? 1 : 0;
  const rightLinked = right.linkedWorktreeCount > 0 ? 1 : 0;
  if (leftLinked !== rightLinked) return rightLinked - leftLinked;

  const leftActive = left.activeAgentCount > 0 ? 1 : 0;
  const rightActive = right.activeAgentCount > 0 ? 1 : 0;
  if (leftActive !== rightActive) return rightActive - leftActive;

  const titleDelta = left.project.title.localeCompare(right.project.title, undefined, {
    sensitivity: "base",
  });
  if (titleDelta !== 0) return titleDelta;
  return left.key < right.key ? -1 : left.key > right.key ? 1 : 0;
}

function prepareVisibleThreads(
  threads: readonly EnvironmentThreadShell[],
  environmentId: EnvironmentId | null,
): {
  readonly allThreadsByKey: ReadonlyMap<string, EnvironmentThreadShell>;
  readonly visibleThreadsByProjectKey: ReadonlyMap<string, readonly EnvironmentThreadShell[]>;
  readonly boundThreadCountByCheckoutKey: ReadonlyMap<string, number>;
} {
  const allThreadsByKey = new Map<string, EnvironmentThreadShell>();
  const allNonArchived: EnvironmentThreadShell[] = [];
  const boundThreadCountByCheckoutKey = new Map<string, number>();

  for (const thread of threads) {
    if (thread.deletedAt !== null) continue;
    allThreadsByKey.set(
      threadKey({ environmentId: thread.environmentId, threadId: thread.id }),
      thread,
    );
    if (thread.worktreePath !== null && thread.worktreePath.trim().length > 0) {
      const checkoutKey = makeWorktreesOverviewCheckoutKey(
        thread.environmentId,
        thread.worktreePath,
      );
      boundThreadCountByCheckoutKey.set(
        checkoutKey,
        (boundThreadCountByCheckoutKey.get(checkoutKey) ?? 0) + 1,
      );
    }
    if (thread.archivedAt !== null) continue;
    allNonArchived.push(thread);
  }

  // Compute departed handoff copies globally before environment scoping so A->B moves stay hidden under A.
  const movedCopies = movedThreadCopyKeys(allNonArchived);
  const visibleThreadsByProjectKey = new Map<string, EnvironmentThreadShell[]>();

  for (const thread of allNonArchived) {
    if (environmentId !== null && thread.environmentId !== environmentId) continue;
    if (thread.lineage.sideChat === true) continue;
    if (
      movedCopies.size > 0 &&
      movedCopies.has(threadKey({ environmentId: thread.environmentId, threadId: thread.id }))
    ) {
      continue;
    }
    const projectKey = makeWorktreesOverviewProjectKey(thread.environmentId, thread.projectId);
    const list = visibleThreadsByProjectKey.get(projectKey);
    if (list === undefined) visibleThreadsByProjectKey.set(projectKey, [thread]);
    else list.push(thread);
  }

  return { allThreadsByKey, visibleThreadsByProjectKey, boundThreadCountByCheckoutKey };
}

function applyPhysicalCheckoutContention(
  projectCheckouts: ReadonlyArray<{
    readonly project: EnvironmentProject;
    readonly checkouts: readonly WorktreesOverviewCheckout[];
  }>,
): ReadonlyMap<string, { readonly activeCount: number; readonly runningCount: number }> {
  const physicalTotals = new Map<string, { activeCount: number; runningCount: number }>();
  for (const entry of projectCheckouts) {
    for (const checkout of entry.checkouts) {
      const current = physicalTotals.get(checkout.key);
      if (current === undefined) {
        physicalTotals.set(checkout.key, {
          activeCount: checkout.activeAgentCount,
          runningCount: checkout.runningAgentCount,
        });
      } else {
        current.activeCount += checkout.activeAgentCount;
        current.runningCount += checkout.runningAgentCount;
      }
    }
  }
  return physicalTotals;
}

function withPhysicalContention(
  checkout: WorktreesOverviewCheckout,
  physicalTotals: ReadonlyMap<
    string,
    { readonly activeCount: number; readonly runningCount: number }
  >,
): WorktreesOverviewCheckout {
  const totals = physicalTotals.get(checkout.key);
  if (totals === undefined) return checkout;
  const hasSharedCheckoutContention = totals.activeCount >= 2;
  const contentionLevel: WorktreesOverviewContentionLevel =
    totals.runningCount >= 2 ? "running" : totals.activeCount >= 2 ? "active" : "none";
  if (
    checkout.hasSharedCheckoutContention === hasSharedCheckoutContention &&
    checkout.contentionLevel === contentionLevel
  ) {
    return checkout;
  }
  return {
    ...checkout,
    hasSharedCheckoutContention,
    contentionLevel,
  };
}

export function buildWorktreesOverview(
  input: BuildWorktreesOverviewInput,
): WorktreesOverviewResult {
  const filter: WorktreesOverviewFilter = input.filter ?? "all";
  const showAllProjects = input.showAllProjects === true;
  const environmentId = input.environmentId ?? null;
  const projectId = input.projectId ?? null;
  const normalizedQuery = (input.searchQuery ?? "").trim().toLowerCase();

  const projectByKey = new Map<string, EnvironmentProject>();
  for (const project of input.projects) {
    projectByKey.set(makeWorktreesOverviewProjectKey(project.environmentId, project.id), project);
  }

  const scopedProjects = input.projects.filter(
    (project) =>
      (projectId !== null || project.archivedAt == null) &&
      (environmentId === null || project.environmentId === environmentId) &&
      (projectId === null || project.id === projectId),
  );

  const { allThreadsByKey, visibleThreadsByProjectKey, boundThreadCountByCheckoutKey } =
    prepareVisibleThreads(input.threads, environmentId);

  // Build all non-archived projects in the environment so cross-project shared-checkout contention is detected accurately.
  const allEnvProjects = input.projects.filter(
    (project) =>
      (projectId !== null || project.archivedAt == null) &&
      (environmentId === null || project.environmentId === environmentId),
  );
  const builtByProjectKey = new Map<string, readonly WorktreesOverviewCheckout[]>();
  const builtForContention: Array<{
    readonly project: EnvironmentProject;
    readonly checkouts: readonly WorktreesOverviewCheckout[];
  }> = [];

  for (const project of allEnvProjects) {
    const projectKey = makeWorktreesOverviewProjectKey(project.environmentId, project.id);
    const projectThreads = visibleThreadsByProjectKey.get(projectKey) ?? [];
    const diskWorktrees = readDiskWorktrees(input.diskWorktreesByProject, projectKey);
    const builtCheckouts = buildProjectCheckouts({
      project,
      projectThreads,
      diskWorktrees,
      allThreadsByKey,
      projectByKey,
      boundThreadCountByCheckoutKey,
      now: input.now,
      localVisits: input.localVisits,
      resolve: input.resolve,
    });
    const sorted = [...builtCheckouts].sort(compareCheckouts).map((entry) => entry.checkout);
    builtByProjectKey.set(projectKey, sorted);
    builtForContention.push({ project, checkouts: sorted });
  }

  const physicalTotals = applyPhysicalCheckoutContention(builtForContention);

  let totalWorktrees = 0;
  let linkedWorktrees = 0;
  let idleWorktrees = 0;
  let runningAgents = 0;
  let attentionAgents = 0;
  const contestedPhysicalKeys = new Set<string>();

  const groups: WorktreesOverviewProjectGroup[] = [];

  for (const project of scopedProjects) {
    const projectKey = makeWorktreesOverviewProjectKey(project.environmentId, project.id);
    const rawCheckouts = builtByProjectKey.get(projectKey) ?? [];
    const allCheckouts = rawCheckouts.map((checkout) =>
      withPhysicalContention(checkout, physicalTotals),
    );

    let projectActiveAgents = 0;
    let projectLinkedWorktrees = 0;
    for (const checkout of allCheckouts) {
      projectActiveAgents += checkout.activeAgentCount;
      if (!checkout.isMain) projectLinkedWorktrees += 1;
    }

    const isProjectNoiseHidden =
      !showAllProjects && projectActiveAgents === 0 && projectLinkedWorktrees === 0;

    const baseCheckouts = isProjectNoiseHidden
      ? []
      : allCheckouts.filter((checkout) => {
          if (!checkout.isMain || showAllProjects) return true;
          return checkout.activeAgentCount > 0 || checkout.settledAgents.length > 0;
        });

    for (const checkout of baseCheckouts) {
      totalWorktrees += 1;
      if (!checkout.isMain) linkedWorktrees += 1;
      if (checkout.isIdleWorktree) idleWorktrees += 1;
      runningAgents += checkout.runningAgentCount;
      attentionAgents += checkout.attentionAgentCount;
      if (checkout.hasSharedCheckoutContention) contestedPhysicalKeys.add(checkout.key);
    }

    const filterSource = filter === "all" ? baseCheckouts : allCheckouts;
    const filterMatched = filterSource.filter((checkout) =>
      checkoutMatchesFilter(checkout, filter),
    );
    if (filterMatched.length === 0) continue;

    const projectTitleMatches =
      normalizedQuery.length > 0 && project.title.toLowerCase().includes(normalizedQuery);
    const visibleCheckouts =
      normalizedQuery.length === 0 || projectTitleMatches
        ? filterMatched
        : filterMatched.filter((checkout) => checkoutMatchesSearch(checkout, normalizedQuery));

    if (visibleCheckouts.length === 0) continue;
    groups.push(buildProjectGroup(project, visibleCheckouts));
  }

  groups.sort(compareProjectGroups);

  return {
    groups,
    summary: {
      totalProjects: scopedProjects.length,
      visibleProjects: groups.length,
      totalWorktrees,
      linkedWorktrees,
      idleWorktrees,
      runningAgents,
      attentionAgents,
      contentionCheckouts: contestedPhysicalKeys.size,
    },
  };
}

function markSiblingAgentRow(
  row: WorktreesOverviewAgentRow,
  environmentId: EnvironmentId,
  currentThreadId: ThreadId | null,
): WorktreesOverviewSiblingAgentRow {
  return {
    ...row,
    isCurrentThread:
      currentThreadId !== null &&
      row.thread.environmentId === environmentId &&
      row.thread.id === currentThreadId,
    sharedChildren: row.sharedChildren.map((child) =>
      markSiblingAgentRow(child, environmentId, currentThreadId),
    ),
  };
}

export function buildProjectSiblingWorktrees(
  input: BuildProjectSiblingWorktreesInput,
): ProjectSiblingWorktreesResult {
  const { project } = input;
  const currentThreadId = input.currentThreadId ?? null;
  const projectKey = makeWorktreesOverviewProjectKey(project.environmentId, project.id);
  const projectByKey = new Map<string, EnvironmentProject>([[projectKey, project]]);

  const { allThreadsByKey, visibleThreadsByProjectKey, boundThreadCountByCheckoutKey } =
    prepareVisibleThreads(input.threads, project.environmentId);
  const projectThreads = visibleThreadsByProjectKey.get(projectKey) ?? [];

  let resolvedCurrentPath =
    input.currentWorktreePath != null && input.currentWorktreePath.trim().length > 0
      ? input.currentWorktreePath
      : null;

  if (resolvedCurrentPath === null && currentThreadId !== null) {
    const currentThread = allThreadsByKey.get(
      threadKey({ environmentId: project.environmentId, threadId: currentThreadId }),
    );
    if (currentThread?.worktreePath != null && currentThread.worktreePath.trim().length > 0) {
      resolvedCurrentPath = currentThread.worktreePath;
    }
  }

  const effectiveCurrentPath = resolvedCurrentPath ?? project.workspaceRoot;
  const currentCheckoutKey = makeWorktreesOverviewCheckoutKey(
    project.environmentId,
    effectiveCurrentPath,
  );

  const builtCheckouts = buildProjectCheckouts({
    project,
    projectThreads,
    diskWorktrees: input.diskWorktrees ?? [],
    allThreadsByKey,
    projectByKey,
    boundThreadCountByCheckoutKey,
    extraCheckoutPath: resolvedCurrentPath,
    now: input.now,
    localVisits: input.localVisits,
    resolve: input.resolve,
  });

  const filtered = builtCheckouts.filter(({ checkout }) => {
    if (!checkout.isMain) return true;
    return (
      checkout.key === currentCheckoutKey ||
      checkout.activeAgents.length > 0 ||
      checkout.settledAgents.length > 0
    );
  });

  const sorted = [...filtered].sort((left, right) => {
    const leftCurrent = left.checkout.key === currentCheckoutKey ? 0 : 1;
    const rightCurrent = right.checkout.key === currentCheckoutKey ? 0 : 1;
    if (leftCurrent !== rightCurrent) return leftCurrent - rightCurrent;
    return compareCheckouts(left, right);
  });

  const checkouts: WorktreesOverviewSiblingCheckout[] = sorted.map(({ checkout }) => ({
    ...checkout,
    isCurrentCheckout: checkout.key === currentCheckoutKey,
    activeAgents: checkout.activeAgents.map((row) =>
      markSiblingAgentRow(row, project.environmentId, currentThreadId),
    ),
    settledAgents: checkout.settledAgents.map((row) =>
      markSiblingAgentRow(row, project.environmentId, currentThreadId),
    ),
  }));

  return {
    project,
    checkouts,
    currentCheckoutKey,
  };
}
