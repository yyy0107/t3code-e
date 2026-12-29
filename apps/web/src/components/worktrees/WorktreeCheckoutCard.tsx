import { useAtomValue } from "@effect/atom-react";
import type { WorktreesOverviewCheckout } from "@t3tools/client-runtime/state/worktrees-overview";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { part, plural, T, useGT } from "gt-react";
import {
  ChevronDownIcon,
  ChevronRightIcon,
  FolderGit2Icon,
  GitBranchIcon,
  GitForkIcon,
  PlusIcon,
  Trash2Icon,
  TriangleAlertIcon,
} from "lucide-react";
import { useState } from "react";

import { observeIntersection } from "~/lib/observeIntersection";
import { cn } from "~/lib/utils";
import { useEnvironmentQuery } from "~/state/query";
import { useEnvironmentScope } from "~/state/session";
import { vcsEnvironment } from "~/state/vcs";
import { resolveExternalWebLinkHref } from "../chat/externalLinkContextMenu";
import { PULL_REQUEST_STATE_PRESENTATION } from "../pullRequest/pullRequestIcons";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { RemoveWorktreeDialog } from "./RemoveWorktreeDialog";
import { WorktreeAgentRow } from "./WorktreeAgentRow";

export function WorktreeCheckoutCard({
  checkout,
  cwd,
  focused,
  listed,
  panelRef,
  onStart,
}: {
  checkout: WorktreesOverviewCheckout;
  cwd: string;
  focused: boolean;
  listed: boolean;
  panelRef: ScopedThreadRef | null;
  onStart: (checkout: WorktreesOverviewCheckout) => void;
}) {
  const gt = useGT();
  const [visible, setVisible] = useState(() => typeof IntersectionObserver === "undefined");
  const [settledOpen, setSettledOpen] = useState(false);
  const [removing, setRemoving] = useState(false);
  const {
    environmentId,
    path,
    isMain,
    existsOnDisk,
    isIdleWorktree,
    runningAgentCount,
    activeAgentCount,
    settledAgents,
  } = checkout;
  const canRemove = useAtomValue(vcsEnvironment.removeWorktree.permissionAtom(environmentId));
  const canStart = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const { data: status, error } = useEnvironmentQuery(
    (visible || removing) && existsOnDisk
      ? vcsEnvironment.status({ environmentId, input: { cwd: path, omitWorkingTreeFiles: true } })
      : null,
  );
  const missing = listed && !existsOnDisk;
  const dirty = status?.hasWorkingTreeChanges;
  const count = status?.workingTree.fileCount;
  const branch = status?.refName ?? checkout.branch;
  const start = () => onStart(branch === checkout.branch ? checkout : { ...checkout, branch });
  const runningTogether = checkout.contentionLevel === "running";
  const removeLabel =
    runningAgentCount > 0
      ? gt`Stop running agents before removing this worktree.`
      : checkout.boundThreadCount > 0
        ? gt`Delete threads bound to this worktree before removing it.`
        : gt`Remove worktree`;
  return (
    <article
      ref={(element) => {
        if (!element) return;
        if (focused) element.scrollIntoView({ block: "center" });
        return observeIntersection(element, (entry) => setVisible(entry.isIntersecting));
      }}
      className={cn(
        "min-w-0 rounded-xl border bg-card text-card-foreground shadow-xs/5",
        focused ? "border-primary ring-2 ring-primary/25" : "border-border/80",
      )}
    >
      <div className="space-y-2 p-3">
        <div className="flex items-center gap-2">
          {isMain ? (
            <FolderGit2Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
          ) : (
            <GitForkIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
          )}
          <h3 className="min-w-0 flex-1 truncate text-sm font-semibold" dir="ltr">
            {checkout.displayName}
          </h3>
          {!isMain && (
            <Badge size="sm" variant={missing ? "warning" : "secondary"}>
              {missing ? gt`Not on disk` : gt`Worktree`}
            </Badge>
          )}
          {!isIdleWorktree && (
            <Button
              size="xs"
              variant="outline"
              disabled={!canStart || !existsOnDisk}
              onClick={start}
            >
              <PlusIcon aria-hidden />
              <T>New thread</T>
            </Button>
          )}
          {!isMain && !checkout.isGitPrimary && canRemove && !isIdleWorktree && (
            <SharedTooltipTrigger label={removeLabel} render={<span className="inline-flex" />}>
              <Button
                size="icon-xs"
                variant="ghost-destructive"
                aria-label={gt`Remove worktree`}
                disabled={!checkout.canSafelyRemove}
                onClick={() => setRemoving(true)}
              >
                <Trash2Icon aria-hidden />
              </Button>
            </SharedTooltipTrigger>
          )}
        </div>
        <SharedTooltipTrigger
          selectable
          label={<span dir="ltr">{path}</span>}
          render={<p dir="ltr" className="truncate font-mono text-2xs text-muted-foreground" />}
        >
          {path}
        </SharedTooltipTrigger>
        <div className="flex min-w-0 flex-wrap items-center gap-1.5 text-xs">
          {checkout.isDetached ? (
            <Badge variant="outline">
              <T>Detached HEAD</T> {checkout.headSha?.slice(0, 7)}
            </Badge>
          ) : (
            branch && (
              <Badge variant="outline">
                <GitBranchIcon aria-hidden />
                <SharedTooltipTrigger
                  label={<span dir="ltr">{branch}</span>}
                  render={<span dir="ltr" className="max-w-48 truncate font-mono" />}
                >
                  {branch}
                </SharedTooltipTrigger>
              </Badge>
            )
          )}
          {dirty && (
            <Badge variant="warning">
              {count !== undefined ? (
                gt`${plural({ count }, { one: part`${{ count }} changed file`, other: part`${{ count }} changed files` })}`
              ) : (
                <span dir="ltr">
                  +{status.workingTree.insertions} −{status.workingTree.deletions}
                </span>
              )}
            </Badge>
          )}
          {status && (status.aheadCount > 0 || status.behindCount > 0) && (
            <span dir="ltr" className="text-muted-foreground tabular-nums">
              ↑{status.aheadCount} ↓{status.behindCount}
            </span>
          )}
          {error && (
            <SharedTooltipTrigger label={error} render={<span className="text-muted-foreground" />}>
              <T>Status unavailable</T>
            </SharedTooltipTrigger>
          )}
          {checkout.linkedPullRequests.map((pr) => {
            const href = resolveExternalWebLinkHref(pr.url);
            const { Icon } =
              PULL_REQUEST_STATE_PRESENTATION[pr.isDraft ? "draft" : (pr.state ?? "open")];
            return (
              href && (
                <SharedTooltipTrigger
                  key={pr.key}
                  label={pr.title ?? pr.repository}
                  render={
                    <Badge
                      variant={pr.state === "open" ? "success" : "secondary"}
                      render={
                        <a
                          href={href}
                          target="_blank"
                          rel="noopener noreferrer"
                          aria-label={pr.title ?? pr.repository}
                        />
                      }
                    />
                  }
                >
                  <Icon aria-hidden />#{pr.number}
                </SharedTooltipTrigger>
              )
            );
          })}
        </div>
        {checkout.hasSharedCheckoutContention && (
          <Badge variant={runningTogether ? "error" : "warning"}>
            <TriangleAlertIcon aria-hidden />
            {runningTogether
              ? gt`${{ count: runningAgentCount }} running in the same checkout`
              : gt`${{ count: activeAgentCount }} agents sharing this checkout`}
          </Badge>
        )}
      </div>
      <div className="border-t border-border/60 px-2 py-1">
        {checkout.activeAgents.length > 0 ? (
          <ul>
            {checkout.activeAgents.map((row) => (
              <WorktreeAgentRow key={row.thread.id} row={row} panelRef={panelRef} />
            ))}
          </ul>
        ) : (
          checkout.activeAgentCount === 0 && (
            <div className="flex flex-wrap items-center gap-1 px-1 py-2">
              <span className="me-auto text-xs text-muted-foreground">
                <T>No active agents</T>
              </span>
              {isIdleWorktree && (
                <div className="flex flex-wrap items-center gap-1">
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={!canStart || !existsOnDisk}
                    onClick={start}
                  >
                    <PlusIcon aria-hidden />
                    <T>Start thread here</T>
                  </Button>
                  {canRemove && !checkout.isGitPrimary && (
                    <SharedTooltipTrigger
                      label={removeLabel}
                      render={<span className="inline-flex" />}
                    >
                      <Button
                        size="xs"
                        variant="ghost-destructive"
                        disabled={!checkout.canSafelyRemove}
                        onClick={() => setRemoving(true)}
                      >
                        <Trash2Icon aria-hidden />
                        <T>Remove</T>
                      </Button>
                    </SharedTooltipTrigger>
                  )}
                </div>
              )}
            </div>
          )
        )}
        {settledAgents.length > 0 && (
          <>
            <Button
              size="xs"
              variant="ghost-muted"
              aria-expanded={settledOpen}
              onClick={() => setSettledOpen(!settledOpen)}
            >
              {settledOpen ? <ChevronDownIcon aria-hidden /> : <ChevronRightIcon aria-hidden />}
              {gt`+${{ count: settledAgents.length }} settled`}
            </Button>
            {settledOpen && (
              <ul>
                {settledAgents.map((row) => (
                  <WorktreeAgentRow key={row.thread.id} row={row} panelRef={panelRef} />
                ))}
              </ul>
            )}
          </>
        )}
      </div>
      {removing && (
        <RemoveWorktreeDialog
          checkout={checkout}
          cwd={cwd}
          dirty={dirty}
          canRemove={canRemove}
          onClose={() => setRemoving(false)}
        />
      )}
    </article>
  );
}
