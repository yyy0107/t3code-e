import { useAtomValue } from "@effect/atom-react";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { resolveProviderInstanceDisplayName } from "@t3tools/client-runtime/state/provider-instance-display";
import type {
  WorktreesOverviewAgentRow,
  WorktreesOverviewCheckout,
  WorktreesOverviewPullRequestSummary,
  WorktreesOverviewSiblingAgentRow,
} from "@t3tools/client-runtime/state/worktrees-overview";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ServerProvider } from "@t3tools/contracts/server";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { msg, part, plural } from "gt-i18n";
import { memo, useMemo, useState } from "react";
import { Text, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import { openAppLink, openNewChatWithDraft } from "../../navigation/rootNavigation.ts";
import { beginNewChatInWorktree } from "../../state/newChat.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment, useEnvironmentScope } from "../../state/server.ts";
import { threadEnvironment } from "../../state/threads.ts";
import { vcsEnvironment } from "../../state/vcs.ts";
import { Icon } from "../../ui/Icon.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { colorWithAlpha, type Theme, useTheme } from "../../ui/theme.ts";
import { alert, confirm, hideToast, showToast } from "../../ui/uikit.ts";
import { WorkingIndicatorIcon } from "../../ui/WorkingIndicatorIcon.tsx";
import { ProviderIcon } from "../modelPicker/ProviderIcon.tsx";

const NO_VCS_STATUS = Atom.make(AsyncResult.initial<never>());

function checkoutStatusAtom(environmentId: EnvironmentId, cwd: string) {
  return vcsEnvironment.status({
    environmentId,
    input: { cwd, includeRemote: true, omitWorkingTreeFiles: true },
  });
}

function readCheckoutDirtyState(environmentId: EnvironmentId, cwd: string): boolean | null {
  const result = appAtomRegistry.get(checkoutStatusAtom(environmentId, cwd));
  const status = AsyncResult.getOrElse(result, () => null);
  return status === null ? null : status.hasWorkingTreeChanges;
}

function looksLikeDirtyWorktreeFailure(message: string): boolean {
  const lower = message.toLowerCase();
  return (
    lower.includes("modified or untracked") ||
    lower.includes("contains modified") ||
    lower.includes("untracked files") ||
    lower.includes("use --force") ||
    lower.includes("dirty")
  );
}

function prBadgeColor(theme: Theme, pr: WorktreesOverviewPullRequestSummary): string {
  if (pr.isDraft) return theme.draft;
  if (pr.state === "merged") return theme.merged;
  if (pr.state === "closed") return theme.closed;
  return theme.done;
}

function agentStatusColor(theme: Theme, status: WorktreesOverviewAgentRow["status"]): string {
  switch (status) {
    case "running":
    case "waiting":
      return theme.working;
    case "attention":
      return theme.warning;
    case "error":
      return theme.danger;
    case "unread":
      return theme.primary;
    case "idle":
      return theme.tertiary;
  }
}

function agentStatusLabel(
  status: WorktreesOverviewAgentRow["status"],
  m: ReturnType<typeof useMessages>,
): string {
  switch (status) {
    case "running":
      return m(msg("Running"));
    case "waiting":
      return m(msg("Waiting"));
    case "attention":
      return m(msg("Needs attention"));
    case "error":
      return m(msg("Error"));
    case "unread":
      return m(msg("Unread"));
    case "idle":
      return m(msg("Idle"));
  }
}

function resolveProviderMeta(
  providers: ReadonlyArray<ServerProvider>,
  providerInstanceId: string,
): { readonly driver: string; readonly name: string; readonly iconUrl: string | null } {
  const match = providers.find((entry) => entry.instanceId === providerInstanceId);
  if (match !== undefined) {
    return {
      driver: match.driver,
      name: resolveProviderInstanceDisplayName(match),
      iconUrl: match.iconUrl ?? null,
    };
  }
  return {
    driver: providerInstanceId,
    name: providerInstanceId,
    iconUrl: null,
  };
}

export const CheckoutGitStatusBadge = memo(function CheckoutGitStatusBadge(props: {
  readonly environmentId: EnvironmentId;
  readonly cwd: string;
  readonly existsOnDisk: boolean;
}) {
  const theme = useTheme();
  const m = useMessages();
  const statusAtom = useMemo(
    () =>
      props.existsOnDisk && props.cwd.trim().length > 0
        ? checkoutStatusAtom(props.environmentId, props.cwd)
        : NO_VCS_STATUS,
    [props.cwd, props.environmentId, props.existsOnDisk],
  );
  const result = useAtomValue(statusAtom);
  const status = AsyncResult.getOrElse(result, () => null);
  if (status === null || !status.isRepo) return null;

  const dirty = status.hasWorkingTreeChanges;
  const ahead = status.aheadCount;
  const behind = status.behindCount;
  if (!dirty && ahead === 0 && behind === 0) return null;

  return (
    <View layout={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
      {dirty ? (
        <View
          layout={{
            flexDirection: "row",
            alignItems: "center",
            gap: 4,
            paddingLeft: 6,
            paddingRight: 6,
            paddingTop: 2,
            paddingBottom: 2,
          }}
          style={{
            background: colorWithAlpha(theme.warning, 0.14),
            cornerRadius: 6,
          }}
        >
          <View
            layout={{ width: 5, height: 5 }}
            style={{ background: theme.warning, cornerRadius: 3 }}
          />
          <Text fontSize={11} fontWeight="medium" color={theme.warning} numberOfLines={1}>
            {m(msg({ context: "git checkout has uncommitted changes" })`Dirty`)}
          </Text>
        </View>
      ) : null}
      {ahead > 0 || behind > 0 ? (
        <View
          layout={{
            flexDirection: "row",
            alignItems: "center",
            gap: 3,
            paddingLeft: 6,
            paddingRight: 6,
            paddingTop: 2,
            paddingBottom: 2,
          }}
          style={{
            background: theme.subtle,
            cornerRadius: 6,
          }}
        >
          {ahead > 0 ? (
            <Text fontSize={11} fontWeight="medium" color={theme.done} numberOfLines={1}>
              {`↑${ahead}`}
            </Text>
          ) : null}
          {behind > 0 ? (
            <Text fontSize={11} fontWeight="medium" color={theme.warning} numberOfLines={1}>
              {`↓${behind}`}
            </Text>
          ) : null}
        </View>
      ) : null}
    </View>
  );
});

export function WorktreeAgentRow(props: {
  readonly row: WorktreesOverviewAgentRow | WorktreesOverviewSiblingAgentRow;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly canOperate: boolean;
  readonly depth?: number;
  readonly onOpenThread: (environmentId: EnvironmentId, threadId: ThreadId) => void;
}) {
  const { row, providers, canOperate, onOpenThread } = props;
  const depth = props.depth ?? 0;
  const theme = useTheme();
  const m = useMessages();
  const [stopping, setStopping] = useState(false);

  const isCurrentThread = "isCurrentThread" in row && row.isCurrentThread;
  const provider = resolveProviderMeta(providers, row.thread.providerInstanceId);
  const activeRunId = row.thread.runtime?.activeRunId ?? null;
  const canStop = row.isRunning && activeRunId !== null && canOperate && !stopping;
  const statusColor = agentStatusColor(theme, row.status);
  const title = row.thread.title.trim() || m(msg("Untitled thread"));

  const handleStop = async () => {
    if (!canStop || activeRunId === null) return;
    const confirmed = await confirm({
      title: m(msg("Stop agent?")),
      message: m(msg`Stop ${{ label: title }}?`),
      confirmText: m(msg({ context: "verb, confirm button" })`Stop`),
      destructive: true,
    });
    if (!confirmed) return;
    setStopping(true);
    try {
      const result = await runAtomCommand(
        appAtomRegistry,
        threadEnvironment.interruptTurn,
        {
          environmentId: row.thread.environmentId,
          input: { threadId: row.thread.id, runId: activeRunId },
        },
        { reportFailure: false },
      );
      if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        alert(
          m(msg("Could not stop agent")),
          errorDisplayMessage(error, m) ?? m(msg("The agent could not be interrupted.")),
        );
      }
    } finally {
      setStopping(false);
    }
  };

  return (
    <View layout={{ gap: 2 }}>
      <View
        layout={{
          flexDirection: "row",
          alignItems: "center",
          gap: 8,
          paddingLeft: depth > 0 ? 14 : 0,
        }}
      >
        {depth > 0 ? (
          <View
            layout={{ width: 2, alignSelf: "stretch", marginTop: 4, marginBottom: 4 }}
            style={{ background: theme.border, cornerRadius: 1 }}
          />
        ) : null}
        <Pressable
          onPress={() => onOpenThread(row.thread.environmentId, row.thread.id)}
          layout={{
            flex: 1,
            flexDirection: "row",
            alignItems: "center",
            gap: 8,
            paddingLeft: 8,
            paddingRight: 8,
            paddingTop: 7,
            paddingBottom: 7,
          }}
          style={{
            background: isCurrentThread ? theme.splitSelection : theme.screenClear,
            cornerRadius: 10,
          }}
        >
          <View
            layout={{
              width: 14,
              height: 14,
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            {row.isRunning ? (
              <WorkingIndicatorIcon size={12} color={statusColor} />
            ) : (
              <View
                layout={{ width: 7, height: 7 }}
                style={{ background: statusColor, cornerRadius: 4 }}
              />
            )}
          </View>
          <ProviderIcon driver={provider.driver} size={15} iconUrl={provider.iconUrl} />
          <View layout={{ flex: 1, gap: 2 }}>
            <View layout={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
              <Text
                fontSize={14}
                fontWeight={isCurrentThread ? "semibold" : "medium"}
                color={row.isSettled ? theme.secondary : theme.foreground}
                numberOfLines={1}
                ellipsizeMode="tail"
                layout={{ flexShrink: 1 }}
              >
                {title}
              </Text>
              {isCurrentThread ? (
                <View
                  layout={{
                    paddingLeft: 5,
                    paddingRight: 5,
                    paddingTop: 1,
                    paddingBottom: 1,
                  }}
                  style={{
                    background: colorWithAlpha(theme.primary, 0.16),
                    cornerRadius: 5,
                  }}
                >
                  <Text fontSize={10} fontWeight="semibold" color={theme.primaryText}>
                    {m(msg({ context: "current active thread badge" })`Current`)}
                  </Text>
                </View>
              ) : null}
            </View>
            <View layout={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 6 }}>
              <Text fontSize={11.5} color={statusColor} numberOfLines={1}>
                {agentStatusLabel(row.status, m)}
              </Text>
              <Text fontSize={11.5} color={theme.muted} numberOfLines={1}>
                {`· ${provider.name}`}
              </Text>
              {row.originParent !== null ? (
                <Pressable
                  onPress={() =>
                    onOpenThread(row.originParent!.environmentId, row.originParent!.threadId)
                  }
                  layout={{
                    paddingLeft: 6,
                    paddingRight: 6,
                    paddingTop: 1,
                    paddingBottom: 1,
                    maxWidth: 180,
                  }}
                  style={{
                    background: colorWithAlpha(theme.primary, 0.12),
                    cornerRadius: 5,
                  }}
                >
                  <Text
                    fontSize={11}
                    fontWeight="medium"
                    color={theme.primaryText}
                    numberOfLines={1}
                    ellipsizeMode="tail"
                  >
                    {m(msg`← From ${{ parent: row.originParent.title }}`)}
                  </Text>
                </Pressable>
              ) : null}
            </View>
          </View>
        </Pressable>
        {canStop ? (
          <Pressable
            onPress={() => void handleStop()}
            accessibilityTitle={m(msg("Stop agent"))}
            layout={{
              width: 30,
              height: 30,
              alignItems: "center",
              justifyContent: "center",
            }}
            style={{
              background: colorWithAlpha(theme.danger, 0.12),
              cornerRadius: 15,
            }}
          >
            <Icon name="stop.fill" size={12} color={theme.danger} />
          </Pressable>
        ) : null}
      </View>
      {row.sharedChildren.length > 0 ? (
        <View layout={{ paddingLeft: 10, gap: 2 }}>
          {row.sharedChildren.map((child) => (
            <WorktreeAgentRow
              key={`${child.thread.environmentId}:${child.thread.id}`}
              row={child}
              providers={providers}
              canOperate={canOperate}
              depth={depth + 1}
              onOpenThread={onOpenThread}
            />
          ))}
        </View>
      ) : null}
    </View>
  );
}

export const WorktreeCheckoutCard = memo(function WorktreeCheckoutCard(props: {
  readonly checkout: WorktreesOverviewCheckout;
  readonly projectWorkspaceRoot: string;
  readonly isCurrentCheckout?: boolean;
  readonly showStatusBadge?: boolean;
  readonly onOpenThread?: (environmentId: EnvironmentId, threadId: ThreadId) => void;
  readonly onStartNewThread?: (checkout: WorktreesOverviewCheckout) => void;
  readonly onWorktreeRemoved?: () => void;
}) {
  const { checkout, projectWorkspaceRoot } = props;
  const theme = useTheme();
  const m = useMessages();
  const [settledExpanded, setSettledExpanded] = useState(false);
  const [removing, setRemoving] = useState(false);

  const providers =
    useAtomValue(serverEnvironment.providersValueAtom(checkout.environmentId)) ?? [];
  const canOperate = useEnvironmentScope(checkout.environmentId, AuthOrchestrationOperateScope);
  const canRemoveWorktree = useAtomValue(
    vcsEnvironment.removeWorktree.permissionAtom(checkout.environmentId),
  );

  const isRunningContention = checkout.contentionLevel === "running";
  const hasContention = checkout.hasSharedCheckoutContention;
  const borderColor = isRunningContention
    ? theme.dangerBorder
    : hasContention
      ? theme.warningBorder
      : props.isCurrentCheckout === true
        ? theme.primary
        : theme.borderSubtle;

  const openThread =
    props.onOpenThread ??
    ((environmentId: EnvironmentId, threadId: ThreadId) => {
      openAppLink({ kind: "thread", environmentId, threadId });
    });

  const startNewThread = () => {
    if (props.onStartNewThread !== undefined) {
      props.onStartNewThread(checkout);
      return;
    }
    beginNewChatInWorktree({
      environmentId: checkout.environmentId,
      projectId: checkout.projectId,
      branch: checkout.branch,
      worktreePath: checkout.isMain ? null : checkout.path,
    });
    openNewChatWithDraft();
  };

  const showRemove =
    !checkout.isMain && !checkout.isGitPrimary && checkout.existsOnDisk && canRemoveWorktree;
  const removeDisabled = !checkout.canSafelyRemove || removing;
  const canStart = canOperate && checkout.existsOnDisk;

  const handleRemoveWorktree = async () => {
    if (!showRemove || removeDisabled) return;
    const isDirty = readCheckoutDirtyState(checkout.environmentId, checkout.path) === true;
    const confirmed = await confirm({
      title: m(msg("Remove worktree?")),
      message: isDirty
        ? m(
            msg`${{ name: checkout.displayName }} has uncommitted changes. Force-remove this worktree from disk? Local edits inside it will be lost.`,
          )
        : m(
            msg`Remove linked worktree ${{ name: checkout.displayName }} from disk? The Git branch itself is preserved.`,
          ),
      confirmText: isDirty ? m(msg("Force remove")) : m(msg("Remove")),
      destructive: true,
    });
    if (!confirmed) return;

    const runRemove = (force: boolean) =>
      runAtomCommand(
        appAtomRegistry,
        vcsEnvironment.removeWorktree,
        {
          environmentId: checkout.environmentId,
          input: {
            cwd: projectWorkspaceRoot,
            path: checkout.path,
            force,
          },
        },
        { reportFailure: false },
      );

    setRemoving(true);
    try {
      let outcome = await runRemove(isDirty);
      if (outcome._tag === "Failure" && !isAtomCommandInterrupted(outcome) && !isDirty) {
        const error = squashAtomCommandFailure(outcome);
        const failureText = errorDisplayMessage(error, m) ?? String(error);
        if (looksLikeDirtyWorktreeFailure(failureText)) {
          const forceConfirmed = await confirm({
            title: m(msg("Worktree has uncommitted changes")),
            message: m(
              msg`${{ name: checkout.displayName }} has modified or untracked files. Force-remove it anyway?`,
            ),
            confirmText: m(msg("Force remove")),
            destructive: true,
          });
          if (!forceConfirmed) return;
          outcome = await runRemove(true);
        }
      }
      if (outcome._tag === "Failure") {
        if (!isAtomCommandInterrupted(outcome)) {
          const error = squashAtomCommandFailure(outcome);
          alert(
            m(msg("Could not remove worktree")),
            errorDisplayMessage(error, m) ?? m(msg("The worktree could not be removed.")),
          );
        }
        return;
      }
      props.onWorktreeRemoved?.();
      showToast({
        message: m(msg`Removed ${{ name: checkout.displayName }}`),
        actionTitle: "",
        onAction: () => {},
        onDismiss: () => {},
      });
      setTimeout(() => hideToast(), 2_200);
    } finally {
      setRemoving(false);
    }
  };

  const branchLabel =
    checkout.branch ??
    (checkout.isDetached
      ? checkout.headSha
        ? checkout.headSha.slice(0, 7)
        : m(msg("Detached HEAD"))
      : null);

  return (
    <View
      layout={{
        borderWidth: 1,
        paddingLeft: 12,
        paddingRight: 12,
        paddingTop: 10,
        paddingBottom: 10,
        gap: 8,
      }}
      style={{
        background: theme.listCard,
        borderColor,
        cornerRadius: 14,
        cornerCurve: "continuous",
      }}
    >
      <View layout={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <View layout={{ flex: 1, gap: 4 }}>
          <View layout={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 6 }}>
            <View
              layout={{
                paddingLeft: 6,
                paddingRight: 6,
                paddingTop: 2,
                paddingBottom: 2,
              }}
              style={{
                background: checkout.isMain ? theme.subtle : colorWithAlpha(theme.primary, 0.14),
                cornerRadius: 6,
              }}
            >
              <Text
                fontSize={11}
                fontWeight="semibold"
                color={checkout.isMain ? theme.secondary : theme.primaryText}
              >
                {checkout.isMain
                  ? m(msg({ context: "main repository checkout, not a linked worktree" })`Local`)
                  : m(msg({ context: "linked git worktree badge" })`Worktree`)}
              </Text>
            </View>
            <Text
              fontSize={14.5}
              fontWeight="semibold"
              color={theme.foreground}
              numberOfLines={1}
              ellipsizeMode="tail"
              layout={{ flexShrink: 1 }}
            >
              {checkout.displayName}
            </Text>
            {props.isCurrentCheckout === true ? (
              <View
                layout={{
                  paddingLeft: 5,
                  paddingRight: 5,
                  paddingTop: 1,
                  paddingBottom: 1,
                }}
                style={{
                  background: colorWithAlpha(theme.primary, 0.16),
                  cornerRadius: 5,
                }}
              >
                <Text fontSize={10.5} fontWeight="semibold" color={theme.primaryText}>
                  {m(msg({ context: "current checkout indicator" })`Here`)}
                </Text>
              </View>
            ) : null}
          </View>

          <View layout={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 6 }}>
            {branchLabel !== null ? (
              <View layout={{ flexDirection: "row", alignItems: "center", gap: 4, flexShrink: 1 }}>
                <Icon name="arrow.triangle.branch" size={12} color={theme.iconMuted} />
                <Text
                  fontSize={12}
                  color={theme.secondary}
                  numberOfLines={1}
                  ellipsizeMode="tail"
                  layout={{ flexShrink: 1 }}
                >
                  {branchLabel}
                </Text>
              </View>
            ) : null}
            {checkout.linkedPullRequests.map((pr) => {
              const prColor = prBadgeColor(theme, pr);
              return (
                <View
                  key={pr.key}
                  layout={{
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 3,
                    paddingLeft: 6,
                    paddingRight: 6,
                    paddingTop: 2,
                    paddingBottom: 2,
                  }}
                  style={{
                    background: colorWithAlpha(prColor, 0.14),
                    cornerRadius: 6,
                  }}
                >
                  <Icon name="pull-request" size={10} color={prColor} />
                  <Text fontSize={11} fontWeight="semibold" color={prColor} numberOfLines={1}>
                    {`#${pr.number}`}
                  </Text>
                </View>
              );
            })}
            {props.showStatusBadge !== false ? (
              <CheckoutGitStatusBadge
                environmentId={checkout.environmentId}
                cwd={checkout.path}
                existsOnDisk={checkout.existsOnDisk}
              />
            ) : null}
          </View>
        </View>

        <View layout={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
          {canStart ? (
            <Pressable
              onPress={startNewThread}
              accessibilityTitle={m(msg("New thread in worktree"))}
              layout={{
                width: 30,
                height: 30,
                alignItems: "center",
                justifyContent: "center",
              }}
              style={{
                background: theme.subtle,
                cornerRadius: 15,
              }}
            >
              <Icon name="plus" size={14} color={theme.foreground} />
            </Pressable>
          ) : null}
          {showRemove ? (
            <Pressable
              onPress={() => void handleRemoveWorktree()}
              disabled={removeDisabled}
              accessibilityTitle={m(msg("Remove worktree"))}
              layout={{
                width: 30,
                height: 30,
                alignItems: "center",
                justifyContent: "center",
              }}
              style={{
                background: colorWithAlpha(theme.danger, 0.12),
                cornerRadius: 15,
                opacity: removeDisabled ? 0.35 : 1,
              }}
            >
              <Icon name="trash" size={13} color={theme.danger} />
            </Pressable>
          ) : null}
        </View>
      </View>

      {hasContention ? (
        <View
          layout={{
            flexDirection: "row",
            alignItems: "center",
            gap: 6,
            paddingLeft: 8,
            paddingRight: 8,
            paddingTop: 6,
            paddingBottom: 6,
            borderWidth: 1,
          }}
          style={{
            background: isRunningContention ? theme.dangerBackground : theme.warningBackground,
            borderColor: isRunningContention ? theme.dangerBorder : theme.warningBorder,
            cornerRadius: 8,
          }}
        >
          <Icon
            name="exclamationmark.triangle"
            size={13}
            color={isRunningContention ? theme.danger : theme.warning}
          />
          <Text
            fontSize={12}
            fontWeight="medium"
            color={isRunningContention ? theme.danger : theme.warningForeground}
            numberOfLines={2}
            layout={{ flex: 1 }}
          >
            {isRunningContention
              ? m(
                  msg`${plural(
                    { count: checkout.runningAgentCount },
                    {
                      one: part`${{ count: checkout.runningAgentCount }} running agent shares this checkout`,
                      other: part`${{ count: checkout.runningAgentCount }} running agents share this checkout`,
                    },
                  )}`,
                )
              : m(
                  msg`${plural(
                    { count: checkout.activeAgentCount },
                    {
                      one: part`${{ count: checkout.activeAgentCount }} active agent shares this checkout`,
                      other: part`${{ count: checkout.activeAgentCount }} active agents share this checkout`,
                    },
                  )}`,
                )}
          </Text>
        </View>
      ) : null}

      {checkout.activeAgents.length > 0 ? (
        <View layout={{ gap: 2 }}>
          {checkout.activeAgents.map((row) => (
            <WorktreeAgentRow
              key={`${row.thread.environmentId}:${row.thread.id}`}
              row={row}
              providers={providers}
              canOperate={canOperate}
              onOpenThread={openThread}
            />
          ))}
        </View>
      ) : (
        <Text fontSize={12.5} color={theme.muted} layout={{ paddingLeft: 4 }}>
          {m(msg("No active agents"))}
        </Text>
      )}

      {checkout.settledAgents.length > 0 ? (
        <View layout={{ gap: 4 }}>
          <Pressable
            onPress={() => setSettledExpanded((open) => !open)}
            layout={{
              flexDirection: "row",
              alignItems: "center",
              gap: 4,
              paddingLeft: 4,
              paddingTop: 2,
              paddingBottom: 2,
            }}
          >
            <Icon
              name={settledExpanded ? "chevron.down" : "chevron.right"}
              size={10}
              color={theme.iconMuted}
            />
            <Text fontSize={12} fontWeight="medium" color={theme.muted}>
              {settledExpanded
                ? m(msg`Hide ${{ count: checkout.settledAgents.length }} settled`)
                : m(msg`+${{ count: checkout.settledAgents.length }} settled`)}
            </Text>
          </Pressable>
          {settledExpanded ? (
            <View layout={{ gap: 2 }}>
              {checkout.settledAgents.map((row) => (
                <WorktreeAgentRow
                  key={`${row.thread.environmentId}:${row.thread.id}`}
                  row={row}
                  providers={providers}
                  canOperate={canOperate}
                  onOpenThread={openThread}
                />
              ))}
            </View>
          ) : null}
        </View>
      ) : null}
    </View>
  );
});
