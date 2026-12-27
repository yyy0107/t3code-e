import {
  describeThreadSearchStatus,
  isShortQueryWithoutMessageTokens,
  type ThreadSearchStatus,
} from "@t3tools/client-runtime/state/thread-search";
import { useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { Pressable, Text, View } from "react-native";

import { cn } from "../../lib/cn";

export function ThreadSearchCoverageNotice({
  status,
  isPending,
  query,
  displayLimited = false,
  titlesOnly = false,
  compact = false,
  className,
}: {
  readonly status: ThreadSearchStatus | null | undefined;
  readonly isPending: boolean;
  readonly query: string;
  readonly displayLimited?: boolean;
  readonly titlesOnly?: boolean;
  readonly compact?: boolean;
  readonly className?: string;
}) {
  const gt = useGT();
  const messages = useMessages();
  const [toggleState, setToggleState] = useState<{
    readonly key: string;
    readonly expanded: boolean;
  } | null>(null);

  const notice = describeThreadSearchStatus(
    {
      status,
      isPending,
      displayLimited,
      titlesOnly,
      messagesSkippedForShortQuery: isShortQueryWithoutMessageTokens(query, titlesOnly),
    },
    messages,
  );
  if (notice === null) return null;

  const noticeKey = status?.key ?? query.trim();
  const hasBreakdown = notice.details.length > 1 || notice.notes.length > 0;
  const defaultExpanded =
    hasBreakdown &&
    (notice.retryableEnvironmentIds.length > 0 ||
      status?.summary.partial === true ||
      status?.summary.failed === true);
  const expanded =
    toggleState !== null && toggleState.key === noticeKey ? toggleState.expanded : defaultExpanded;
  const singleRetryEnvironmentId =
    !hasBreakdown && notice.retryableEnvironmentIds.length === 1
      ? notice.retryableEnvironmentIds[0]
      : undefined;

  const toneClass =
    notice.tone === "error"
      ? "text-danger-foreground"
      : notice.tone === "warning"
        ? "text-warning-foreground"
        : "text-foreground-muted";

  return (
    <View
      accessible
      accessibilityLiveRegion={isPending ? "none" : "polite"}
      className={cn(
        "border-t border-border-subtle",
        compact ? "px-3 py-2" : "px-4 py-2.5",
        className,
      )}
    >
      <View className="flex-row items-center justify-between gap-2">
        <Text className={cn("flex-1 text-xs leading-4", toneClass)}>{notice.summary}</Text>
        <View className="flex-row items-center gap-2">
          {singleRetryEnvironmentId !== undefined && status ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={gt`Retry`}
              onPress={() => status.retry(singleRetryEnvironmentId)}
              className="rounded-md bg-secondary px-2 py-1"
            >
              <Text className="text-xs font-medium text-secondary-foreground">{gt`Retry`}</Text>
            </Pressable>
          ) : null}
          {hasBreakdown ? (
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ expanded }}
              onPress={() => setToggleState({ key: noticeKey, expanded: !expanded })}
              className="rounded-md px-1.5 py-1"
            >
              <Text className="text-xs font-medium text-foreground-muted">
                {expanded ? gt`Hide details` : gt`Details`}
              </Text>
            </Pressable>
          ) : null}
        </View>
      </View>
      {expanded && hasBreakdown ? (
        <View className="mt-1.5 gap-1.5">
          {notice.details.map((detail) => (
            <View
              key={detail.environmentId}
              className="flex-row items-center justify-between gap-2"
            >
              <Text className="flex-1 text-xs leading-4 text-foreground-muted">
                <Text className="font-medium text-foreground">{detail.label}</Text>
                {`: ${detail.text}`}
              </Text>
              {detail.canRetry && status ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={gt`Retry ${{ label: detail.label }}`}
                  onPress={() => status.retry(detail.environmentId)}
                  className="rounded-md bg-secondary px-2 py-0.5"
                >
                  <Text className="text-xs font-medium text-secondary-foreground">{gt`Retry`}</Text>
                </Pressable>
              ) : null}
            </View>
          ))}
          {notice.notes.map((note) => (
            <Text key={note} className="text-xs leading-4 text-foreground-muted">
              {note}
            </Text>
          ))}
        </View>
      ) : null}
    </View>
  );
}
