import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import { GitCommandError } from "@t3tools/contracts/git";
import {
  type GitGraphChangedFile,
  type GitGraphCheckoutBranchInput,
  type GitGraphCheckoutBranchResult,
  type GitGraphCommit,
  type GitGraphCommitDetailInput,
  type GitGraphCommitDetailResult,
  type GitGraphCreateBranchInput,
  type GitGraphCreateBranchResult,
  GitGraphDirtyWorkingTreeError,
  type GitGraphFetchInput,
  type GitGraphFetchResult,
  type GitGraphFileDiffInput,
  type GitGraphFileDiffResult,
  type GitGraphFileStatus,
  type GitGraphLogInput,
  type GitGraphLogResult,
  type GitGraphRef,
  type GitGraphServiceError,
  type GitGraphWorkingTreeInput,
  type GitGraphWorkingTreeResult,
  type GitGraphWorkingTreeSummary,
  type GitGraphWorktree,
} from "@t3tools/contracts/gitGraph";

import * as VcsProcess from "../vcs/VcsProcess.ts";
import * as KnownWorkspaces from "../workspace/KnownWorkspaces.ts";
import { withGitCheckoutLease } from "../workspace/workspaceLease.ts";

const DEFAULT_LOG_LIMIT = 150;
const MAX_RESULT_LOCAL_REFS = 200;
const MAX_RESULT_REMOTE_REFS = 100;
const MAX_RESULT_TAG_REFS = 100;
const MAX_COMMIT_DETAIL_FILES = 300;
const MAX_COMMIT_DETAIL_REFS = 64;
const MAX_WORKING_TREE_SECTION_FILES = 300;
const MAX_DIFF_BYTES = 512_000;
const MAX_FILE_CONTENT_BYTES = 262_144;
const FIELD_SEP = "\x1f";
const RECORD_SEP = "\x1e";
const HEX_SHA_RE = /^[0-9a-f]{7,64}$/i;

export interface GitGraphCheckoutOptions {
  /** Runs inside the checkout lease before changing HEAD. */
  readonly beforeCheckout?: Effect.Effect<void, GitCommandError>;
}

export class GitGraphService extends Context.Service<
  GitGraphService,
  {
    readonly getLog: (
      input: GitGraphLogInput,
    ) => Effect.Effect<GitGraphLogResult, GitGraphServiceError>;
    readonly getCommitDetail: (
      input: GitGraphCommitDetailInput,
    ) => Effect.Effect<GitGraphCommitDetailResult, GitGraphServiceError>;
    readonly getWorkingTree: (
      input: GitGraphWorkingTreeInput,
    ) => Effect.Effect<GitGraphWorkingTreeResult, GitGraphServiceError>;
    readonly getFileDiff: (
      input: GitGraphFileDiffInput,
    ) => Effect.Effect<GitGraphFileDiffResult, GitGraphServiceError>;
    readonly fetch: (
      input: GitGraphFetchInput,
    ) => Effect.Effect<GitGraphFetchResult, GitGraphServiceError>;
    readonly createBranch: (
      input: GitGraphCreateBranchInput,
      options?: GitGraphCheckoutOptions,
    ) => Effect.Effect<GitGraphCreateBranchResult, GitGraphServiceError>;
    readonly checkoutBranch: (
      input: GitGraphCheckoutBranchInput,
      options?: GitGraphCheckoutOptions,
    ) => Effect.Effect<GitGraphCheckoutBranchResult, GitGraphServiceError>;
  }
>()("t3/git/GitGraphService") {}

function toGitCommandError(
  operation: string,
  cwd: string,
  command: string,
  detail: string,
  cause?: unknown,
  reason?: GitCommandError["reason"],
): GitCommandError {
  return new GitCommandError({
    operation,
    command,
    cwd,
    detail,
    ...(reason !== undefined ? { reason } : {}),
    ...(cause !== undefined ? { cause } : {}),
  });
}

function normalizeRelativeRepoPath(rawPath: string): string | null {
  const normalized = rawPath.replace(/\\/g, "/");
  if (
    normalized.length === 0 ||
    normalized.startsWith("/") ||
    normalized.includes("\0") ||
    normalized.split("/").some((segment) => segment === "..")
  ) {
    return null;
  }
  return normalized;
}

function parseWorktreeListPorcelain(output: string): GitGraphWorktree[] {
  const blocks = output.split(/\r?\n\r?\n/);
  const worktrees: GitGraphWorktree[] = [];
  let isFirst = true;

  for (const block of blocks) {
    const lines = block
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0);
    if (lines.length === 0) continue;

    let pathValue: string | null = null;
    let headSha: string | null = null;
    let branch: string | null = null;
    let isBare = false;
    let isDetached = false;

    for (const line of lines) {
      if (line.startsWith("worktree ")) {
        pathValue = line.slice("worktree ".length).trim();
      } else if (line.startsWith("HEAD ")) {
        const candidate = line.slice("HEAD ".length).trim();
        if (HEX_SHA_RE.test(candidate)) headSha = candidate;
      } else if (line.startsWith("branch ")) {
        const rawRef = line.slice("branch ".length).trim();
        branch = rawRef.startsWith("refs/heads/") ? rawRef.slice("refs/heads/".length) : rawRef;
      } else if (line === "bare") {
        isBare = true;
      } else if (line === "detached") {
        isDetached = true;
      }
    }

    if (pathValue) {
      worktrees.push({
        path: pathValue,
        branch,
        headSha,
        isMain: isFirst,
        isBare,
        isDetached,
      });
      isFirst = false;
    }
  }

  return worktrees;
}

function parseRefsOutput(
  output: string,
  currentBranch: string | null,
  worktrees: ReadonlyArray<GitGraphWorktree>,
): GitGraphRef[] {
  const worktreeByBranch = new Map<string, string>();
  for (const wt of worktrees) {
    if (wt.branch && !worktreeByBranch.has(wt.branch)) {
      worktreeByBranch.set(wt.branch, wt.path);
    }
  }

  const refs: GitGraphRef[] = [];
  for (const rawLine of output.split(/\r?\n/)) {
    if (!rawLine) continue;
    const parts = rawLine.split(FIELD_SEP);
    const fullName = parts[0]?.trim() ?? "";
    const shortName = parts[1]?.trim() ?? "";
    const objectName = parts[2]?.trim() ?? "";
    const peeledName = parts[3]?.trim() ?? "";
    const commitSha = HEX_SHA_RE.test(peeledName) ? peeledName : objectName;
    if (!fullName || !shortName || !HEX_SHA_RE.test(commitSha)) continue;

    if (fullName.startsWith("refs/heads/")) {
      const name = fullName.slice("refs/heads/".length);
      refs.push({
        name,
        fullName,
        kind: "local",
        commitSha,
        isCurrent: currentBranch === name,
        isRemote: false,
        worktreePath: worktreeByBranch.get(name) ?? null,
      });
    } else if (fullName.startsWith("refs/remotes/")) {
      const name = fullName.slice("refs/remotes/".length);
      if (name.endsWith("/HEAD")) continue;
      const slashIdx = name.indexOf("/");
      const remoteName = slashIdx > 0 ? name.slice(0, slashIdx) : undefined;
      refs.push({
        name,
        fullName,
        kind: "remote",
        commitSha,
        isCurrent: false,
        isRemote: true,
        ...(remoteName ? { remoteName } : {}),
        worktreePath: null,
      });
    } else if (fullName.startsWith("refs/tags/")) {
      const name = fullName.slice("refs/tags/".length);
      refs.push({
        name,
        fullName,
        kind: "tag",
        commitSha,
        isCurrent: false,
        isRemote: false,
        worktreePath: null,
      });
    }
  }
  return refs;
}

function resolveDefaultLocalRef(refs: ReadonlyArray<GitGraphRef>): GitGraphRef | undefined {
  let masterRef: GitGraphRef | undefined;
  for (const ref of refs) {
    if (ref.kind !== "local") continue;
    if (ref.name === "main") return ref;
    if (ref.name === "master") masterRef = ref;
  }
  return masterRef;
}

/**
 * Bounds top-level refs returned over the wire so huge repositories (10k+ remote refs/tags)
 * never send multi-megabyte payloads or freeze native dropdown menus, while prioritizing active
 * branches, worktrees, and the active ref filter. Per-commit `commit.refs` are still populated
 * from the full server-side ref map.
 */
function boundLogRefs(
  refs: ReadonlyArray<GitGraphRef>,
  activeRefFilter: string | undefined,
): GitGraphRef[] {
  const priority: GitGraphRef[] = [];
  const locals: GitGraphRef[] = [];
  const remotes: GitGraphRef[] = [];
  const tags: GitGraphRef[] = [];
  const seen = new Set<string>();

  for (const ref of refs) {
    const isPriority =
      ref.isCurrent ||
      ref.worktreePath !== null ||
      (ref.kind === "local" && (ref.name === "main" || ref.name === "master")) ||
      (activeRefFilter !== undefined &&
        (ref.name === activeRefFilter || ref.fullName === activeRefFilter));
    if (isPriority) {
      if (!seen.has(ref.fullName)) {
        seen.add(ref.fullName);
        priority.push(ref);
      }
      continue;
    }
    if (ref.kind === "local") {
      if (locals.length < MAX_RESULT_LOCAL_REFS) locals.push(ref);
    } else if (ref.kind === "remote") {
      if (remotes.length < MAX_RESULT_REMOTE_REFS) remotes.push(ref);
    } else if (ref.kind === "tag") {
      if (tags.length < MAX_RESULT_TAG_REFS) tags.push(ref);
    }
  }

  return [
    ...priority,
    ...locals.filter((ref) => !seen.has(ref.fullName)),
    ...remotes.filter((ref) => !seen.has(ref.fullName)),
    ...tags.filter((ref) => !seen.has(ref.fullName)),
  ];
}

function parseLogRecords(
  output: string,
  refsBySha: ReadonlyMap<string, ReadonlyArray<GitGraphRef>>,
): GitGraphCommit[] {
  const commits: GitGraphCommit[] = [];
  for (const record of output.split(RECORD_SEP)) {
    const trimmed = record.replace(/^\r?\n+/, "");
    if (!trimmed) continue;
    const fields = trimmed.split(FIELD_SEP);
    const sha = fields[0]?.trim() ?? "";
    if (!HEX_SHA_RE.test(sha)) continue;
    const shortSha = fields[1]?.trim() || sha.slice(0, 7);
    const rawParents = fields[2]?.trim() ?? "";
    const parents = rawParents
      ? rawParents.split(" ").filter((parent) => HEX_SHA_RE.test(parent))
      : [];
    const authorName = fields[3] ?? "";
    const authorEmail = fields[4] ?? "";
    const authorDate = fields[5] ?? "";
    const committerName = fields[6];
    const committerDate = fields[7];
    const subject = fields[8] ?? "";
    const body = fields[9]?.trim();

    commits.push({
      sha,
      shortSha,
      parents,
      subject,
      ...(body ? { body } : {}),
      authorName,
      authorEmail,
      authorDate,
      ...(committerName ? { committerName } : {}),
      ...(committerDate ? { committerDate } : {}),
      refs: [...(refsBySha.get(sha) ?? [])],
    });
  }
  return commits;
}

function parseNumstatZ(
  output: string,
): Map<string, { additions: number; deletions: number; isBinary: boolean }> {
  const stats = new Map<string, { additions: number; deletions: number; isBinary: boolean }>();
  const tokens = output.split("\0");
  let index = 0;

  while (index < tokens.length) {
    const token = tokens[index];
    index += 1;
    if (!token) continue;
    const match = /^(\d+|-)\t(\d+|-)\t(.*)$/.exec(token);
    if (!match) continue;
    const addStr = match[1]!;
    const delStr = match[2]!;
    const rest = match[3]!;
    const isBinary = addStr === "-" || delStr === "-";
    const additions = isBinary ? 0 : Number.parseInt(addStr, 10) || 0;
    const deletions = isBinary ? 0 : Number.parseInt(delStr, 10) || 0;

    if (rest.length === 0) {
      // Rename/copy entry in -z mode: next two NUL tokens are oldPath and newPath.
      const _oldPath = tokens[index] ?? "";
      const newPath = tokens[index + 1] ?? "";
      index += 2;
      if (newPath) {
        stats.set(newPath, { additions, deletions, isBinary });
      }
    } else {
      stats.set(rest, { additions, deletions, isBinary });
    }
  }

  return stats;
}

function mapGitStatusCode(code: string): GitGraphFileStatus {
  const upper = code[0]?.toUpperCase() ?? "M";
  switch (upper) {
    case "A":
      return "added";
    case "D":
      return "deleted";
    case "R":
      return "renamed";
    case "C":
      return "copied";
    case "T":
      return "typechange";
    case "?":
      return "untracked";
    default:
      return "modified";
  }
}

function parseNameStatusZ(
  nameStatusOutput: string,
  numstatMap: ReadonlyMap<string, { additions: number; deletions: number; isBinary: boolean }>,
): GitGraphChangedFile[] {
  const files: GitGraphChangedFile[] = [];
  const tokens = nameStatusOutput.split("\0");
  let index = 0;

  while (index < tokens.length) {
    const statusToken = tokens[index];
    index += 1;
    if (!statusToken) continue;

    const code = statusToken[0]?.toUpperCase() ?? "M";
    if (code === "R" || code === "C") {
      const previousPath = tokens[index] ?? null;
      const filePath = tokens[index + 1] ?? "";
      index += 2;
      if (!filePath) continue;
      const stat = numstatMap.get(filePath);
      files.push({
        path: filePath,
        previousPath,
        status: mapGitStatusCode(code),
        additions: stat?.additions ?? 0,
        deletions: stat?.deletions ?? 0,
        isBinary: stat?.isBinary ?? false,
      });
    } else {
      const filePath = tokens[index] ?? "";
      index += 1;
      if (!filePath) continue;
      const stat = numstatMap.get(filePath);
      files.push({
        path: filePath,
        previousPath: null,
        status: mapGitStatusCode(code),
        additions: stat?.additions ?? 0,
        deletions: stat?.deletions ?? 0,
        isBinary: stat?.isBinary ?? false,
      });
    }
  }

  return files;
}

interface ParsedPorcelainEntries {
  readonly staged: GitGraphChangedFile[];
  readonly unstaged: GitGraphChangedFile[];
  readonly untracked: GitGraphChangedFile[];
}

function parsePorcelainStatusZ(
  output: string,
  stagedStats: ReadonlyMap<string, { additions: number; deletions: number; isBinary: boolean }>,
  unstagedStats: ReadonlyMap<string, { additions: number; deletions: number; isBinary: boolean }>,
): ParsedPorcelainEntries {
  const staged: GitGraphChangedFile[] = [];
  const unstaged: GitGraphChangedFile[] = [];
  const untracked: GitGraphChangedFile[] = [];

  const tokens = output.split("\0");
  let index = 0;
  while (index < tokens.length) {
    const entry = tokens[index];
    index += 1;
    if (!entry || entry.length < 4) continue;

    const indexCode = entry[0]!;
    const workTreeCode = entry[1]!;
    const filePath = entry.slice(3);
    let previousPath: string | null = null;
    if (indexCode === "R" || indexCode === "C" || workTreeCode === "R" || workTreeCode === "C") {
      previousPath = tokens[index] ?? null;
      index += 1;
    }

    if (indexCode === "?" && workTreeCode === "?") {
      untracked.push({
        path: filePath,
        previousPath: null,
        status: "untracked",
        additions: 0,
        deletions: 0,
        isBinary: false,
      });
      continue;
    }

    if (indexCode !== " " && indexCode !== "?") {
      const stat = stagedStats.get(filePath);
      staged.push({
        path: filePath,
        previousPath,
        status: mapGitStatusCode(indexCode),
        additions: stat?.additions ?? 0,
        deletions: stat?.deletions ?? 0,
        isBinary: stat?.isBinary ?? false,
      });
    }

    if (workTreeCode !== " " && workTreeCode !== "?") {
      const stat = unstagedStats.get(filePath);
      unstaged.push({
        path: filePath,
        previousPath: null,
        status: mapGitStatusCode(workTreeCode),
        additions: stat?.additions ?? 0,
        deletions: stat?.deletions ?? 0,
        isBinary: stat?.isBinary ?? false,
      });
    }
  }

  return { staged, unstaged, untracked };
}

function summarizeWorkingTree(entries: ParsedPorcelainEntries): GitGraphWorkingTreeSummary {
  let insertions = 0;
  let deletions = 0;
  for (const file of entries.staged) {
    insertions += file.additions;
    deletions += file.deletions;
  }
  for (const file of entries.unstaged) {
    insertions += file.additions;
    deletions += file.deletions;
  }
  return {
    stagedCount: entries.staged.length,
    unstagedCount: entries.unstaged.length,
    untrackedCount: entries.untracked.length,
    totalCount: entries.staged.length + entries.unstaged.length + entries.untracked.length,
    insertions,
    deletions,
  };
}

function countPatchLineStats(patch: string): {
  additions: number;
  deletions: number;
  isBinary: boolean;
} {
  let additions = 0;
  let deletions = 0;
  let isBinary = false;
  for (const line of patch.split(/\r?\n/)) {
    if (line.startsWith("Binary files ") || line === "GIT binary patch") {
      isBinary = true;
    } else if (line.startsWith("+") && !line.startsWith("+++ ")) {
      additions += 1;
    } else if (line.startsWith("-") && !line.startsWith("--- ")) {
      deletions += 1;
    }
  }
  return { additions, deletions, isBinary };
}

function buildUntrackedUnifiedDiff(
  filePath: string,
  content: string,
): {
  patch: string;
  additions: number;
} {
  if (content.length === 0) {
    return {
      patch: `diff --git a/${filePath} b/${filePath}\nnew file mode 100644\n--- /dev/null\n+++ b/${filePath}\n`,
      additions: 0,
    };
  }
  const normalized = content.endsWith("\n") ? content.slice(0, -1) : content;
  const lines = normalized.split("\n");
  const body = lines.map((line) => `+${line}`).join("\n");
  const noNewline = content.endsWith("\n") ? "\n" : "\n\\ No newline at end of file\n";
  return {
    patch: `diff --git a/${filePath} b/${filePath}\nnew file mode 100644\n--- /dev/null\n+++ b/${filePath}\n@@ -0,0 +1,${lines.length} @@\n${body}${noNewline}`,
    additions: lines.length,
  };
}

const make = Effect.gen(function* () {
  const vcsProcess = yield* VcsProcess.VcsProcess;
  const knownWorkspaces = yield* KnownWorkspaces.KnownWorkspaces;
  const fileSystem = yield* FileSystem.FileSystem;
  const pathService = yield* Path.Path;

  const assertWorkspace = Effect.fnUntraced(function* (operation: string, cwd: string) {
    yield* knownWorkspaces
      .assertContains(cwd)
      .pipe(
        Effect.mapError((cause) =>
          toGitCommandError(
            operation,
            cwd,
            "git",
            "Workspace path is not a known repository or worktree.",
            cause,
            "not_a_repository",
          ),
        ),
      );
  });

  const runGit = Effect.fnUntraced(function* (
    operation: string,
    cwd: string,
    args: ReadonlyArray<string>,
    options?: {
      readonly allowNonZeroExit?: boolean;
      readonly maxOutputBytes?: number;
      readonly timeoutMs?: number;
    },
  ) {
    return yield* vcsProcess
      .run({
        operation,
        command: "git",
        args: [...VcsProcess.WORKSPACE_GIT_HARDENED_CONFIG_ARGS, ...args],
        cwd,
        allowNonZeroExit: options?.allowNonZeroExit ?? false,
        maxOutputBytes: options?.maxOutputBytes ?? MAX_DIFF_BYTES,
        timeoutMs: options?.timeoutMs ?? 30_000,
      })
      .pipe(
        Effect.mapError((cause) =>
          toGitCommandError(
            operation,
            cwd,
            `git ${args[0] ?? ""}`.trim(),
            "Git command failed.",
            cause,
          ),
        ),
      );
  });

  const resolveRepoRoot = Effect.fnUntraced(function* (operation: string, cwd: string) {
    const result = yield* runGit(operation, cwd, ["rev-parse", "--show-toplevel"], {
      allowNonZeroExit: true,
    });
    if (result.exitCode !== 0) return null;
    const root = result.stdout.trim();
    return root.length > 0 ? root : null;
  });

  const resolveHeadState = Effect.fnUntraced(function* (operation: string, cwd: string) {
    const [headShaResult, branchResult] = yield* Effect.all(
      [
        runGit(operation, cwd, ["rev-parse", "--verify", "HEAD"], { allowNonZeroExit: true }),
        runGit(operation, cwd, ["symbolic-ref", "--quiet", "--short", "HEAD"], {
          allowNonZeroExit: true,
        }),
      ],
      { concurrency: "unbounded" },
    );
    const rawSha = headShaResult.exitCode === 0 ? headShaResult.stdout.trim() : "";
    const headSha = HEX_SHA_RE.test(rawSha) ? rawSha : null;
    const currentBranch =
      branchResult.exitCode === 0 && branchResult.stdout.trim().length > 0
        ? branchResult.stdout.trim()
        : null;
    return {
      headSha,
      currentBranch,
      isDetachedHead: headSha !== null && currentBranch === null,
    };
  });

  const readWorkingTreeEntries = Effect.fnUntraced(function* (operation: string, cwd: string) {
    const [statusResult, stagedNumstatResult, unstagedNumstatResult] = yield* Effect.all(
      [
        runGit(operation, cwd, ["status", "--porcelain=v1", "-z", "--untracked-files=all"], {
          allowNonZeroExit: true,
        }),
        runGit(operation, cwd, ["diff", "--cached", "--numstat", "-z"], {
          allowNonZeroExit: true,
        }),
        runGit(operation, cwd, ["diff", "--numstat", "-z"], { allowNonZeroExit: true }),
      ],
      { concurrency: "unbounded" },
    );

    const stagedStats =
      stagedNumstatResult.exitCode === 0
        ? parseNumstatZ(stagedNumstatResult.stdout)
        : new Map<string, { additions: number; deletions: number; isBinary: boolean }>();
    const unstagedStats =
      unstagedNumstatResult.exitCode === 0
        ? parseNumstatZ(unstagedNumstatResult.stdout)
        : new Map<string, { additions: number; deletions: number; isBinary: boolean }>();

    return statusResult.exitCode === 0
      ? parsePorcelainStatusZ(statusResult.stdout, stagedStats, unstagedStats)
      : { staged: [], unstaged: [], untracked: [] };
  });

  const readFileAtGitObject = Effect.fnUntraced(function* (
    operation: string,
    cwd: string,
    objectSpec: string,
  ) {
    const result = yield* runGit(operation, cwd, ["show", objectSpec], {
      allowNonZeroExit: true,
      maxOutputBytes: MAX_FILE_CONTENT_BYTES,
    });
    if (result.exitCode !== 0 || result.stdoutTruncated || result.stdoutInvalidUtf8) {
      return undefined;
    }
    if (result.stdout.includes("\0")) return undefined;
    return result.stdout;
  });

  const readWorkingTreeFileContents = Effect.fnUntraced(function* (
    repoRoot: string,
    relativePath: string,
  ) {
    const resolved = pathService.resolve(repoRoot, relativePath);
    if (!KnownWorkspaces.isWithinRoot(pathService, resolved, repoRoot)) {
      return { content: undefined as string | undefined, isBinary: false, truncated: false };
    }
    const stat = yield* fileSystem.stat(resolved).pipe(Effect.orElseSucceed(() => null));
    if (!stat || stat.type !== "File") {
      return { content: undefined as string | undefined, isBinary: false, truncated: false };
    }
    if (Number(stat.size) > MAX_FILE_CONTENT_BYTES) {
      return { content: undefined as string | undefined, isBinary: false, truncated: true };
    }
    const bytes = yield* fileSystem.readFile(resolved).pipe(Effect.orElseSucceed(() => null));
    if (!bytes) {
      return { content: undefined as string | undefined, isBinary: false, truncated: false };
    }
    const scanLen = Math.min(bytes.length, 8192);
    for (let i = 0; i < scanLen; i += 1) {
      if (bytes[i] === 0) {
        return { content: undefined as string | undefined, isBinary: true, truncated: false };
      }
    }
    const content = new TextDecoder("utf-8", { fatal: false }).decode(bytes);
    return { content, isBinary: false, truncated: false };
  });

  const assertCleanWorkingTree = Effect.fnUntraced(function* (operation: string, cwd: string) {
    const statusResult = yield* runGit(operation, cwd, ["status", "--porcelain=v1", "-z"]);
    const dirtyCount = statusResult.stdout
      .split("\0")
      .filter((token) => token.length >= 4 && token[0] !== undefined).length;
    if (dirtyCount > 0) {
      return yield* new GitGraphDirtyWorkingTreeError({
        cwd,
        dirtyFileCount: dirtyCount,
      });
    }
  });

  const getLog = Effect.fn("GitGraphService.getLog")(function* (input: GitGraphLogInput) {
    yield* assertWorkspace("GitGraphService.getLog", input.cwd);
    const repoRoot = yield* resolveRepoRoot("GitGraphService.getLog", input.cwd);
    if (!repoRoot) {
      return {
        isRepo: false,
        repoRoot: null,
        cwd: input.cwd,
        headSha: null,
        currentBranch: null,
        isDetachedHead: false,
        hasRemotes: false,
        commits: [],
        refs: [],
        worktrees: [],
        workingTreeSummary: null,
        nextSkip: null,
        hasMore: false,
      } satisfies GitGraphLogResult;
    }

    const limit = input.limit ?? DEFAULT_LOG_LIMIT;
    const skip = input.skip ?? 0;
    const includeRemotes = input.includeRemotes ?? true;
    const includeTags = input.includeTags ?? true;

    const [headState, worktreesResult, refsResult, remotesResult, workingTreeEntries] =
      yield* Effect.all(
        [
          resolveHeadState("GitGraphService.getLog", input.cwd),
          runGit("GitGraphService.getLog", input.cwd, ["worktree", "list", "--porcelain"], {
            allowNonZeroExit: true,
          }),
          runGit(
            "GitGraphService.getLog",
            input.cwd,
            [
              "for-each-ref",
              "--sort=-committerdate",
              `--format=%(refname)${FIELD_SEP}%(refname:short)${FIELD_SEP}%(objectname)${FIELD_SEP}%(*objectname)`,
              "refs/heads",
              ...(includeRemotes ? ["refs/remotes"] : []),
              ...(includeTags ? ["refs/tags"] : []),
            ],
            { allowNonZeroExit: true, maxOutputBytes: 8_000_000 },
          ),
          runGit("GitGraphService.getLog", input.cwd, ["remote"], { allowNonZeroExit: true }),
          readWorkingTreeEntries("GitGraphService.getLog", input.cwd),
        ],
        { concurrency: "unbounded" },
      );

    const rawWorktrees =
      worktreesResult.exitCode === 0 ? parseWorktreeListPorcelain(worktreesResult.stdout) : [];
    const worktrees = yield* Effect.filter(
      rawWorktrees,
      (wt) =>
        knownWorkspaces.assertContains(wt.path).pipe(
          Effect.as(true),
          Effect.orElseSucceed(() => false),
        ),
      { concurrency: "unbounded" },
    );
    const parsedRefs =
      refsResult.exitCode === 0
        ? parseRefsOutput(refsResult.stdout, headState.currentBranch, worktrees)
        : [];
    const hasRemotes = remotesResult.exitCode === 0 && remotesResult.stdout.trim().length > 0;
    const workingTreeSummary = summarizeWorkingTree(workingTreeEntries);

    const refsBySha = new Map<string, GitGraphRef[]>();
    for (const ref of parsedRefs) {
      const existing = refsBySha.get(ref.commitSha);
      if (existing) existing.push(ref);
      else refsBySha.set(ref.commitSha, [ref]);
    }
    if (headState.headSha && headState.isDetachedHead) {
      const headRef: GitGraphRef = {
        name: "HEAD",
        fullName: "HEAD",
        kind: "head",
        commitSha: headState.headSha,
        isCurrent: true,
        isRemote: false,
        worktreePath: input.cwd,
      };
      const existing = refsBySha.get(headState.headSha);
      if (existing) existing.unshift(headRef);
      else refsBySha.set(headState.headSha, [headRef]);
    }

    const logArgs = [
      "log",
      "--topo-order",
      `-n`,
      String(limit + 1),
      `--skip=${skip}`,
      `--format=%H${FIELD_SEP}%h${FIELD_SEP}%P${FIELD_SEP}%an${FIELD_SEP}%ae${FIELD_SEP}%aI${FIELD_SEP}%cn${FIELD_SEP}%cI${FIELD_SEP}%s${RECORD_SEP}`,
    ];

    const defaultLocalRef =
      !input.refFilter && input.defaultToLocalMain ? resolveDefaultLocalRef(parsedRefs) : undefined;
    const effectiveRefFilter = input.refFilter ?? defaultLocalRef?.name;

    if (input.refFilter) {
      logArgs.push(input.refFilter);
    } else if (defaultLocalRef) {
      logArgs.push(defaultLocalRef.fullName);
    } else {
      logArgs.push("--branches");
      if (includeRemotes) logArgs.push("--remotes");
      if (includeTags) logArgs.push("--tags");
      if (headState.headSha) logArgs.push("HEAD");
    }

    if (input.author) {
      logArgs.push("--regexp-ignore-case", `--author=${input.author}`);
    }

    let commits: GitGraphCommit[] = [];
    if (input.search && HEX_SHA_RE.test(input.search) && !input.author && skip === 0) {
      // Allow direct SHA prefix lookup when the search query looks like a commit hash.
      const resolvedSha = yield* runGit(
        "GitGraphService.getLog",
        input.cwd,
        ["rev-parse", "--verify", `${input.search}^{commit}`],
        { allowNonZeroExit: true },
      );
      if (resolvedSha.exitCode === 0 && HEX_SHA_RE.test(resolvedSha.stdout.trim())) {
        const singleLog = yield* runGit(
          "GitGraphService.getLog",
          input.cwd,
          [
            "show",
            "--no-patch",
            `--format=%H${FIELD_SEP}%h${FIELD_SEP}%P${FIELD_SEP}%an${FIELD_SEP}%ae${FIELD_SEP}%aI${FIELD_SEP}%cn${FIELD_SEP}%cI${FIELD_SEP}%s${RECORD_SEP}`,
            resolvedSha.stdout.trim(),
          ],
          { allowNonZeroExit: true },
        );
        if (singleLog.exitCode === 0) {
          commits = parseLogRecords(singleLog.stdout, refsBySha);
        }
      }
    }

    let hasMore = false;
    if (commits.length === 0) {
      if (input.search) {
        logArgs.push("--regexp-ignore-case", "--fixed-strings", `--grep=${input.search}`);
      }
      const logResult = yield* runGit("GitGraphService.getLog", input.cwd, logArgs, {
        allowNonZeroExit: true,
        maxOutputBytes: 4_000_000,
      });
      if (logResult.exitCode === 0) {
        const parsed = parseLogRecords(logResult.stdout, refsBySha);
        hasMore = parsed.length > limit;
        commits = hasMore ? parsed.slice(0, limit) : parsed;
      }
    }

    return {
      isRepo: true,
      repoRoot,
      cwd: input.cwd,
      headSha: headState.headSha,
      currentBranch: headState.currentBranch,
      isDetachedHead: headState.isDetachedHead,
      hasRemotes,
      commits,
      refs: boundLogRefs(parsedRefs, effectiveRefFilter),
      worktrees,
      workingTreeSummary,
      nextSkip: hasMore ? skip + commits.length : null,
      hasMore,
    } satisfies GitGraphLogResult;
  });

  const getCommitDetail = Effect.fn("GitGraphService.getCommitDetail")(function* (
    input: GitGraphCommitDetailInput,
  ) {
    yield* assertWorkspace("GitGraphService.getCommitDetail", input.cwd);
    const repoRoot = yield* resolveRepoRoot("GitGraphService.getCommitDetail", input.cwd);
    if (!repoRoot) {
      return yield* toGitCommandError(
        "GitGraphService.getCommitDetail",
        input.cwd,
        "git show",
        "Directory is not a Git repository.",
        undefined,
        "not_a_repository",
      );
    }

    const [headState, metaResult, numstatResult, nameStatusResult, worktreesResult, refsResult] =
      yield* Effect.all(
        [
          resolveHeadState("GitGraphService.getCommitDetail", input.cwd),
          runGit("GitGraphService.getCommitDetail", input.cwd, [
            "show",
            "--no-patch",
            `--format=%H${FIELD_SEP}%h${FIELD_SEP}%P${FIELD_SEP}%an${FIELD_SEP}%ae${FIELD_SEP}%aI${FIELD_SEP}%cn${FIELD_SEP}%cI${FIELD_SEP}%s${FIELD_SEP}%b${RECORD_SEP}`,
            input.sha,
          ]),
          runGit(
            "GitGraphService.getCommitDetail",
            input.cwd,
            [
              "diff-tree",
              "--no-commit-id",
              "-r",
              "--root",
              "-m",
              "--first-parent",
              "-M",
              "--numstat",
              "-z",
              input.sha,
            ],
            { maxOutputBytes: 16_000_000 },
          ),
          runGit(
            "GitGraphService.getCommitDetail",
            input.cwd,
            [
              "diff-tree",
              "--no-commit-id",
              "-r",
              "--root",
              "-m",
              "--first-parent",
              "-M",
              "--name-status",
              "-z",
              input.sha,
            ],
            { maxOutputBytes: 16_000_000 },
          ),
          runGit(
            "GitGraphService.getCommitDetail",
            input.cwd,
            ["worktree", "list", "--porcelain"],
            {
              allowNonZeroExit: true,
            },
          ),
          runGit(
            "GitGraphService.getCommitDetail",
            input.cwd,
            [
              "for-each-ref",
              "--sort=-committerdate",
              `--count=${MAX_COMMIT_DETAIL_REFS}`,
              `--points-at=${input.sha}`,
              `--format=%(refname)${FIELD_SEP}%(refname:short)${FIELD_SEP}%(objectname)${FIELD_SEP}%(*objectname)`,
              "refs/heads",
              "refs/remotes",
              "refs/tags",
            ],
            { allowNonZeroExit: true },
          ),
        ],
        { concurrency: "unbounded" },
      );

    const rawWorktrees =
      worktreesResult.exitCode === 0 ? parseWorktreeListPorcelain(worktreesResult.stdout) : [];
    const worktrees = yield* Effect.filter(
      rawWorktrees,
      (wt) =>
        knownWorkspaces.assertContains(wt.path).pipe(
          Effect.as(true),
          Effect.orElseSucceed(() => false),
        ),
      { concurrency: "unbounded" },
    );
    const parsedRefs =
      refsResult.exitCode === 0
        ? parseRefsOutput(refsResult.stdout, headState.currentBranch, worktrees)
        : [];
    const refsBySha = new Map<string, GitGraphRef[]>();
    for (const ref of parsedRefs) {
      if (ref.commitSha === input.sha || ref.commitSha.startsWith(input.sha)) {
        const list = refsBySha.get(ref.commitSha) ?? [];
        list.push(ref);
        refsBySha.set(ref.commitSha, list);
      }
    }

    const commits = parseLogRecords(metaResult.stdout, refsBySha);
    const commit = commits[0];
    if (!commit) {
      return yield* toGitCommandError(
        "GitGraphService.getCommitDetail",
        input.cwd,
        "git show",
        "Commit not found.",
        undefined,
        "ref_not_found",
      );
    }

    const numstatMap = parseNumstatZ(numstatResult.stdout);
    const allFiles = parseNameStatusZ(nameStatusResult.stdout, numstatMap);
    let totalAdditions = 0;
    let totalDeletions = 0;
    for (const file of allFiles) {
      totalAdditions += file.additions;
      totalDeletions += file.deletions;
    }

    return {
      commit,
      files: allFiles.slice(0, MAX_COMMIT_DETAIL_FILES),
      totalFileCount: allFiles.length,
      totalAdditions,
      totalDeletions,
    } satisfies GitGraphCommitDetailResult;
  });

  const getWorkingTree = Effect.fn("GitGraphService.getWorkingTree")(function* (
    input: GitGraphWorkingTreeInput,
  ) {
    yield* assertWorkspace("GitGraphService.getWorkingTree", input.cwd);
    const repoRoot = yield* resolveRepoRoot("GitGraphService.getWorkingTree", input.cwd);
    if (!repoRoot) {
      return {
        isRepo: false,
        cwd: input.cwd,
        headSha: null,
        branch: null,
        staged: [],
        unstaged: [],
        untracked: [],
        summary: {
          stagedCount: 0,
          unstagedCount: 0,
          untrackedCount: 0,
          totalCount: 0,
          insertions: 0,
          deletions: 0,
        },
      } satisfies GitGraphWorkingTreeResult;
    }

    const [headState, entries] = yield* Effect.all(
      [
        resolveHeadState("GitGraphService.getWorkingTree", input.cwd),
        readWorkingTreeEntries("GitGraphService.getWorkingTree", input.cwd),
      ],
      { concurrency: "unbounded" },
    );

    return {
      isRepo: true,
      cwd: input.cwd,
      headSha: headState.headSha,
      branch: headState.currentBranch,
      staged: entries.staged.slice(0, MAX_WORKING_TREE_SECTION_FILES),
      unstaged: entries.unstaged.slice(0, MAX_WORKING_TREE_SECTION_FILES),
      untracked: entries.untracked.slice(0, MAX_WORKING_TREE_SECTION_FILES),
      summary: summarizeWorkingTree(entries),
    } satisfies GitGraphWorkingTreeResult;
  });

  const getFileDiff = Effect.fn("GitGraphService.getFileDiff")(function* (
    input: GitGraphFileDiffInput,
  ) {
    yield* assertWorkspace("GitGraphService.getFileDiff", input.cwd);
    const repoRoot = yield* resolveRepoRoot("GitGraphService.getFileDiff", input.cwd);
    if (!repoRoot) {
      return yield* toGitCommandError(
        "GitGraphService.getFileDiff",
        input.cwd,
        "git diff",
        "Directory is not a Git repository.",
        undefined,
        "not_a_repository",
      );
    }

    const normalizedPath = normalizeRelativeRepoPath(input.path);
    const normalizedPrevious =
      input.previousPath != null ? normalizeRelativeRepoPath(input.previousPath) : null;
    if (!normalizedPath || (input.previousPath != null && !normalizedPrevious)) {
      return yield* toGitCommandError(
        "GitGraphService.getFileDiff",
        input.cwd,
        "git diff",
        "Invalid relative file path.",
      );
    }

    const oldLookupPath = normalizedPrevious ?? normalizedPath;
    const pathArgs = normalizedPrevious ? [normalizedPrevious, normalizedPath] : [normalizedPath];

    if (input.target.kind === "commit") {
      const sha = input.target.sha;
      const [parentResult, diffResult] = yield* Effect.all(
        [
          runGit("GitGraphService.getFileDiff", input.cwd, ["rev-parse", "--verify", `${sha}^1`], {
            allowNonZeroExit: true,
          }),
          runGit(
            "GitGraphService.getFileDiff",
            input.cwd,
            [
              "show",
              "-m",
              "--first-parent",
              "-M",
              "--format=",
              "--unified=3",
              sha,
              "--",
              ...pathArgs,
            ],
            { maxOutputBytes: MAX_DIFF_BYTES },
          ),
        ],
        { concurrency: "unbounded" },
      );

      const parentSha =
        parentResult.exitCode === 0 && HEX_SHA_RE.test(parentResult.stdout.trim())
          ? parentResult.stdout.trim()
          : null;
      const patch = diffResult.stdout;
      const stats = countPatchLineStats(patch);

      const [oldContents, newContents] = stats.isBinary
        ? [undefined, undefined]
        : yield* Effect.all(
            [
              parentSha
                ? readFileAtGitObject(
                    "GitGraphService.getFileDiff",
                    input.cwd,
                    `${parentSha}:${oldLookupPath}`,
                  )
                : Effect.succeed(""),
              readFileAtGitObject(
                "GitGraphService.getFileDiff",
                input.cwd,
                `${sha}:${normalizedPath}`,
              ),
            ],
            { concurrency: "unbounded" },
          );

      return {
        path: normalizedPath,
        previousPath: normalizedPrevious,
        patch,
        ...(oldContents !== undefined ? { oldContents } : {}),
        ...(newContents !== undefined ? { newContents } : {}),
        isBinary: stats.isBinary,
        truncated: diffResult.stdoutTruncated,
        additions: stats.additions,
        deletions: stats.deletions,
      } satisfies GitGraphFileDiffResult;
    }

    if (input.target.section === "untracked") {
      const readResult = yield* readWorkingTreeFileContents(repoRoot, normalizedPath);
      if (readResult.isBinary) {
        return {
          path: normalizedPath,
          previousPath: null,
          patch: `Binary file ${normalizedPath}`,
          isBinary: true,
          truncated: false,
          additions: 0,
          deletions: 0,
        } satisfies GitGraphFileDiffResult;
      }
      if (readResult.truncated || readResult.content === undefined) {
        return {
          path: normalizedPath,
          previousPath: null,
          patch: "",
          isBinary: false,
          truncated: readResult.truncated,
          additions: 0,
          deletions: 0,
        } satisfies GitGraphFileDiffResult;
      }
      const { patch, additions } = buildUntrackedUnifiedDiff(normalizedPath, readResult.content);
      return {
        path: normalizedPath,
        previousPath: null,
        patch,
        oldContents: "",
        newContents: readResult.content,
        isBinary: false,
        truncated: false,
        additions,
        deletions: 0,
      } satisfies GitGraphFileDiffResult;
    }

    const isStaged = input.target.section === "staged";
    const diffResult = yield* runGit(
      "GitGraphService.getFileDiff",
      input.cwd,
      ["diff", ...(isStaged ? ["--cached"] : []), "-M", "--unified=3", "--", ...pathArgs],
      { maxOutputBytes: MAX_DIFF_BYTES },
    );
    const patch = diffResult.stdout;
    const stats = countPatchLineStats(patch);

    if (stats.isBinary) {
      return {
        path: normalizedPath,
        previousPath: normalizedPrevious,
        patch,
        isBinary: true,
        truncated: diffResult.stdoutTruncated,
        additions: 0,
        deletions: 0,
      } satisfies GitGraphFileDiffResult;
    }

    const [oldContents, newContents] = isStaged
      ? yield* Effect.all(
          [
            readFileAtGitObject("GitGraphService.getFileDiff", input.cwd, `HEAD:${oldLookupPath}`),
            readFileAtGitObject("GitGraphService.getFileDiff", input.cwd, `:0:${normalizedPath}`),
          ],
          { concurrency: "unbounded" },
        )
      : yield* Effect.all(
          [
            readFileAtGitObject("GitGraphService.getFileDiff", input.cwd, `:0:${oldLookupPath}`),
            readWorkingTreeFileContents(repoRoot, normalizedPath).pipe(
              Effect.map((result) => result.content),
            ),
          ],
          { concurrency: "unbounded" },
        );

    return {
      path: normalizedPath,
      previousPath: normalizedPrevious,
      patch,
      ...(oldContents !== undefined ? { oldContents } : {}),
      ...(newContents !== undefined ? { newContents } : {}),
      isBinary: false,
      truncated: diffResult.stdoutTruncated,
      additions: stats.additions,
      deletions: stats.deletions,
    } satisfies GitGraphFileDiffResult;
  });

  const fetch = Effect.fn("GitGraphService.fetch")(function* (input: GitGraphFetchInput) {
    yield* assertWorkspace("GitGraphService.fetch", input.cwd);
    const repoRoot = yield* resolveRepoRoot("GitGraphService.fetch", input.cwd);
    if (!repoRoot) {
      return yield* toGitCommandError(
        "GitGraphService.fetch",
        input.cwd,
        "git fetch",
        "Directory is not a Git repository.",
        undefined,
        "not_a_repository",
      );
    }

    const remotesOutput = yield* runGit("GitGraphService.fetch", input.cwd, ["remote"], {
      allowNonZeroExit: true,
    });
    const remotes = remotesOutput.stdout
      .split(/\r?\n/)
      .map((name) => name.trim())
      .filter((name) => name.length > 0);
    if (remotes.length === 0) {
      return { fetched: false, remotes: [] } satisfies GitGraphFetchResult;
    }

    const fetchArgs = input.remote
      ? ["fetch", "--prune", "--", input.remote]
      : ["fetch", "--all", "--prune"];
    yield* runGit("GitGraphService.fetch", input.cwd, fetchArgs, { timeoutMs: 60_000 });
    return {
      fetched: true,
      remotes: input.remote ? [input.remote] : remotes,
    } satisfies GitGraphFetchResult;
  });

  const createBranch = Effect.fn("GitGraphService.createBranch")(function* (
    input: GitGraphCreateBranchInput,
    options?: GitGraphCheckoutOptions,
  ) {
    yield* assertWorkspace("GitGraphService.createBranch", input.cwd);
    const repoRoot = yield* resolveRepoRoot("GitGraphService.createBranch", input.cwd);
    if (!repoRoot) {
      return yield* toGitCommandError(
        "GitGraphService.createBranch",
        input.cwd,
        "git branch",
        "Directory is not a Git repository.",
        undefined,
        "not_a_repository",
      );
    }

    const checkName = yield* runGit(
      "GitGraphService.createBranch",
      input.cwd,
      ["check-ref-format", "--branch", input.branchName],
      { allowNonZeroExit: true },
    );
    if (checkName.exitCode !== 0) {
      return yield* toGitCommandError(
        "GitGraphService.createBranch",
        input.cwd,
        "git check-ref-format",
        `Invalid branch name '${input.branchName}'.`,
        undefined,
        "ref_name_conflict",
      );
    }

    const existing = yield* runGit(
      "GitGraphService.createBranch",
      input.cwd,
      ["show-ref", "--verify", "--quiet", `refs/heads/${input.branchName}`],
      { allowNonZeroExit: true },
    );
    if (existing.exitCode === 0) {
      return yield* toGitCommandError(
        "GitGraphService.createBranch",
        input.cwd,
        "git branch",
        `Branch '${input.branchName}' already exists.`,
        undefined,
        "branch_already_exists",
      );
    }

    const startPoint = input.startPoint?.trim();
    const shouldCheckout = input.checkout === true;

    if (shouldCheckout) {
      yield* withGitCheckoutLease(
        repoRoot,
        Effect.gen(function* () {
          yield* assertCleanWorkingTree("GitGraphService.createBranch", input.cwd);
          if (options?.beforeCheckout) {
            yield* options.beforeCheckout;
          }
          const args = startPoint
            ? ["checkout", "-b", input.branchName, startPoint]
            : ["checkout", "-b", input.branchName];
          yield* runGit("GitGraphService.createBranch", input.cwd, args);
        }),
      );
    } else {
      const args = startPoint
        ? ["branch", "--", input.branchName, startPoint]
        : ["branch", "--", input.branchName];
      yield* runGit("GitGraphService.createBranch", input.cwd, args);
    }

    const headState = yield* resolveHeadState("GitGraphService.createBranch", input.cwd);
    return {
      branchName: input.branchName,
      checkedOut: shouldCheckout,
      headSha: headState.headSha,
    } satisfies GitGraphCreateBranchResult;
  });

  const checkoutBranch = Effect.fn("GitGraphService.checkoutBranch")(function* (
    input: GitGraphCheckoutBranchInput,
    options?: GitGraphCheckoutOptions,
  ) {
    yield* assertWorkspace("GitGraphService.checkoutBranch", input.cwd);
    const repoRoot = yield* resolveRepoRoot("GitGraphService.checkoutBranch", input.cwd);
    if (!repoRoot) {
      return yield* toGitCommandError(
        "GitGraphService.checkoutBranch",
        input.cwd,
        "git checkout",
        "Directory is not a Git repository.",
        undefined,
        "not_a_repository",
      );
    }

    return yield* withGitCheckoutLease(
      repoRoot,
      Effect.gen(function* () {
        yield* assertCleanWorkingTree("GitGraphService.checkoutBranch", input.cwd);
        if (options?.beforeCheckout) {
          yield* options.beforeCheckout;
        }

        let targetBranchName = input.refName;
        let createdTrackingBranch = false;

        if (input.isRemote) {
          const remotePrefix = input.remoteName
            ? `${input.remoteName}/`
            : `${input.refName.split("/")[0] ?? ""}/`;
          const localName =
            remotePrefix.length > 1 && input.refName.startsWith(remotePrefix)
              ? input.refName.slice(remotePrefix.length)
              : input.refName;
          targetBranchName = localName;

          const localExists = yield* runGit(
            "GitGraphService.checkoutBranch",
            input.cwd,
            ["show-ref", "--verify", "--quiet", `refs/heads/${localName}`],
            { allowNonZeroExit: true },
          );
          if (localExists.exitCode === 0) {
            yield* runGit("GitGraphService.checkoutBranch", input.cwd, ["checkout", localName]);
          } else {
            yield* runGit("GitGraphService.checkoutBranch", input.cwd, [
              "checkout",
              "--track",
              "-b",
              localName,
              `refs/remotes/${input.refName}`,
            ]);
            createdTrackingBranch = true;
          }
        } else {
          yield* runGit("GitGraphService.checkoutBranch", input.cwd, ["checkout", input.refName]);
        }

        const headState = yield* resolveHeadState("GitGraphService.checkoutBranch", input.cwd);
        return {
          branchName: targetBranchName,
          createdTrackingBranch,
          headSha: headState.headSha,
        } satisfies GitGraphCheckoutBranchResult;
      }),
    );
  });

  return GitGraphService.of({
    getLog,
    getCommitDetail,
    getWorkingTree,
    getFileDiff,
    fetch,
    createBranch,
    checkoutBranch,
  });
});

export const layer = Layer.effect(GitGraphService, make);
