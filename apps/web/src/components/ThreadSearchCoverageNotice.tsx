import {
  describeThreadSearchStatus,
  isShortQueryWithoutMessageTokens,
  type ThreadSearchStatus,
} from "@t3tools/client-runtime/state/thread-search";
import { useGT, useMessages } from "gt-react";
import { ChevronDownIcon, ChevronRightIcon, RotateCwIcon } from "lucide-react";
import { useState } from "react";

import { cn } from "~/lib/utils";
import { Button } from "./ui/button";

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
      ? "text-destructive"
      : notice.tone === "warning"
        ? "text-warning-foreground"
        : "text-muted-foreground";

  return (
    <div
      role="status"
      aria-live={isPending ? "off" : "polite"}
      className={cn(
        "border-t border-border/60 text-xs",
        compact ? "px-2.5 py-2" : "px-3 py-2",
        className,
      )}
    >
      <div className="flex items-start justify-between gap-2">
        <p className={cn("min-w-0 leading-4", toneClass)}>{notice.summary}</p>
        <div className="flex shrink-0 items-center gap-1">
          {singleRetryEnvironmentId !== undefined && status ? (
            <Button
              type="button"
              variant="ghost"
              size="micro"
              onClick={() => status.retry(singleRetryEnvironmentId)}
            >
              <RotateCwIcon aria-hidden />
              {gt`Retry`}
            </Button>
          ) : null}
          {hasBreakdown ? (
            <Button
              type="button"
              variant="ghost"
              size="micro"
              aria-expanded={expanded}
              onClick={() => setToggleState({ key: noticeKey, expanded: !expanded })}
            >
              {expanded ? <ChevronDownIcon aria-hidden /> : <ChevronRightIcon aria-hidden />}
              {expanded ? gt`Hide details` : gt`Details`}
            </Button>
          ) : null}
        </div>
      </div>
      {expanded && hasBreakdown ? (
        <ul className="mt-1.5 space-y-1 text-2xs text-muted-foreground">
          {notice.details.map((detail) => (
            <li
              key={detail.environmentId}
              className="flex items-center justify-between gap-2 leading-4"
            >
              <span className="min-w-0">
                <bdi className="font-medium text-foreground">{detail.label}</bdi>
                {": "}
                <span>{detail.text}</span>
              </span>
              {detail.canRetry && status ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="micro"
                  aria-label={gt`Retry ${{ label: detail.label }}`}
                  onClick={() => status.retry(detail.environmentId)}
                >
                  <RotateCwIcon aria-hidden />
                  {gt`Retry`}
                </Button>
              ) : null}
            </li>
          ))}
          {notice.notes.map((note) => (
            <li key={note} className="leading-4">
              {note}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
