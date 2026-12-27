import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  buildCheckDraft,
  checkDraftMessage,
  prepareCheckDraft,
  pullRequestMetadata,
} from "@t3tools/client-runtime/pull-request-agent-tasks";
import {
  matchesCheckRepository,
  resolvePullRequestDetailChecks,
  type CheckIntent,
  type CheckSource,
} from "@t3tools/client-runtime/pull-request-checks";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthSourceControlWriteScope,
} from "@t3tools/contracts/auth";
import type { ScopedProjectRef } from "@t3tools/contracts/environment";
import type { GitPreparePullRequestThreadResult } from "@t3tools/contracts/git";
import type { PullRequestDetail } from "@t3tools/contracts/pullRequest";
import type { MessageResolver } from "~/i18n/messages";
import {
  composerTargetKey,
  useComposerDraftStore,
  type ComposerThreadTarget,
} from "~/composerDraftStore";
import { buildMessageContext, reviewCommentContextRecord } from "~/lib/composerContextRecords";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { hasActiveVoiceInput } from "~/speech/voiceInputSession";
import { readProject, readThreadShell } from "~/state/entities";
import {
  newestPullRequestSummary,
  pullRequestEnvironment,
  sharedPullRequestSummaryAtom,
} from "~/state/pullRequests";
import { readEnvironmentScope } from "~/state/session";
import { draftSendState } from "../chat/chatViewSend";
import { isEditingQueuedRun } from "../chat/useQueuedRunEdit";
import { toastManager } from "../ui/toast";
import { buildPullRequestContext } from "./pullRequestDetail.logic";

export interface CheckHandoff {
  readonly intent: CheckIntent;
  readonly source: CheckSource;
  readonly project: ScopedProjectRef;
}

// Never initiate a detail, activity or checks fetch to compose a message.
function loadedDetail({ environmentId, input }: CheckSource) {
  const detail = pullRequestEnvironment.detail({
    environmentId,
    input: { ...input, allowStale: false },
  });
  const checks = pullRequestEnvironment.checks({ environmentId, input });
  const nodes = appAtomRegistry.getNodes();
  const result = nodes.has(detail) ? appAtomRegistry.get(detail) : null;
  if (result?._tag !== "Success") return null;
  const update = nodes.has(checks) ? appAtomRegistry.get(checks) : null;
  const latest =
    update?._tag === "Success"
      ? resolvePullRequestDetailChecks(
          result.value,
          update.value,
          update.timestamp >= result.timestamp,
        )
      : result.value;
  const summary = sharedPullRequestSummaryAtom(environmentId, input, true);
  if (latest && nodes.has(summary)) {
    const observed = newestPullRequestSummary(latest, appAtomRegistry.get(summary));
    if (
      observed &&
      (observed.state !== "open" ||
        observed.headBranch !== latest.headBranch ||
        observed.baseBranch !== latest.baseBranch ||
        (observed.checksState !== undefined && observed.checksState !== "failing"))
    )
      return null;
  }
  return latest;
}

export function checkTargetAvailable(
  task: CheckHandoff,
  target: ComposerThreadTarget,
  checkout: boolean,
) {
  const { source, project, intent } = task;
  const session =
    typeof target === "string" ? useComposerDraftStore.getState().getDraftSession(target) : null;
  const thread = typeof target === "string" ? null : readThreadShell(target);
  const destination = session ?? thread;
  return (
    destination !== null &&
    !session?.promotedTo &&
    !thread?.archivedAt &&
    destination.environmentId === project.environmentId &&
    destination.projectId === project.projectId &&
    readEnvironmentScope(source.environmentId, AuthOrchestrationReadScope) &&
    readEnvironmentScope(project.environmentId, AuthOrchestrationOperateScope) &&
    (!checkout || readEnvironmentScope(project.environmentId, AuthSourceControlWriteScope)) &&
    matchesCheckRepository(intent, readProject(project)?.repositoryIdentity)
  );
}

export function checkFailure(
  m: MessageResolver,
  reason: Parameters<typeof checkDraftMessage>[0],
  toastId?: string,
) {
  const failure = { type: "error", title: m(checkDraftMessage(reason)) } as const;
  if (toastId) toastManager.update(toastId, failure);
  else toastManager.add(failure);
}

export function writeCheckHandoff(
  task: CheckHandoff,
  target: ComposerThreadTarget,
  m: MessageResolver,
  options:
    | { readonly detail: PullRequestDetail }
    | { readonly checkout: GitPreparePullRequestThreadResult; readonly toastId: string },
) {
  const fail = (reason: Parameters<typeof checkDraftMessage>[0]) =>
    checkFailure(m, reason, "toastId" in options ? options.toastId : undefined);
  const { intent, source, project } = task;
  const store = useComposerDraftStore.getState();
  const session = typeof target === "string" ? store.getDraftSession(target) : null;
  if (!checkTargetAvailable(task, target, "checkout" in options)) return fail("stale");
  if ("checkout" in options) {
    const { pullRequest, isOnPullRequestHead, branch } = options.checkout;
    if (
      !isOnPullRequestHead ||
      session?.checkoutPullRequest?.url !== intent.origin.url ||
      session.branch !== branch ||
      pullRequest.state !== "open" ||
      pullRequest.url !== intent.origin.url ||
      pullRequest.number !== intent.origin.number ||
      pullRequest.headBranch !== intent.origin.headBranch ||
      pullRequest.baseBranch !== intent.origin.baseBranch
    )
      return fail("stale");
  }
  const ref = typeof target === "string" ? session : target;
  if (
    !ref ||
    isEditingQueuedRun(ref) ||
    draftSendState(scopedThreadKey(ref)).sendInFlight.current ||
    hasActiveVoiceInput(composerTargetKey(target))
  )
    return fail("busy");
  const latest = "detail" in options ? options.detail : loadedDetail(source);
  if (!latest) return fail("stale");
  const draft = buildCheckDraft(intent, latest, source);
  if (draft.kind === "unavailable") return fail(draft.reason);
  const existing = store.getComposerDraft(target);
  const comment = buildPullRequestContext(pullRequestMetadata(latest));
  const records =
    existing &&
    buildMessageContext({
      ...existing,
      attachments: [...existing.images, ...existing.files].map((attachment) => ({
        attachment,
        attachmentId: attachment.id,
      })),
    })?.records;
  const next = prepareCheckDraft({
    draft,
    target: [project.environmentId, project.projectId, composerTargetKey(target)],
    text: existing?.prompt ?? "",
    records: records ?? [],
    context: reviewCommentContextRecord(comment),
  });
  if (!next) return fail("over-limit");
  const comments = existing?.reviewComments ?? [];
  store.setReviewComments(target, next.addContext ? [...comments, comment] : comments, next.text);
  next.remember();
  return true;
}
