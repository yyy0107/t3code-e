import {
  SourceControlProviderError,
  type ChangeRequest,
  type SourceControlProviderAuth,
  type SourceControlProviderDiscoveryItem,
} from "@t3tools/contracts/sourceControl";
import * as HostProcess from "@t3tools/shared/HostProcess";
import {
  providerAuth,
  type SourceControlManagedCliDiscoverySpec,
} from "@t3tools/source-control-core/server/discovery";
import { normalizeHost, toIsoUtc } from "@t3tools/source-control-core/server/pullRequestUtils";
import * as SourceControlHost from "@t3tools/source-control-core/server/SourceControlHost";
import * as SourceControlProvider from "@t3tools/source-control-core/server/SourceControlProvider";
import {
  parseGitRemoteHost,
  readSourceControlHostSettings,
} from "@t3tools/source-control-core/shared/definition";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

import * as GiteeClient from "../shared/definition.ts";
import * as GiteeApi from "./GiteeApi.ts";
import * as giteeChangeRequestTemplate from "./giteeChangeRequestTemplate.ts";
import * as GiteeCredentials from "./GiteeCredentials.ts";
import * as Json from "./giteeJson.ts";

const KIND = GiteeClient.definition.kind;
const LABEL = "Gitee";
const INSTALL_HINT =
  "Save a Gitee token in Settings → Source control & issues, or set GITEE_TOKEN on the server.";

const REPOSITORY_PATH = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/u;

function parseRepositoryPath(
  repository: string,
): { readonly owner: string; readonly repo: string } | null {
  const cleaned = repository
    .trim()
    .replace(/^\/+|\/+$/gu, "")
    .replace(/\.git$/iu, "");
  if (!REPOSITORY_PATH.test(cleaned)) return null;
  const [owner = "", repo = ""] = cleaned.split("/");
  if (!owner || !repo || [owner, repo].some((s) => s === "." || s === "..")) return null;
  return { owner, repo };
}

function repoApiPath(owner: string, repo: string): string {
  return `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;
}

function hostAndRepo(input: {
  readonly context?: SourceControlProvider.SourceControlProviderContext;
  readonly host?: string;
  readonly repository?: string;
}): {
  readonly host: string;
  readonly owner: string;
  readonly repo: string;
  readonly fullName: string;
} | null {
  const remoteHost = input.context ? parseGitRemoteHost(input.context.remoteUrl) : null;
  const host = normalizeHost(input.host ?? remoteHost?.host ?? GiteeClient.GITEE_HOST);
  const repoPath =
    input.repository ??
    (input.context
      ? SourceControlProvider.repositoryPathFromRemoteUrl(input.context.remoteUrl)
      : null);
  if (!repoPath) return null;
  const parsed = parseRepositoryPath(repoPath);
  if (!parsed) return null;
  return {
    host,
    owner: parsed.owner,
    repo: parsed.repo,
    fullName: `${parsed.owner}/${parsed.repo}`,
  };
}

function parseReferenceNumber(
  reference: string,
): { readonly number: number; readonly host?: string; readonly repository?: string } | null {
  const trimmed = reference.trim();
  const numeric = /^#?([1-9]\d*)$/u.exec(trimmed);
  if (numeric?.[1]) {
    return { number: Number(numeric[1]) };
  }
  try {
    const parsed = GiteeClient.definition.parseChangeRequestUrl(new URL(trimmed));
    if (parsed) {
      return {
        number: parsed.number,
        host: parsed.authority ?? parsed.host,
        repository: parsed.repository,
      };
    }
  } catch {
    return null;
  }
  return null;
}

function toChangeRequest(pr: Json.GiteePullRequest): ChangeRequest {
  const updated = DateTime.make(toIsoUtc(pr.updated_at));
  const headOwner = pr.head.repo?.owner?.login ?? pr.head.repo?.full_name?.split("/")[0];
  const baseRepo = pr.base.repo?.full_name;
  const headRepo = pr.head.repo?.full_name;
  const isCrossRepository =
    headRepo !== undefined &&
    headRepo !== null &&
    baseRepo !== undefined &&
    baseRepo !== null &&
    headRepo.toLowerCase() !== baseRepo.toLowerCase();
  return {
    provider: KIND,
    number: pr.number,
    title: pr.title.trim() || `#${pr.number}`,
    url: pr.html_url,
    baseRefName: pr.base.ref,
    headRefName: pr.head.ref,
    ...(pr.head.sha.trim() ? { headSha: pr.head.sha } : {}),
    state: Json.toPullRequestState(pr),
    ...(pr.draft === true ? { isDraft: true } : {}),
    ...(pr.closed_at ? { closedAt: toIsoUtc(pr.closed_at) } : {}),
    ...(pr.merged_at ? { mergedAt: toIsoUtc(pr.merged_at) } : {}),
    updatedAt: updated,
    ...(isCrossRepository ? { isCrossRepository: true } : {}),
    ...(headRepo ? { headRepositoryNameWithOwner: headRepo } : {}),
    ...(headOwner ? { headRepositoryOwnerLogin: headOwner } : {}),
  };
}

function toProviderError(
  operation: string,
  cwd: string,
  cause: unknown,
  detail: string,
  extra?: { readonly repository?: string; readonly reference?: string },
): SourceControlProviderError {
  return new SourceControlProviderError({
    provider: KIND,
    operation,
    cwd,
    ...(extra?.repository !== undefined
      ? { repository: SourceControlProvider.transportSafeSourceControlErrorValue(extra.repository) }
      : {}),
    ...(extra?.reference !== undefined
      ? { reference: SourceControlProvider.transportSafeSourceControlErrorValue(extra.reference) }
      : {}),
    ...(typeof cause === "object" && cause !== null && "reason" in cause
      ? {
          reason:
            cause.reason === "unauthenticated"
              ? "unauthenticated"
              : cause.reason === "forbidden"
                ? "forbidden"
                : cause.reason === "rate-limited"
                  ? "rate-limited"
                  : cause.reason === "not-found"
                    ? "not-found"
                    : undefined,
        }
      : {}),
    detail,
    cause,
  });
}

export const make = Effect.gen(function* () {
  const api = yield* GiteeApi.GiteeApi;
  const sourceControlHost = yield* SourceControlHost.SourceControlHost;
  const fileSystem = yield* FileSystem.FileSystem;

  return SourceControlProvider.SourceControlProvider.of({
    kind: KIND,
    createsDraftChangeRequests: true,
    readChangeRequestTemplate: Effect.fn("GiteeSourceControlProvider.readChangeRequestTemplate")(
      ({ cwd, treeish }) =>
        giteeChangeRequestTemplate.detect(cwd, treeish, sourceControlHost.git.execute),
    ),
    listChangeRequests: Effect.fn("GiteeSourceControlProvider.listChangeRequests")(
      function* (input) {
        const target = hostAndRepo({
          ...(input.context ? { context: input.context } : {}),
          ...(input.repository ? { repository: input.repository } : {}),
        });
        if (!target) {
          return yield* toProviderError(
            "listChangeRequests",
            input.cwd,
            new Error("No Gitee repository remote found."),
            "Failed to determine the Gitee repository.",
          );
        }
        const source = SourceControlProvider.sourceControlRefFromInput(input);
        const branch = SourceControlProvider.sourceBranch(input);
        const head = source?.owner ? `${source.owner}:${branch}` : branch;
        const state = input.state === "all" ? "all" : input.state;
        const params = new URLSearchParams({
          state,
          head,
          sort: "updated",
          direction: "desc",
          per_page: String(Math.min(Math.max(input.limit ?? 30, 1), 100)),
        });
        const list = yield* api
          .requestJson(
            {
              host: target.host,
              operation: "listChangeRequests",
              path: `${repoApiPath(target.owner, target.repo)}/pulls?${params}`,
            },
            Schema.Array(Schema.Unknown),
          )
          .pipe(
            Effect.mapError((error) =>
              toProviderError("listChangeRequests", input.cwd, error, error.detail, {
                repository: target.fullName,
                reference: input.headSelector,
              }),
            ),
          );
        const decoded: ChangeRequest[] = [];
        for (const row of list) {
          const parsed = decodePullRequest(row);
          if (!parsed) continue;
          if (parsed.head.ref !== branch) continue;
          if (
            source?.owner &&
            parsed.head.repo?.owner?.login &&
            parsed.head.repo.owner.login.toLowerCase() !== source.owner.toLowerCase()
          ) {
            continue;
          }
          decoded.push(toChangeRequest(parsed));
        }
        return decoded;
      },
    ),
    getChangeRequest: Effect.fn("GiteeSourceControlProvider.getChangeRequest")(function* (input) {
      const ref = parseReferenceNumber(input.reference);
      if (!ref) {
        return yield* toProviderError(
          "getChangeRequest",
          input.cwd,
          new Error("Invalid Gitee pull request reference."),
          "Pass a Gitee pull request URL or number.",
          { reference: input.reference },
        );
      }
      const target = hostAndRepo({
        ...(input.context ? { context: input.context } : {}),
        ...(ref.host ? { host: ref.host } : {}),
        ...(ref.repository ? { repository: ref.repository } : {}),
      });
      if (!target) {
        return yield* toProviderError(
          "getChangeRequest",
          input.cwd,
          new Error("No Gitee repository remote found."),
          "Failed to determine the Gitee repository.",
          { reference: input.reference },
        );
      }
      const pr = yield* api
        .requestJson(
          {
            host: target.host,
            operation: "getChangeRequest",
            path: `${repoApiPath(target.owner, target.repo)}/pulls/${ref.number}`,
          },
          Json.GiteePullRequest,
        )
        .pipe(
          Effect.mapError((error) =>
            toProviderError("getChangeRequest", input.cwd, error, error.detail, {
              repository: target.fullName,
              reference: input.reference,
            }),
          ),
        );
      return toChangeRequest(pr);
    }),
    createChangeRequest: Effect.fn("GiteeSourceControlProvider.createChangeRequest")(
      function* (input) {
        const target = hostAndRepo(input.context ? { context: input.context } : {});
        if (!target) {
          return yield* toProviderError(
            "createChangeRequest",
            input.cwd,
            new Error("No Gitee repository remote found."),
            "Failed to determine the Gitee repository.",
          );
        }
        const body = yield* fileSystem
          .readFileString(input.bodyFile)
          .pipe(
            Effect.mapError((cause) =>
              toProviderError(
                "createChangeRequest",
                input.cwd,
                cause,
                "Failed to read the pull request description file.",
              ),
            ),
          );
        const source = SourceControlProvider.sourceControlRefFromInput(input);
        const branch = SourceControlProvider.sourceBranch(input);
        const head = source?.owner ? `${source.owner}:${branch}` : branch;
        yield* api
          .request({
            host: target.host,
            operation: "createChangeRequest",
            method: "POST",
            path: `${repoApiPath(target.owner, target.repo)}/pulls`,
            body: {
              title: input.title,
              head,
              base: input.baseRefName,
              body,
              ...(input.draft ? { draft: true } : {}),
            },
          })
          .pipe(
            Effect.mapError((error) =>
              toProviderError("createChangeRequest", input.cwd, error, error.detail, {
                repository: target.fullName,
                reference: input.headSelector,
              }),
            ),
          );
      },
    ),
    getRepositoryCloneUrls: Effect.fn("GiteeSourceControlProvider.getRepositoryCloneUrls")(
      function* (input) {
        const target = hostAndRepo({
          ...(input.context ? { context: input.context } : {}),
          ...(input.host ? { host: input.host } : {}),
          repository: input.repository,
        });
        if (!target) {
          return yield* toProviderError(
            "getRepositoryCloneUrls",
            input.cwd,
            new Error("Invalid Gitee repository path."),
            "Gitee repositories must be specified as owner/repo.",
            { repository: input.repository },
          );
        }
        const repo = yield* api
          .requestJson(
            {
              host: target.host,
              operation: "getRepositoryCloneUrls",
              path: repoApiPath(target.owner, target.repo),
            },
            Json.GiteeRepo,
          )
          .pipe(
            Effect.mapError((error) =>
              toProviderError("getRepositoryCloneUrls", input.cwd, error, error.detail, {
                repository: target.fullName,
              }),
            ),
          );
        const webUrl = repo.html_url.replace(/\/+$/u, "");
        return {
          nameWithOwner: repo.full_name,
          url: webUrl.endsWith(".git") ? webUrl : `${webUrl}.git`,
          sshUrl: repo.ssh_url?.trim() || `git@${target.host}:${repo.full_name}.git`,
        };
      },
    ),
    createRepository: Effect.fn("GiteeSourceControlProvider.createRepository")(function* (input) {
      const parsed = parseRepositoryPath(input.repository);
      if (!parsed) {
        return yield* toProviderError(
          "createRepository",
          input.cwd,
          new Error("Invalid Gitee repository path."),
          "Gitee repositories must be specified as owner/repo.",
          { repository: input.repository },
        );
      }
      const host = normalizeHost(input.expectedHost ?? GiteeClient.GITEE_HOST);
      const viewer = yield* api
        .requestJson({ host, operation: "createRepository.viewer", path: "/user" }, Json.GiteeUser)
        .pipe(
          Effect.mapError((error) =>
            toProviderError("createRepository", input.cwd, error, error.detail, {
              repository: input.repository,
            }),
          ),
        );
      const isPersonal = parsed.owner.toLowerCase() === viewer.login.toLowerCase();
      const repo = yield* api
        .requestJson(
          {
            host,
            operation: "createRepository",
            method: "POST",
            path: isPersonal ? "/user/repos" : `/orgs/${encodeURIComponent(parsed.owner)}/repos`,
            body: {
              name: parsed.repo,
              private: input.visibility === "private",
              ...(isPersonal ? { auto_init: false } : {}),
            },
          },
          Json.GiteeRepo,
        )
        .pipe(
          Effect.mapError((error) =>
            toProviderError("createRepository", input.cwd, error, error.detail, {
              repository: input.repository,
            }),
          ),
        );
      const webUrl = repo.html_url.replace(/\/+$/u, "");
      return {
        nameWithOwner: repo.full_name,
        url: webUrl.endsWith(".git") ? webUrl : `${webUrl}.git`,
        sshUrl: repo.ssh_url?.trim() || `git@${host}:${repo.full_name}.git`,
      };
    }),
    getDefaultBranch: Effect.fn("GiteeSourceControlProvider.getDefaultBranch")(function* (input) {
      const target = hostAndRepo(input.context ? { context: input.context } : {});
      if (!target) return null;
      const repo = yield* api
        .requestJson(
          {
            host: target.host,
            operation: "getDefaultBranch",
            path: repoApiPath(target.owner, target.repo),
          },
          Json.GiteeRepo,
        )
        .pipe(
          Effect.mapError((error) =>
            toProviderError("getDefaultBranch", input.cwd, error, error.detail, {
              repository: target.fullName,
            }),
          ),
        );
      return repo.default_branch?.trim() || null;
    }),
    checkoutChangeRequest: Effect.fn("GiteeSourceControlProvider.checkoutChangeRequest")(
      function* (input) {
        const ref = parseReferenceNumber(input.reference);
        if (!ref) {
          return yield* toProviderError(
            "checkoutChangeRequest",
            input.cwd,
            new Error("Invalid Gitee pull request reference."),
            "Pass a Gitee pull request URL or number.",
            { reference: input.reference },
          );
        }
        const remoteName = yield* sourceControlHost.git
          .resolvePrimaryRemoteName(input.cwd)
          .pipe(
            Effect.mapError((cause) =>
              toProviderError(
                "checkoutChangeRequest",
                input.cwd,
                cause,
                "Failed to find a Git remote to fetch the pull request from.",
                { reference: input.reference },
              ),
            ),
          );
        const headRef = GiteeClient.definition.changeRequestHeadRef!(ref.number);
        const trackingRef = `refs/remotes/${remoteName}/pull/${ref.number}`;
        const localBranch = `pulls/${ref.number}`;
        yield* sourceControlHost.git
          .execute({
            operation: "GiteeSourceControlProvider.fetchPullRequest",
            cwd: input.cwd,
            args: ["fetch", remoteName, `${headRef}:${trackingRef}`],
          })
          .pipe(
            Effect.mapError((cause) =>
              toProviderError(
                "checkoutChangeRequest",
                input.cwd,
                cause,
                `Failed to fetch Gitee pull request #${ref.number}.`,
                { reference: input.reference },
              ),
            ),
          );
        const existingBranches = yield* sourceControlHost.git
          .listLocalBranchNames(input.cwd)
          .pipe(
            Effect.mapError((cause) =>
              toProviderError(
                "checkoutChangeRequest",
                input.cwd,
                cause,
                "Failed to list local branches.",
                { reference: input.reference },
              ),
            ),
          );
        if (!existingBranches.includes(localBranch)) {
          yield* sourceControlHost.git
            .createBranch({ cwd: input.cwd, branch: localBranch, startPoint: trackingRef })
            .pipe(
              Effect.mapError((cause) =>
                toProviderError(
                  "checkoutChangeRequest",
                  input.cwd,
                  cause,
                  `Failed to create branch ${localBranch}.`,
                  { reference: input.reference },
                ),
              ),
            );
        } else if (input.force) {
          yield* sourceControlHost.git
            .execute({
              operation: "GiteeSourceControlProvider.resetPullBranch",
              cwd: input.cwd,
              args: ["branch", "-f", localBranch, trackingRef],
            })
            .pipe(
              Effect.mapError((cause) =>
                toProviderError(
                  "checkoutChangeRequest",
                  input.cwd,
                  cause,
                  `Failed to update branch ${localBranch}.`,
                  { reference: input.reference },
                ),
              ),
            );
        }
        yield* sourceControlHost.git
          .switchRef({
            cwd: input.cwd,
            refName: localBranch,
          })
          .pipe(
            Effect.mapError((cause) =>
              toProviderError(
                "checkoutChangeRequest",
                input.cwd,
                cause,
                `Failed to switch to branch ${localBranch}.`,
                { reference: input.reference },
              ),
            ),
          );
      },
    ),
  });
});

const decodePullRequestOption = Schema.decodeUnknownOption(Json.GiteePullRequest);
function decodePullRequest(row: unknown): Json.GiteePullRequest | null {
  const result = decodePullRequestOption(row);
  return Option.isSome(result) ? result.value : null;
}

export const makeDiscovery = Effect.gen(function* () {
  const sourceControlHost = yield* SourceControlHost.SourceControlHost;
  const api = yield* GiteeApi.GiteeApi;
  const credentials = yield* GiteeCredentials.GiteeCredentials;
  const environment = yield* HostProcess.Environment;

  const probeHost = (host: string) =>
    api
      .requestJson({ host, operation: "discovery", path: "/user" }, Json.GiteeUser)
      .pipe(Effect.result);

  const probe = Effect.fn("GiteeSourceControlProvider.discovery")(function* (_cwd: string) {
    const current = yield* sourceControlHost.settings
      .getWithSecrets(KIND)
      .pipe(Effect.orElseSucceed(() => undefined));
    const settings = readSourceControlHostSettings(
      GiteeClient.settings,
      current?.sourceControlHosts[KIND],
    );
    const configured = yield* credentials.configuredHosts;
    const targetHost = configured[0] ?? GiteeClient.GITEE_HOST;

    const item = (auth: SourceControlProviderAuth): SourceControlProviderDiscoveryItem => ({
      kind: KIND,
      label: LABEL,
      status: "available",
      version: Option.none(),
      installHint: INSTALL_HINT,
      detail: Option.none(),
      auth,
    });

    if (configured.length === 0) {
      if (settings.hosts[GiteeClient.GITEE_HOST]?.enabled === false) {
        return item(
          providerAuth({
            status: "unauthenticated",
            host: GiteeClient.GITEE_HOST,
            detail: `${GiteeClient.GITEE_HOST} is turned off in Settings → Source control & issues.`,
          }),
        );
      }
      return item(
        providerAuth({
          status: "unauthenticated",
          detail: INSTALL_HINT,
        }),
      );
    }

    const answer = yield* probeHost(targetHost);
    const hasSavedToken = settings.tokens[targetHost] !== undefined;
    const envToken = GiteeCredentials.environmentToken(targetHost, environment);
    if (Result.isSuccess(answer)) {
      const detail = hasSavedToken
        ? "Using the token saved in Settings."
        : envToken !== null
          ? `Using ${envToken.variable} from the server environment.`
          : undefined;
      return item(
        providerAuth({
          status: "authenticated",
          host: targetHost,
          account: answer.success.login,
          ...(detail ? { detail } : {}),
        }),
      );
    }
    if (answer.failure.reason === "unauthenticated") {
      return item(
        providerAuth({
          status: "unauthenticated",
          host: targetHost,
          detail: hasSavedToken
            ? "Gitee refused the token saved in Settings. Replace or remove it in Settings → Source control & issues."
            : envToken !== null
              ? `Gitee refused the token in ${envToken.variable}. Replace or unset it on the server.`
              : answer.failure.detail,
        }),
      );
    }
    return item(
      providerAuth({
        status: "unknown",
        host: targetHost,
        detail: `Could not verify ${targetHost}: ${answer.failure.detail}`,
      }),
    );
  });

  return {
    type: "managed-cli",
    kind: KIND,
    label: LABEL,
    installHint: INSTALL_HINT,
    probe,
    refineUnknownRemote: Effect.fn("GiteeSourceControlProvider.refineUnknownRemote")(
      function* (input) {
        const remote = parseGitRemoteHost(input.context.remoteUrl);
        if (!remote) return null;
        const configured = yield* credentials.configuredHosts;
        const matched = configured.some((host) => {
          const hostname = URL.parse(`https://${host}`)?.hostname.toLowerCase();
          return host === remote.host || hostname === remote.hostname;
        });
        if (!matched) return null;
        return {
          kind: KIND,
          name: "Gitee Enterprise",
          baseUrl: /^https?:/iu.test(remote.remoteUrl)
            ? new URL(remote.remoteUrl).origin
            : `https://${remote.host}`,
        };
      },
    ),
  } satisfies SourceControlManagedCliDiscoverySpec;
});
