import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  buildWorktreesOverview,
  makeWorktreesOverviewProjectKey,
  normalizeCheckoutPath,
  type WorktreesOverviewCheckout,
  type WorktreesOverviewDiskWorktree,
  type WorktreesOverviewFilter,
  type WorktreesOverviewProjectGroup,
} from "@t3tools/client-runtime/state/worktrees-overview";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { msg, T, useGT, useMessages } from "gt-react";
import { BotIcon, CircleAlertIcon, GitForkIcon, TriangleAlertIcon } from "lucide-react";
import { useContext, useDeferredValue, useState } from "react";

import { isElectron } from "~/env";
import { useHandleNewThread } from "~/hooks/useHandleNewThread";
import { useQuietThreadShell, useQuietThreadShells } from "~/state/entities";
import { useEnvironments } from "~/state/environments";
import { environmentPresentations } from "~/state/presentation";
import { environmentProjects } from "~/state/projects";
import { vcsEnvironment } from "~/state/vcs";
import { useThreadPopout } from "~/threadPopoutStore";
import { useUiStateStore } from "~/uiStateStore";
import { ProjectFavicon } from "../ProjectFavicon";
import { useSnoozeWakeClock } from "../Sidebar.logic";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { getMainAppThreadRef } from "../sidebar/mainAppLocation";
import { Alert, AlertDescription } from "../ui/alert";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { CollapsibleSectionHeader } from "../ui/collapsible-section-header";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "../ui/empty";
import { Input } from "../ui/input";
import { RefreshIcon } from "../ui/refresh-icon";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { SidebarInset } from "../ui/sidebar";
import { Switch } from "../ui/switch";
import { toastManager } from "../ui/toast";
import { WorktreeCheckoutCard } from "./WorktreeCheckoutCard";

const filters = [
  ["all", msg("All")],
  ["running", msg("Running")],
  ["attention", msg("Needs attention")],
  ["idle_worktrees", msg("Idle worktrees")],
] as const;

// Read every project listing, including projects whose only visible checkout may be on disk.
// The registry tracks the changing set of per-project queries and releases them on unmount.
const listingsAtom = Atom.family((environmentId: EnvironmentId | null) =>
  Atom.make((get) => {
    const environments = get(environmentPresentations.presentationsAtom);
    const projects = get(environmentProjects.projectsAtom).filter(
      (project) =>
        project.archivedAt == null &&
        (environmentId === null || project.environmentId === environmentId) &&
        environments.get(project.environmentId)?.connection.phase === "connected",
    );
    const diskWorktreesByProject = new Map<string, readonly WorktreesOverviewDiskWorktree[]>();
    const failed: string[] = [];
    let pending = false;
    const queries = projects.map((project) => {
      const key = makeWorktreesOverviewProjectKey(project.environmentId, project.id);
      const query = vcsEnvironment.listWorktrees({
        environmentId: project.environmentId,
        input: { cwd: project.workspaceRoot },
      });
      const result = get(query);
      pending ||= result.waiting || result._tag === "Initial";
      if (result._tag === "Failure") failed.push(project.title);
      const listing = AsyncResult.getOrElse(result, () => null);
      if (listing) diskWorktreesByProject.set(key, listing.worktrees);
      return query;
    });
    return { projects, diskWorktreesByProject, queries, failed, pending };
  }),
);

export function WorktreesPage() {
  const gt = useGT();
  const m = useMessages();
  const navigate = useNavigate();
  const search = useSearch({ from: "/_chat/worktrees" });
  const { environments } = useEnvironments();
  const connected = environments.filter((env) => env.connection.phase === "connected");
  const registry = useContext(RegistryContext);
  const listings = useAtomValue(listingsAtom(search.env ?? null));
  const threads = useQuietThreadShells();
  const localVisits = useUiStateStore((state) => state.threadLastVisitedAtById);
  const now = useSnoozeWakeClock(threads);
  const { handleNewThread } = useHandleNewThread();
  const host = getMainAppThreadRef();
  const hostShell = useQuietThreadShell(host);
  const hostPopout = useThreadPopout(host);
  const panelRef =
    hostShell && !hostShell.archivedAt && !hostShell.deletedAt && !hostPopout ? host : null;
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<WorktreesOverviewFilter>("all");
  const [showAll, setShowAll] = useState(false);
  const searchQuery = useDeferredValue(query);
  const { groups, summary } = buildWorktreesOverview({
    projects: listings.projects,
    diskWorktreesByProject: listings.diskWorktreesByProject,
    threads,
    localVisits,
    now: new Date(now).toISOString(),
    filter,
    searchQuery,
    showAllProjects: showAll || !!search.project,
    projectId: search.project,
    environmentId: search.env,
    resolve: m,
  });
  const startThread = (checkout: WorktreesOverviewCheckout) => {
    void handleNewThread(scopeProjectRef(checkout.environmentId, checkout.projectId), {
      branch: checkout.branch,
      worktreePath: checkout.isMain ? null : checkout.path,
      envMode: checkout.isMain ? "local" : "worktree",
      environmentSelection: "manual",
      startFromOrigin: false,
    }).catch((error: unknown) => {
      toastManager.add({
        type: "error",
        title: gt`Could not create thread`,
        description: thrownErrorMessage(error, m) ?? gt`An error occurred.`,
      });
    });
  };
  const environment = connected.find((env) => env.environmentId === search.env);
  const focusedPath = search.path ? normalizeCheckoutPath(search.path) : null;
  return (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden overscroll-y-none">
      <WorkspacePageHeader
        electron={isElectron}
        className="justify-between border-b border-border/70"
      >
        <h1 className="flex items-center gap-2 text-sm font-semibold">
          <GitForkIcon className="size-4 text-muted-foreground" aria-hidden />
          <T>Worktrees</T>
        </h1>
        <div className="[-webkit-app-region:no-drag]">
          <Button
            size="sm"
            variant="ghost"
            disabled={listings.pending || !listings.queries.length}
            onClick={() => {
              for (const query of listings.queries) registry.refresh(query);
            }}
          >
            <RefreshIcon refreshing={listings.pending} />
            <T>Refresh</T>
          </Button>
        </div>
      </WorkspacePageHeader>
      <div className="min-h-0 flex-1 overflow-y-auto scrollbar-gutter-both overscroll-contain">
        <div className="mx-auto max-w-screen-2xl space-y-5 px-4 pt-4 pb-16 sm:px-6">
          <div className="flex flex-wrap items-center gap-2">
            <Badge size="control" variant={summary.runningAgents ? "success" : "secondary"}>
              <BotIcon aria-hidden />
              <T>Running agents</T> {summary.runningAgents}
            </Badge>
            <Badge size="control" variant={summary.attentionAgents ? "warning" : "secondary"}>
              <CircleAlertIcon aria-hidden />
              <T>Needs attention</T> {summary.attentionAgents}
            </Badge>
            <Badge size="control" variant="secondary">
              <GitForkIcon aria-hidden />
              <T>Linked worktrees</T> {summary.linkedWorktrees}
            </Badge>
            {summary.contentionCheckouts > 0 && (
              <Badge size="control" variant="warning">
                <TriangleAlertIcon aria-hidden />
                <T>Shared checkouts</T> {summary.contentionCheckouts}
              </Badge>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-3 border-b border-border/60 pb-4">
            <div className="min-w-0 basis-full md:order-last md:ms-auto md:max-w-sm md:basis-64 md:grow">
              <Input
                dir="ltr"
                type="search"
                size="compact"
                value={query}
                aria-label={gt`Search worktrees`}
                placeholder={gt`Search projects, paths, branches, threads…`}
                onChange={(event) => setQuery(event.target.value)}
              />
            </div>
            <div className="flex flex-wrap gap-1" role="group" aria-label={gt`Filter by status`}>
              {filters.map(([value, label]) => (
                <Button
                  key={value}
                  size="xs-pill"
                  variant={filter === value ? "default" : "ghost-muted"}
                  aria-pressed={filter === value}
                  onClick={() => setFilter(value)}
                >
                  {m(label)}
                </Button>
              ))}
            </div>
            {connected.length > 1 && (
              <div className="max-w-48">
                <Select
                  value={search.env ?? ""}
                  onValueChange={(value) => {
                    const env = connected.find((entry) => entry.environmentId === value);
                    void navigate({
                      to: "/worktrees",
                      search: { env: env?.environmentId },
                      replace: true,
                    });
                  }}
                >
                  <SelectTrigger size="compact" aria-label={gt`Filter by environment`}>
                    <SelectValue>{environment?.label ?? gt`All environments`}</SelectValue>
                  </SelectTrigger>
                  <SelectPopup matchTriggerWidth={false}>
                    <SelectItem value="">
                      <T>All environments</T>
                    </SelectItem>
                    {connected.map((env) => (
                      <SelectItem key={env.environmentId} value={env.environmentId}>
                        {env.label}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
              </div>
            )}
            <label className="flex cursor-pointer items-center gap-2 text-xs text-muted-foreground">
              <Switch
                size="sm"
                checked={showAll}
                onCheckedChange={(checked) => {
                  setShowAll(checked);
                  if (search.project || search.path)
                    void navigate({ to: "/worktrees", search: { env: search.env }, replace: true });
                }}
              />
              <T>Show all projects</T>
            </label>
            {(search.project || search.path || (search.env && !environment)) && (
              <Button
                size="xs"
                variant="outline"
                onClick={() => void navigate({ to: "/worktrees", search: {}, replace: true })}
              >
                <T>Clear focus</T>
              </Button>
            )}
          </div>
          {listings.failed.length > 0 && (
            <Alert size="compact" variant="warning">
              <AlertDescription>{gt`Could not list worktrees for ${{ projects: listings.failed.join(", ") }}. Refresh to retry.`}</AlertDescription>
            </Alert>
          )}
          {groups.length === 0 ? (
            <Empty size="compact">
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <GitForkIcon aria-hidden />
                </EmptyMedia>
                <EmptyTitle>
                  {listings.pending
                    ? gt`Loading worktrees…`
                    : connected.length === 0 || (search.env && !environment)
                      ? gt`Environment offline`
                      : gt`No matching worktrees`}
                </EmptyTitle>
                {!listings.pending && connected.length > 0 && (
                  <EmptyDescription>
                    <T>Try another filter or show all projects.</T>
                  </EmptyDescription>
                )}
              </EmptyHeader>
            </Empty>
          ) : (
            groups.map((group) => (
              <ProjectSection
                key={group.key}
                group={group}
                listed={listings.diskWorktreesByProject.has(group.key)}
                panelRef={panelRef}
                environmentLabel={
                  connected.length > 1
                    ? connected.find((env) => env.environmentId === group.environmentId)?.label
                    : undefined
                }
                focusedPath={focusedPath}
                onStart={startThread}
              />
            ))
          )}
        </div>
      </div>
    </SidebarInset>
  );
}

function ProjectSection({
  group,
  listed,
  environmentLabel,
  focusedPath,
  panelRef,
  onStart,
}: {
  group: WorktreesOverviewProjectGroup;
  listed: boolean;
  environmentLabel: string | undefined;
  focusedPath: string | null;
  panelRef: ScopedThreadRef | null;
  onStart: (checkout: WorktreesOverviewCheckout) => void;
}) {
  const [expanded, setExpanded] = useState(true);
  const gt = useGT();
  return (
    <section>
      <CollapsibleSectionHeader
        expanded={expanded}
        onClick={() => setExpanded(!expanded)}
        tone="emphasized"
        accessory={
          <span className="flex items-center gap-3 text-muted-foreground tabular-nums">
            <SharedTooltipTrigger
              label={gt`Running agents`}
              render={<span className="flex items-center gap-1" />}
            >
              <BotIcon className="size-3.5" aria-hidden />
              {group.runningAgentCount}
            </SharedTooltipTrigger>
            <SharedTooltipTrigger
              label={gt`Linked worktrees`}
              render={<span className="flex items-center gap-1" />}
            >
              <GitForkIcon className="size-3.5" aria-hidden />
              {group.linkedWorktreeCount}
            </SharedTooltipTrigger>
          </span>
        }
      >
        <span className="flex items-center gap-2">
          <ProjectFavicon project={group.project} className="size-4 shrink-0" />
          <span className="truncate text-sm font-semibold text-foreground">
            {group.project.title}
          </span>
          {environmentLabel && (
            <Badge size="sm" variant="outline">
              {environmentLabel}
            </Badge>
          )}
        </span>
      </CollapsibleSectionHeader>
      {expanded && (
        <div className="mt-1.5 grid grid-cols-[repeat(auto-fill,minmax(min(100%,24rem),1fr))] items-start gap-3">
          {group.checkouts.map((checkout) => (
            <WorktreeCheckoutCard
              key={checkout.key}
              checkout={checkout}
              listed={listed}
              cwd={group.project.workspaceRoot}
              focused={focusedPath === normalizeCheckoutPath(checkout.path)}
              panelRef={panelRef}
              onStart={onStart}
            />
          ))}
        </div>
      )}
    </section>
  );
}
