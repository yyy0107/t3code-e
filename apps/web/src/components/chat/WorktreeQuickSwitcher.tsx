import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import {
  buildProjectSiblingWorktrees,
  normalizeCheckoutPath,
  type WorktreesOverviewAgentStatus,
  type WorktreesOverviewSiblingAgentRow,
  type WorktreesOverviewSiblingCheckout,
} from "@t3tools/client-runtime/state/worktrees-overview";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { useNavigate } from "@tanstack/react-router";
import { part, plural, T, useGT, useMessages, Var } from "gt-react";
import {
  ArrowLeftIcon,
  ArrowUpRightIcon,
  BotIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  FolderGit2Icon,
  GitBranchIcon,
  PlusIcon,
} from "lucide-react";
import { memo, useState, type ReactNode } from "react";

import { useNewThreadHandler } from "~/hooks/useHandleNewThread";
import { useOwnerWindow } from "~/lib/ownerWindow";
import { useSnoozeWakeClock } from "../Sidebar.logic";
import { resolveThreadOpenRoute } from "~/lib/sideChatPane";
import { cn } from "~/lib/utils";
import {
  deriveProviderInstanceEntries,
  shouldShowInstanceBadge,
  type ProviderInstanceEntry,
} from "~/providerInstances";
import { readThreadShell, useQuietThreadShells } from "~/state/entities";
import { useEnvironmentProvidersIgnoringCheckedAt } from "~/state/environments";
import { useEnvironmentQuery } from "~/state/query";
import { useEnvironmentScope } from "~/state/session";
import { vcsEnvironment } from "~/state/vcs";
import { textDirection } from "~/textDirection";
import { buildThreadRouteParams } from "~/threadRoutes";
import { useUiStateStore } from "~/uiStateStore";
import { formatWorktreePathForDisplay } from "~/worktreeCleanup";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { Separator } from "../ui/separator";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Spinner } from "../ui/spinner";
import { ProviderInstanceIcon } from "./ProviderInstanceIcon";

export interface WorktreeQuickSwitcherProps {
  readonly activeProject: EnvironmentProject;
  readonly activeProjectName: string;
  readonly activeThreadId: ThreadId;
  readonly activeThreadBranch: string | null;
  readonly activeThreadWorktreePath: string | null;
  readonly canStartThread?: boolean;
}

const AGENT_STATUS_DOT_CLASS: Record<WorktreesOverviewAgentStatus, string> = {
  running: "bg-info",
  waiting: "bg-warning",
  attention: "bg-warning",
  error: "bg-destructive",
  unread: "bg-primary",
  idle: "bg-muted-foreground/40",
};

function agentStatusLabel(
  status: WorktreesOverviewAgentStatus,
  gt: ReturnType<typeof useGT>,
): string {
  switch (status) {
    case "running":
      return gt`Running`;
    case "waiting":
      return gt`Waiting for input`;
    case "attention":
      return gt`Needs attention`;
    case "error":
      return gt`Error`;
    case "unread":
      return gt`Unread`;
    case "idle":
      return gt`Idle`;
  }
}

function AgentRowItem({
  row,
  depth,
  providerEntryByInstanceId,
  allProviderEntries,
  onSelectThread,
}: {
  readonly row: WorktreesOverviewSiblingAgentRow;
  readonly depth: number;
  readonly providerEntryByInstanceId: ReadonlyMap<string, ProviderInstanceEntry>;
  readonly allProviderEntries: ReadonlyArray<ProviderInstanceEntry>;
  readonly onSelectThread: (environmentId: EnvironmentId, threadId: ThreadId) => void;
}) {
  const gt = useGT();
  const providerEntry = providerEntryByInstanceId.get(row.thread.modelSelection.instanceId) ?? null;
  const showBadge =
    providerEntry !== null && shouldShowInstanceBadge(providerEntry, allProviderEntries);
  const statusText = agentStatusLabel(row.status, gt);
  const originParent = row.originParent;

  return (
    <div className={cn("flex flex-col gap-0.5", depth > 0 && "pl-4")}>
      <button
        type="button"
        onClick={() => onSelectThread(row.thread.environmentId, row.thread.id)}
        aria-current={row.isCurrentThread ? "page" : undefined}
        className={cn(
          "group/agent-row flex w-full min-w-0 cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
          row.isCurrentThread
            ? "bg-accent/70 text-foreground"
            : "text-foreground/90 hover:bg-accent/50 hover:text-foreground",
        )}
      >
        <span className="inline-flex shrink-0 items-center justify-center">
          {providerEntry ? (
            <ProviderInstanceIcon
              driverKind={providerEntry.driverKind}
              displayName={providerEntry.displayName}
              accentColor={providerEntry.accentColor}
              acpRegistryAgentId={providerEntry.acpRegistryAgentId}
              acpRegistryIconUrl={providerEntry.acpRegistryIconUrl}
              showBadge={showBadge}
              size="compact"
            />
          ) : (
            <BotIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
          )}
        </span>
        <span
          className={cn("size-1.5 shrink-0 rounded-full", AGENT_STATUS_DOT_CLASS[row.status])}
          aria-hidden
        />
        <span dir={textDirection(row.thread.title)} className="min-w-0 flex-1 truncate font-medium">
          {row.thread.title}
        </span>
        <span className="sr-only">{statusText}</span>
        {row.isCurrentThread ? (
          <Badge size="sm" variant="secondary">
            <T context="indicator for the currently open thread">Current</T>
          </Badge>
        ) : row.status === "running" ||
          row.status === "waiting" ||
          row.status === "attention" ||
          row.status === "error" ? (
          <Badge
            size="sm"
            variant={
              row.status === "error" ? "error" : row.status === "running" ? "info" : "warning"
            }
          >
            {statusText}
          </Badge>
        ) : null}
      </button>
      {originParent !== null ? (
        <button
          type="button"
          onClick={() => onSelectThread(originParent.environmentId, originParent.threadId)}
          className="inline-flex max-w-full cursor-pointer items-center gap-1 self-start rounded-sm px-2 py-0.5 text-2xs text-muted-foreground transition-colors hover:bg-accent/40 hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        >
          <ArrowLeftIcon aria-hidden className="size-2.5 shrink-0" />
          <span className="truncate">
            <T>
              From{" "}
              <Var>
                <bdi dir={textDirection(originParent.title)}>{originParent.title}</bdi>
              </Var>
            </T>
          </span>
        </button>
      ) : null}
      {row.sharedChildren.length > 0 ? (
        <div className="flex flex-col gap-0.5">
          {row.sharedChildren.map((child) => (
            <AgentRowItem
              key={`${child.thread.environmentId}:${child.thread.id}`}
              row={child}
              depth={depth + 1}
              providerEntryByInstanceId={providerEntryByInstanceId}
              allProviderEntries={allProviderEntries}
              onSelectThread={onSelectThread}
            />
          ))}
        </div>
      ) : null}
    </div>
  );
}

function WorktreeQuickSwitcherContent({
  activeProject,
  activeProjectName,
  activeThreadId,
  activeThreadWorktreePath,
  canStartThread,
  onClose,
}: {
  readonly activeProject: EnvironmentProject;
  readonly activeProjectName: string;
  readonly activeThreadId: ThreadId;
  readonly activeThreadWorktreePath: string | null;
  readonly canStartThread: boolean;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const navigate = useNavigate();
  const ownerWindow = useOwnerWindow();
  const handleNewThread = useNewThreadHandler();
  const quietThreads = useQuietThreadShells();
  const now = useSnoozeWakeClock(quietThreads);
  const localVisits = useUiStateStore((state) => state.threadLastVisitedAtById);
  const [expandedSettledKeys, setExpandedSettledKeys] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const providersByEnvironment = useEnvironmentProvidersIgnoringCheckedAt();
  const providerEntries = deriveProviderInstanceEntries(
    providersByEnvironment.get(activeProject.environmentId) ?? [],
  );
  const providerEntryByInstanceId = new Map(
    providerEntries.map((entry) => [entry.instanceId, entry] as const),
  );

  // Lazy subscription: this component only mounts while the popover is open.
  const worktreesQuery = useEnvironmentQuery(
    vcsEnvironment.listWorktrees({
      environmentId: activeProject.environmentId,
      input: { cwd: activeProject.workspaceRoot },
    }),
  );

  const siblingResult = buildProjectSiblingWorktrees({
    project: activeProject,
    threads: quietThreads,
    diskWorktrees: worktreesQuery.data?.worktrees,
    currentThreadId: activeThreadId,
    currentWorktreePath: activeThreadWorktreePath,
    now: new Date(now).toISOString(),
    localVisits,
    resolve: m,
  });

  const toggleSettled = (checkoutKey: string) => {
    setExpandedSettledKeys((prev) => {
      const next = new Set(prev);
      if (next.has(checkoutKey)) next.delete(checkoutKey);
      else next.add(checkoutKey);
      return next;
    });
  };

  const totalCheckouts = siblingResult.checkouts.length;
  const totalActiveAgents = siblingResult.checkouts.reduce(
    (sum, checkout) => sum + checkout.activeAgentCount,
    0,
  );

  const handleSelectThread = (environmentId: EnvironmentId, threadId: ThreadId) => {
    onClose();
    const threadRef = scopeThreadRef(environmentId, threadId);
    const shell = readThreadShell(threadRef);
    const targetRef = resolveThreadOpenRoute(threadRef, shell, ownerWindow !== window);
    void navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(targetRef),
    });
  };

  const handleStartThreadInCheckout = (checkout: WorktreesOverviewSiblingCheckout) => {
    onClose();
    void handleNewThread(scopeProjectRef(activeProject.environmentId, activeProject.id), {
      branch: checkout.branch,
      worktreePath: checkout.isMain ? null : checkout.path,
      envMode: checkout.isMain ? "local" : "worktree",
      environmentSelection: "manual",
    });
  };

  const handleOpenWorktreesOverview = () => {
    onClose();
    void navigate({ to: "/worktrees" });
  };

  return (
    <div className="flex flex-col">
      <div className="flex items-center justify-between gap-2 px-3 py-2.5">
        <div className="flex min-w-0 flex-col gap-0.5">
          <span
            dir={textDirection(activeProjectName)}
            className="truncate font-medium text-foreground text-xs"
          >
            {activeProjectName}
          </span>
          <span className="text-2xs text-muted-foreground">
            {gt`${plural(
              { checkoutCount: totalCheckouts },
              {
                one: part`${{ checkoutCount: totalCheckouts }} checkout`,
                other: part`${{ checkoutCount: totalCheckouts }} checkouts`,
              },
            )} · ${plural(
              { agentCount: totalActiveAgents },
              {
                one: part`${{ agentCount: totalActiveAgents }} active agent`,
                other: part`${{ agentCount: totalActiveAgents }} active agents`,
              },
            )}`}
          </span>
        </div>
        {worktreesQuery.isPending && worktreesQuery.data === null ? (
          <Spinner size="xs" tone="muted" />
        ) : null}
      </div>
      <Separator />
      <div className="flex max-h-96 flex-col gap-2 overflow-y-auto p-2">
        {siblingResult.checkouts.map((checkout) => {
          const checkoutTitle = checkout.isMain
            ? formatWorktreePathForDisplay(checkout.path)
            : checkout.displayName;
          const showBranch = checkout.branch !== null && checkout.branch.trim().length > 0;
          const startThreadLabel = gt`New thread in ${{ checkout: checkout.displayName }}`;
          return (
            <section
              key={checkout.key}
              className={cn(
                "flex flex-col gap-1.5 rounded-md border p-2",
                checkout.isCurrentCheckout
                  ? "border-border bg-accent/30"
                  : "border-border/60 bg-background/40",
              )}
            >
              <div className="flex items-center justify-between gap-1.5">
                <div className="flex min-w-0 flex-1 items-center gap-1.5">
                  {checkout.isMain ? (
                    <GitBranchIcon
                      aria-hidden
                      className="size-3.5 shrink-0 text-muted-foreground"
                    />
                  ) : (
                    <FolderGit2Icon
                      aria-hidden
                      className="size-3.5 shrink-0 text-info-foreground"
                    />
                  )}
                  <Badge size="sm" variant={checkout.isMain ? "secondary" : "info"}>
                    {checkout.isMain ? (
                      <T context="main repository checkout, not a linked worktree">Local</T>
                    ) : (
                      <T context="linked git worktree checkout">Worktree</T>
                    )}
                  </Badge>
                  <SharedTooltipTrigger
                    side="top"
                    render={
                      <span
                        dir="ltr"
                        className="min-w-0 truncate font-medium text-foreground text-xs"
                      />
                    }
                    label={
                      <span dir="ltr" className="font-mono text-2xs">
                        {checkout.path}
                      </span>
                    }
                  >
                    {checkoutTitle}
                  </SharedTooltipTrigger>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  {checkout.hasSharedCheckoutContention ? (
                    <SharedTooltipTrigger
                      side="top"
                      render={<Badge size="sm" variant="warning" />}
                      label={gt`${plural(
                        { count: checkout.activeAgentCount },
                        {
                          one: part`${{ count: checkout.activeAgentCount }} active agent sharing this checkout`,
                          other: part`${{ count: checkout.activeAgentCount }} active agents sharing this checkout`,
                        },
                      )}`}
                    >
                      {gt`${plural(
                        { count: checkout.activeAgentCount },
                        {
                          one: part`${{ count: checkout.activeAgentCount }} agent`,
                          other: part`${{ count: checkout.activeAgentCount }} agents`,
                        },
                      )}`}
                    </SharedTooltipTrigger>
                  ) : null}
                  {canStartThread && checkout.existsOnDisk ? (
                    <SharedTooltipTrigger
                      side="top"
                      render={
                        <Button
                          size="icon-micro"
                          variant="ghost-muted"
                          aria-label={startThreadLabel}
                          onClick={() => handleStartThreadInCheckout(checkout)}
                        />
                      }
                      label={startThreadLabel}
                    >
                      <PlusIcon aria-hidden />
                    </SharedTooltipTrigger>
                  ) : null}
                </div>
              </div>
              {showBranch || checkout.isDetached ? (
                <div className="flex min-w-0 items-center gap-1 pl-0.5 text-2xs text-muted-foreground">
                  <GitBranchIcon aria-hidden className="size-3 shrink-0 opacity-70" />
                  {showBranch ? (
                    <span dir="ltr" className="min-w-0 truncate font-mono">
                      {checkout.branch}
                    </span>
                  ) : (
                    <span>
                      <T>Detached HEAD</T>
                    </span>
                  )}
                </div>
              ) : null}
              {checkout.activeAgents.length > 0 ? (
                <div className="flex flex-col gap-0.5 pt-0.5">
                  {checkout.activeAgents.map((row) => (
                    <AgentRowItem
                      key={`${row.thread.environmentId}:${row.thread.id}`}
                      row={row}
                      depth={0}
                      providerEntryByInstanceId={providerEntryByInstanceId}
                      allProviderEntries={providerEntries}
                      onSelectThread={handleSelectThread}
                    />
                  ))}
                </div>
              ) : canStartThread && checkout.existsOnDisk ? (
                <button
                  type="button"
                  onClick={() => handleStartThreadInCheckout(checkout)}
                  className="flex w-full cursor-pointer items-center gap-1.5 rounded-md px-2 py-1 text-left text-2xs text-muted-foreground transition-colors hover:bg-accent/50 hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                >
                  <PlusIcon aria-hidden className="size-3 shrink-0 opacity-70" />
                  <span className="truncate">
                    <T>No active agents. Start thread</T>
                  </span>
                </button>
              ) : (
                <div className="px-2 py-1 text-2xs text-muted-foreground">
                  <T>No active agents</T>
                </div>
              )}
              {checkout.settledAgents.length > 0 ? (
                <div className="flex flex-col gap-0.5 pt-0.5">
                  <button
                    type="button"
                    aria-expanded={expandedSettledKeys.has(checkout.key)}
                    onClick={() => toggleSettled(checkout.key)}
                    className="flex w-full cursor-pointer items-center gap-1 rounded-md px-1.5 py-0.5 text-left text-2xs text-muted-foreground transition-colors hover:bg-accent/40 hover:text-foreground"
                  >
                    {expandedSettledKeys.has(checkout.key) ? (
                      <ChevronDownIcon aria-hidden className="size-3 shrink-0" />
                    ) : (
                      <ChevronRightIcon aria-hidden className="size-3 shrink-0" />
                    )}
                    <span>{gt`+${{ count: checkout.settledAgents.length }} settled`}</span>
                  </button>
                  {expandedSettledKeys.has(checkout.key)
                    ? checkout.settledAgents.map((row) => (
                        <AgentRowItem
                          key={`${row.thread.environmentId}:${row.thread.id}`}
                          row={row}
                          depth={0}
                          providerEntryByInstanceId={providerEntryByInstanceId}
                          allProviderEntries={providerEntries}
                          onSelectThread={handleSelectThread}
                        />
                      ))
                    : null}
                </div>
              ) : null}
            </section>
          );
        })}
      </div>
      <Separator />
      <div className="flex flex-col p-1.5">
        <Button variant="ghost" size="xs" onClick={handleOpenWorktreesOverview}>
          <FolderGit2Icon aria-hidden />
          <span className="flex-1 text-left">
            <T>Open Worktrees overview</T>
          </span>
          <ArrowUpRightIcon aria-hidden />
        </Button>
      </div>
    </div>
  );
}

export const WorktreeQuickSwitcher = memo(function WorktreeQuickSwitcher({
  activeProject,
  activeProjectName,
  activeThreadId,
  activeThreadBranch,
  activeThreadWorktreePath,
  canStartThread,
}: WorktreeQuickSwitcherProps) {
  const gt = useGT();
  const m = useMessages();
  const [open, setOpen] = useState(false);
  const quietThreads = useQuietThreadShells();
  const now = useSnoozeWakeClock(quietThreads);
  const canOperate = useEnvironmentScope(
    activeProject.environmentId,
    AuthOrchestrationOperateScope,
  );
  const effectiveCanStartThread = (canStartThread ?? true) && canOperate;

  const trimmedBranch = activeThreadBranch?.trim() || null;
  const trimmedWorktreePath = activeThreadWorktreePath?.trim() || null;
  if (trimmedWorktreePath === null && trimmedBranch === null) {
    return null;
  }

  const normalizedWorktreePath =
    trimmedWorktreePath !== null ? normalizeCheckoutPath(trimmedWorktreePath) : null;
  const normalizedWorkspaceRoot = normalizeCheckoutPath(activeProject.workspaceRoot);
  const isLinkedWorktree =
    normalizedWorktreePath !== null && normalizedWorktreePath !== normalizedWorkspaceRoot;

  // Derive shared-checkout contention from in-memory threads with zero extra RPCs while closed.
  const storeSummary = buildProjectSiblingWorktrees({
    project: activeProject,
    threads: quietThreads,
    currentThreadId: activeThreadId,
    currentWorktreePath: trimmedWorktreePath,
    now: new Date(now).toISOString(),
    resolve: m,
  });
  const currentCheckout =
    storeSummary.checkouts.find((checkout) => checkout.isCurrentCheckout) ?? null;
  const hasContention = currentCheckout?.hasSharedCheckoutContention === true;
  const contentionCount = currentCheckout?.activeAgentCount ?? 0;

  const worktreeDirName =
    isLinkedWorktree && trimmedWorktreePath !== null
      ? formatWorktreePathForDisplay(trimmedWorktreePath)
      : null;
  const primaryLabel =
    trimmedBranch ?? worktreeDirName ?? formatWorktreePathForDisplay(activeProject.workspaceRoot);
  const showWorktreeDirHint =
    isLinkedWorktree &&
    trimmedBranch !== null &&
    worktreeDirName !== null &&
    worktreeDirName !== trimmedBranch;

  const checkoutPath =
    isLinkedWorktree && trimmedWorktreePath !== null
      ? trimmedWorktreePath
      : activeProject.workspaceRoot;

  const contentionDescription = hasContention
    ? gt`${plural(
        { count: contentionCount },
        {
          one: part`${{ count: contentionCount }} active agent sharing this checkout`,
          other: part`${{ count: contentionCount }} active agents sharing this checkout`,
        },
      )}`
    : null;

  const pillAriaLabel = isLinkedWorktree
    ? trimmedBranch !== null
      ? gt`Worktree ${{ branch: trimmedBranch }}. Switch worktrees`
      : gt`Worktree ${{ path: primaryLabel }}. Switch worktrees`
    : gt`Local branch ${{ branch: primaryLabel }}. Switch worktrees`;

  const tooltipLabel: ReactNode = (
    <div className="flex max-w-80 flex-col gap-0.5 text-left">
      <div className="flex items-center gap-1.5 font-medium">
        <span>
          {isLinkedWorktree ? (
            <T context="linked git worktree checkout">Worktree</T>
          ) : (
            <T context="main repository checkout, not a linked worktree">Local</T>
          )}
        </span>
        {trimmedBranch !== null ? (
          <span dir="ltr" className="truncate font-mono text-2xs">
            {trimmedBranch}
          </span>
        ) : null}
      </div>
      <div dir="ltr" className="break-all font-mono text-2xs text-muted-foreground">
        {checkoutPath}
      </div>
      {contentionDescription !== null ? (
        <div className="text-2xs text-warning-foreground">{contentionDescription}</div>
      ) : null}
    </div>
  );

  return (
    <div className="shrink-0 [-webkit-app-region:no-drag]">
      <Popover open={open} onOpenChange={setOpen}>
        <SharedTooltipTrigger
          disabled={open}
          side="bottom"
          render={
            <PopoverTrigger
              render={
                <Button
                  size="xs-pill"
                  variant="outline"
                  aria-label={pillAriaLabel}
                  data-worktree-quick-switcher-trigger
                />
              }
            />
          }
          label={tooltipLabel}
        >
          {isLinkedWorktree ? (
            <FolderGit2Icon aria-hidden className="size-3.5 shrink-0 text-info-foreground" />
          ) : (
            <GitBranchIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
          )}
          <span dir="ltr" className="max-w-28 truncate sm:max-w-40">
            {primaryLabel}
          </span>
          {showWorktreeDirHint ? (
            <span dir="ltr" className="hidden max-w-20 truncate text-muted-foreground md:inline">
              {worktreeDirName}
            </span>
          ) : null}
          {hasContention ? (
            <span
              aria-hidden
              className="inline-flex shrink-0 items-center gap-1 text-warning-foreground tabular-nums"
            >
              <span className="text-muted-foreground">·</span>
              <span className="size-1.5 rounded-full bg-warning" />
              <span>{contentionCount}</span>
            </span>
          ) : null}
          <ChevronDownIcon aria-hidden className="size-3 shrink-0 opacity-60" />
        </SharedTooltipTrigger>
        <PopoverPopup
          align="end"
          side="bottom"
          sideOffset={6}
          width="lg"
          padding="none"
          aria-label={gt`Sibling worktrees`}
        >
          {open ? (
            <WorktreeQuickSwitcherContent
              activeProject={activeProject}
              activeProjectName={activeProjectName}
              activeThreadId={activeThreadId}
              activeThreadWorktreePath={trimmedWorktreePath}
              canStartThread={effectiveCanStartThread}
              onClose={() => setOpen(false)}
            />
          ) : null}
        </PopoverPopup>
      </Popover>
    </div>
  );
});
