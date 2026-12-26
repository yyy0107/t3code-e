import { errorDisplayMessage, gitCommandErrorDetail } from "@t3tools/client-runtime/errors";
import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import {
  type GitGraphCommit,
  type GitGraphFileStatus,
  type GitGraphLogResult,
  type GitGraphRef,
  type GitGraphWorktree,
  isGitGraphDirtyWorkingTreeError,
} from "@t3tools/contracts/gitGraph";
import { msg, part, plural } from "gt-i18n";

import { m as mNow, type MessageResolver } from "../../i18n/messages.ts";

export const GIT_GRAPH_PAGE_SIZE = 100;

export interface GitGraphProjectOption {
  readonly key: string;
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly environmentConnected: boolean;
  readonly projectId: ProjectId;
  readonly title: string;
  readonly workspaceRoot: string;
}

export function gitGraphProjectKey(environmentId: EnvironmentId, projectId: ProjectId): string {
  return `${environmentId}:${projectId}`;
}

/**
 * Projects grouped in environment order for the Git Graph picker.
 * Excludes archived projects and projects without a workspace root.
 */
export function buildGitGraphProjectOptions(input: {
  readonly environments: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly label: string;
    readonly connected: boolean;
  }>;
  readonly projects: ReadonlyArray<EnvironmentProject>;
}): ReadonlyArray<GitGraphProjectOption> {
  const byEnvironment = new Map<EnvironmentId, EnvironmentProject[]>();
  for (const project of input.projects) {
    if (project.archivedAt != null || !project.workspaceRoot.trim()) continue;
    const list = byEnvironment.get(project.environmentId);
    if (list) list.push(project);
    else byEnvironment.set(project.environmentId, [project]);
  }

  const options: GitGraphProjectOption[] = [];
  for (const environment of input.environments) {
    const projects = byEnvironment.get(environment.environmentId);
    if (!projects?.length) continue;
    const sorted = [...projects].toSorted((left, right) =>
      left.title.localeCompare(right.title, undefined, { sensitivity: "base" }),
    );
    for (const project of sorted) {
      options.push({
        key: gitGraphProjectKey(environment.environmentId, project.id),
        environmentId: environment.environmentId,
        environmentLabel: environment.label,
        environmentConnected: environment.connected,
        projectId: project.id,
        title: project.title,
        workspaceRoot: project.workspaceRoot,
      });
    }
  }
  return options;
}

/**
 * Picks the initial project for Git Graph: explicit selection, active thread's project,
 * remembered last project, first project on a connected environment, then first available.
 */
export function resolveGitGraphProject(input: {
  readonly options: ReadonlyArray<GitGraphProjectOption>;
  readonly selectedKey: string | null;
  readonly activeProject: {
    readonly environmentId: EnvironmentId;
    readonly projectId: ProjectId;
  } | null;
  readonly lastProject: {
    readonly environmentId: string;
    readonly projectId: string;
  } | null;
}): GitGraphProjectOption | null {
  if (input.options.length === 0) return null;
  if (input.selectedKey !== null) {
    const selected = input.options.find((option) => option.key === input.selectedKey);
    if (selected) return selected;
  }
  if (input.activeProject !== null) {
    const activeKey = gitGraphProjectKey(
      input.activeProject.environmentId,
      input.activeProject.projectId,
    );
    const active = input.options.find((option) => option.key === activeKey);
    if (active) return active;
  }
  if (input.lastProject !== null) {
    const lastKey = `${input.lastProject.environmentId}:${input.lastProject.projectId}`;
    const last = input.options.find((option) => option.key === lastKey);
    if (last) return last;
  }
  return input.options.find((option) => option.environmentConnected) ?? input.options[0] ?? null;
}

export function pathBasename(filePath: string): string {
  const normalized = filePath.replace(/\\/g, "/").replace(/\/+$/, "");
  const index = normalized.lastIndexOf("/");
  return index >= 0 ? normalized.slice(index + 1) : normalized;
}

export function worktreeDisplayLabel(
  worktree: GitGraphWorktree,
  resolve: MessageResolver = mNow,
): string {
  const base = pathBasename(worktree.path);
  if (worktree.branch) {
    return worktree.isMain
      ? `${worktree.branch} (${resolve(msg("main"))})`
      : `${worktree.branch} · ${base}`;
  }
  const detached = worktree.headSha ? worktree.headSha.slice(0, 7) : resolve(msg("Detached HEAD"));
  return worktree.isMain ? `${detached} (${resolve(msg("main"))})` : `${detached} · ${base}`;
}

/** Merges paginated git graph log pages, preserving topological order and dropping duplicates. */
export function mergeGitGraphCommits(
  pages: ReadonlyArray<GitGraphLogResult>,
): ReadonlyArray<GitGraphCommit> {
  if (pages.length === 0) return [];
  if (pages.length === 1) return pages[0]!.commits;
  const seen = new Set<string>();
  const merged: GitGraphCommit[] = [];
  for (const page of pages) {
    for (const commit of page.commits) {
      if (seen.has(commit.sha)) continue;
      seen.add(commit.sha);
      merged.push(commit);
    }
  }
  return merged;
}

export interface GitGraphCheckoutTarget {
  readonly refName: string;
  readonly label: string;
  readonly isRemote: boolean;
  readonly remoteName?: string;
}

/** Branch refs attached to a commit that can be checked out (excluding the already active branch). */
export function pickCommitCheckoutTargets(
  refs: ReadonlyArray<GitGraphRef>,
): ReadonlyArray<GitGraphCheckoutTarget> {
  const seen = new Set<string>();
  const targets: GitGraphCheckoutTarget[] = [];
  for (const ref of refs) {
    if (ref.kind !== "local" && ref.kind !== "remote") continue;
    if (ref.isCurrent && !ref.isRemote) continue;
    const key = `${ref.isRemote ? "r" : "l"}:${ref.name}`;
    if (seen.has(key)) continue;
    seen.add(key);
    targets.push({
      refName: ref.name,
      label: ref.name,
      isRemote: ref.isRemote,
      ...(ref.remoteName ? { remoteName: ref.remoteName } : {}),
    });
  }
  return targets;
}

export function gitGraphFileStatusBadge(status: GitGraphFileStatus): {
  readonly code: string;
  readonly tone: "added" | "modified" | "deleted" | "renamed" | "muted";
} {
  switch (status) {
    case "added":
      return { code: "A", tone: "added" };
    case "deleted":
      return { code: "D", tone: "deleted" };
    case "renamed":
      return { code: "R", tone: "renamed" };
    case "copied":
      return { code: "C", tone: "renamed" };
    case "untracked":
      return { code: "?", tone: "added" };
    case "typechange":
      return { code: "T", tone: "modified" };
    case "modified":
      return { code: "M", tone: "modified" };
  }
}

/**
 * Formats git graph RPC failures, highlighting dirty working-tree blocks clearly.
 */
export function gitGraphCommandError(
  result: AtomCommandResult<unknown, unknown>,
  resolve: MessageResolver = mNow,
): { readonly message: string; readonly isDirtyWorkingTree: boolean } | null {
  if (result._tag !== "Failure") return null;
  if (isAtomCommandInterrupted(result)) {
    return {
      isDirtyWorkingTree: false,
      message: resolve(msg("The connection dropped before this finished.")),
    };
  }
  const failure = squashAtomCommandFailure(result);
  if (isGitGraphDirtyWorkingTreeError(failure)) {
    const count = failure.dirtyFileCount;
    return {
      isDirtyWorkingTree: true,
      message: resolve(
        msg`Working tree has ${plural({ count }, { one: part`${{ count }} uncommitted change`, other: part`${{ count }} uncommitted changes` })}. Commit or stash changes before switching branches.`,
      ),
    };
  }
  const gitDetail = gitCommandErrorDetail(failure);
  if (gitDetail !== null) {
    return { isDirtyWorkingTree: false, message: gitDetail };
  }
  return {
    isDirtyWorkingTree: false,
    message:
      failure instanceof Error
        ? (errorDisplayMessage(failure, resolve) ?? failure.message)
        : resolve(msg("The request failed. Try again.")),
  };
}

const MAX_BRANCH_FILTER_LOCALS = 60;
const MAX_BRANCH_FILTER_REMOTES = 60;

/**
 * Formats bounded branch filter options from log refs, keeping local branches before remote
 * branches so native popup menus stay responsive even on repositories with thousands of refs.
 */
export function buildBranchFilterOptions(input: {
  readonly refs: ReadonlyArray<GitGraphRef>;
  readonly includeRemotes: boolean;
  readonly activeRefFilter?: string | null;
}): ReadonlyArray<{
  readonly refName: string;
  readonly label: string;
  readonly isRemote: boolean;
}> {
  const locals: Array<{
    readonly refName: string;
    readonly label: string;
    readonly isRemote: boolean;
  }> = [];
  const remotes: Array<{
    readonly refName: string;
    readonly label: string;
    readonly isRemote: boolean;
  }> = [];
  const seen = new Set<string>();

  for (const ref of input.refs) {
    if (ref.kind === "local") {
      if (seen.has(`l:${ref.name}`)) continue;
      if (
        locals.length >= MAX_BRANCH_FILTER_LOCALS &&
        !ref.isCurrent &&
        ref.name !== input.activeRefFilter
      ) {
        continue;
      }
      seen.add(`l:${ref.name}`);
      locals.push({ refName: ref.name, label: ref.name, isRemote: false });
    } else if (ref.kind === "remote" && input.includeRemotes) {
      if (seen.has(`r:${ref.name}`)) continue;
      if (remotes.length >= MAX_BRANCH_FILTER_REMOTES && ref.name !== input.activeRefFilter) {
        continue;
      }
      seen.add(`r:${ref.name}`);
      remotes.push({ refName: ref.name, label: ref.name, isRemote: true });
    }
  }

  locals.sort((a, b) => a.label.localeCompare(b.label));
  remotes.sort((a, b) => a.label.localeCompare(b.label));
  return [...locals, ...remotes];
}
