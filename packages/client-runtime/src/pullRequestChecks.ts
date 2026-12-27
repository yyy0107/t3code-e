import type { RepositoryIdentity } from "@t3tools/contracts/environment";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  PullRequestCheck,
  PullRequestChecks,
  PullRequestDetail,
  PullRequestRef,
} from "@t3tools/contracts/pullRequest";

import { sourceControlClients } from "./sourceControlClients.ts";

export function resolvePullRequestDetailChecks(
  detail: PullRequestDetail | null,
  checks: PullRequestChecks | null,
  checksAreNewer: boolean,
): PullRequestDetail | null {
  if (detail === null || checks === null) return detail;
  const newer =
    detail.observedAt !== undefined && checks.observedAt !== undefined
      ? checks.observedAt >= detail.observedAt
      : checksAreNewer;
  if (!newer) return detail;
  // Older servers omit the count. Their check rows can still confirm that nothing needs approval.
  const workflowApprovalsRequired =
    checks.workflowApprovalsRequired ??
    (detail.workflowApprovalsRequired !== undefined &&
    !checks.checks.some((check) => check.status === "action-required")
      ? 0
      : detail.workflowApprovalsRequired);
  return {
    ...detail,
    state: detail.state === "merged" ? "merged" : checks.state,
    checks: checks.checks,
    ...(workflowApprovalsRequired === undefined ? {} : { workflowApprovalsRequired }),
  };
}

/** Checks still running are worth a tighter poll than a settled head. */
export function pullRequestChecksRefreshIntervalMs(
  checks: ReadonlyArray<PullRequestCheck>,
): number {
  return checks.length === 0 ||
    checks.some((check) => check.status === "pending" || check.status === "action-required")
    ? 45_000
    : 60_000;
}

export function isFailingCheck(check: PullRequestCheck) {
  return check.placeholder !== true && (check.status === "failure" || check.status === "cancelled");
}

export interface CheckSource {
  readonly environmentId: EnvironmentId;
  readonly input: PullRequestRef;
}

type CheckOrigin = Pick<
  PullRequestDetail,
  | "provider"
  | "projectId"
  | "repository"
  | "number"
  | "url"
  | "headSha"
  | "headBranch"
  | "baseBranch"
  | "headRepositoryNameWithOwner"
> & { readonly environmentId: EnvironmentId; readonly host: string };

export interface CheckIntent {
  readonly task: "checks";
  readonly origin: CheckOrigin;
  readonly selection:
    | { readonly kind: "all" }
    | { readonly kind: "one"; readonly check: Pick<PullRequestCheck, "name" | "url" | "status"> };
}

function checkOrigin(
  pr: PullRequestDetail,
  { environmentId, input }: CheckSource,
): CheckOrigin | null {
  const {
    provider,
    projectId,
    repository,
    number,
    url,
    headSha,
    headBranch,
    baseBranch,
    headRepositoryNameWithOwner,
  } = pr;
  const link = sourceControlClients.parseChangeRequestUrl(url)?.link;
  const host = (input.host ?? link?.host)?.toLowerCase();
  if (
    !host ||
    projectId !== input.projectId ||
    number !== input.number ||
    repository.toLowerCase() !== input.repository.toLowerCase() ||
    (link &&
      (link.host.toLowerCase() !== host ||
        link.number !== number ||
        link.repository.toLowerCase() !== repository.toLowerCase()))
  )
    return null;
  return {
    environmentId,
    host,
    provider,
    projectId,
    repository,
    number,
    url,
    headSha,
    headBranch,
    baseBranch,
    headRepositoryNameWithOwner,
  };
}

export function matchesCheckRepository(
  intent: CheckIntent,
  identity: RepositoryIdentity | undefined | null,
) {
  if (!identity) return false;
  const { host, repository, provider } = intent.origin;
  const client = sourceControlClients.get(identity.provider ?? provider);
  return (
    (!identity.provider || identity.provider === provider) &&
    sourceControlClients.repositorySelector(identity)?.toLowerCase() === repository.toLowerCase() &&
    client.checkoutChangeRequestHost(identity)?.toLowerCase() === host
  );
}

/** ci_logs selects by case-insensitive name across every status, even successful runs. */
export function checkDraftChoices(pr: PullRequestDetail, source: CheckSource) {
  const origin = checkOrigin(pr, source);
  if (!origin || pr.state !== "open" || !pr.checks.some(isFailingCheck)) return null;
  const names = new Map<string, number>();
  const complete = !pr.checks.some((check) => check.placeholder);
  for (const check of pr.checks) {
    const name = check.name.toLowerCase();
    names.set(name, (names.get(name) ?? 0) + 1);
  }
  const all: CheckIntent = { task: "checks", origin, selection: { kind: "all" } };
  return {
    all,
    one(check: PullRequestCheck): CheckIntent | null {
      const { name, status, url } = check;
      if (
        !complete ||
        !isFailingCheck(check) ||
        name.trim() !== name ||
        names.get(name.toLowerCase()) !== 1 ||
        Array.from(name).length > 200
      )
        return null;
      return { task: "checks", origin, selection: { kind: "one", check: { name, status, url } } };
    },
  };
}

export function selectedChecks(
  intent: CheckIntent,
  latest: PullRequestDetail,
  source: CheckSource,
) {
  if (latest.state !== "open") return "closed";
  const current = checkOrigin(latest, source);
  const { origin, selection } = intent;
  if (
    !current ||
    (Object.keys(origin) as Array<keyof CheckOrigin>).some((key) => current[key] !== origin[key])
  )
    return "stale";
  if (selection.kind === "all") {
    const checks = latest.checks.filter(isFailingCheck);
    return checks.length ? checks : "empty";
  }
  const selected = selection.check;
  const matches = latest.checks.filter(
    (check) => check.name.toLowerCase() === selected.name.trim().toLowerCase(),
  );
  if (matches.length > 1 || latest.checks.some((check) => check.placeholder)) return "ambiguous";
  const [match] = matches;
  if (
    !match ||
    !isFailingCheck(match) ||
    match.name !== selected.name ||
    match.status !== selected.status ||
    match.url !== selected.url
  )
    return "stale";
  return matches;
}
