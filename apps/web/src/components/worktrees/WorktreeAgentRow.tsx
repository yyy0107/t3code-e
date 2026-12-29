import { useAtomValue } from "@effect/atom-react";
import { Link, useNavigate } from "@tanstack/react-router";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { resolveThreadWorkingStartedAt } from "@t3tools/client-runtime/state/models";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { attentionReasonLabels } from "@t3tools/client-runtime/state/thread-status";
import type { WorktreesOverviewAgentRow } from "@t3tools/client-runtime/state/worktrees-overview";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { T, useGT, useMessages, Var } from "gt-react";
import {
  ArrowLeftIcon,
  Columns2Icon,
  EllipsisIcon,
  PictureInPicture2Icon,
  SquareIcon,
} from "lucide-react";
import { useState } from "react";

import { openSideThread } from "~/lib/sideChatPane";
import { providersIgnoringCheckedAtAtom } from "~/state/server";
import { useEnvironmentScope } from "~/state/session";
import { threadEnvironment } from "~/state/threads";
import { useOrchestrationCommand } from "~/state/use-orchestration-command";
import { textDirection } from "~/textDirection";
import { popOutThread } from "~/threadPopoutActions";
import { threadPopoutsSupported, useThreadPopout } from "~/threadPopoutStore";
import { buildThreadRouteParams } from "~/threadRoutes";
import { AgentElapsed } from "../chat/AgentElapsed";
import { ThreadRelationshipIcon } from "../chat/ThreadRelationshipIcon";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { toastManager } from "../ui/toast";

export function WorktreeAgentRow({
  row,
  panelRef,
}: {
  row: WorktreesOverviewAgentRow;
  panelRef: ScopedThreadRef | null;
}) {
  const gt = useGT();
  const m = useMessages();
  const navigate = useNavigate();
  const { thread, originParent } = row;
  const { environmentId, title } = thread;
  const threadRef = scopeThreadRef(environmentId, thread.id);
  const provider = useAtomValue(providersIgnoringCheckedAtAtom(environmentId), (providers) =>
    providers.find((candidate) => candidate.instanceId === thread.providerInstanceId),
  );
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const interrupt = useOrchestrationCommand(threadEnvironment.interruptTurn, {
    reportFailure: false,
  });
  const [stopping, setStopping] = useState(false);
  const poppedOut = useThreadPopout(threadRef);
  const canPopOut = threadPopoutsSupported && !poppedOut;
  const canSplit =
    panelRef !== null &&
    panelRef.environmentId === environmentId &&
    panelRef.threadId !== thread.id &&
    !poppedOut;
  const open = (ref: ScopedThreadRef) => {
    void navigate({ to: "/$environmentId/$threadId", params: buildThreadRouteParams(ref) });
  };
  const stop = async () => {
    if (!canOperate || stopping || !row.isRunning) return;
    setStopping(true);
    const result = await interrupt({ environmentId, input: { threadId: thread.id } });
    setStopping(false);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      toastManager.add({
        type: "error",
        title: gt`Failed to stop thread`,
        description:
          thrownErrorMessage(squashAtomCommandFailure(result), m) ?? gt`An error occurred.`,
      });
    }
  };
  return (
    <li className="min-w-0">
      <div className="flex min-w-0 items-center gap-1 rounded-md px-1.5 hover:bg-muted/60 focus-within:bg-muted/60">
        <Link
          to="/$environmentId/$threadId"
          params={buildThreadRouteParams(threadRef)}
          className="flex min-w-0 flex-1 items-center gap-2 rounded-sm py-2 text-sm focus-visible:outline-ring"
        >
          <ThreadRelationshipIcon
            driver={provider?.driver}
            provider={provider}
            status={row.status}
          />
          <SharedTooltipTrigger
            label={<span dir={textDirection(title)}>{title}</span>}
            render={<span className="min-w-0 flex-1 truncate" dir={textDirection(title)} />}
          >
            {title}
          </SharedTooltipTrigger>
          {(row.hasUnseenCompletion || row.status === "unread") && (
            <span
              className="size-1.5 shrink-0 rounded-full bg-info"
              role="img"
              aria-label={gt`Unread`}
            />
          )}
          {row.isRunning && (
            <span className="shrink-0 text-xs text-muted-foreground">
              <span className="sr-only">
                <T>Running</T>
              </span>
              <AgentElapsed
                environmentId={environmentId}
                agent={{
                  status: "running",
                  startedAt:
                    resolveThreadWorkingStartedAt(thread) ??
                    thread.latestRun?.startedAt ??
                    thread.latestRun?.requestedAt ??
                    thread.updatedAt,
                  completedAt: null,
                }}
              />
            </span>
          )}
        </Link>
        {row.needsAttention && row.attentionReason && (
          <Badge
            variant={row.status === "error" ? "error" : "warning"}
            render={<button type="button" onClick={() => open(threadRef)} />}
          >
            {m(attentionReasonLabels[row.attentionReason])}
          </Badge>
        )}
        {row.isRunning && canOperate && (
          <SharedTooltipTrigger
            label={gt`Stop agent`}
            render={
              <Button
                variant="ghost-destructive"
                size="icon-xs"
                aria-label={gt`Stop agent`}
                disabled={stopping}
                onClick={() => void stop()}
              />
            }
          >
            <SquareIcon aria-hidden />
          </SharedTooltipTrigger>
        )}
        {(canSplit || canPopOut) && (
          <Menu>
            <MenuTrigger
              render={
                <Button variant="ghost-muted" size="icon-xs" aria-label={gt`Thread actions`} />
              }
            >
              <EllipsisIcon aria-hidden />
            </MenuTrigger>
            <MenuPopup align="end">
              {canSplit && (
                <MenuItem
                  onClick={() => {
                    const target = openSideThread({
                      threadRef,
                      panelRef,
                      intent: "panel",
                      navigate: open,
                    });
                    if (target === "panel") open(panelRef);
                  }}
                >
                  <Columns2Icon aria-hidden />
                  <T>Open in right panel</T>
                </MenuItem>
              )}
              {canPopOut && (
                <MenuItem onClick={() => popOutThread(threadRef, m)}>
                  <PictureInPicture2Icon aria-hidden />
                  <T>Open in pop-out</T>
                </MenuItem>
              )}
            </MenuPopup>
          </Menu>
        )}
      </div>
      {originParent && (
        <div className="ms-7 flex min-w-0 pb-1">
          <Badge
            variant="secondary"
            render={
              <button
                type="button"
                onClick={() =>
                  open(scopeThreadRef(originParent.environmentId, originParent.threadId))
                }
              />
            }
          >
            <ArrowLeftIcon aria-hidden />
            <SharedTooltipTrigger
              label={originParent.title}
              render={<span className="max-w-48 truncate" />}
            >
              <T>
                From{" "}
                <bdi dir={textDirection(originParent.title)}>
                  <Var>{originParent.title}</Var>
                </bdi>
              </T>
            </SharedTooltipTrigger>
          </Badge>
        </div>
      )}
      {row.sharedChildren.length > 0 && (
        <ul className="ms-3.5 border-s border-border ps-2">
          {row.sharedChildren.map((child) => (
            <WorktreeAgentRow key={child.thread.id} row={child} panelRef={panelRef} />
          ))}
        </ul>
      )}
    </li>
  );
}
