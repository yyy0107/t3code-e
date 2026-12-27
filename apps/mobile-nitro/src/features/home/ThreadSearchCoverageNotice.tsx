import {
  describeThreadSearchStatus,
  isShortQueryWithoutMessageTokens,
  type ThreadSearchStatus,
} from "@t3tools/client-runtime/state/thread-search";
import { msg } from "gt-i18n";
import { Text, View } from "nitro-ui-renderer";
import { useState } from "react";

import { useMessages } from "../../i18n/messages.ts";
import { Pressable } from "../../ui/Pressable.tsx";
import { useTheme } from "../../ui/theme.ts";

export function ThreadSearchCoverageNotice({
  status,
  isPending,
  query,
  displayLimited = false,
  titlesOnly = false,
  horizontalPadding = 16,
}: {
  readonly status: ThreadSearchStatus | null | undefined;
  readonly isPending: boolean;
  readonly query: string;
  readonly displayLimited?: boolean;
  readonly titlesOnly?: boolean;
  readonly horizontalPadding?: number;
}) {
  const m = useMessages();
  const theme = useTheme();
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
    m,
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

  const summaryColor =
    notice.tone === "error"
      ? theme.danger
      : notice.tone === "warning"
        ? theme.warningForeground
        : theme.muted;

  return (
    <View
      layout={{
        paddingLeft: horizontalPadding,
        paddingRight: horizontalPadding,
        paddingTop: 10,
        paddingBottom: 10,
        gap: 6,
      }}
    >
      <View layout={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <Text fontSize={12} color={summaryColor} layout={{ flex: 1 }}>
          {notice.summary}
        </Text>
        {singleRetryEnvironmentId !== undefined && status ? (
          <Pressable
            accessibilityTitle={m(msg("Retry"))}
            onPress={() => status.retry(singleRetryEnvironmentId)}
            layout={{ paddingLeft: 8, paddingRight: 8, paddingTop: 4, paddingBottom: 4 }}
            style={{ background: theme.secondaryFill, cornerRadius: 6 }}
          >
            <Text fontSize={12} fontWeight="medium" color={theme.secondaryFillForeground}>
              {m(msg("Retry"))}
            </Text>
          </Pressable>
        ) : null}
        {hasBreakdown ? (
          <Pressable
            accessibilityTitle={expanded ? m(msg("Hide details")) : m(msg("Details"))}
            onPress={() => setToggleState({ key: noticeKey, expanded: !expanded })}
            layout={{ paddingLeft: 6, paddingRight: 6, paddingTop: 4, paddingBottom: 4 }}
          >
            <Text fontSize={12} fontWeight="medium" color={theme.muted}>
              {expanded ? m(msg("Hide details")) : m(msg("Details"))}
            </Text>
          </Pressable>
        ) : null}
      </View>
      {expanded && hasBreakdown ? (
        <View layout={{ gap: 6 }}>
          {notice.details.map((detail) => (
            <View
              key={detail.environmentId}
              layout={{ flexDirection: "row", alignItems: "center", gap: 8 }}
            >
              <Text fontSize={12} color={theme.muted} layout={{ flex: 1 }}>
                {`${detail.label}: ${detail.text}`}
              </Text>
              {detail.canRetry && status ? (
                <Pressable
                  accessibilityTitle={m(msg`Retry ${{ label: detail.label }}`)}
                  onPress={() => status.retry(detail.environmentId)}
                  layout={{ paddingLeft: 8, paddingRight: 8, paddingTop: 3, paddingBottom: 3 }}
                  style={{ background: theme.secondaryFill, cornerRadius: 6 }}
                >
                  <Text fontSize={12} fontWeight="medium" color={theme.secondaryFillForeground}>
                    {m(msg("Retry"))}
                  </Text>
                </Pressable>
              ) : null}
            </View>
          ))}
          {notice.notes.map((note) => (
            <Text key={note} fontSize={12} color={theme.muted}>
              {note}
            </Text>
          ))}
        </View>
      ) : null}
    </View>
  );
}
