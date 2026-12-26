import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ScopedProjectRef } from "@t3tools/contracts/environment";
import {
  GitGraphCommitSha,
  type GitGraphCommit,
  type GitGraphFileStatus,
  type GitGraphWorktree,
} from "@t3tools/contracts/gitGraph";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { mSource, msg } from "gt-react";

import type { MessageResolver } from "../../i18n/messages";

export type GitGraphLayoutMode = "right" | "bottom" | "fullscreen";

export interface GitGraphSearch {
  readonly environmentId?: EnvironmentId | undefined;
  readonly projectId?: ProjectId | undefined;
  readonly cwd?: string | undefined;
  readonly refFilter?: string | undefined;
  readonly author?: string | undefined;
  readonly search?: string | undefined;
  readonly includeRemotes?: boolean | undefined;
  readonly includeTags?: boolean | undefined;
  readonly commit?: string | undefined;
  readonly workingTree?: boolean | undefined;
}

export interface GitGraphPreferences {
  readonly environmentId?: EnvironmentId;
  readonly projectId?: ProjectId;
  readonly layoutMode: GitGraphLayoutMode;
  readonly rightSplitPercent: number;
  readonly bottomSplitPercent: number;
  readonly detailVerticalSplitPercent: number;
  readonly detailFullscreenSplitPercent: number;
  readonly showTreeSidebar: boolean;
}

const STORAGE_KEY = "t3code:git-graph-preferences:v1";

const DEFAULT_PREFERENCES: GitGraphPreferences = {
  layoutMode: "right",
  rightSplitPercent: 52,
  bottomSplitPercent: 52,
  detailVerticalSplitPercent: 44,
  detailFullscreenSplitPercent: 28,
  showTreeSidebar: true,
};

const decodeEnvironmentId = Schema.decodeUnknownOption(EnvironmentId);
const decodeProjectId = Schema.decodeUnknownOption(ProjectId);
const decodeCommitSha = Schema.decodeUnknownOption(GitGraphCommitSha);

const GitGraphPreferencesSchema = Schema.Struct({
  environmentId: Schema.optionalKey(EnvironmentId),
  projectId: Schema.optionalKey(ProjectId),
  layoutMode: Schema.Literals(["right", "bottom", "fullscreen"]),
  rightSplitPercent: Schema.Number,
  bottomSplitPercent: Schema.Number,
  detailVerticalSplitPercent: Schema.optionalKey(Schema.Number),
  detailFullscreenSplitPercent: Schema.optionalKey(Schema.Number),
  showTreeSidebar: Schema.optionalKey(Schema.Boolean),
});

const decodePreferences = Schema.decodeUnknownOption(GitGraphPreferencesSchema);

export function clampSplitPercent(value: number): number {
  if (!Number.isFinite(value)) return 52;
  return Math.min(78, Math.max(24, Math.round(value)));
}

export function clampDetailSplitPercent(value: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.min(78, Math.max(18, Math.round(value)));
}

export function readGitGraphPreferences(): GitGraphPreferences {
  if (typeof window === "undefined") return DEFAULT_PREFERENCES;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_PREFERENCES;
    const parsed: unknown = JSON.parse(raw);
    const decoded = decodePreferences(parsed);
    if (Option.isNone(decoded)) return DEFAULT_PREFERENCES;
    return {
      ...decoded.value,
      rightSplitPercent: clampSplitPercent(decoded.value.rightSplitPercent),
      bottomSplitPercent: clampSplitPercent(decoded.value.bottomSplitPercent),
      detailVerticalSplitPercent: clampDetailSplitPercent(
        decoded.value.detailVerticalSplitPercent ?? DEFAULT_PREFERENCES.detailVerticalSplitPercent,
        DEFAULT_PREFERENCES.detailVerticalSplitPercent,
      ),
      detailFullscreenSplitPercent: clampDetailSplitPercent(
        decoded.value.detailFullscreenSplitPercent ??
          DEFAULT_PREFERENCES.detailFullscreenSplitPercent,
        DEFAULT_PREFERENCES.detailFullscreenSplitPercent,
      ),
      showTreeSidebar: decoded.value.showTreeSidebar ?? DEFAULT_PREFERENCES.showTreeSidebar,
    };
  } catch {
    return DEFAULT_PREFERENCES;
  }
}

export function writeGitGraphPreferences(patch: Partial<GitGraphPreferences>): GitGraphPreferences {
  const current = readGitGraphPreferences();
  const next: GitGraphPreferences = {
    ...(patch.environmentId !== undefined
      ? { environmentId: patch.environmentId }
      : current.environmentId !== undefined
        ? { environmentId: current.environmentId }
        : {}),
    ...(patch.projectId !== undefined
      ? { projectId: patch.projectId }
      : current.projectId !== undefined
        ? { projectId: current.projectId }
        : {}),
    layoutMode: patch.layoutMode ?? current.layoutMode,
    rightSplitPercent: clampSplitPercent(patch.rightSplitPercent ?? current.rightSplitPercent),
    bottomSplitPercent: clampSplitPercent(patch.bottomSplitPercent ?? current.bottomSplitPercent),
    detailVerticalSplitPercent: clampDetailSplitPercent(
      patch.detailVerticalSplitPercent ?? current.detailVerticalSplitPercent,
      DEFAULT_PREFERENCES.detailVerticalSplitPercent,
    ),
    detailFullscreenSplitPercent: clampDetailSplitPercent(
      patch.detailFullscreenSplitPercent ?? current.detailFullscreenSplitPercent,
      DEFAULT_PREFERENCES.detailFullscreenSplitPercent,
    ),
    showTreeSidebar: patch.showTreeSidebar ?? current.showTreeSidebar,
  };
  if (typeof window !== "undefined") {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Ignore storage quota or private-mode failures.
    }
  }
  return next;
}

function searchString(value: unknown, maxLength: number): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed.slice(0, maxLength) : undefined;
}

function searchBoolean(value: unknown): boolean | undefined {
  if (typeof value === "boolean") return value;
  if (value === "true" || value === "1") return true;
  if (value === "false" || value === "0") return false;
  return undefined;
}

export function gitGraphSearchFromUrl(raw: Record<string, unknown>): GitGraphSearch {
  const commit = Option.getOrUndefined(decodeCommitSha(raw.commit));
  const workingTree = searchBoolean(raw.workingTree);
  return {
    environmentId: Option.getOrUndefined(decodeEnvironmentId(raw.environmentId)),
    projectId: Option.getOrUndefined(decodeProjectId(raw.projectId)),
    cwd: searchString(raw.cwd, 4096),
    refFilter: searchString(raw.refFilter, 256),
    author: searchString(raw.author, 200),
    search: searchString(raw.search, 200),
    includeRemotes: searchBoolean(raw.includeRemotes),
    includeTags: searchBoolean(raw.includeTags),
    commit,
    workingTree: commit ? undefined : workingTree,
  };
}

export function resolveSelectedGitGraphProject(input: {
  readonly projects: ReadonlyArray<EnvironmentProject>;
  readonly search: GitGraphSearch;
  readonly activeProjectRef: ScopedProjectRef | null;
  readonly defaultProjectRef: ScopedProjectRef | null;
  readonly savedPreferences: GitGraphPreferences;
}): EnvironmentProject | null {
  const liveProjects = input.projects.filter((project) => project.archivedAt == null);
  const pool = liveProjects.length > 0 ? liveProjects : input.projects;
  if (pool.length === 0) return null;

  const findByRef = (environmentId: EnvironmentId | undefined, projectId: ProjectId | undefined) =>
    environmentId && projectId
      ? (pool.find(
          (project) => project.environmentId === environmentId && project.id === projectId,
        ) ?? null)
      : null;

  const fromSearch = findByRef(input.search.environmentId, input.search.projectId);
  if (fromSearch) return fromSearch;

  if (input.search.environmentId && input.search.cwd) {
    const normalizedCwd = normalizePath(input.search.cwd);
    const byCwd = pool.find(
      (project) =>
        project.environmentId === input.search.environmentId &&
        (normalizePath(project.workspaceRoot) === normalizedCwd ||
          normalizedCwd.startsWith(`${normalizePath(project.workspaceRoot)}/`)),
    );
    if (byCwd) return byCwd;
  }

  const fromSaved = findByRef(
    input.savedPreferences.environmentId,
    input.savedPreferences.projectId,
  );
  if (fromSaved) return fromSaved;

  const fromActive = findByRef(
    input.activeProjectRef?.environmentId,
    input.activeProjectRef?.projectId,
  );
  if (fromActive) return fromActive;

  const fromDefault = findByRef(
    input.defaultProjectRef?.environmentId,
    input.defaultProjectRef?.projectId,
  );
  if (fromDefault) return fromDefault;

  return pool[0] ?? null;
}

export function normalizePath(value: string): string {
  return value.replace(/\\/g, "/").replace(/\/+$/, "");
}

function pathLeaf(value: string): string {
  const normalized = normalizePath(value);
  const index = normalized.lastIndexOf("/");
  return index >= 0 ? normalized.slice(index + 1) : normalized;
}

export function resolveEffectiveCwd(
  project: EnvironmentProject | null,
  worktrees: ReadonlyArray<GitGraphWorktree>,
  requestedCwd: string | undefined,
): string | null {
  if (!project) return null;
  if (requestedCwd) {
    if (worktrees.length === 0) return requestedCwd;
    const normalizedRequested = normalizePath(requestedCwd);
    const matchingWorktree = worktrees.find(
      (worktree) => normalizePath(worktree.path) === normalizedRequested,
    );
    if (matchingWorktree) return matchingWorktree.path;
    if (normalizePath(project.workspaceRoot) === normalizedRequested) {
      return project.workspaceRoot;
    }
  }
  return project.workspaceRoot;
}

export function formatWorktreeLabel(
  worktree: GitGraphWorktree,
  resolve: MessageResolver = mSource,
): string {
  const leaf = pathLeaf(worktree.path);
  const headLabel = worktree.branch
    ? worktree.branch
    : worktree.headSha
      ? worktree.headSha.slice(0, 7)
      : resolve(msg("Detached"));
  if (worktree.isMain) {
    return resolve(msg`${{ branch: headLabel }} (main)`);
  }
  return `${headLabel} · ${leaf}`;
}

export function mergeGitGraphCommits(
  existing: ReadonlyArray<GitGraphCommit>,
  incoming: ReadonlyArray<GitGraphCommit>,
): ReadonlyArray<GitGraphCommit> {
  if (existing.length === 0) return incoming;
  if (incoming.length === 0) return existing;
  const seen = new Set(existing.map((commit) => commit.sha));
  const merged = [...existing];
  for (const commit of incoming) {
    if (!seen.has(commit.sha)) {
      seen.add(commit.sha);
      merged.push(commit);
    }
  }
  return merged;
}

export interface GitGraphFileStatusBadgeMeta {
  readonly code: string;
  readonly badgeVariant: "success" | "info" | "error" | "warning" | "secondary";
}

export function gitGraphFileStatusMeta(status: GitGraphFileStatus): GitGraphFileStatusBadgeMeta {
  switch (status) {
    case "added":
      return { code: "A", badgeVariant: "success" };
    case "modified":
      return { code: "M", badgeVariant: "info" };
    case "deleted":
      return { code: "D", badgeVariant: "error" };
    case "renamed":
      return { code: "R", badgeVariant: "warning" };
    case "copied":
      return { code: "C", badgeVariant: "info" };
    case "untracked":
      return { code: "U", badgeVariant: "secondary" };
    case "typechange":
      return { code: "T", badgeVariant: "warning" };
  }
}

export function isValidGitBranchName(rawName: string): boolean {
  const name = rawName.trim();
  if (name.length === 0 || name.length > 200) return false;
  if (name.startsWith("-") || name.startsWith("/") || name.endsWith("/")) return false;
  if (name.startsWith(".") || name.endsWith(".") || name.endsWith(".lock")) return false;
  if (/[\s~^:?*[\]\\@{]/.test(name) || name.includes("..") || name.includes("//")) return false;
  return true;
}

export async function copyTextToClipboard(text: string): Promise<boolean> {
  if (typeof navigator === "undefined" || !navigator.clipboard?.writeText) {
    return false;
  }
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}
