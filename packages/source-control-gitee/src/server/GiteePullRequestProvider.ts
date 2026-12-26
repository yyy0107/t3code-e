import {
  resolvePullRequestAuthorFilter,
  type PullRequestAction,
  type PullRequestActor,
  type PullRequestCapabilities,
  type PullRequestReferenceCandidate,
  type PullRequestViewerPermissions,
} from "@t3tools/contracts/pullRequest";
import { diffFileSection } from "@t3tools/source-control-core/server/diffFileRevisions";
import { removeAgentCredits } from "@t3tools/source-control-core/server/mergeMessage";
import {
  PullRequestProviderError,
  type ProviderChangeRequest,
  type ProviderChangeRequestDetail,
  type ProviderChangeRequestSummary,
  type ProviderRepositoryRef,
  type PullRequestProviderApi,
} from "@t3tools/source-control-core/server/PullRequestProvider";
import {
  normalizeHost,
  toIsoUtc,
  trimOptionalString,
} from "@t3tools/source-control-core/server/pullRequestUtils";
import * as Cache from "effect/Cache";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Schema from "effect/Schema";

import { definition } from "../shared/definition.ts";
import * as GiteeApi from "./GiteeApi.ts";
import * as GiteeCredentials from "./GiteeCredentials.ts";
import { lineToDiffPosition } from "./giteeDiffPosition.ts";
import * as Json from "./giteeJson.ts";

const KIND = definition.kind;
const PAGE_SIZE = 50;
const MAX_COMMENT_PAGES = 5;
const MAX_COMMIT_PAGES = 5;
const VIEWER_TTL = Duration.minutes(5);
const REPOSITORY_PATH = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/u;

const CAPABILITIES: PullRequestCapabilities = {
  diff: true,
  comment: true,
  actions: [...definition.changeRequestActions],
  mergeMethods: ["merge", "squash", "rebase"],
  search: true,
  reactions: false,
  mentions: true,
  referenceSigils: ["#", "!"],
  viewedFiles: "environment",
  labels: true,
  review: {
    inlineComment: true,
    reply: true,
    resolve: false,
    verdicts: ["comment", "approve"],
  },
  reviewers: { request: true, listCandidates: true, searchCandidates: false },
  edit: { changeRequest: true, comment: true },
};

const UNAVAILABLE_REQUIREMENT = {
  missing:
    "Gitee needs an access token on the server. Save one in Settings → Source control & issues, or set GITEE_TOKEN.",
  unauthenticated:
    "Gitee rejected the configured token. Replace or remove it in Settings → Source control & issues.",
};

type PullRef = ProviderRepositoryRef & { readonly number: number };

function repoPath(
  operation: string,
  repository: string,
): Effect.Effect<string, PullRequestProviderError> {
  const cleaned = repository
    .trim()
    .replace(/^\/+|\/+$/gu, "")
    .replace(/\.git$/iu, "");
  if (!REPOSITORY_PATH.test(cleaned)) {
    return Effect.fail(
      new PullRequestProviderError({
        provider: KIND,
        operation,
        reason: "failed",
        detail: "Gitee repositories must be specified as owner/repo.",
      }),
    );
  }
  const [owner = "", repo = ""] = cleaned.split("/");
  if (!owner || !repo || [owner, repo].some((s) => s === "." || s === "..")) {
    return Effect.fail(
      new PullRequestProviderError({
        provider: KIND,
        operation,
        reason: "failed",
        detail: "Gitee repositories must be specified as owner/repo.",
      }),
    );
  }
  return Effect.succeed(`/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`);
}

function toProviderError(operation: string) {
  return (error: GiteeApi.GiteeApiError) =>
    new PullRequestProviderError({
      provider: KIND,
      operation,
      reason: error.reason,
      detail: error.detail,
      ...(error.retryAt === undefined ? {} : { retryAt: error.retryAt }),
      cause: error,
    });
}

function fileRevision(file: Json.NormalizedGiteeFile): string {
  if (file.status === "deleted") return "";
  if (file.sha) return file.sha;
  const text = file.patchText ?? "";
  let hash = 2166136261;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return `h${(hash >>> 0).toString(16)}`;
}

function toChangeRequest(pr: Json.GiteePullRequest): ProviderChangeRequest {
  const state = Json.toPullRequestState(pr);
  const reviewRequestLogins = (pr.assignees ?? []).map((user) => user.login);
  return {
    number: pr.number,
    title: pr.title.trim() || `#${pr.number}`,
    url: pr.html_url,
    author: Json.toActor(pr.user),
    headBranch: pr.head.ref,
    ...(pr.head.repo?.full_name ? { headRepositoryNameWithOwner: pr.head.repo.full_name } : {}),
    baseBranch: pr.base.ref,
    state,
    isDraft: pr.draft === true,
    mergeability: Json.toMergeability(pr),
    additions: pr.additions ?? 0,
    deletions: pr.deletions ?? 0,
    createdAt: toIsoUtc(pr.created_at),
    closedAt: pr.closed_at ? toIsoUtc(pr.closed_at) : null,
    mergedAt: pr.merged_at ? toIsoUtc(pr.merged_at) : null,
    updatedAt: toIsoUtc(pr.updated_at),
    reviewRequestLogins,
    labels: (pr.labels ?? []).map(Json.toLabel),
  };
}

function toSummary(pr: Json.GiteePullRequest): ProviderChangeRequestSummary {
  return {
    number: pr.number,
    title: pr.title.trim() || `#${pr.number}`,
    url: pr.html_url,
    headBranch: pr.head.ref,
    baseBranch: pr.base.ref,
    state: Json.toPullRequestState(pr),
    isDraft: pr.draft === true,
    closedAt: pr.closed_at ? toIsoUtc(pr.closed_at) : null,
    mergedAt: pr.merged_at ? toIsoUtc(pr.merged_at) : null,
    updatedAt: toIsoUtc(pr.updated_at),
    author: Json.toActor(pr.user),
    ...(pr.additions != null ? { additions: pr.additions } : {}),
    ...(pr.deletions != null ? { deletions: pr.deletions } : {}),
    ...(pr.changed_files != null ? { changedFiles: pr.changed_files } : {}),
    ...(pr.head.sha.trim() ? { headSha: pr.head.sha } : {}),
    mergeability: Json.toMergeability(pr),
  };
}

function permissionsOf(input: {
  readonly pr: Json.GiteePullRequest;
  readonly repo: Json.GiteeRepo;
  readonly viewer: string | null;
}): PullRequestViewerPermissions {
  const canWrite = input.repo.permission?.admin === true || input.repo.permission?.push === true;
  const didAuthor =
    input.viewer !== null && input.pr.user?.login.toLowerCase() === input.viewer.toLowerCase();
  const canUpdate = canWrite || didAuthor;
  const state = Json.toPullRequestState(input.pr);
  const actions: PullRequestAction[] = [];
  if (state === "open") {
    if (canWrite) actions.push("merge");
    if (canUpdate) {
      actions.push(input.pr.draft === true ? "ready" : "draft", "close");
    }
  } else if (state === "closed" && canUpdate) {
    actions.push("reopen");
  }
  return {
    actions,
    comment: true,
    resolve: false,
    verdicts: didAuthor ? ["comment"] : CAPABILITIES.review.verdicts,
    requestReviewers: canWrite && state === "open",
    labels: canWrite,
    editChangeRequest: canUpdate,
  };
}

export const make = Effect.gen(function* () {
  const api = yield* GiteeApi.GiteeApi;
  const credentials = yield* GiteeCredentials.GiteeCredentials;

  const fail = (
    operation: string,
    detail: string,
    reason: PullRequestProviderError["reason"] = "failed",
    cause?: unknown,
  ) =>
    new PullRequestProviderError({
      provider: KIND,
      operation,
      reason,
      detail,
      ...(cause === undefined ? {} : { cause }),
    });

  const viewers = yield* Cache.makeWith(
    (host: string) =>
      api
        .requestJson({ host, operation: "getViewer", path: "/user" }, Json.GiteeUser)
        .pipe(Effect.mapError(toProviderError("getViewer"))),
    {
      capacity: 16,
      timeToLive: (exit) => (Exit.isSuccess(exit) ? VIEWER_TTL : Duration.zero),
    },
  );

  const viewerUser = (host: string) => Cache.get(viewers, normalizeHost(host));
  const getViewer: PullRequestProviderApi["getViewer"] = (input) =>
    viewerUser(input.host ?? definition.publicHost ?? "gitee.com").pipe(
      Effect.map((user) => user.login),
    );

  const readJson = <S extends Schema.Codec<unknown, unknown, never, never>>(
    operation: string,
    host: string,
    path: string,
    schema: S,
  ) =>
    api
      .requestJson({ host, operation, path }, schema)
      .pipe(Effect.mapError(toProviderError(operation)));

  const readPull = (operation: string, input: PullRef) =>
    repoPath(operation, input.repository).pipe(
      Effect.flatMap((base) =>
        readJson(operation, input.host, `${base}/pulls/${input.number}`, Json.GiteePullRequest),
      ),
    );

  const readRepo = (operation: string, input: ProviderRepositoryRef) =>
    repoPath(operation, input.repository).pipe(
      Effect.flatMap((base) => readJson(operation, input.host, base, Json.GiteeRepo)),
    );

  const readPullFiles = (operation: string, input: PullRef) =>
    repoPath(operation, input.repository).pipe(
      Effect.flatMap((base) =>
        readJson(
          operation,
          input.host,
          `${base}/pulls/${input.number}/files`,
          Schema.Array(Json.GiteePullRequestFile),
        ),
      ),
      Effect.map((rows) => rows.map(Json.normalizeGiteeFile)),
    );

  const readPaged = Effect.fnUntraced(function* <
    S extends Schema.Codec<unknown, unknown, never, never>,
  >(
    operation: string,
    host: string,
    pathWithQuery: (page: number) => string,
    schema: S,
    maxPages: number,
  ) {
    const items: Array<S["Type"]> = [];
    let truncated = false;
    for (let page = 1; page <= maxPages; page += 1) {
      const slice = yield* readJson(operation, host, pathWithQuery(page), Schema.Array(schema));
      items.push(...slice);
      if (slice.length < 100) break;
      if (page === maxPages) truncated = true;
    }
    return { items, truncated };
  });

  const unsupported = (operation: string, detail: string) => Effect.fail(fail(operation, detail));

  return {
    kind: KIND,
    capabilities: CAPABILITIES,
    unavailableRequirement: UNAVAILABLE_REQUIREMENT,
    readsPublicHostWithoutCheckout: true,
    mergeMessageRewrite: removeAgentCredits,
    withVerifiedCredential: Effect.fn("GiteePullRequestProvider.withVerifiedCredential")(
      function* (input, use) {
        const host = normalizeHost(input.host);
        const credential = yield* credentials
          .get(host)
          .pipe(
            Effect.mapError((cause) =>
              fail("withVerifiedCredential", cause.message, "unauthenticated", cause),
            ),
          );
        const user = yield* viewerUser(host);
        return yield* use({
          accountId: `${host}:${user.id}`,
          viewer: user.login,
          credentialFingerprint: credential.fingerprint,
        });
      },
    ),
    getRoutingIdentity: (input) =>
      viewerUser(input.host).pipe(
        Effect.map((user) => ({
          accountId: `${normalizeHost(input.host)}:${user.id}`,
          viewer: user.login,
        })),
      ),
    getViewer,
    listChangeRequests: Effect.fn("GiteePullRequestProvider.listChangeRequests")(function* (input) {
      const base = yield* repoPath("listChangeRequests", input.repository);
      const authorFilter = input.filters?.author
        ? resolvePullRequestAuthorFilter(input.filters.author, input.viewer)
        : undefined;
      const page =
        input.cursor?.resumeAfter && /^\d+$/u.test(input.cursor.resumeAfter)
          ? Number(input.cursor.resumeAfter)
          : 1;
      const params = new URLSearchParams({
        state: input.state === "all" ? "all" : input.state,
        sort: "updated",
        direction: "desc",
        page: String(page),
        per_page: String(PAGE_SIZE),
      });
      if (input.involvement === "authored") {
        params.set("author", input.viewer);
      } else if (authorFilter) {
        params.set("author", authorFilter);
      }
      if (input.involvement === "reviewing") {
        params.set("assignee", input.viewer);
      }
      const labelGroups = input.filters?.labels ?? [];
      const singleLabels = labelGroups
        .filter((group) => group.length === 1)
        .map((group) => group[0]!);
      if (singleLabels.length > 0 && singleLabels.length === labelGroups.length) {
        params.set("labels", singleLabels.join(","));
      }
      const raw = yield* readJson(
        "listChangeRequests",
        input.host,
        `${base}/pulls?${params}`,
        Schema.Array(Json.GiteePullRequest),
      );
      const seen = new Set(input.cursor?.seenAt ?? []);
      const query = input.query?.trim().toLowerCase() ?? "";
      const items: ProviderChangeRequest[] = [];
      for (const pr of raw) {
        if (input.cursor?.updatedBefore) {
          const updatedAt = toIsoUtc(pr.updated_at);
          if (updatedAt > input.cursor.updatedBefore) continue;
          if (updatedAt === input.cursor.updatedBefore && seen.has(pr.number)) continue;
        }
        if (input.filters?.draft === "only" && pr.draft !== true) continue;
        if (input.filters?.draft === "hide" && pr.draft === true) continue;
        if (labelGroups.length > 0) {
          const prLabels = new Set((pr.labels ?? []).map((label) => label.name.toLowerCase()));
          const matchesAllGroups = labelGroups.every((group) =>
            group.some((label) => prLabels.has(label.toLowerCase())),
          );
          if (!matchesAllGroups) continue;
        }
        if (query.length > 0) {
          const matchesNumber = String(pr.number) === query.replace(/^#/u, "");
          const matchesTitle = pr.title.toLowerCase().includes(query);
          const matchesBranch = pr.head.ref.toLowerCase().includes(query);
          if (!matchesNumber && !matchesTitle && !matchesBranch) continue;
        }
        items.push(toChangeRequest(pr));
      }
      const continues = raw.length === PAGE_SIZE;
      return {
        items,
        truncated: false,
        cursorAdvance: raw.length,
        ...(continues ? { resumeAfter: String(page + 1) } : {}),
        continues,
      };
    }),
    getChangeRequest: Effect.fn("GiteePullRequestProvider.getChangeRequest")(function* (input) {
      const [pr, repo, files, viewer] = yield* Effect.all(
        [
          readPull("getChangeRequest", input),
          readRepo("getChangeRequest", input),
          readPullFiles("getChangeRequest", input).pipe(Effect.orElseSucceed(() => [])),
          getViewer(input).pipe(Effect.orElseSucceed(() => null)),
        ],
        { concurrency: 4 },
      );
      const base = toChangeRequest(pr);
      const additions = pr.additions ?? files.reduce((sum, file) => sum + file.additions, 0);
      const deletions = pr.deletions ?? files.reduce((sum, file) => sum + file.deletions, 0);
      const changedFiles = pr.changed_files ?? files.length;
      const reviewers = (pr.assignees ?? []).flatMap((user) => {
        const actor = Json.toActor(user);
        return actor ? [actor] : [];
      });
      return {
        ...base,
        additions,
        deletions,
        changedFiles,
        body: pr.body ?? "",
        headSha: trimOptionalString(pr.head.sha),
        mergeCommitSha: trimOptionalString(pr.merge_commit_sha),
        mergedAt: pr.merged_at ? toIsoUtc(pr.merged_at) : null,
        closedAt: pr.closed_at ? toIsoUtc(pr.closed_at) : null,
        reviewers,
        checks: [],
        mergeCapabilities: {
          merge: true,
          squash: true,
          rebase: true,
        },
        viewerPermissions: permissionsOf({ pr, repo, viewer }),
      } satisfies ProviderChangeRequestDetail;
    }),
    getChangeRequestSummary: Effect.fn("GiteePullRequestProvider.getChangeRequestSummary")(
      function* (input) {
        return toSummary(yield* readPull("getChangeRequestSummary", input));
      },
    ),
    getChangeRequestPreview: Effect.fn("GiteePullRequestProvider.getChangeRequestPreview")(
      function* (input) {
        const pr = yield* readPull("getChangeRequestPreview", input);
        return {
          number: pr.number,
          title: pr.title.trim() || `#${pr.number}`,
          url: pr.html_url,
          author: Json.toActor(pr.user),
          state: Json.toPullRequestState(pr),
          isDraft: pr.draft === true,
          createdAt: toIsoUtc(pr.created_at),
          updatedAt: toIsoUtc(pr.updated_at),
        };
      },
    ),
    getViewerPermissions: Effect.fn("GiteePullRequestProvider.getViewerPermissions")(
      function* (input) {
        const [pr, repo, viewer] = yield* Effect.all(
          [
            readPull("getViewerPermissions", input),
            readRepo("getViewerPermissions", input),
            getViewer(input).pipe(Effect.orElseSucceed(() => null)),
          ],
          { concurrency: 3 },
        );
        return permissionsOf({ pr, repo, viewer });
      },
    ),
    getChangeRequestActivity: Effect.fn("GiteePullRequestProvider.getChangeRequestActivity")(
      function* (input) {
        const base = yield* repoPath("getChangeRequestActivity", input.repository);
        const [commentsResult, commitsResult] = yield* Effect.all(
          [
            readPaged(
              "getChangeRequestActivity",
              input.host,
              (page) => `${base}/pulls/${input.number}/comments?page=${page}&per_page=100`,
              Json.GiteePullRequestComment,
              MAX_COMMENT_PAGES,
            ),
            readPaged(
              "getChangeRequestActivity",
              input.host,
              (page) => `${base}/pulls/${input.number}/commits?page=${page}&per_page=100`,
              Json.GiteeCommit,
              MAX_COMMIT_PAGES,
            ),
          ],
          { concurrency: 2 },
        );
        const hasDiffComments = commentsResult.items.some(
          (comment) => comment.comment_type === "diff_comment" || Boolean(comment.path),
        );
        const patchesByPath = new Map<string, string>();
        if (hasDiffComments) {
          const files = yield* readPullFiles("getChangeRequestActivity", input).pipe(
            Effect.orElseSucceed(() => []),
          );
          for (const file of files) {
            if (file.patchText) patchesByPath.set(file.newPath, file.patchText);
          }
        }
        const generalComments = commentsResult.items
          .filter((comment) => comment.comment_type !== "diff_comment" && !comment.path)
          .map(Json.toPullRequestComment)
          .toSorted((a, b) => a.createdAt.localeCompare(b.createdAt));
        const reviewThreads = Json.buildReviewThreads(commentsResult.items, patchesByPath);
        return {
          comments: generalComments,
          commentCount: generalComments.length,
          commentsTruncated: commentsResult.truncated,
          reviewThreads,
          commits: commitsResult.items.map(Json.toPullRequestCommit),
        };
      },
    ),
    getDiff: Effect.fn("GiteePullRequestProvider.getDiff")(function* (input) {
      let files: ReadonlyArray<Json.NormalizedGiteeFile>;
      if (input.commit) {
        const base = yield* repoPath("getDiff", input.repository);
        const detail = yield* readJson(
          "getDiff",
          input.host,
          `${base}/commits/${encodeURIComponent(input.commit)}`,
          Json.GiteeCommitDetail,
        );
        files = (detail.files ?? []).map(Json.normalizeGiteeFile);
      } else {
        files = yield* readPullFiles("getDiff", input);
      }
      const { patch, truncated } = Json.buildUnifiedDiffFromGiteeFiles(files);
      if (input.path) {
        const section = diffFileSection(patch, input.path);
        return {
          patch: section ?? "",
          truncated,
          nextCursor: null,
        };
      }
      return { patch, truncated, nextCursor: null };
    }),
    getDiffFilePaths: Effect.fn("GiteePullRequestProvider.getDiffFilePaths")(function* (input) {
      let files: ReadonlyArray<Json.NormalizedGiteeFile>;
      if (input.commit) {
        const base = yield* repoPath("getDiffFilePaths", input.repository);
        const detail = yield* readJson(
          "getDiffFilePaths",
          input.host,
          `${base}/commits/${encodeURIComponent(input.commit)}`,
          Json.GiteeCommitDetail,
        );
        files = (detail.files ?? []).map(Json.normalizeGiteeFile);
      } else {
        files = yield* readPullFiles("getDiffFilePaths", input);
      }
      return {
        files: files.map((file) => ({ oldPath: file.oldPath, newPath: file.newPath })),
        nextCursor: null,
      };
    }),
    getFileStats: Effect.fn("GiteePullRequestProvider.getFileStats")(function* (input) {
      const files = yield* readPullFiles("getFileStats", input);
      return {
        files: files.map((file) => ({
          path: file.newPath,
          additions: file.additions,
          deletions: file.deletions,
        })),
        truncated: files.length >= 300,
      };
    }),
    getFileRevisions: Effect.fn("GiteePullRequestProvider.getFileRevisions")(function* (input) {
      const files = yield* readPullFiles("getFileRevisions", input);
      const revisions = new Map<string, string>();
      for (const file of files) {
        const key = file.status === "deleted" ? file.oldPath : file.newPath;
        revisions.set(key, fileRevision(file));
      }
      for (const path of input.paths) {
        if (!revisions.has(path)) revisions.set(path, "");
      }
      return { revisions, complete: true };
    }),
    getDiffFileContents: Effect.fn("GiteePullRequestProvider.getDiffFileContents")(
      function* (input) {
        const base = yield* repoPath("getDiffFileContents", input.repository);
        let oldRef: string | undefined;
        let newRef: string;
        let newRepo = input.repository;
        if (input.commit) {
          const detail = yield* readJson(
            "getDiffFileContents",
            input.host,
            `${base}/commits/${encodeURIComponent(input.commit)}`,
            Json.GiteeCommitDetail,
          );
          oldRef = detail.parents?.[0]?.sha;
          newRef = input.commit;
        } else {
          const pr = yield* readPull("getDiffFileContents", input);
          oldRef = pr.base.sha;
          newRef = pr.head.sha;
          newRepo = pr.head.repo?.full_name ?? input.repository;
        }
        const readContent = (repository: string, ref: string, path: string) =>
          repoPath("getDiffFileContents", repository).pipe(
            Effect.flatMap((prefix) => {
              const encodedPath = path.split("/").map(encodeURIComponent).join("/");
              return readJson(
                "getDiffFileContents",
                input.host,
                `${prefix}/contents/${encodedPath}?ref=${encodeURIComponent(ref)}`,
                Json.GiteeContentFile,
              );
            }),
            Effect.map((file) =>
              file.encoding === "base64" && typeof file.content === "string"
                ? Buffer.from(file.content.replace(/\s+/gu, ""), "base64").toString("utf8")
                : "",
            ),
          );
        const [oldContents, newContents] = yield* Effect.all(
          [
            input.changeType === "new" || !oldRef
              ? Effect.succeed("")
              : readContent(input.repository, oldRef, input.oldPath),
            input.changeType === "deleted"
              ? Effect.succeed("")
              : readContent(newRepo, newRef, input.newPath),
          ],
          { concurrency: 2 },
        );
        return { oldContents, newContents };
      },
    ),
    runAction: Effect.fn("GiteePullRequestProvider.runAction")(function* (input) {
      const base = yield* repoPath("runAction", input.repository);
      switch (input.action) {
        case "merge": {
          const pr = yield* readPull("runAction", input);
          if (input.expectedHeadSha && pr.head.sha !== input.expectedHeadSha) {
            return yield* fail(
              "runAction",
              "The pull request head commit moved since it was last read.",
            );
          }
          const title = input.removeAgentCreditsOnMerge ? removeAgentCredits(pr.title) : pr.title;
          const description = input.removeAgentCreditsOnMerge
            ? removeAgentCredits(pr.body ?? "")
            : (pr.body ?? "");
          yield* api
            .request({
              host: input.host,
              operation: "runAction.merge",
              method: "PUT",
              path: `${base}/pulls/${input.number}/merge`,
              body: {
                merge_method: input.mergeMethod ?? "merge",
                prune_source_branch: false,
                title,
                description,
              },
            })
            .pipe(Effect.mapError(toProviderError("runAction")));
          return undefined;
        }
        case "close":
        case "reopen": {
          const updated = yield* api
            .requestJson(
              {
                host: input.host,
                operation: `runAction.${input.action}`,
                method: "PATCH",
                path: `${base}/pulls/${input.number}`,
                body: { state: input.action === "close" ? "closed" : "open" },
              },
              Json.GiteePullRequest,
            )
            .pipe(Effect.mapError(toProviderError("runAction")));
          return toSummary(updated);
        }
        case "draft":
        case "ready": {
          const updated = yield* api
            .requestJson(
              {
                host: input.host,
                operation: `runAction.${input.action}`,
                method: "PATCH",
                path: `${base}/pulls/${input.number}`,
                body: { draft: input.action === "draft" },
              },
              Json.GiteePullRequest,
            )
            .pipe(Effect.mapError(toProviderError("runAction")));
          return toSummary(updated);
        }
        default:
          return yield* unsupported(
            "runAction",
            `Gitee does not support action '${input.action}'.`,
          );
      }
    }),
    updateChangeRequest: Effect.fn("GiteePullRequestProvider.updateChangeRequest")(
      function* (input) {
        const base = yield* repoPath("updateChangeRequest", input.repository);
        yield* api
          .request({
            host: input.host,
            operation: "updateChangeRequest",
            method: "PATCH",
            path: `${base}/pulls/${input.number}`,
            body: {
              ...(input.title === undefined ? {} : { title: input.title }),
              ...(input.body === undefined ? {} : { body: input.body }),
            },
          })
          .pipe(Effect.mapError(toProviderError("updateChangeRequest")));
      },
    ),
    comment: Effect.fn("GiteePullRequestProvider.comment")(function* (input) {
      const base = yield* repoPath("comment", input.repository);
      yield* api
        .request({
          host: input.host,
          operation: "comment",
          method: "POST",
          path: `${base}/pulls/${input.number}/comments`,
          body: { body: input.body },
        })
        .pipe(Effect.mapError(toProviderError("comment")));
    }),
    updateComment: Effect.fn("GiteePullRequestProvider.updateComment")(function* (input) {
      const base = yield* repoPath("updateComment", input.repository);
      yield* api
        .request({
          host: input.host,
          operation: "updateComment",
          method: "PATCH",
          path: `${base}/pulls/comments/${encodeURIComponent(input.commentId)}`,
          body: { body: input.body },
        })
        .pipe(Effect.mapError(toProviderError("updateComment")));
    }),
    submitReview: Effect.fn("GiteePullRequestProvider.submitReview")(function* (input) {
      const base = yield* repoPath("submitReview", input.repository);
      if (input.verdict === "request-changes") {
        return yield* unsupported(
          "submitReview",
          "Gitee does not support request-changes reviews.",
        );
      }
      if (input.comments.length > 0) {
        const [pr, files] = yield* Effect.all(
          [readPull("submitReview", input), readPullFiles("submitReview", input)],
          { concurrency: 2 },
        );
        const patchesByPath = new Map<string, string>();
        for (const file of files) {
          if (file.patchText) {
            patchesByPath.set(file.newPath, file.patchText);
            patchesByPath.set(file.oldPath, file.patchText);
          }
        }
        const commitId = input.expectedHeadSha ?? pr.head.sha;
        for (const draft of input.comments) {
          const patch =
            patchesByPath.get(draft.path) ??
            (draft.oldPath ? patchesByPath.get(draft.oldPath) : undefined);
          const position = patch ? lineToDiffPosition(patch, draft.position) : null;
          if (position === null) {
            return yield* fail(
              "submitReview",
              `Could not map line comment position for ${draft.path} onto the Gitee diff.`,
            );
          }
          yield* api
            .request({
              host: input.host,
              operation: "submitReview.inlineComment",
              method: "POST",
              path: `${base}/pulls/${input.number}/comments`,
              body: {
                body: draft.body,
                commit_id: commitId,
                path: draft.path,
                position,
              },
            })
            .pipe(Effect.mapError(toProviderError("submitReview")));
        }
      }
      if (input.body.trim().length > 0) {
        yield* api
          .request({
            host: input.host,
            operation: "submitReview.comment",
            method: "POST",
            path: `${base}/pulls/${input.number}/comments`,
            body: { body: input.body },
          })
          .pipe(Effect.mapError(toProviderError("submitReview")));
      }
      if (input.verdict === "approve") {
        yield* api
          .request({
            host: input.host,
            operation: "submitReview.approve",
            method: "POST",
            path: `${base}/pulls/${input.number}/review`,
            body: { force: false },
          })
          .pipe(Effect.mapError(toProviderError("submitReview")));
      }
    }),
    replyToThread: Effect.fn("GiteePullRequestProvider.replyToThread")(function* (input) {
      const base = yield* repoPath("replyToThread", input.repository);
      const replyToId = Number(input.threadId);
      if (!Number.isSafeInteger(replyToId) || replyToId < 1) {
        return yield* fail("replyToThread", "Invalid Gitee comment thread ID.");
      }
      yield* api
        .request({
          host: input.host,
          operation: "replyToThread",
          method: "POST",
          path: `${base}/pulls/${input.number}/comments`,
          body: { body: input.body, in_reply_to_id: replyToId },
        })
        .pipe(Effect.mapError(toProviderError("replyToThread")));
    }),
    listReviewerCandidates: Effect.fn("GiteePullRequestProvider.listReviewerCandidates")(
      function* (input) {
        const base = yield* repoPath("listReviewerCandidates", input.repository);
        const [pr, users] = yield* Effect.all(
          [
            readPull("listReviewerCandidates", input),
            readJson(
              "listReviewerCandidates",
              input.host,
              `${base}/collaborators?per_page=100`,
              Schema.Array(Json.GiteeUser),
            ),
          ],
          { concurrency: 2 },
        );
        const author = pr.user?.login.toLowerCase();
        const requested = new Set((pr.assignees ?? []).map((u) => u.login.toLowerCase()));
        return {
          candidates: users
            .filter((user) => user.login.toLowerCase() !== author)
            .flatMap((user) => {
              const actor = Json.toActor(user);
              return actor
                ? [
                    {
                      ...actor,
                      id: user.login,
                      kind: "user" as const,
                      isRequested: requested.has(user.login.toLowerCase()),
                    },
                  ]
                : [];
            }),
          truncated: users.length >= 100,
        };
      },
    ),
    setReviewerRequest: Effect.fn("GiteePullRequestProvider.setReviewerRequest")(function* (input) {
      const base = yield* repoPath("setReviewerRequest", input.repository);
      const assignees = input.reviewers.map((reviewer) => reviewer.id).join(",");
      if (!assignees) return;
      if (input.requested) {
        yield* api
          .request({
            host: input.host,
            operation: "setReviewerRequest",
            method: "POST",
            path: `${base}/pulls/${input.number}/assignees`,
            body: { assignees },
          })
          .pipe(Effect.mapError(toProviderError("setReviewerRequest")));
      } else {
        const params = new URLSearchParams({ assignees });
        yield* api
          .request({
            host: input.host,
            operation: "setReviewerRequest",
            method: "DELETE",
            path: `${base}/pulls/${input.number}/assignees?${params}`,
          })
          .pipe(Effect.mapError(toProviderError("setReviewerRequest")));
      }
    }),
    listLabelCandidates: Effect.fn("GiteePullRequestProvider.listLabelCandidates")(
      function* (input) {
        const base = yield* repoPath("listLabelCandidates", input.repository);
        const [pr, labels] = yield* Effect.all(
          [
            readPull("listLabelCandidates", input),
            readJson(
              "listLabelCandidates",
              input.host,
              `${base}/labels?per_page=100`,
              Schema.Array(Json.GiteeLabel),
            ),
          ],
          { concurrency: 2 },
        );
        const applied = new Set((pr.labels ?? []).map((label) => label.name.toLowerCase()));
        return {
          candidates: labels.map((label) => ({
            ...Json.toLabel(label),
            description: label.description ?? null,
            isApplied: applied.has(label.name.toLowerCase()),
          })),
          truncated: labels.length >= 100,
        };
      },
    ),
    listRepositoryLabels: Effect.fn("GiteePullRequestProvider.listRepositoryLabels")(
      function* (input) {
        const base = yield* repoPath("listRepositoryLabels", input.repository);
        const labels = yield* readJson(
          "listRepositoryLabels",
          input.host,
          `${base}/labels?per_page=100`,
          Schema.Array(Json.GiteeLabel),
        );
        const query = input.query?.trim().toLowerCase() ?? "";
        return {
          items: labels
            .filter((label) => !query || label.name.toLowerCase().includes(query))
            .map(Json.toLabel),
          truncated: labels.length >= 100,
        };
      },
    ),
    setLabels: Effect.fn("GiteePullRequestProvider.setLabels")(function* (input) {
      const base = yield* repoPath("setLabels", input.repository);
      if (input.labels.length === 0) return;
      if (input.applied) {
        yield* api
          .request({
            host: input.host,
            operation: "setLabels",
            method: "POST",
            path: `${base}/pulls/${input.number}/labels`,
            body: [...input.labels],
          })
          .pipe(Effect.mapError(toProviderError("setLabels")));
      } else {
        for (const label of input.labels) {
          yield* api
            .request({
              host: input.host,
              operation: "setLabels",
              method: "DELETE",
              path: `${base}/pulls/${input.number}/labels/${encodeURIComponent(label)}`,
            })
            .pipe(Effect.mapError(toProviderError("setLabels")));
        }
      }
    }),
    searchRepositoryAuthors: Effect.fn("GiteePullRequestProvider.searchRepositoryAuthors")(
      function* (input) {
        const base = yield* repoPath("searchRepositoryAuthors", input.repository);
        const users = yield* readJson(
          "searchRepositoryAuthors",
          input.host,
          `${base}/collaborators?per_page=100`,
          Schema.Array(Json.GiteeUser),
        );
        const query = input.query?.trim().toLowerCase() ?? "";
        const items: PullRequestActor[] = [];
        for (const user of users) {
          if (
            query &&
            !user.login.toLowerCase().includes(query) &&
            !(user.name ?? "").toLowerCase().includes(query)
          ) {
            continue;
          }
          const actor = Json.toActor(user);
          if (actor) items.push(actor);
        }
        return { items, truncated: users.length >= 100 };
      },
    ),
    searchRepositoryReferences: Effect.fn("GiteePullRequestProvider.searchRepositoryReferences")(
      function* (input) {
        const base = yield* repoPath("searchRepositoryReferences", input.repository);
        const query = input.query?.trim().toLowerCase() ?? "";
        const wantPulls = input.sigil !== "#";
        const wantIssues = input.sigil !== "!";
        const [pulls, issues] = yield* Effect.all(
          [
            wantPulls
              ? readJson(
                  "searchRepositoryReferences",
                  input.host,
                  `${base}/pulls?state=all&sort=updated&direction=desc&per_page=30`,
                  Schema.Array(Json.GiteePullRequest),
                ).pipe(Effect.orElseSucceed(() => []))
              : Effect.succeed([]),
            wantIssues
              ? readJson(
                  "searchRepositoryReferences",
                  input.host,
                  `${base}/issues?state=all&sort=updated&direction=desc&per_page=30`,
                  Schema.Array(Json.GiteeIssue),
                ).pipe(Effect.orElseSucceed(() => []))
              : Effect.succeed([]),
          ],
          { concurrency: 2 },
        );
        const items: PullRequestReferenceCandidate[] = [];
        for (const pr of pulls) {
          const id = String(pr.number);
          if (query && !id.includes(query) && !pr.title.toLowerCase().includes(query)) continue;
          items.push({
            reference: `!${pr.number}`,
            kind: "change-request",
            number: pr.number,
            title: pr.title,
            state: Json.toPullRequestState(pr),
          });
        }
        for (const issue of issues) {
          const numeric = /^\d+$/u.test(issue.number) ? Number(issue.number) : null;
          if (numeric === null) continue;
          if (
            query &&
            !issue.number.toLowerCase().includes(query) &&
            !issue.title.toLowerCase().includes(query)
          ) {
            continue;
          }
          items.push({
            reference: `#${issue.number}`,
            kind: "issue",
            number: numeric,
            title: issue.title,
            state: issue.state === "closed" || issue.state === "rejected" ? "closed" : "open",
          });
        }
        return { items, truncated: false };
      },
    ),
    setReaction: () => unsupported("setReaction", "Gitee does not support reactions."),
    setThreadResolution: () =>
      unsupported("setThreadResolution", "Gitee does not support resolving review threads."),
  } satisfies PullRequestProviderApi;
});
