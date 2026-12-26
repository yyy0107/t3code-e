import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import {
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import {
  isGitGraphDirtyWorkingTreeError,
  type GitGraphCommit,
  type GitGraphFileStatus,
  type GitGraphRef,
  type GitGraphWorktree,
} from "@t3tools/contracts/gitGraph";

import { scopedProjectKey } from "../../lib/scopedEntities";

export interface GitGraphEnvironmentProjectGroup {
  readonly environmentId: EnvironmentProject["environmentId"];
  readonly environmentLabel: string;
  readonly projects: ReadonlyArray<EnvironmentProject>;
}

export function groupGitGraphProjectsByEnvironment(
  projects: ReadonlyArray<EnvironmentProject>,
  environmentLabels: ReadonlyMap<string, string>,
): ReadonlyArray<GitGraphEnvironmentProjectGroup> {
  const groups = new Map<string, EnvironmentProject[]>();
  const order: string[] = [];
  for (const project of projects) {
    const existing = groups.get(project.environmentId);
    if (existing) {
      existing.push(project);
    } else {
      order.push(project.environmentId);
      groups.set(project.environmentId, [project]);
    }
  }
  return order.map((environmentId) => {
    const list = groups.get(environmentId)!;
    return {
      environmentId: list[0]!.environmentId,
      environmentLabel: environmentLabels.get(environmentId) ?? environmentId,
      projects: list,
    };
  });
}

export function resolveSelectedGitGraphProject(
  projects: ReadonlyArray<EnvironmentProject>,
  selectedProjectKey: string | null,
  preferredProjectKey: string | null,
): EnvironmentProject | null {
  if (projects.length === 0) return null;
  if (selectedProjectKey !== null) {
    const selected = projects.find(
      (project) => scopedProjectKey(project.environmentId, project.id) === selectedProjectKey,
    );
    if (selected) return selected;
  }
  if (preferredProjectKey !== null) {
    const preferred = projects.find(
      (project) => scopedProjectKey(project.environmentId, project.id) === preferredProjectKey,
    );
    if (preferred) return preferred;
  }
  return projects[0] ?? null;
}

export function pathBasename(path: string): string {
  const normalized = path.replace(/\\/g, "/").replace(/\/+$/, "");
  const slash = normalized.lastIndexOf("/");
  return slash >= 0 ? normalized.slice(slash + 1) : normalized;
}

export function worktreeDisplayLabel(worktree: GitGraphWorktree): string {
  if (worktree.branch) return worktree.branch;
  return pathBasename(worktree.path);
}

export function getCheckoutableBranches(
  refs: ReadonlyArray<GitGraphRef>,
): ReadonlyArray<GitGraphRef> {
  return refs.filter((ref) => (ref.kind === "local" || ref.kind === "remote") && !ref.isCurrent);
}

export function mergePaginatedCommits(
  firstPage: ReadonlyArray<GitGraphCommit>,
  extraCommits: ReadonlyArray<GitGraphCommit>,
): ReadonlyArray<GitGraphCommit> {
  if (extraCommits.length === 0) return firstPage;
  const seen = new Set(firstPage.map((commit) => commit.sha));
  const merged = [...firstPage];
  for (const commit of extraCommits) {
    if (!seen.has(commit.sha)) {
      seen.add(commit.sha);
      merged.push(commit);
    }
  }
  return merged;
}

export interface ParsedUnifiedDiffLine {
  readonly key: string;
  readonly kind: "hunk" | "add" | "delete" | "context" | "meta";
  readonly text: string;
  readonly oldLineNumber: number | null;
  readonly newLineNumber: number | null;
}

const HUNK_HEADER_PATTERN = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/;

export function parseUnifiedDiffLines(patch: string): ReadonlyArray<ParsedUnifiedDiffLine> {
  if (patch.trim().length === 0) return [];
  const rawLines = patch.split(/\r?\n/);
  const result: ParsedUnifiedDiffLine[] = [];
  let oldLine = 0;
  let newLine = 0;
  let inHunk = false;

  for (let index = 0; index < rawLines.length; index += 1) {
    const line = rawLines[index]!;
    if (index === rawLines.length - 1 && line === "") continue;

    if (line.startsWith("@@")) {
      const match = HUNK_HEADER_PATTERN.exec(line);
      if (match) {
        oldLine = Number.parseInt(match[1]!, 10);
        newLine = Number.parseInt(match[2]!, 10);
      }
      inHunk = true;
      result.push({
        key: `hunk:${index}`,
        kind: "hunk",
        text: line,
        oldLineNumber: null,
        newLineNumber: null,
      });
      continue;
    }

    if (
      !inHunk ||
      line.startsWith("diff --git ") ||
      line.startsWith("index ") ||
      line.startsWith("--- ") ||
      line.startsWith("+++ ") ||
      line.startsWith("\\ No newline")
    ) {
      result.push({
        key: `meta:${index}`,
        kind: "meta",
        text: line,
        oldLineNumber: null,
        newLineNumber: null,
      });
      continue;
    }

    if (line.startsWith("+")) {
      result.push({
        key: `add:${index}`,
        kind: "add",
        text: line,
        oldLineNumber: null,
        newLineNumber: newLine,
      });
      newLine += 1;
      continue;
    }

    if (line.startsWith("-")) {
      result.push({
        key: `del:${index}`,
        kind: "delete",
        text: line,
        oldLineNumber: oldLine,
        newLineNumber: null,
      });
      oldLine += 1;
      continue;
    }

    result.push({
      key: `ctx:${index}`,
      kind: "context",
      text: line,
      oldLineNumber: oldLine,
      newLineNumber: newLine,
    });
    oldLine += 1;
    newLine += 1;
  }

  return result;
}

export interface GitGraphActionErrorInfo {
  readonly isDirtyWorkingTree: boolean;
  readonly dirtyFileCount: number | null;
  readonly message: string;
}

export function extractGitGraphActionError<A, E>(
  result: AtomCommandResult<A, E>,
  fallbackMessage: string,
): GitGraphActionErrorInfo | null {
  if (result._tag === "Success") return null;
  const error = squashAtomCommandFailure(result);
  if (isGitGraphDirtyWorkingTreeError(error)) {
    return {
      isDirtyWorkingTree: true,
      dirtyFileCount: error.dirtyFileCount,
      message: error.message,
    };
  }
  const message =
    error instanceof Error && error.message.trim().length > 0 ? error.message : fallbackMessage;
  return {
    isDirtyWorkingTree: false,
    dirtyFileCount: null,
    message,
  };
}

export function gitGraphFileStatusBadge(status: GitGraphFileStatus): {
  readonly code: string;
  readonly badgeClassName: string;
  readonly textClassName: string;
} {
  switch (status) {
    case "added":
      return {
        code: "A",
        badgeClassName: "bg-adaptive-emerald-500-a12-a16",
        textClassName: "text-adaptive-emerald-600-400",
      };
    case "deleted":
      return {
        code: "D",
        badgeClassName: "bg-adaptive-rose-500-a12-a16",
        textClassName: "text-adaptive-rose-600-400",
      };
    case "renamed":
      return {
        code: "R",
        badgeClassName: "bg-adaptive-sky-500-a12-a16",
        textClassName: "text-adaptive-blue-600-400",
      };
    case "copied":
      return {
        code: "C",
        badgeClassName: "bg-adaptive-sky-500-a12-a16",
        textClassName: "text-adaptive-blue-600-400",
      };
    case "untracked":
      return {
        code: "?",
        badgeClassName: "bg-adaptive-amber-500-a12-a16",
        textClassName: "text-adaptive-amber-700-400",
      };
    case "typechange":
      return {
        code: "T",
        badgeClassName: "bg-adaptive-indigo-500-a12-a16",
        textClassName: "text-adaptive-indigo-600-300",
      };
    case "modified":
      return {
        code: "M",
        badgeClassName: "bg-adaptive-amber-500-a12-a16",
        textClassName: "text-adaptive-amber-700-400",
      };
  }
}

export function formatCommitTimestamp(value: string): string {
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return value;
  return parsed.toLocaleString(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  });
}
