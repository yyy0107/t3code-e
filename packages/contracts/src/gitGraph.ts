import * as Schema from "effect/Schema";
import {
  GitRefName,
  NonBlankString,
  NonNegativeInt,
  PositiveInt,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";
import { EnvironmentAuthorizationError } from "./auth.ts";
import { GitCommandError } from "./git.ts";

// Strict hex SHA so commit revisions cannot be mistaken for git flags.
export const GitGraphCommitSha = Schema.String.check(Schema.isPattern(/^[0-9a-f]{7,64}$/));
export type GitGraphCommitSha = typeof GitGraphCommitSha.Type;

export const GitGraphRefKind = Schema.Literals(["head", "local", "remote", "tag"]);
export type GitGraphRefKind = typeof GitGraphRefKind.Type;

export const GitGraphRef = Schema.Struct({
  name: GitRefName,
  fullName: TrimmedNonEmptyString,
  kind: GitGraphRefKind,
  commitSha: GitGraphCommitSha,
  isCurrent: Schema.Boolean,
  isRemote: Schema.Boolean,
  remoteName: Schema.optionalKey(TrimmedNonEmptyString),
  worktreePath: Schema.NullOr(NonBlankString),
});
export type GitGraphRef = typeof GitGraphRef.Type;

export const GitGraphWorktree = Schema.Struct({
  path: NonBlankString,
  branch: Schema.NullOr(GitRefName),
  headSha: Schema.NullOr(GitGraphCommitSha),
  isMain: Schema.Boolean,
  isBare: Schema.Boolean,
  isDetached: Schema.Boolean,
});
export type GitGraphWorktree = typeof GitGraphWorktree.Type;

export const GitGraphCommit = Schema.Struct({
  sha: GitGraphCommitSha,
  shortSha: TrimmedNonEmptyString,
  parents: Schema.Array(GitGraphCommitSha),
  subject: Schema.String,
  body: Schema.optionalKey(Schema.String),
  authorName: Schema.String,
  authorEmail: Schema.String,
  authorDate: Schema.String,
  committerName: Schema.optionalKey(Schema.String),
  committerDate: Schema.optionalKey(Schema.String),
  refs: Schema.Array(GitGraphRef),
});
export type GitGraphCommit = typeof GitGraphCommit.Type;

export const GitGraphFileStatus = Schema.Literals([
  "added",
  "modified",
  "deleted",
  "renamed",
  "copied",
  "untracked",
  "typechange",
]);
export type GitGraphFileStatus = typeof GitGraphFileStatus.Type;

export const GitGraphChangedFile = Schema.Struct({
  path: NonBlankString,
  previousPath: Schema.NullOr(NonBlankString),
  status: GitGraphFileStatus,
  additions: NonNegativeInt,
  deletions: NonNegativeInt,
  isBinary: Schema.Boolean,
});
export type GitGraphChangedFile = typeof GitGraphChangedFile.Type;

export const GitGraphWorkingTreeSection = Schema.Literals(["staged", "unstaged", "untracked"]);
export type GitGraphWorkingTreeSection = typeof GitGraphWorkingTreeSection.Type;

export const GitGraphWorkingTreeSummary = Schema.Struct({
  stagedCount: NonNegativeInt,
  unstagedCount: NonNegativeInt,
  untrackedCount: NonNegativeInt,
  totalCount: NonNegativeInt,
  insertions: NonNegativeInt,
  deletions: NonNegativeInt,
});
export type GitGraphWorkingTreeSummary = typeof GitGraphWorkingTreeSummary.Type;

export const GitGraphLogInput = Schema.Struct({
  cwd: NonBlankString,
  limit: Schema.optionalKey(PositiveInt.check(Schema.isLessThanOrEqualTo(500))),
  skip: Schema.optionalKey(NonNegativeInt),
  refFilter: Schema.optionalKey(GitRefName),
  defaultToLocalMain: Schema.optionalKey(Schema.Boolean),
  includeRemotes: Schema.optionalKey(Schema.Boolean),
  includeTags: Schema.optionalKey(Schema.Boolean),
  author: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(200))),
  search: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(200))),
});
export type GitGraphLogInput = typeof GitGraphLogInput.Type;

export const GitGraphLogResult = Schema.Struct({
  isRepo: Schema.Boolean,
  repoRoot: Schema.NullOr(NonBlankString),
  cwd: NonBlankString,
  headSha: Schema.NullOr(GitGraphCommitSha),
  currentBranch: Schema.NullOr(GitRefName),
  isDetachedHead: Schema.Boolean,
  hasRemotes: Schema.Boolean,
  commits: Schema.Array(GitGraphCommit),
  refs: Schema.Array(GitGraphRef),
  worktrees: Schema.Array(GitGraphWorktree),
  workingTreeSummary: Schema.NullOr(GitGraphWorkingTreeSummary),
  nextSkip: Schema.NullOr(NonNegativeInt),
  hasMore: Schema.Boolean,
});
export type GitGraphLogResult = typeof GitGraphLogResult.Type;

export const GitGraphCommitDetailInput = Schema.Struct({
  cwd: NonBlankString,
  sha: GitGraphCommitSha,
});
export type GitGraphCommitDetailInput = typeof GitGraphCommitDetailInput.Type;

export const GitGraphCommitDetailResult = Schema.Struct({
  commit: GitGraphCommit,
  files: Schema.Array(GitGraphChangedFile),
  totalFileCount: Schema.optionalKey(NonNegativeInt),
  totalAdditions: NonNegativeInt,
  totalDeletions: NonNegativeInt,
});
export type GitGraphCommitDetailResult = typeof GitGraphCommitDetailResult.Type;

export const GitGraphWorkingTreeInput = Schema.Struct({
  cwd: NonBlankString,
});
export type GitGraphWorkingTreeInput = typeof GitGraphWorkingTreeInput.Type;

export const GitGraphWorkingTreeResult = Schema.Struct({
  isRepo: Schema.Boolean,
  cwd: NonBlankString,
  headSha: Schema.NullOr(GitGraphCommitSha),
  branch: Schema.NullOr(GitRefName),
  staged: Schema.Array(GitGraphChangedFile),
  unstaged: Schema.Array(GitGraphChangedFile),
  untracked: Schema.Array(GitGraphChangedFile),
  summary: GitGraphWorkingTreeSummary,
});
export type GitGraphWorkingTreeResult = typeof GitGraphWorkingTreeResult.Type;

export const GitGraphFileDiffTarget = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("commit"),
    sha: GitGraphCommitSha,
  }),
  Schema.Struct({
    kind: Schema.Literal("working-tree"),
    section: GitGraphWorkingTreeSection,
  }),
]);
export type GitGraphFileDiffTarget = typeof GitGraphFileDiffTarget.Type;

export const GitGraphFileDiffInput = Schema.Struct({
  cwd: NonBlankString,
  target: GitGraphFileDiffTarget,
  path: NonBlankString,
  previousPath: Schema.optionalKey(Schema.NullOr(NonBlankString)),
});
export type GitGraphFileDiffInput = typeof GitGraphFileDiffInput.Type;

export const GitGraphFileDiffResult = Schema.Struct({
  path: NonBlankString,
  previousPath: Schema.NullOr(NonBlankString),
  patch: Schema.String,
  oldContents: Schema.optionalKey(Schema.String),
  newContents: Schema.optionalKey(Schema.String),
  isBinary: Schema.Boolean,
  truncated: Schema.Boolean,
  additions: NonNegativeInt,
  deletions: NonNegativeInt,
});
export type GitGraphFileDiffResult = typeof GitGraphFileDiffResult.Type;

export const GitGraphFetchInput = Schema.Struct({
  cwd: NonBlankString,
  remote: Schema.optionalKey(GitRefName),
});
export type GitGraphFetchInput = typeof GitGraphFetchInput.Type;

export const GitGraphFetchResult = Schema.Struct({
  fetched: Schema.Boolean,
  remotes: Schema.Array(TrimmedNonEmptyString),
});
export type GitGraphFetchResult = typeof GitGraphFetchResult.Type;

export const GitGraphCreateBranchInput = Schema.Struct({
  cwd: NonBlankString,
  branchName: GitRefName,
  startPoint: Schema.optionalKey(TrimmedNonEmptyString),
  checkout: Schema.optionalKey(Schema.Boolean),
});
export type GitGraphCreateBranchInput = typeof GitGraphCreateBranchInput.Type;

export const GitGraphCreateBranchResult = Schema.Struct({
  branchName: GitRefName,
  checkedOut: Schema.Boolean,
  headSha: Schema.NullOr(GitGraphCommitSha),
});
export type GitGraphCreateBranchResult = typeof GitGraphCreateBranchResult.Type;

export const GitGraphCheckoutBranchInput = Schema.Struct({
  cwd: NonBlankString,
  refName: GitRefName,
  isRemote: Schema.optionalKey(Schema.Boolean),
  remoteName: Schema.optionalKey(GitRefName),
});
export type GitGraphCheckoutBranchInput = typeof GitGraphCheckoutBranchInput.Type;

export const GitGraphCheckoutBranchResult = Schema.Struct({
  branchName: GitRefName,
  createdTrackingBranch: Schema.Boolean,
  headSha: Schema.NullOr(GitGraphCommitSha),
});
export type GitGraphCheckoutBranchResult = typeof GitGraphCheckoutBranchResult.Type;

export class GitGraphDirtyWorkingTreeError extends Schema.TaggedError<GitGraphDirtyWorkingTreeError>()(
  "GitGraphDirtyWorkingTreeError",
  {
    cwd: Schema.String,
    dirtyFileCount: NonNegativeInt,
  },
) {
  override get message(): string {
    return `Working tree has ${this.dirtyFileCount} uncommitted change${this.dirtyFileCount === 1 ? "" : "s"}. Commit or stash changes before switching branches.`;
  }
}

export const isGitGraphDirtyWorkingTreeError = Schema.is(GitGraphDirtyWorkingTreeError);

export const GitGraphServiceError = Schema.Union([GitCommandError, GitGraphDirtyWorkingTreeError]);
export type GitGraphServiceError = typeof GitGraphServiceError.Type;

export const GitGraphRpcError = Schema.Union([
  GitCommandError,
  GitGraphDirtyWorkingTreeError,
  EnvironmentAuthorizationError,
]);
export type GitGraphRpcError = typeof GitGraphRpcError.Type;
