import {
  normalizeProviderAccentColor,
  resolveProviderInstanceDisplayName,
  shouldShowInstanceBadge,
} from "@t3tools/client-runtime/state/provider-instance-display";
import type {
  WorktreesOverviewAgentRow,
  WorktreesOverviewAgentStatus,
  WorktreesOverviewOriginParent,
} from "@t3tools/client-runtime/state/worktrees-overview";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { useGT } from "gt-react-native";
import { Pressable, View } from "react-native";

import { ProviderIcon, ProviderInstanceIcon } from "../../components/ProviderIcon";
import { RelativeTime } from "../../components/RelativeTime";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { cn } from "../../lib/cn";
import { useEnvironmentServerConfig } from "../../state/entities";

function statusDotClassName(status: WorktreesOverviewAgentStatus): string {
  switch (status) {
    case "running":
      return "bg-emerald-500";
    case "waiting":
      return "bg-sky-500";
    case "attention":
      return "bg-amber-500";
    case "error":
      return "bg-rose-500";
    case "unread":
      return "bg-primary";
    case "idle":
      return "bg-foreground-muted/35";
  }
}

function useStatusLabel(status: WorktreesOverviewAgentStatus): string {
  const gt = useGT();
  switch (status) {
    case "running":
      return gt({ context: "agent run status" })`Running`;
    case "waiting":
      return gt({ context: "agent run status" })`Waiting`;
    case "attention":
      return gt({ context: "agent run status" })`Needs attention`;
    case "error":
      return gt({ context: "agent run status" })`Failed`;
    case "unread":
      return gt({ context: "agent run status" })`Unread`;
    case "idle":
      return gt({ context: "agent run status" })`Idle`;
  }
}

function statusTextClassName(status: WorktreesOverviewAgentStatus): string {
  switch (status) {
    case "running":
      return "text-adaptive-emerald-600-400";
    case "waiting":
      return "text-primary";
    case "attention":
      return "text-adaptive-amber-700-300";
    case "error":
      return "text-adaptive-rose-600-400";
    case "unread":
      return "text-primary";
    case "idle":
      return "text-foreground-muted";
  }
}

export function WorktreeAgentRowView(props: {
  readonly row: WorktreesOverviewAgentRow;
  readonly depth?: number;
  readonly currentThreadId?: ThreadId | null;
  readonly currentEnvironmentId?: EnvironmentId | null;
  readonly stoppingThreadKey?: string | null;
  readonly onSelectThread: (environmentId: EnvironmentId, threadId: ThreadId) => void;
  readonly onSelectOriginParent?: (origin: WorktreesOverviewOriginParent) => void;
  readonly onStopAgent?: (row: WorktreesOverviewAgentRow) => void;
  readonly canOperate?: boolean;
}) {
  const gt = useGT();
  const { row } = props;
  const depth = props.depth ?? 0;
  const statusLabel = useStatusLabel(row.status);
  const serverConfig = useEnvironmentServerConfig(row.thread.environmentId);
  const normalizedProviders = (serverConfig?.providers ?? []).map((candidate) => ({
    ...candidate,
    driverKind: candidate.driver,
    accentColor: normalizeProviderAccentColor(candidate.accentColor),
  }));
  const provider = normalizedProviders.find(
    (candidate) => candidate.instanceId === row.thread.modelSelection.instanceId,
  );
  const showInstanceBadge =
    provider !== undefined && shouldShowInstanceBadge(provider, normalizedProviders);
  const isCurrent =
    props.currentThreadId !== undefined &&
    props.currentThreadId !== null &&
    props.currentEnvironmentId !== undefined &&
    props.currentEnvironmentId !== null &&
    row.thread.environmentId === props.currentEnvironmentId &&
    row.thread.id === props.currentThreadId;
  const threadKey = `${row.thread.environmentId}:${row.thread.id}`;
  const stopping = props.stoppingThreadKey === threadKey;
  const title = row.thread.title.trim() || gt`Untitled thread`;
  const indentPadding = Math.min(depth, 3) * 16;

  return (
    <View>
      <View
        className={cn(
          "flex-row items-center gap-2 rounded-xl px-2.5 py-2",
          isCurrent && "bg-primary/10",
        )}
        style={indentPadding > 0 ? { marginLeft: indentPadding } : undefined}
      >
        {depth > 0 ? (
          <View className="h-5 w-0.5 self-center rounded-full bg-border-strong" />
        ) : null}

        <Pressable
          accessibilityRole="button"
          accessibilityLabel={title}
          onPress={() => props.onSelectThread(row.thread.environmentId, row.thread.id)}
          className="min-w-0 flex-1 flex-row items-center gap-2.5 active:opacity-70"
        >
          <View className={cn("size-2 shrink-0 rounded-full", statusDotClassName(row.status))} />
          <View className="shrink-0">
            {provider && showInstanceBadge ? (
              <ProviderInstanceIcon
                provider={provider.driver}
                iconUrl={provider.iconUrl}
                size={15}
                displayName={resolveProviderInstanceDisplayName(provider)}
                accentColor={provider.accentColor}
                showBadge
              />
            ) : provider ? (
              <ProviderIcon provider={provider.driver} iconUrl={provider.iconUrl} size={15} />
            ) : (
              <SymbolView name="robot" size={14} tintColorClassName="accent-icon-muted" />
            )}
          </View>

          <View className="min-w-0 flex-1 gap-0.5">
            <View className="flex-row items-center gap-1.5">
              <Text
                numberOfLines={1}
                className={cn(
                  "min-w-0 shrink text-sm",
                  row.isSettled
                    ? "text-foreground-muted"
                    : isCurrent
                      ? "font-t3-bold text-primary"
                      : "font-t3-medium text-foreground",
                )}
              >
                {title}
              </Text>
              {isCurrent ? (
                <View className="rounded-full bg-primary/15 px-1.5 py-0.5">
                  <Text className="text-2xs font-t3-medium text-primary">
                    {gt({ context: "badge for the currently open thread" })`Current`}
                  </Text>
                </View>
              ) : null}
            </View>

            <View className="flex-row flex-wrap items-center gap-x-2 gap-y-0.5">
              <Text className={cn("text-2xs font-t3-medium", statusTextClassName(row.status))}>
                {statusLabel}
              </Text>
              {row.isSubagent ? (
                <Text className="text-2xs text-foreground-muted">
                  {gt({ context: "badge for a delegated subagent thread" })`Subagent`}
                </Text>
              ) : null}
              <Text className="text-2xs text-foreground-muted">
                <RelativeTime timestamp={row.thread.updatedAt} />
              </Text>
            </View>

            {row.originParent !== null ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={gt`Open parent thread ${{ title: row.originParent.title }}`}
                hitSlop={4}
                onPress={(event) => {
                  event.stopPropagation();
                  if (props.onSelectOriginParent) {
                    props.onSelectOriginParent(row.originParent!);
                  } else {
                    props.onSelectThread(
                      row.originParent!.environmentId,
                      row.originParent!.threadId,
                    );
                  }
                }}
                className="mt-0.5 self-start flex-row items-center gap-1 rounded-full bg-subtle px-2 py-0.5 active:opacity-70"
              >
                <SymbolView
                  name="arrow.left"
                  size={10}
                  tintColorClassName="accent-foreground-muted"
                />
                <Text numberOfLines={1} className="max-w-[180px] text-2xs text-foreground-muted">
                  {gt`From ${{ parent: row.originParent.title || gt`Untitled thread` }}`}
                </Text>
              </Pressable>
            ) : null}
          </View>
        </Pressable>

        {row.isRunning && props.onStopAgent && props.canOperate !== false ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={gt`Stop ${{ title }}`}
            hitSlop={8}
            disabled={stopping}
            onPress={() => props.onStopAgent?.(row)}
            className={cn(
              "size-7 shrink-0 items-center justify-center rounded-full bg-rose-500/12 active:opacity-70",
              stopping && "opacity-45",
            )}
          >
            <SymbolView name="stop.fill" size={11} tintColorClassName="accent-destructive" />
          </Pressable>
        ) : (
          <SymbolView name="chevron.right" size={11} tintColorClassName="accent-foreground-muted" />
        )}
      </View>

      {row.sharedChildren.length > 0 ? (
        <View className="gap-0.5">
          {row.sharedChildren.map((child) => (
            <WorktreeAgentRowView
              key={`${child.thread.environmentId}:${child.thread.id}`}
              row={child}
              depth={depth + 1}
              currentThreadId={props.currentThreadId}
              currentEnvironmentId={props.currentEnvironmentId}
              stoppingThreadKey={props.stoppingThreadKey}
              onSelectThread={props.onSelectThread}
              onSelectOriginParent={props.onSelectOriginParent}
              onStopAgent={props.onStopAgent}
              canOperate={props.canOperate}
            />
          ))}
        </View>
      ) : null}
    </View>
  );
}
