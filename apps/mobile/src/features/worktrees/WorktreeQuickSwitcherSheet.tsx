import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import {
  buildProjectSiblingWorktrees,
  type WorktreesOverviewSiblingCheckout,
} from "@t3tools/client-runtime/state/worktrees-overview";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { useGT, useMessages } from "gt-react-native";
import { useMemo, useState } from "react";
import { Pressable, View } from "react-native";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Sheet } from "../../components/ui/Sheet";
import { SheetScrollView } from "../../components/ui/SheetScrollView";
import { cn } from "../../lib/cn";
import { uuidv4 } from "../../lib/uuid";
import { useEnvironmentQuery } from "../../state/query";
import { useEnvironmentScope } from "../../state/session";
import { environmentThreadShells } from "../../state/threads";
import { vcsEnvironment } from "../../state/vcs";
import { useSelectWorkspaceDetail } from "../layout/workspace/useSelectWorkspaceDetail";
import { useSelectWorkspaceTab } from "../layout/workspace/useSelectWorkspaceTab";
import { useThreadListNow } from "../threads/use-thread-list-now";
import { WorktreeAgentRowView } from "./WorktreeAgentRowView";

function SiblingCheckoutCard(props: {
  readonly checkout: WorktreesOverviewSiblingCheckout;
  readonly currentEnvironmentId: EnvironmentId;
  readonly currentThreadId: ThreadId;
  readonly canOperate: boolean;
  readonly onSelectThread: (environmentId: EnvironmentId, threadId: ThreadId) => void;
  readonly onNewThread: (checkout: WorktreesOverviewSiblingCheckout) => void;
}) {
  const gt = useGT();
  const { checkout, canOperate } = props;
  const [settledExpanded, setSettledExpanded] = useState(false);
  const canStart = canOperate && checkout.existsOnDisk;

  return (
    <View
      className={cn(
        "overflow-hidden rounded-2xl border bg-card",
        checkout.isCurrentCheckout
          ? "border-primary/45"
          : checkout.hasSharedCheckoutContention
            ? "border-amber-500/40"
            : "border-border",
      )}
    >
      <View
        className={cn(
          "flex-row items-center gap-2 border-b border-border-subtle px-3 py-2.5",
          checkout.isCurrentCheckout && "bg-primary/6",
        )}
      >
        <View
          className={cn(
            "flex-row items-center gap-1 rounded-full px-2 py-0.5",
            checkout.isMain ? "bg-subtle" : "bg-primary/12",
          )}
        >
          <SymbolView
            name={checkout.isMain ? "folder" : "square.stack.3d.up"}
            size={11}
            tintColorClassName={checkout.isMain ? "accent-foreground-muted" : "accent-primary"}
          />
          <Text
            className={cn(
              "text-2xs font-t3-medium",
              checkout.isMain ? "text-foreground-muted" : "text-primary",
            )}
          >
            {checkout.isMain
              ? gt({ context: "main repository checkout badge" })`Local`
              : gt({ context: "linked git worktree badge" })`Worktree`}
          </Text>
        </View>

        <View className="min-w-0 flex-1 gap-0.5">
          <View className="flex-row items-center gap-1.5">
            {!checkout.isMain ? (
              <Text
                numberOfLines={1}
                className="min-w-0 shrink text-sm font-t3-semibold text-foreground"
              >
                {checkout.displayName}
              </Text>
            ) : checkout.branch ? (
              <Text
                numberOfLines={1}
                className="min-w-0 shrink font-mono text-xs font-t3-medium text-foreground"
              >
                {checkout.branch}
              </Text>
            ) : null}

            {checkout.isCurrentCheckout ? (
              <View className="rounded-full bg-primary/15 px-1.5 py-0.5">
                <Text className="text-2xs font-t3-medium text-primary">
                  {gt({ context: "badge for current checkout" })`Current`}
                </Text>
              </View>
            ) : null}
          </View>

          {!checkout.isMain && checkout.branch ? (
            <View className="flex-row items-center gap-1">
              <SymbolView
                name="arrow.triangle.branch"
                size={10}
                tintColorClassName="accent-foreground-muted"
              />
              <Text numberOfLines={1} className="font-mono text-2xs text-foreground-muted">
                {checkout.branch}
              </Text>
            </View>
          ) : checkout.isDetached ? (
            <Text className="font-mono text-2xs text-foreground-muted">{gt`Detached HEAD`}</Text>
          ) : null}
        </View>

        {checkout.hasSharedCheckoutContention ? (
          <View className="flex-row items-center gap-1 rounded-full bg-adaptive-amber-500-a12-a16 px-2 py-0.5">
            <SymbolView
              name="exclamationmark.triangle"
              size={10}
              tintColorClassName="accent-warning-foreground"
            />
            <Text className="text-2xs font-t3-medium text-adaptive-amber-700-300 tabular-nums">
              {checkout.activeAgentCount}
            </Text>
          </View>
        ) : null}

        {canStart ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={gt`New thread in ${{ name: checkout.displayName }}`}
            hitSlop={6}
            onPress={() => props.onNewThread(checkout)}
            className="size-7 items-center justify-center rounded-full bg-subtle active:opacity-70"
          >
            <SymbolView name="plus" size={13} tintColorClassName="accent-foreground" />
          </Pressable>
        ) : null}
      </View>

      <View className="gap-0.5 px-1.5 py-1.5">
        {checkout.activeAgents.length > 0 ? (
          checkout.activeAgents.map((row) => (
            <WorktreeAgentRowView
              key={`${row.thread.environmentId}:${row.thread.id}`}
              row={row}
              currentEnvironmentId={props.currentEnvironmentId}
              currentThreadId={props.currentThreadId}
              onSelectThread={props.onSelectThread}
            />
          ))
        ) : canStart ? (
          <Pressable
            accessibilityRole="button"
            onPress={() => props.onNewThread(checkout)}
            className="flex-row items-center justify-between rounded-xl px-2.5 py-2 active:opacity-70"
          >
            <Text className="text-xs text-foreground-muted">{gt`No active agents`}</Text>
            <Text className="text-xs font-t3-medium text-primary">{gt`New thread`}</Text>
          </Pressable>
        ) : (
          <View className="px-2.5 py-2">
            <Text className="text-xs text-foreground-muted">{gt`No active agents`}</Text>
          </View>
        )}

        {checkout.settledAgents.length > 0 ? (
          <View className="mt-0.5 border-t border-border-subtle pt-1">
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ expanded: settledExpanded }}
              onPress={() => setSettledExpanded((current) => !current)}
              className="flex-row items-center gap-1.5 rounded-xl px-2.5 py-1.5 active:opacity-70"
            >
              <SymbolView
                name={settledExpanded ? "chevron.down" : "chevron.right"}
                size={10}
                tintColorClassName="accent-foreground-muted"
              />
              <Text className="text-xs font-t3-medium text-foreground-muted tabular-nums">
                {settledExpanded
                  ? gt`Hide settled (${{ count: checkout.settledAgents.length }})`
                  : gt`+${{ count: checkout.settledAgents.length }} settled`}
              </Text>
            </Pressable>
            {settledExpanded ? (
              <View className="gap-0.5 pt-0.5">
                {checkout.settledAgents.map((row) => (
                  <WorktreeAgentRowView
                    key={`${row.thread.environmentId}:${row.thread.id}`}
                    row={row}
                    currentEnvironmentId={props.currentEnvironmentId}
                    currentThreadId={props.currentThreadId}
                    onSelectThread={props.onSelectThread}
                  />
                ))}
              </View>
            ) : null}
          </View>
        ) : null}
      </View>
    </View>
  );
}

/**
 * Mounted only while open so `vcsEnvironment.listWorktrees` is fetched lazily on tap.
 */
export function WorktreeQuickSwitcherSheet(props: {
  readonly project: EnvironmentProject;
  readonly currentThreadId: ThreadId;
  readonly currentWorktreePath: string | null;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const threads = useAtomValue(environmentThreadShells.quietThreadShellsAtom);
  const now = useThreadListNow(threads);
  const canOperate = useEnvironmentScope(
    props.project.environmentId,
    AuthOrchestrationOperateScope,
  );
  const selectDetail = useSelectWorkspaceDetail();
  const selectTab = useSelectWorkspaceTab();

  const worktreesQuery = useEnvironmentQuery(
    vcsEnvironment.listWorktrees({
      environmentId: props.project.environmentId,
      input: { cwd: props.project.workspaceRoot },
    }),
  );

  const siblings = useMemo(
    () =>
      buildProjectSiblingWorktrees({
        project: props.project,
        threads,
        diskWorktrees: worktreesQuery.data?.worktrees,
        currentThreadId: props.currentThreadId,
        currentWorktreePath: props.currentWorktreePath,
        now,
        resolve: m,
      }),
    [
      m,
      now,
      props.currentThreadId,
      props.currentWorktreePath,
      props.project,
      threads,
      worktreesQuery.data?.worktrees,
    ],
  );

  const handleSelectThread = (environmentId: EnvironmentId, threadId: ThreadId) => {
    props.onClose();
    if (environmentId === props.project.environmentId && threadId === props.currentThreadId) {
      return;
    }
    selectDetail({
      name: "Thread",
      params: { environmentId: String(environmentId), threadId: String(threadId) },
    });
  };

  const handleNewThread = (checkout: WorktreesOverviewSiblingCheckout) => {
    if (!canOperate || !checkout.existsOnDisk) return;
    props.onClose();
    selectDetail({
      name: "Thread",
      params: {
        draft: {
          requestId: uuidv4(),
          environmentId: String(checkout.environmentId),
          projectId: String(checkout.projectId),
          branch: checkout.branch,
          worktreePath: checkout.isMain ? null : checkout.path,
          existingCheckout: true,
        },
      },
    });
  };

  const handleOpenOverview = () => {
    props.onClose();
    selectTab("worktrees");
  };

  return (
    <Sheet title={props.project.title} onClose={props.onClose}>
      <SheetScrollView
        contentContainerStyle={{
          paddingHorizontal: 16,
          paddingTop: 8,
          gap: 12,
        }}
      >
        <View className="flex-row items-center justify-between px-1">
          <Text className="text-xs font-t3-medium text-foreground-muted">
            {gt`Project worktrees & active agents`}
          </Text>
          {worktreesQuery.isPending ? <AppActivityIndicator size={13} /> : null}
        </View>

        <View className="gap-2.5">
          {siblings.checkouts.map((checkout) => (
            <SiblingCheckoutCard
              key={checkout.key}
              checkout={checkout}
              currentEnvironmentId={props.project.environmentId}
              currentThreadId={props.currentThreadId}
              canOperate={canOperate}
              onSelectThread={handleSelectThread}
              onNewThread={handleNewThread}
            />
          ))}
        </View>

        <Pressable
          accessibilityRole="button"
          onPress={handleOpenOverview}
          className="mt-1 flex-row items-center justify-center gap-2 rounded-2xl border border-border bg-subtle px-4 py-3 active:opacity-70"
        >
          <SymbolView name="square.stack.3d.up" size={15} tintColorClassName="accent-foreground" />
          <Text className="text-sm font-t3-medium text-foreground">
            {gt`Open Worktrees overview`}
          </Text>
        </Pressable>
      </SheetScrollView>
    </Sheet>
  );
}
