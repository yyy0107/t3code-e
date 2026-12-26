import type { IssueActor, IssueComment, IssueLabel, IssueState } from "@t3tools/contracts/issue";
import type {
  PullRequestActor,
  PullRequestComment,
  PullRequestCommit,
  PullRequestLabel,
  PullRequestMergeability,
  PullRequestReviewThread,
  PullRequestState,
} from "@t3tools/contracts/pullRequest";
import { toIsoUtc, trimOptionalString } from "@t3tools/source-control-core/server/pullRequestUtils";
import * as Schema from "effect/Schema";

import { diffPositionToLine } from "./giteeDiffPosition.ts";

export const GiteeUser = Schema.Struct({
  id: Schema.Int,
  login: Schema.String,
  name: Schema.optional(Schema.NullOr(Schema.String)),
  avatar_url: Schema.optional(Schema.NullOr(Schema.String)),
  html_url: Schema.optional(Schema.NullOr(Schema.String)),
});
export type GiteeUser = typeof GiteeUser.Type;

export const GiteeRepo = Schema.Struct({
  id: Schema.optional(Schema.Int),
  full_name: Schema.String,
  path: Schema.String,
  name: Schema.String,
  default_branch: Schema.optional(Schema.NullOr(Schema.String)),
  html_url: Schema.String,
  ssh_url: Schema.optional(Schema.NullOr(Schema.String)),
  private: Schema.optional(Schema.Boolean),
  permission: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        pull: Schema.optional(Schema.Boolean),
        push: Schema.optional(Schema.Boolean),
        admin: Schema.optional(Schema.Boolean),
      }),
    ),
  ),
  namespace: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        path: Schema.String,
      }),
    ),
  ),
  owner: Schema.optional(Schema.NullOr(GiteeUser)),
});
export type GiteeRepo = typeof GiteeRepo.Type;

export const GiteeLabel = Schema.Struct({
  id: Schema.optional(Schema.Int),
  name: Schema.String,
  color: Schema.optional(Schema.NullOr(Schema.String)),
  description: Schema.optional(Schema.NullOr(Schema.String)),
});
export type GiteeLabel = typeof GiteeLabel.Type;

const GiteeBranchRef = Schema.Struct({
  label: Schema.optional(Schema.NullOr(Schema.String)),
  ref: Schema.String,
  sha: Schema.String,
  repo: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        full_name: Schema.optional(Schema.NullOr(Schema.String)),
        owner: Schema.optional(Schema.NullOr(Schema.Struct({ login: Schema.String }))),
      }),
    ),
  ),
});

export const GiteePullRequest = Schema.Struct({
  number: Schema.Int,
  title: Schema.String,
  body: Schema.optional(Schema.NullOr(Schema.String)),
  state: Schema.String,
  draft: Schema.optional(Schema.NullOr(Schema.Boolean)),
  mergeable: Schema.optional(Schema.NullOr(Schema.Boolean)),
  can_merge_check: Schema.optional(Schema.NullOr(Schema.Boolean)),
  html_url: Schema.String,
  diff_url: Schema.optional(Schema.NullOr(Schema.String)),
  created_at: Schema.String,
  updated_at: Schema.String,
  closed_at: Schema.optional(Schema.NullOr(Schema.String)),
  merged_at: Schema.optional(Schema.NullOr(Schema.String)),
  merge_commit_sha: Schema.optional(Schema.NullOr(Schema.String)),
  user: Schema.optional(Schema.NullOr(GiteeUser)),
  head: GiteeBranchRef,
  base: GiteeBranchRef,
  assignees: Schema.optional(Schema.NullOr(Schema.Array(GiteeUser))),
  testers: Schema.optional(Schema.NullOr(Schema.Array(GiteeUser))),
  labels: Schema.optional(Schema.NullOr(Schema.Array(GiteeLabel))),
  additions: Schema.optional(Schema.NullOr(Schema.Int)),
  deletions: Schema.optional(Schema.NullOr(Schema.Int)),
  changed_files: Schema.optional(Schema.NullOr(Schema.Int)),
  comments: Schema.optional(Schema.NullOr(Schema.Int)),
});
export type GiteePullRequest = typeof GiteePullRequest.Type;

export const GiteePatchObject = Schema.Struct({
  diff: Schema.optional(Schema.NullOr(Schema.String)),
  new_path: Schema.optional(Schema.NullOr(Schema.String)),
  old_path: Schema.optional(Schema.NullOr(Schema.String)),
  new_file: Schema.optional(Schema.Boolean),
  renamed_file: Schema.optional(Schema.Boolean),
  deleted_file: Schema.optional(Schema.Boolean),
  too_large: Schema.optional(Schema.Boolean),
});

export const GiteePullRequestFile = Schema.Struct({
  sha: Schema.optional(Schema.NullOr(Schema.String)),
  filename: Schema.String,
  status: Schema.optional(Schema.NullOr(Schema.String)),
  additions: Schema.optional(Schema.NullOr(Schema.Union([Schema.Int, Schema.String]))),
  deletions: Schema.optional(Schema.NullOr(Schema.Union([Schema.Int, Schema.String]))),
  blob_url: Schema.optional(Schema.NullOr(Schema.String)),
  raw_url: Schema.optional(Schema.NullOr(Schema.String)),
  patch: Schema.optional(Schema.NullOr(Schema.Union([Schema.String, GiteePatchObject]))),
});
export type GiteePullRequestFile = typeof GiteePullRequestFile.Type;

// Gitee returns additions/deletions as strings on `/pulls/{n}/files` and numbers on `/commits/{sha}`.
export const GiteeCommitFile = Schema.Struct({
  sha: Schema.optional(Schema.NullOr(Schema.String)),
  filename: Schema.String,
  status: Schema.optional(Schema.NullOr(Schema.String)),
  additions: Schema.optional(Schema.NullOr(Schema.Union([Schema.Int, Schema.String]))),
  deletions: Schema.optional(Schema.NullOr(Schema.Union([Schema.Int, Schema.String]))),
  patch: Schema.optional(Schema.NullOr(Schema.Union([Schema.String, GiteePatchObject]))),
});
export type GiteeCommitFile = typeof GiteeCommitFile.Type;

export const GiteePullRequestComment = Schema.Struct({
  id: Schema.Int,
  body: Schema.String,
  comment_type: Schema.optional(Schema.NullOr(Schema.String)),
  path: Schema.optional(Schema.NullOr(Schema.String)),
  position: Schema.optional(Schema.NullOr(Schema.Int)),
  original_position: Schema.optional(Schema.NullOr(Schema.Int)),
  commit_id: Schema.optional(Schema.NullOr(Schema.String)),
  original_commit_id: Schema.optional(Schema.NullOr(Schema.String)),
  in_reply_to_id: Schema.optional(Schema.NullOr(Schema.Int)),
  user: Schema.optional(Schema.NullOr(GiteeUser)),
  created_at: Schema.String,
  updated_at: Schema.optional(Schema.NullOr(Schema.String)),
  html_url: Schema.optional(Schema.NullOr(Schema.String)),
});
export type GiteePullRequestComment = typeof GiteePullRequestComment.Type;

export const GiteeCommit = Schema.Struct({
  sha: Schema.String,
  html_url: Schema.optional(Schema.NullOr(Schema.String)),
  commit: Schema.Struct({
    message: Schema.String,
    author: Schema.optional(
      Schema.NullOr(
        Schema.Struct({
          name: Schema.optional(Schema.NullOr(Schema.String)),
          date: Schema.optional(Schema.NullOr(Schema.String)),
        }),
      ),
    ),
    committer: Schema.optional(
      Schema.NullOr(
        Schema.Struct({
          name: Schema.optional(Schema.NullOr(Schema.String)),
          date: Schema.optional(Schema.NullOr(Schema.String)),
        }),
      ),
    ),
  }),
  author: Schema.optional(Schema.NullOr(GiteeUser)),
  parents: Schema.optional(Schema.NullOr(Schema.Array(Schema.Struct({ sha: Schema.String })))),
});
export type GiteeCommit = typeof GiteeCommit.Type;

export const GiteeCommitDetail = Schema.Struct({
  ...GiteeCommit.fields,
  files: Schema.optional(Schema.NullOr(Schema.Array(GiteeCommitFile))),
});
export type GiteeCommitDetail = typeof GiteeCommitDetail.Type;

export const GiteeIssue = Schema.Struct({
  id: Schema.optional(Schema.Int),
  number: Schema.String,
  title: Schema.String,
  body: Schema.optional(Schema.NullOr(Schema.String)),
  state: Schema.String,
  html_url: Schema.String,
  user: Schema.optional(Schema.NullOr(GiteeUser)),
  assignee: Schema.optional(Schema.NullOr(GiteeUser)),
  collaborators: Schema.optional(Schema.NullOr(Schema.Array(GiteeUser))),
  labels: Schema.optional(Schema.NullOr(Schema.Array(GiteeLabel))),
  comments: Schema.optional(Schema.NullOr(Schema.Int)),
  created_at: Schema.String,
  updated_at: Schema.String,
  finished_at: Schema.optional(Schema.NullOr(Schema.String)),
});
export type GiteeIssue = typeof GiteeIssue.Type;

export const GiteeIssueComment = Schema.Struct({
  id: Schema.Int,
  body: Schema.String,
  user: Schema.optional(Schema.NullOr(GiteeUser)),
  created_at: Schema.String,
  updated_at: Schema.optional(Schema.NullOr(Schema.String)),
  html_url: Schema.optional(Schema.NullOr(Schema.String)),
});
export type GiteeIssueComment = typeof GiteeIssueComment.Type;

export const GiteeContentFile = Schema.Struct({
  type: Schema.optional(Schema.String),
  name: Schema.optional(Schema.String),
  path: Schema.optional(Schema.String),
  sha: Schema.optional(Schema.String),
  encoding: Schema.optional(Schema.NullOr(Schema.String)),
  content: Schema.optional(Schema.NullOr(Schema.String)),
});
export type GiteeContentFile = typeof GiteeContentFile.Type;

export const GITEE_ISSUE_STATES: ReadonlyArray<IssueState> = [
  { category: "open", name: "Open" },
  { category: "open", name: "In Progress" },
  { category: "closed", name: "Closed", closeReason: "completed" },
  { category: "closed", name: "Rejected", closeReason: "not_planned" },
];

export function toGiteeIssueStateName(state: string): IssueState {
  switch (state.toLowerCase()) {
    case "progressing":
      return GITEE_ISSUE_STATES[1]!;
    case "closed":
      return GITEE_ISSUE_STATES[2]!;
    case "rejected":
      return GITEE_ISSUE_STATES[3]!;
    default:
      return GITEE_ISSUE_STATES[0]!;
  }
}

export function fromIssueStateName(name: string): string | null {
  switch (name) {
    case "Open":
      return "open";
    case "In Progress":
      return "progressing";
    case "Closed":
      return "closed";
    case "Rejected":
      return "rejected";
    default:
      return null;
  }
}

export function toActor(user: GiteeUser | null | undefined): PullRequestActor | null {
  if (!user) return null;
  const login = trimOptionalString(user.login);
  if (!login) return null;
  return {
    login,
    name: trimOptionalString(user.name),
    avatarUrl: trimOptionalString(user.avatar_url),
  };
}

export function toIssueActor(user: GiteeUser | null | undefined): IssueActor | null {
  return toActor(user);
}

export function toLabel(label: GiteeLabel): PullRequestLabel & IssueLabel {
  const rawColor = trimOptionalString(label.color);
  const color = rawColor ? (rawColor.startsWith("#") ? rawColor : `#${rawColor}`) : null;
  return { name: label.name, color };
}

export function toPullRequestState(
  pr: Pick<GiteePullRequest, "state" | "merged_at">,
): PullRequestState {
  if (pr.state === "merged" || Boolean(pr.merged_at)) return "merged";
  if (pr.state === "closed") return "closed";
  return "open";
}

export function toMergeability(
  pr: Pick<GiteePullRequest, "state" | "mergeable" | "merged_at">,
): PullRequestMergeability {
  if (toPullRequestState(pr) !== "open") return "unknown";
  if (pr.mergeable === true) return "mergeable";
  if (pr.mergeable === false) return "conflicting";
  return "unknown";
}

export function parseFileCount(value: string | number | null | undefined): number {
  if (typeof value === "number" && Number.isFinite(value) && value >= 0) return Math.trunc(value);
  if (typeof value === "string") {
    const parsed = Number.parseInt(value, 10);
    if (Number.isFinite(parsed) && parsed >= 0) return parsed;
  }
  return 0;
}

export interface NormalizedGiteeFile {
  readonly oldPath: string;
  readonly newPath: string;
  readonly status: string;
  readonly sha: string | null;
  readonly additions: number;
  readonly deletions: number;
  readonly patchText: string | null;
  readonly tooLarge: boolean;
}

export function normalizeGiteeFile(file: GiteeCommitFile): NormalizedGiteeFile {
  const patchObj = file.patch !== null && typeof file.patch === "object" ? file.patch : null;
  const patchText =
    typeof file.patch === "string"
      ? file.patch
      : patchObj !== null && typeof patchObj.diff === "string"
        ? patchObj.diff
        : null;
  const oldPath = trimOptionalString(patchObj?.old_path) ?? file.filename;
  const newPath = trimOptionalString(patchObj?.new_path) ?? file.filename;
  const status =
    patchObj?.new_file === true
      ? "added"
      : patchObj?.deleted_file === true
        ? "deleted"
        : patchObj?.renamed_file === true
          ? "renamed"
          : (file.status ?? "modified");
  return {
    oldPath,
    newPath,
    status,
    sha: trimOptionalString(file.sha),
    additions: parseFileCount(file.additions),
    deletions: parseFileCount(file.deletions),
    patchText,
    tooLarge: patchObj?.too_large === true,
  };
}

function formatDiffSection(file: NormalizedGiteeFile): string {
  const lines: string[] = [`diff --git a/${file.oldPath} b/${file.newPath}`];
  const isNew = file.status === "added";
  const isDeleted = file.status === "deleted";
  const isRenamed = file.oldPath !== file.newPath && !isNew && !isDeleted;
  if (isNew) {
    lines.push("new file mode 100644");
    lines.push(`index 0000000..${file.sha ?? "1111111"}`);
    lines.push("--- /dev/null");
    lines.push(`+++ b/${file.newPath}`);
  } else if (isDeleted) {
    lines.push("deleted file mode 100644");
    lines.push(`index ${file.sha ?? "1111111"}..0000000`);
    lines.push(`--- a/${file.oldPath}`);
    lines.push("+++ /dev/null");
  } else {
    if (isRenamed) {
      lines.push(`rename from ${file.oldPath}`);
      lines.push(`rename to ${file.newPath}`);
    }
    if (file.sha) {
      lines.push(`index 0000000..${file.sha} 100644`);
    }
    lines.push(`--- a/${file.oldPath}`);
    lines.push(`+++ b/${file.newPath}`);
  }
  if (file.patchText && file.patchText.trim().length > 0) {
    lines.push(file.patchText.replace(/\n+$/u, ""));
  }
  return lines.join("\n");
}

export function buildUnifiedDiffFromGiteeFiles(files: ReadonlyArray<NormalizedGiteeFile>): {
  readonly patch: string;
  readonly truncated: boolean;
} {
  if (files.length === 0) return { patch: "", truncated: false };
  const truncated = files.some((file) => file.tooLarge);
  const patch = `${files.map(formatDiffSection).join("\n")}\n`;
  return { patch, truncated };
}

export function toPullRequestCommit(commit: GiteeCommit): PullRequestCommit {
  const [firstLine = ""] = commit.commit.message.split(/\r?\n/u, 1);
  const committedAt =
    trimOptionalString(commit.commit.committer?.date) ??
    trimOptionalString(commit.commit.author?.date) ??
    "1970-01-01T00:00:00.000Z";
  const author =
    toActor(commit.author) ??
    (commit.commit.author?.name
      ? { login: commit.commit.author.name, name: null, avatarUrl: null }
      : null);
  return {
    oid: commit.sha,
    messageHeadline: firstLine.trim() || commit.sha.slice(0, 7),
    committedDate: toIsoUtc(committedAt),
    ...(author ? { authors: [author] } : {}),
  };
}

export function toPullRequestComment(comment: GiteePullRequestComment): PullRequestComment {
  const isDiff = comment.comment_type === "diff_comment" || Boolean(comment.path);
  return {
    id: String(comment.id),
    kind: isDiff ? "review-comment" : "issue-comment",
    author: toActor(comment.user),
    body: comment.body,
    createdAt: toIsoUtc(comment.created_at),
    ...(trimOptionalString(comment.updated_at) && comment.updated_at !== comment.created_at
      ? { editedAt: toIsoUtc(trimOptionalString(comment.updated_at)!) }
      : {}),
    url: trimOptionalString(comment.html_url),
    path: trimOptionalString(comment.path),
    reviewState: null,
  };
}

export function toIssueComment(comment: GiteeIssueComment): IssueComment {
  return {
    id: String(comment.id),
    author: toIssueActor(comment.user),
    body: comment.body,
    createdAt: toIsoUtc(comment.created_at),
    url: trimOptionalString(comment.html_url),
  };
}

export function buildReviewThreads(
  comments: ReadonlyArray<GiteePullRequestComment>,
  patchesByPath: ReadonlyMap<string, string>,
): ReadonlyArray<PullRequestReviewThread> {
  const byId = new Map<number, GiteePullRequestComment>();
  for (const comment of comments) byId.set(comment.id, comment);

  const rootOf = (comment: GiteePullRequestComment): GiteePullRequestComment => {
    let current = comment;
    const seen = new Set<number>([current.id]);
    while (current.in_reply_to_id != null) {
      const parent = byId.get(current.in_reply_to_id);
      if (!parent || seen.has(parent.id)) break;
      seen.add(parent.id);
      current = parent;
    }
    return current;
  };

  const groups = new Map<number, GiteePullRequestComment[]>();
  for (const comment of comments) {
    if (comment.comment_type !== "diff_comment" && !comment.path) continue;
    const root = rootOf(comment);
    const list = groups.get(root.id) ?? [];
    list.push(comment);
    groups.set(root.id, list);
  }

  const threads: PullRequestReviewThread[] = [];
  for (const [rootId, items] of groups) {
    items.sort((a, b) => a.created_at.localeCompare(b.created_at));
    const root = byId.get(rootId) ?? items[0]!;
    const path = trimOptionalString(root.path);
    if (!path) continue;
    const position = root.position ?? root.original_position ?? null;
    const patch = patchesByPath.get(path);
    const target =
      patch !== undefined && position !== null ? diffPositionToLine(patch, position) : null;
    threads.push({
      id: String(rootId),
      path,
      line: target?.line ?? null,
      side: target?.side ?? "right",
      isResolved: false,
      isOutdated: position !== null && target === null,
      comments: items.map((item) => ({
        id: String(item.id),
        author: toActor(item.user),
        body: item.body,
        createdAt: toIsoUtc(item.created_at),
        ...(trimOptionalString(item.updated_at) && item.updated_at !== item.created_at
          ? { editedAt: toIsoUtc(trimOptionalString(item.updated_at)!) }
          : {}),
        url: trimOptionalString(item.html_url),
      })),
    });
  }
  return threads;
}
