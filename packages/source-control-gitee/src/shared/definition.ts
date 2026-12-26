import { makeProviderSettingsSchema } from "@t3tools/contracts/settings";
import { SourceControlProviderKind } from "@t3tools/contracts/sourceControl";
import { canonicalRepositoryPath } from "@t3tools/shared/git";
import {
  buildCommitUrl,
  changeRequestUrlBelow,
  defineSourceControl,
  hostCredentialSettingsFields,
  isChangeRequestInProjectRepository,
  isChangeRequestOnProjectHost,
  parseChangeRequestPath,
  parseCommitPath,
  projectChangeRequestHost,
  remoteWebOrigin,
  repositoryUrlFromPagePath,
  type IssueLink,
} from "@t3tools/source-control-core/shared/definition";

import { giteeMediaUrl, giteeRawFileUrl, isGiteeHost } from "./giteeMedia.ts";
import { icon } from "./icon.ts";
import { giteeReferenceAutolinks } from "./referenceAutolinks.ts";

// Gitee shares `/owner/repo/pulls/<n>` with Forgejo/Gitea, so `parseChangeRequestUrl` only
// claims Gitee hostnames and the registry orders Gitee ahead of Forgejo.
const CHANGE_REQUEST_PATH = /^\/([^/]+\/[^/]+)\/pulls\/(\d+)(?:\/|$)/u;
const COMMIT_PATH = /^\/([^/]+\/[^/]+)\/(?:commit|pulls\/\d+\/commits)\/([0-9a-f]+)\/?$/iu;
// Gitee issue keys are base36 idents such as `I8ABCD` (not just positive integers).
const ISSUE_PATH = /^\/([^/]+\/[^/]+)\/issues\/([A-Za-z0-9]+)(?:\/|$)/u;
const REPOSITORY_PAGE_PATH = /^\/([^/]+\/[^/]+)\/(?:tree|blob|pulls|issues|commit)\/[^/]/u;

export const GITEE_HOST = "gitee.com";

const KIND = SourceControlProviderKind.make("gitee");

function isRepositoryPath(repository: string): boolean {
  const segments = repository.split("/");
  return (
    segments.length === 2 &&
    segments.every((segment) => /^[\w.-]+$/u.test(segment) && segment !== "." && segment !== "..")
  );
}

function parseGiteeIssuePath(url: URL): IssueLink | null {
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  const match = ISSUE_PATH.exec(url.pathname);
  const scope = match?.[1];
  const rawKey = match?.[2];
  if (!scope || !rawKey) return null;
  return {
    host: url.hostname.toLowerCase(),
    scope: canonicalRepositoryPath(scope),
    key: /^[0-9]+$/u.test(rawKey) ? rawKey : rawKey.toUpperCase(),
  };
}

function parseGiteeChangeRequestUrl(url: URL) {
  if (!isGiteeHost(url.hostname)) return null;
  const link = parseChangeRequestPath(url, CHANGE_REQUEST_PATH);
  return link === null ? null : url.port ? { ...link, authority: url.host.toLowerCase() } : link;
}

const changeRequestHeadRef = (number: number) => `refs/pull/${number}/head`;

export const settings = makeProviderSettingsSchema(hostCredentialSettingsFields);
export type GiteeSettings = typeof settings.Type;

export const definition = defineSourceControl({
  kind: KIND,
  label: "Gitee",
  pickerLabel: "Gitee",
  icon,
  searchKeywords: ["码云", "mayun", "gitee-enterprise"],
  credentials: {
    tokenEnvVar: "GITEE_TOKEN",
    tokenAccess: "read and write access to repositories, pull requests, and issues",
    newTokenUrl: (host) => `https://${host}/profile/personal_access_tokens`,
  },
  changeRequest: {
    shortLabel: "PR",
    shortLabelWithArticle: "a PR",
    singular: "pull request",
    plural: "pull requests",
  },
  repositoryPathHint: "owner/repo",
  publicHost: GITEE_HOST,
  publishDescription: GITEE_HOST,
  publishHost: (signedInHost) => signedInHost ?? GITEE_HOST,
  newRepositoryOwner: (account) => (account ? { owner: account } : null),
  defaultCloneTransport: "https",
  changeRequestUrl: ({ host, repository, number, remoteUrl, webUrl }) => {
    if (!Number.isSafeInteger(number) || number < 1) return null;
    if (webUrl) return changeRequestUrlBelow(webUrl, `pulls/${number}`);
    if (!isRepositoryPath(repository)) return null;
    try {
      return new URL(`/${repository}/pulls/${number}`, remoteWebOrigin(host, remoteUrl)).toString();
    } catch {
      return null;
    }
  },
  commitUrl: (input) =>
    isRepositoryPath(input.repository) ? buildCommitUrl(input, "commit") : null,
  parseCommitUrl: (url, known) =>
    known || isGiteeHost(url.hostname) ? parseCommitPath(url, COMMIT_PATH) : null,
  parseChangeRequestUrl: parseGiteeChangeRequestUrl,
  parseIssueUrl: (url, known) =>
    known || isGiteeHost(url.hostname) ? parseGiteeIssuePath(url) : null,
  repositoryUrlFromPage: (url, known) =>
    known || isGiteeHost(url.hostname)
      ? repositoryUrlFromPagePath(url, REPOSITORY_PAGE_PATH)
      : null,
  changeRequestUrlFromReferenceAutolink: (url) => {
    const parsed = parseGiteeChangeRequestUrl(url);
    return parsed === null ? null : `${parsed.repositoryUrl}/pulls/${parsed.number}`;
  },
  changeRequestActions: new Set(["merge", "ready", "draft", "close", "reopen"] as const),
  checkoutCommand: ({ number, repositoryUrl }) =>
    repositoryUrl
      ? `git fetch '${repositoryUrl.replaceAll("'", "'\\''")}' ${changeRequestHeadRef(number)} && git checkout -B pulls/${number} FETCH_HEAD`
      : null,
  authorProfileUrl: ({ login, isBot }, repositoryUrl) =>
    isBot === true ? null : new URL(`/${encodeURIComponent(login)}`, repositoryUrl).toString(),
  referenceAutolinks: giteeReferenceAutolinks,
  reviewSummaryRequired: () => false,
  checkoutCommandArgument: () => null,
  isChangeRequestReference: (value) => {
    try {
      return parseGiteeChangeRequestUrl(new URL(value)) !== null;
    } catch {
      return false;
    }
  },
  checkoutChangeRequestHost: () => null,
  changeRequestHeadRef,
  mediaUrl: giteeMediaUrl,
  rawFileUrl: giteeRawFileUrl,
  recognizeRemote: ({ remoteUrl, host, hostname }) =>
    hostname === GITEE_HOST || hostname.endsWith(`.${GITEE_HOST}`)
      ? { kind: KIND, name: "Gitee", baseUrl: `https://${GITEE_HOST}` }
      : hostname.split(".").includes("gitee")
        ? {
            kind: KIND,
            name: "Gitee Enterprise",
            baseUrl: /^https?:/iu.test(remoteUrl) ? new URL(remoteUrl).origin : `https://${host}`,
          }
        : null,
  isChangeRequestInRepository: (identity, link) =>
    isChangeRequestInProjectRepository(projectChangeRequestHost(identity, KIND), identity, link),
  canReadChangeRequestOnHost: (identity, link) =>
    isChangeRequestOnProjectHost(projectChangeRequestHost(identity, KIND), identity, link),
  settings,
});
