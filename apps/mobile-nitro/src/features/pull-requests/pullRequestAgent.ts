import { useLayoutEffect, useRef, useState } from "react";
import { checkDraftChoices, type CheckIntent } from "@t3tools/client-runtime/pull-request-checks";
import { useAtomValue } from "@effect/atom-react";
import {
  appendPullRequestAgentPrompt,
  checkDraftForThread,
  checkDraftMessage,
  checkHelperAction,
  prepareCheckDraft,
  pullRequestMetadata,
  type PullRequestHelperAction,
  type PullRequestPromptRequest,
  pullRequestAgentThread,
  pullRequestComposerContext,
  type PullRequestAgentTask,
} from "@t3tools/client-runtime/pull-request-agent-tasks";
import { sourceControlClients } from "@t3tools/client-runtime/source-control-clients";
import { visibleLinkedThreads } from "@t3tools/client-runtime/state/threads";
import { threadPullRequestLinkMode } from "@t3tools/client-runtime/thread-pull-request-compatibility";
import { normalizeThreadPullRequestKey } from "@t3tools/client-runtime/thread-pull-requests";
import {
  AuthOrchestrationReadScope,
  AuthOrchestrationOperateScope,
  AuthSourceControlWriteScope,
} from "@t3tools/contracts/auth";
import type {
  PullRequestDetail,
  PullRequestLinkedThreadsResult,
} from "@t3tools/contracts/pullRequest";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { msg, select } from "gt-i18n";
import { type StackNavigationProp, useNavigation } from "nitro-ui-navigation";

import { m as mNow, type MessageResolver, useMessages } from "../../i18n/messages.ts";
import { randomUUID } from "../../platform/native.ts";
import type { DetailRoutes } from "../../routes.ts";
import { pullRequests } from "../../state/forge.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { readDraftAttachments } from "../../state/composerAttachments.ts";
import { waitForComposerDraftsLoaded } from "../../state/composerDrafts.ts";
import {
  beginNewChatFromPullRequest,
  newChatDraftAtom,
  pullRequestChatDraft,
} from "../../state/newChat.ts";
import {
  addPullRequestContext,
  readPendingReviewComments,
  removeReviewComment,
  reviewCommentsInFlight,
  waitForReviewCommentsLoaded,
} from "../../state/reviewComments.ts";
import {
  serverEnvironment,
  useEnvironmentScope,
  useEnvironmentScopeDenied,
} from "../../state/server.ts";
import { environmentProjects, environmentThreadShells } from "../../state/threads.ts";
import { alert, chooseOption } from "../../ui/uikit.ts";
import { editableThreadDraft, queueComposerDraft } from "../thread/Composer.tsx";
import { changeRequestTerm, changeRequestTermKind } from "./pullRequestActions.ts";
import { pullRequestTarget, type PullRequestParams } from "./pullRequestDiff.ts";
import { usePullRequestConnected } from "./pullRequestPermissions.ts";

export type LinkedThread = PullRequestLinkedThreadsResult["threads"][number];

const NO_THREADS = Atom.make(AsyncResult.initial<PullRequestLinkedThreadsResult, never>(false));

/** apps/mobile's pullRequestAgentActions. */
export function pullRequestAgentActions(
  pr: PullRequestDetail,
  canWatch: boolean,
  resolve: MessageResolver,
) {
  const term = changeRequestTermKind(changeRequestTerm(pr.provider));
  return [
    {
      task: "ask",
      title: resolve(msg("Ask a question")),
      icon: "bubble.left.and.text.bubble.right",
      disabled: false,
    },
    {
      task: "explain",
      title: resolve(
        msg`Explain this ${select({ term }, { mr: "MR", cr: "change request", other: "PR" })}`,
      ),
      icon: "book",
      disabled: false,
    },
    {
      task: "feedback",
      title: resolve(msg("Address feedback")),
      icon: "wrench.and.screwdriver",
      disabled: pr.state !== "open",
    },
    {
      task: "conflicts",
      title: resolve(msg("Resolve conflicts")),
      icon: "arrow.triangle.branch",
      disabled: pr.state !== "open" || pr.mergeability !== "conflicting",
    },
    {
      task: "watch",
      title: resolve(
        msg`Watch ${select({ term }, { mr: "MR", cr: "change request", other: "PR" })}`,
      ),
      icon: "eye",
      disabled: pr.state !== "open" || !canWatch,
    },
  ] as const;
}

/**
 * apps/mobile's usePullRequestThreads and usePullRequestAgentActions: the threads linked to the
 * pull request, and helpers that open one of them (or a new thread in the PR's worktree) with the
 * PR as context and the helper's prompt in the composer.
 */
export function usePullRequestAgent(params: PullRequestParams, pr: PullRequestDetail | null) {
  const navigation = useNavigation<StackNavigationProp<DetailRoutes>>();
  const m = useMessages();
  const target = pullRequestTarget(params);
  const config = useAtomValue(serverEnvironment.configValueAtom(params.environmentId));
  const capabilities = config?.environment.capabilities;
  const supported = threadPullRequestLinkMode(capabilities) === "multiple";
  const parsed = pr ? sourceControlClients.parseChangeRequestUrl(pr.url)?.link : undefined;
  const relations = useAtomValue(
    pr && supported
      ? pullRequests.linkedThreads({
          ...target,
          input: { ...target.input, ...(parsed ? normalizeThreadPullRequestKey(parsed) : {}) },
        })
      : NO_THREADS,
  );
  const hiddenKeys = useAtomValue(environmentThreadShells.hiddenThreadKeysAtom);
  const hidingAnywhere = useAtomValue(environmentThreadShells.anyEnvironmentHidingAtom);
  const loadedThreadRefs = useAtomValue(
    environmentThreadShells.environmentThreadRefsAtom(params.environmentId),
  );
  const projects = useAtomValue(environmentProjects.projectsAtom);
  const threads = visibleLinkedThreads(
    AsyncResult.getOrElse(relations, () => null)?.threads ?? [],
    params.environmentId,
    loadedThreadRefs,
    hiddenKeys,
    hidingAnywhere,
  );
  const connected = usePullRequestConnected(params.environmentId);
  const canOperate = useEnvironmentScope(params.environmentId, AuthOrchestrationOperateScope);
  const canCheckout = useEnvironmentScope(params.environmentId, AuthSourceControlWriteScope);
  const canAsk = !connected || canOperate;
  const canWatch = capabilities?.threadPullRequestWatch === true;
  const loading = connected && relations.waiting && threads.length === 0;
  const pending = useRef(false);
  const [busy, setBusy] = useState(false);
  const disabled = pr === null || loading || busy;
  const canRead = useEnvironmentScope(params.environmentId, AuthOrchestrationReadScope);
  const deniedRead = useEnvironmentScopeDenied(params.environmentId, AuthOrchestrationReadScope);
  const deniedOperate = useEnvironmentScopeDenied(
    params.environmentId,
    AuthOrchestrationOperateScope,
  );
  const deniedCheckout = useEnvironmentScopeDenied(
    params.environmentId,
    AuthSourceControlWriteScope,
  );
  const canCheck = connected ? canRead && canOperate : !deniedRead && !deniedOperate;
  const latest = useRef<Parameters<typeof checkDraftForThread>[1]>(null);
  useLayoutEffect(() => {
    latest.current = {
      source: target,
      pr,
      threads,
      canCheck,
      canCheckout: connected ? canCheckout : !deniedCheckout,
    };
    return () => {
      latest.current = null;
    };
  });
  const checks = pr && canCheck ? checkDraftChoices(pr, target) : null;
  const checkAction = checkHelperAction();
  const actions = [
    ...(pr ? pullRequestAgentActions(pr, canWatch, m) : []),
    ...(checks ? [{ ...checkAction, title: m(checkAction.title) }] : []),
  ];

  const openThread = (thread: LinkedThread) =>
    navigation.push("Thread", {
      environmentId: params.environmentId,
      threadId: thread.id,
      title: thread.title || mNow(msg("Untitled thread")),
      subtitle:
        projects.find(
          (project) =>
            project.environmentId === params.environmentId && project.id === thread.projectId,
        )?.title ?? mNow(msg("Project")),
    });

  const askChecks = async (thread: LinkedThread | undefined, intent: CheckIntent) => {
    await Promise.all([waitForComposerDraftsLoaded(), waitForReviewCommentsLoaded()]);
    const current = latest.current;
    if (!navigation.isFocused() || !current?.pr) return;
    const ready = checkDraftForThread(intent, current, thread);
    const fail = (reason: Parameters<typeof checkDraftMessage>[0]) =>
      alert(mNow(msg("Couldn't open a thread")), mNow(checkDraftMessage(reason)));
    if (ready.kind === "unavailable") return fail(ready.reason);
    const draft = thread
      ? null
      : pullRequestChatDraft({
          environmentId: params.environmentId,
          projectId: params.projectId,
          pullRequestReference: current.pr.url,
        });
    const threadId = thread?.id ?? draft?.threadId;
    if (!threadId) return;
    const ref = { environmentId: params.environmentId, threadId };
    const existing = editableThreadDraft(ref);
    if (!existing || reviewCommentsInFlight(ref)) return fail("busy");
    const context = pullRequestComposerContext(pullRequestMetadata(current.pr), randomUUID());
    const next = prepareCheckDraft({
      draft: ready,
      target: [ref.environmentId, ref.threadId],
      text: existing.text,
      records: existing.records,
      context,
      pending: readPendingReviewComments(ref),
      reserved: readDraftAttachments(existing.key).length,
    });
    if (!next || (next.addContext && !addPullRequestContext(ref, context)))
      return fail("over-limit");
    try {
      queueComposerDraft(ref, next.text, "append");
    } catch (error) {
      if (next.addContext) removeReviewComment(ref, context.contextId);
      throw error;
    }
    next.remember();
    if (draft) {
      appAtomRegistry.set(newChatDraftAtom, draft);
      navigation.push("NewChat");
    } else if (thread) openThread(thread);
  };

  const ask = (thread: LinkedThread | undefined, task: PullRequestAgentTask) => {
    if (pr === null || !canAsk) return;
    const terminology = sourceControlClients.get(pr.provider).changeRequest;
    if (connected && thread === undefined && !canCheckout) {
      alert(
        mNow(msg("Couldn't open a thread")),
        mNow(
          msg`Starting work from this ${select({ term: changeRequestTermKind(changeRequestTerm(pr.provider)) }, { mr: "MR", cr: "change request", other: "PR" })} requires source control write access.`,
        ),
      );
      return;
    }
    const ref =
      thread === undefined
        ? {
            environmentId: params.environmentId,
            threadId: beginNewChatFromPullRequest({
              environmentId: params.environmentId,
              projectId: params.projectId,
              pullRequestReference: pr.url,
            }).threadId,
          }
        : { environmentId: params.environmentId, threadId: thread.id };
    const context = pullRequestComposerContext(pullRequestMetadata(pr), randomUUID());
    if (!addPullRequestContext(ref, context)) {
      alert(
        mNow(msg("Couldn't open a thread")),
        mNow(msg("Remove some context from this thread's draft, then try again.")),
      );
      return;
    }
    const prompt = appendPullRequestAgentPrompt("", task, terminology);
    if (prompt !== "") queueComposerDraft(ref, prompt);
    if (thread === undefined) navigation.push("NewChat");
    else openThread(thread);
  };

  /** Runs `task` in the picked thread (`"new"` for a new one), or the only one there is. */
  const start = (task: PullRequestPromptRequest, threadId?: string) => {
    if (disabled) return;
    const thread = pullRequestAgentThread(threads, threadId);
    if (threadId && threadId !== "new" && !thread) return;
    if (typeof task !== "string") return askChecks(thread, task);
    if (task === "ask" && thread && (!canAsk || thread.archivedAt)) {
      openThread(thread);
      return;
    }
    if (!canAsk || actions.find((action) => action.task === task)?.disabled) return;
    ask(thread?.archivedAt ? undefined : thread, task);
  };

  const chooseThread =
    threads.length > 1 || threads.some((thread) => thread.settled || thread.archivedAt);

  /** Asks which thread to run `task` in when there is a choice, as apps/mobile's submenu does. */
  const pick = async (task: PullRequestPromptRequest) => {
    if (disabled) return;
    if (!chooseThread) {
      return start(task);
    }
    const options = [
      ...(canAsk ? [{ id: "new", title: mNow(msg("Start a new thread")) }] : []),
      ...threads
        .filter((thread) => task === "ask" || !thread.archivedAt)
        .map((thread) => {
          const title = thread.title || mNow(msg("Untitled thread"));
          return {
            id: thread.id as string,
            title: thread.archivedAt
              ? mNow(msg`${{ title }} · Archived`)
              : thread.settled
                ? mNow(msg`${{ title }} · Settled`)
                : title,
          };
        }),
    ];
    const index = await chooseOption(
      mNow(msg("Open thread")),
      options.map((option) => ({ title: option.title, selected: false })),
    );
    const picked = options[index];
    if (picked) return start(task, picked.id);
  };

  const choose = async (action: PullRequestHelperAction | CheckIntent) => {
    if (disabled || pending.current) return;
    const task = action === "checks" ? checks?.all : action;
    if (!task) return;
    pending.current = true;
    setBusy(true);
    try {
      await pick(task);
    } catch {
      alert(mNow(msg("Couldn't open a thread")), mNow(msg("Try again.")));
    } finally {
      pending.current = false;
      setBusy(false);
    }
  };
  return { threads, canAsk, canWatch, disabled, actions, checks, chooseThread, choose, openThread };
}
