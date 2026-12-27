import { useState } from "react";
import { checkDraftChoices, type CheckIntent } from "@t3tools/client-runtime/pull-request-checks";
import { msg, useMessages } from "gt-react-native";
import { Platform } from "react-native";
import type { PullRequestDetail } from "@t3tools/contracts/pullRequest";
import {
  pullRequestAgentThread,
  checkHelperAction,
  type PullRequestHelperAction,
} from "@t3tools/client-runtime/pull-request-agent-tasks";
import { pullRequestAgentActions, pullRequestAgentThreadActions } from "./pullRequestAgentTasks";
import { pullRequestTarget, type PullRequestParams } from "./usePullRequestDiff";
import { usePullRequestConnected } from "./usePullRequestConnected";
import { usePullRequestThreads } from "./usePullRequestThreads";

export function usePullRequestAgentActions(
  params: PullRequestParams,
  pr: PullRequestDetail | null,
  filePath?: string,
) {
  const m = useMessages();
  const links = usePullRequestThreads(params, pr, filePath);
  const connected = usePullRequestConnected(params.environmentId);
  const checks = pr && links.canCheck ? checkDraftChoices(pr, pullRequestTarget(params)) : null;
  const [menu, setMenu] = useState({ pr, revision: 0 });
  if (menu.pr !== pr) setMenu({ pr, revision: menu.revision + 1 });
  const checkAction = checkHelperAction();
  const actions = [
    ...(pr ? pullRequestAgentActions(pr, links.canWatch, m) : []),
    ...(checks ? [{ ...checkAction, title: m(checkAction.title) }] : []),
  ];
  const disabled = links.busy || !pr || (connected && links.isPending && !links.threads.length);
  const start = (task: PullRequestHelperAction, threadId?: string, intent = checks?.all) => {
    if (disabled) return;
    const thread = pullRequestAgentThread(links.threads, threadId);
    if (threadId && threadId !== "new" && !thread) return;
    if (task === "ask" && thread && (!links.canAsk || thread.archivedAt)) {
      links.openThread(thread);
      return;
    }
    if (!links.canAsk || actions.find((action) => action.task === task)?.disabled) return;
    if (task === "checks") {
      if (intent && !thread?.archivedAt) void links.ask(thread, intent);
      return;
    }
    void links.ask(thread?.archivedAt ? undefined : thread, task);
  };
  const chooseThread =
    links.threads.length > 1 || links.threads.some((thread) => thread.settled || thread.archivedAt);
  const token = (task: PullRequestHelperAction, row = "all") =>
    task === "checks" ? `checks-${menu.revision}-${row}` : task;
  const threadActions = (task: PullRequestHelperAction, row?: string) =>
    pullRequestAgentThreadActions(links.threads, task, links.canAsk, m, token(task, row));
  const menuAction = (task: PullRequestHelperAction, row?: string) => {
    const action = actions.find((action) => action.task === task);
    const items = threadActions(task, row);
    // Android supports only one submenu level beneath each helper action.
    const subactions =
      Platform.OS === "android"
        ? items.flatMap(
            (item) =>
              item.subactions?.map((child) => ({
                ...child,
                title: m(msg`Settled: ${{ title: child.title }}`),
              })) ?? [item],
          )
        : items;
    return {
      id: token(task, row),
      title: action?.title ?? m(msg("Open thread")),
      image: action?.icon,
      attributes: { disabled: disabled || !links.canAsk || action?.disabled },
      ...(chooseThread ? { subactions } : {}),
    };
  };
  const select = (event: string, intent?: CheckIntent, row?: string) => {
    const action = actions.find(
      (action) =>
        event === token(action.task, row) || event.startsWith(`${token(action.task, row)}:`),
    );
    if (!action) return;
    const id = token(action.task, row);
    start(action.task, event === id ? undefined : event.slice(id.length + 1), intent);
  };
  return {
    ...links,
    checks,
    actions,
    disabled,
    chooseThread,
    start,
    threadActions,
    menuAction,
    select,
  };
}
