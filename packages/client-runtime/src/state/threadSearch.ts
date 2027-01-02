import { EnvironmentId, ProjectId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedProjectRef } from "@t3tools/contracts/environment";
import {
  isListedThreadLineage,
  type OrchestrationV2SearchThreadsInput,
  type OrchestrationV2SearchThreadsResult,
  type OrchestrationV2ThreadFamily,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts/orchestrationV2";
import {
  OrchestrationSearchThreadsInput,
  type OrchestrationThreadSearchMatch,
  type ThreadSearchCoverage,
} from "@t3tools/contracts/threadSearch";
import { EnvironmentAuthorizationError } from "@t3tools/contracts/auth";
import { normalizeThreadSearchQuery } from "@t3tools/shared/String";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { type M, mSource, msg, part, plural } from "gt-i18n";
import {
  foldSearchQuery,
  foldWords,
  messageSearchTokens,
  THREAD_OPEN_DEDUPE_MS,
  type ThreadSearchSubject,
} from "@t3tools/shared/paletteSearch";
import { foldLatinDiacritics } from "@t3tools/shared/path";
import { threadSearchPullRequests } from "@t3tools/shared/threadPullRequests";

import type { EnvironmentPresentation } from "../connection/presentation.ts";
import { scopeThreadRef, scopedThreadKey } from "../environment/scoped.ts";
import { sideThreadKindOf } from "../sideThread.ts";
import { threadKey } from "./entities.ts";
import type { EnvironmentThreadShell } from "./models.ts";
import { getThreadSortTimestamp } from "./threadSort.ts";

/**
 * This client's own thread opens. Recents and palette ranking read them before the server echo
 * arrives, and they decide when an open is worth sending. One per client, shared by its palette and
 * its visit tracker.
 */
export interface ThreadOpenLedger {
  /** Records that this client opened a thread, and says whether to send the open now. */
  readonly claim: (environmentId: EnvironmentId, threadId: string, now: number) => boolean;
  /** Clears the active-thread dedupe lock when leaving a thread so returning persists a new open. */
  readonly release: (environmentId: EnvironmentId, threadId: string) => void;
  /**
   * What the web and mobile palettes rank a thread shell by. Pass the environment label only
   * when there are two or more environments.
   */
  readonly subject: (
    thread: ThreadSearchShell,
    projectTitle: string | null | undefined,
    environmentLabel?: string | null,
  ) => ThreadSearchSubject;
  /** A thread's recency alone, for callers that rank without searching. */
  readonly recency: (thread: ThreadSearchShell) => ThreadRecency;
}

export function makeThreadOpenLedger(): ThreadOpenLedger {
  // When this client last sent an open per thread, by its own clock: a server timestamp would be
  // off by any clock skew. Reopening the same active thread within THREAD_OPEN_DEDUPE_MS is
  // deduped, while switching to another thread sends an open so the server persists the latest
  // access order.
  const sentOpens = new Map<string, number>();
  // When this client last opened each thread, sent or not.
  const localOpens = new Map<EnvironmentId, Map<string, number>>();
  let lastOpenedKey: string | null = null;
  // A keystroke ranks the same shells again, so a subject is built once per shell.
  const subjects = new WeakMap<
    ThreadSearchShell,
    {
      readonly projectTitle: string | null | undefined;
      readonly environmentLabel: string | null | undefined;
      readonly localOpenedAt: number;
      readonly subject: ThreadSearchSubject;
    }
  >();
  return {
    claim: (environmentId, threadId, now) => {
      let byThread = localOpens.get(environmentId);
      if (byThread === undefined) {
        byThread = new Map();
        localOpens.set(environmentId, byThread);
      }
      if (now > (byThread.get(threadId) ?? Number.NEGATIVE_INFINITY)) byThread.set(threadId, now);
      const key = `${environmentId}:${threadId}`;
      if (
        key === lastOpenedKey &&
        now - (sentOpens.get(key) ?? Number.NEGATIVE_INFINITY) < THREAD_OPEN_DEDUPE_MS
      ) {
        return false;
      }
      lastOpenedKey = key;
      sentOpens.set(key, now);
      return true;
    },
    release: (environmentId, threadId) => {
      if (lastOpenedKey === `${environmentId}:${threadId}`) lastOpenedKey = null;
    },
    subject: (thread, projectTitle, environmentLabel) => {
      const cached = subjects.get(thread);
      const localOpenedAt = localOpens.get(thread.environmentId)?.get(thread.id) ?? 0;
      if (
        cached !== undefined &&
        cached.projectTitle === projectTitle &&
        cached.environmentLabel === environmentLabel &&
        cached.localOpenedAt === localOpenedAt
      ) {
        return cached.subject;
      }
      const subject = buildThreadSearchSubject(
        thread,
        projectTitle,
        environmentLabel,
        localOpenedAt,
      );
      subjects.set(thread, { projectTitle, environmentLabel, localOpenedAt, subject });
      return subject;
    },
    recency: (thread) =>
      threadRecency(thread, localOpens.get(thread.environmentId)?.get(thread.id) ?? 0),
  };
}

/**
 * The ledger apps/web and mobile record opens in. Their palettes and client-runtime's thread lists
 * rank by its subjects; web-effect provides its own through `ThreadOpens`.
 */
export const appThreadOpens = makeThreadOpenLedger();
export const threadSearchSubject = appThreadOpens.subject;
export const threadSearchRecency = appThreadOpens.recency;
export const claimThreadOpen = appThreadOpens.claim;

/** The client's open ledger, for clients that read client-runtime without atoms. */
export class ThreadOpens extends Context.Service<ThreadOpens, ThreadOpenLedger>()(
  "@t3tools/client-runtime/state/threadSearch/ThreadOpens",
) {
  static readonly layer = Layer.sync(ThreadOpens, makeThreadOpenLedger);
}

export interface EnvironmentThreadSearchMatch extends OrchestrationThreadSearchMatch {
  readonly environmentId: EnvironmentId;
}

export type SearchOutcome = { readonly environmentId: EnvironmentId } & (
  | { readonly state: "pending" }
  | { readonly state: "failed"; readonly retrying: boolean; readonly denied?: true }
  | { readonly state: "unavailable" }
  | { readonly state: "answered"; readonly coverage?: ThreadSearchCoverage }
);

export function summarizeThreadSearch(outcomes: ReadonlyArray<SearchOutcome>) {
  let pending = 0;
  let answered = 0;
  for (const outcome of outcomes) {
    if (outcome.state === "pending") pending++;
    if (outcome.state === "answered") answered++;
  }
  const planned = outcomes.length;
  const missing = planned - pending - answered;
  return {
    planned,
    pending,
    answered,
    missing,
    failed: planned > 0 && pending === 0 && answered === 0,
    partial: answered > 0 && missing > 0,
  };
}

export interface ThreadSearchStatus {
  readonly key: string;
  readonly outcomes: ReadonlyArray<SearchOutcome>;
  readonly summary: ReturnType<typeof summarizeThreadSearch>;
  readonly labels: ReadonlyMap<EnvironmentId, string>;
  readonly titlesOnly: boolean;
  readonly queryLimited: boolean;
  readonly retry: (environmentId: EnvironmentId) => void;
}

export type ThreadSearchNoticeTone = "info" | "warning" | "error";

export interface ThreadSearchEnvironmentNotice {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly state: SearchOutcome["state"];
  readonly text: string;
  readonly canRetry: boolean;
  readonly retrying: boolean;
  readonly denied: boolean;
}

export interface ThreadSearchCoveragePresentation {
  readonly summary: string;
  readonly tone: ThreadSearchNoticeTone;
  readonly details: ReadonlyArray<ThreadSearchEnvironmentNotice>;
  readonly retryableEnvironmentIds: ReadonlyArray<EnvironmentId>;
  readonly notes: ReadonlyArray<string>;
}

export interface ThreadSearchStatusInput {
  readonly status: ThreadSearchStatus | null | undefined;
  readonly isPending: boolean;
  readonly displayLimited?: boolean;
  readonly messagesSkippedForShortQuery?: boolean;
  readonly titlesOnly?: boolean;
}

export function isQueryLimitedByLength(query: string): boolean {
  const trimmed = query.trim();
  return trimmed.length > 0 && normalizeThreadSearchQuery(query) !== trimmed;
}

export function isShortQueryWithoutMessageTokens(query: string, titlesOnly?: boolean): boolean {
  if (titlesOnly === true) return false;
  const normalized = normalizeThreadSearchQuery(query);
  return normalized.length > 0 && messageSearchTokens(normalized).long.length === 0;
}

export function mergeThreadSearchStatuses(
  statuses: ReadonlyArray<ThreadSearchStatus | null | undefined>,
): ThreadSearchStatus | null {
  const active = statuses.filter((item): item is ThreadSearchStatus => item != null);
  if (active.length === 0) return null;
  if (active.length === 1) return active[0]!;
  const outcomeByEnv = new Map<EnvironmentId, SearchOutcome>();
  const labels = new Map<EnvironmentId, string>();
  const ownerByEnv = new Map<EnvironmentId, ThreadSearchStatus>();
  for (const status of active) {
    for (const [envId, label] of status.labels) {
      if (!labels.has(envId)) labels.set(envId, label);
    }
    for (const outcome of status.outcomes) {
      outcomeByEnv.set(outcome.environmentId, outcome);
      ownerByEnv.set(outcome.environmentId, status);
    }
  }
  const outcomes = [...outcomeByEnv.values()].sort((left, right) =>
    left.environmentId.localeCompare(right.environmentId),
  );
  return {
    key: active.map((status) => status.key).join("|"),
    outcomes,
    summary: summarizeThreadSearch(outcomes),
    labels,
    titlesOnly: active.every((status) => status.titlesOnly),
    queryLimited: active.some((status) => status.queryLimited),
    retry: (environmentId) => ownerByEnv.get(environmentId)?.retry(environmentId),
  };
}

function coverageLimitMessages(
  coverage: ThreadSearchCoverage | undefined,
  titlesOnly: boolean,
  m: M,
): Array<string> {
  const reasons: Array<string> = [];
  if (titlesOnly) {
    if (coverage?.olderTitlesLimited === true) {
      reasons.push(m(msg("Older settled thread titles were capped")));
    }
    return reasons;
  }
  if (coverage === undefined) {
    reasons.push(m(msg("Didn't report search coverage")));
    return reasons;
  }
  if (coverage.window === "overflow") {
    reasons.push(m(msg("Older message candidates were skipped")));
  }
  if (coverage.hitCap === true) {
    reasons.push(m(msg("Reached the message hit limit")));
  }
  if (coverage.messages === "scan") {
    reasons.push(m(msg("Only recently written messages were scanned")));
  }
  if (coverage.olderTitlesLimited === true) {
    reasons.push(m(msg("Older settled thread titles were capped")));
  }
  if (coverage.resultsLimited === true) {
    reasons.push(m(msg("More threads matched than returned")));
  }
  if (coverage.messages === "trigram" && coverage.window === "unknown") {
    reasons.push(m(msg("Couldn't confirm whether earlier candidates exist")));
  }
  return reasons;
}

/**
 * Shared user-facing search coverage summary and per-environment details.
 * Returns `null` when the search finished cleanly with no missing environments or limits.
 */
export function describeThreadSearchStatus(
  input: ThreadSearchStatusInput,
  m: M = mSource,
): ThreadSearchCoveragePresentation | null {
  const status = input.status ?? null;
  const titlesOnly = input.titlesOnly ?? status?.titlesOnly ?? false;
  const displayLimited = input.displayLimited === true;
  const queryLimited = status?.queryLimited === true;
  const shortQuerySkipped = input.messagesSkippedForShortQuery === true && !titlesOnly;

  const notes: Array<string> = [];
  if (queryLimited) notes.push(m(msg("Only the start of the query was searched")));
  if (displayLimited) notes.push(m(msg("Only the top matching threads are shown")));
  if (shortQuerySkipped && (status === null || status.summary.planned === 0)) {
    notes.push(m(msg("Message text isn't searched for short queries")));
  }

  const outcomes = status?.outcomes ?? [];
  const summary = status?.summary ?? summarizeThreadSearch([]);
  const details: Array<ThreadSearchEnvironmentNotice> = [];
  const retryableEnvironmentIds: Array<EnvironmentId> = [];

  let anyOverflow = false;
  let anyHitCap = false;
  let anyScan = false;
  let anyOlderTitlesLimited = false;
  let anyResultsLimited = false;
  let anyUnknownWindow = false;
  let anyMissingCoverage = false;
  let unavailableCount = 0;
  let deniedCount = 0;

  for (const outcome of outcomes) {
    const label = status?.labels.get(outcome.environmentId) ?? outcome.environmentId;
    if (outcome.state === "unavailable") {
      unavailableCount += 1;
      details.push({
        environmentId: outcome.environmentId,
        label,
        state: outcome.state,
        text: m(msg("Offline")),
        canRetry: false,
        retrying: false,
        denied: false,
      });
      continue;
    }
    if (outcome.state === "failed") {
      if (outcome.denied === true) deniedCount += 1;
      const canRetry = !outcome.retrying && outcome.denied !== true;
      if (canRetry) retryableEnvironmentIds.push(outcome.environmentId);
      details.push({
        environmentId: outcome.environmentId,
        label,
        state: outcome.state,
        text:
          outcome.denied === true
            ? m(msg("Permission required to search"))
            : outcome.retrying
              ? m(msg("Retrying…"))
              : m(msg("Didn't return results")),
        canRetry,
        retrying: outcome.retrying,
        denied: outcome.denied === true,
      });
      continue;
    }
    if (outcome.state === "pending") {
      continue;
    }
    const coverage = outcome.coverage;
    if (!titlesOnly) {
      if (coverage === undefined) {
        anyMissingCoverage = true;
      } else {
        if (coverage.window === "overflow") anyOverflow = true;
        if (coverage.hitCap === true) anyHitCap = true;
        if (coverage.messages === "scan") anyScan = true;
        if (coverage.resultsLimited === true) anyResultsLimited = true;
        if (coverage.messages === "trigram" && coverage.window === "unknown") {
          anyUnknownWindow = true;
        }
      }
    }
    if (coverage?.olderTitlesLimited === true) anyOlderTitlesLimited = true;
    const reasons = coverageLimitMessages(coverage, titlesOnly, m);
    if (reasons.length > 0) {
      details.push({
        environmentId: outcome.environmentId,
        label,
        state: outcome.state,
        text: reasons.join(" · "),
        canRetry: false,
        retrying: false,
        denied: false,
      });
    }
  }

  if (input.isPending) {
    if (summary.planned > 1 && summary.missing > 0) {
      return {
        summary: m(
          msg`Searching ${plural(
            { count: summary.planned },
            {
              one: part`${{ count: summary.planned }} environment`,
              other: part`${{ count: summary.planned }} environments`,
            },
          )} (${{ answered: summary.answered }} answered, ${{ missing: summary.missing }} unavailable)…`,
        ),
        tone: "warning",
        details,
        retryableEnvironmentIds,
        notes,
      };
    }
    if (summary.planned > 1 && summary.answered > 0) {
      return {
        summary: m(
          msg`Searching remaining environments (${{ answered: summary.answered }}/${{ planned: summary.planned }})…`,
        ),
        tone: "info",
        details,
        retryableEnvironmentIds,
        notes,
      };
    }
    return {
      summary: titlesOnly
        ? m(msg("Searching older threads…"))
        : m(msg("Searching thread messages…")),
      tone: "info",
      details,
      retryableEnvironmentIds,
      notes,
    };
  }

  if (summary.planned === 0) {
    if (shortQuerySkipped) {
      return {
        summary: m(msg("Message text isn't searched for short queries")),
        tone: "info",
        details: [],
        retryableEnvironmentIds: [],
        notes: [],
      };
    }
    if (displayLimited) {
      return {
        summary: m(msg("Only the top matching threads are shown")),
        tone: "info",
        details: [],
        retryableEnvironmentIds: [],
        notes: [],
      };
    }
    return null;
  }

  if (summary.failed) {
    let text: string;
    if (unavailableCount === summary.planned) {
      const onlyLabel = summary.planned === 1 ? details[0]?.label : undefined;
      text =
        onlyLabel !== undefined
          ? m(msg`${{ label: onlyLabel }} is offline`)
          : m(
              msg`${plural(
                { count: summary.planned },
                {
                  one: part`${{ count: summary.planned }} environment went offline during search`,
                  other: part`${{ count: summary.planned }} environments went offline during search`,
                },
              )}`,
            );
    } else if (deniedCount === summary.planned) {
      text = m(msg("Permission required to search"));
    } else {
      text = titlesOnly
        ? m(msg("Couldn't search older threads"))
        : m(msg("Couldn't get search results from any environment"));
    }
    return {
      summary: text,
      tone: "error",
      details,
      retryableEnvironmentIds,
      notes,
    };
  }

  if (summary.partial) {
    return {
      summary: m(
        msg`${{ missing: summary.missing }} of ${plural(
          { count: summary.planned },
          {
            one: part`${{ count: summary.planned }} environment`,
            other: part`${{ count: summary.planned }} environments`,
          },
        )} didn't return results`,
      ),
      tone: "warning",
      details,
      retryableEnvironmentIds,
      notes,
    };
  }

  if (anyOverflow) {
    return {
      summary: m(msg("Older message candidates were skipped. Try a more specific keyword.")),
      tone: "warning",
      details,
      retryableEnvironmentIds,
      notes,
    };
  }
  if (anyHitCap) {
    return {
      summary: m(msg("Reached the message hit limit. Try a more specific keyword.")),
      tone: "warning",
      details,
      retryableEnvironmentIds,
      notes,
    };
  }
  if (anyScan) {
    return {
      summary: m(
        msg("Only recently written messages were scanned; earlier messages may not be covered."),
      ),
      tone: "info",
      details,
      retryableEnvironmentIds,
      notes,
    };
  }
  if (anyOlderTitlesLimited) {
    return {
      summary: m(msg("Older settled thread titles were capped.")),
      tone: "info",
      details,
      retryableEnvironmentIds,
      notes,
    };
  }
  if (anyResultsLimited) {
    return {
      summary: m(msg("More threads matched than shown. Try a more specific keyword.")),
      tone: "info",
      details,
      retryableEnvironmentIds,
      notes,
    };
  }
  if (displayLimited) {
    return {
      summary: m(msg("Only the top matching threads are shown.")),
      tone: "info",
      details,
      retryableEnvironmentIds,
      notes,
    };
  }
  if (queryLimited) {
    return {
      summary: m(msg("Only the start of the query was searched.")),
      tone: "info",
      details,
      retryableEnvironmentIds,
      notes,
    };
  }
  if (anyUnknownWindow) {
    return {
      summary: m(
        msg("Search checked a fixed window; couldn't confirm whether earlier candidates exist."),
      ),
      tone: "info",
      details,
      retryableEnvironmentIds,
      notes,
    };
  }
  if (anyMissingCoverage) {
    return {
      summary: m(msg("An environment didn't report search coverage.")),
      tone: "info",
      details,
      retryableEnvironmentIds,
      notes,
    };
  }
  return null;
}

const isDenied = Schema.is(EnvironmentAuthorizationError);
function classifySearchResult<E>(
  environmentId: EnvironmentId,
  result: AsyncResult.AsyncResult<OrchestrationV2SearchThreadsResult, E>,
): SearchOutcome {
  if (AsyncResult.isFailure(result)) {
    const denied = Option.exists(Cause.findErrorOption(result.cause), isDenied);
    return {
      environmentId,
      state: "failed",
      retrying: result.waiting,
      ...(denied ? { denied: true } : {}),
    };
  }
  if (result.waiting) return { environmentId, state: "pending" };
  if (!AsyncResult.isSuccess(result)) return { environmentId, state: "unavailable" };
  const coverage = result.value.coverage;
  return { environmentId, state: "answered", ...(coverage ? { coverage } : {}) };
}

export interface ThreadSearchResultsState {
  readonly outcomes: ReadonlyArray<SearchOutcome>;
  readonly matches: ReadonlyArray<EnvironmentThreadSearchMatch>;
  readonly isLoading: boolean;
  /**
   * Every environment asked failed to answer, so an empty result says nothing about matches. One
   * environment failing beside another that answered still counts as an answer.
   */
  readonly failed: boolean;
  /** Rows of matching older settled threads, which shells that omit them do not hold. */
  readonly rows: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly read: OrchestrationV2ThreadFamily;
  }>;
}

// Pickers test one query against every title, so the last query's words are kept (long pastes are not).
let lastTitleSearch: { readonly query: string; readonly words: ReadonlyArray<string> } | undefined;

function titleQueryWords(query: string): ReadonlyArray<string> {
  if (lastTitleSearch?.query === query) return lastTitleSearch.words;
  // Locale-free like the server: Turkish casing would turn the folded "I" of "İ" into "ı".
  const needle = foldSearchQuery(foldLatinDiacritics(query));
  // An exact query ("fix sidebar") matches its words together; otherwise each word matches anywhere.
  const words =
    needle.length === 0 ? [] : needle.startsWith('"') ? [needle.slice(1, -1)] : needle.split(" ");
  if (query.length <= 1024) lastTitleSearch = { query, words };
  return words;
}

/**
 * Local title filter for pickers that also show server title search results.
 * Folds like the server search, so it keeps the older threads that search returned.
 */
export function threadTitleMatchesQuery(title: string, query: string): boolean {
  const words = titleQueryWords(query);
  if (words.length === 0) return true;
  const folded = foldWords(foldLatinDiacritics(title));
  return words.every((word) => folded.includes(word));
}

export function isFoundUnderParent(thread: {
  readonly [Key in "delegatedFrom" | "parentMoved" | "settledOverride"]?:
    | EnvironmentThreadShell[Key]
    | undefined;
}): boolean {
  return (
    thread.delegatedFrom != null &&
    (thread.parentMoved !== true || thread.settledOverride === "settled")
  );
}

type MovableThread = Pick<EnvironmentThreadShell, "environmentId" | "id"> & {
  readonly handoff?: EnvironmentThreadShell["handoff"] | undefined;
  readonly movedFrom?: EnvironmentThreadShell["movedFrom"];
};

/**
 * The threads `keep` accepts, without the copies moved threads left behind. A copy whose machine
 * went offline before this client heard of the move is known only from its continuation.
 */
export function filterWithoutMovedCopies<T extends MovableThread>(
  threads: ReadonlyArray<T>,
  keep: (thread: T) => boolean,
): T[] {
  const copies = new Set<string>();
  const kept = threads.filter((thread) => {
    if (thread.movedFrom !== undefined) copies.add(threadKey(thread.movedFrom));
    return thread.handoff?.state !== "departed" && keep(thread);
  });
  if (copies.size === 0) return kept;
  return kept.filter(
    (thread) =>
      !copies.has(threadKey({ environmentId: thread.environmentId, threadId: thread.id })),
  );
}

export interface FilterSearchableThreadsOptions {
  /**
   * Include non-archived side chats and subagent child threads whose listed
   * ancestor is live and not archived. Workflow steps and remote delegates
   * remain excluded.
   */
  readonly includeChildThreads?: boolean;
}

export type SearchResultChildKind = "side-chat" | "subagent" | "provider-subagent";

export interface SearchResultParentContext {
  readonly kind: SearchResultChildKind;
  readonly parentKey: string;
  readonly parentTitle: string;
}

export type SearchResultParentContextThread = Pick<
  EnvironmentThreadShell,
  "environmentId" | "id" | "lineage" | "title"
> & {
  readonly archivedAt?:
    | EnvironmentThreadShell["archivedAt"]
    | OrchestrationV2ThreadShell["archivedAt"]
    | undefined;
  readonly delegatedFrom?: EnvironmentThreadShell["delegatedFrom"] | undefined;
  readonly parentMoved?: EnvironmentThreadShell["parentMoved"];
  readonly settledOverride?: EnvironmentThreadShell["settledOverride"] | undefined;
  readonly creationSource?: OrchestrationV2ThreadShell["creationSource"] | undefined;
  readonly source?: Pick<OrchestrationV2ThreadShell, "creationSource"> | undefined;
};

export type SearchResultThreadIndex<T> = ReadonlyMap<string, T> | ReadonlyArray<T>;

function isSearchableChildLineage(lineage: EnvironmentThreadShell["lineage"]): boolean {
  if (lineage.workflowStep === true) return false;
  if (lineage.sideChat === true) return lineage.parentThreadId !== null;
  return lineage.relationshipToParent === "subagent" && lineage.parentThreadId !== null;
}

function resolveSearchResultChildKind(
  thread: Pick<SearchResultParentContextThread, "lineage" | "creationSource" | "source">,
): SearchResultChildKind | null {
  if (thread.lineage.workflowStep === true) return null;
  const creationSource = thread.creationSource ?? thread.source?.creationSource;
  return sideThreadKindOf({
    lineage: thread.lineage,
    ...(creationSource === undefined ? {} : { creationSource }),
  });
}

function isThreadMap<T>(index: SearchResultThreadIndex<T>): index is ReadonlyMap<string, T> {
  return !Array.isArray(index);
}

function lookupThreadInIndex<T extends Pick<EnvironmentThreadShell, "environmentId" | "id">>(
  index: SearchResultThreadIndex<T>,
  ref: { readonly environmentId: EnvironmentId; readonly threadId: ThreadId },
): T | undefined {
  if (isThreadMap(index)) {
    return index.get(scopedThreadKey(ref)) ?? index.get(threadKey(ref));
  }
  return index.find(
    (candidate) => candidate.environmentId === ref.environmentId && candidate.id === ref.threadId,
  );
}

/**
 * Filters a thread list to searchable conversations, excluding archived threads,
 * delegates under a parent, workflow steps, and departed copies. Unsettled delegates
 * whose parent moved away remain searchable; `includeChildThreads` keeps live side chats/subagents.
 */
export function filterSearchableThreads<
  T extends MovableThread &
    Pick<EnvironmentThreadShell, "archivedAt" | "lineage"> & {
      readonly delegatedFrom?: EnvironmentThreadShell["delegatedFrom"] | undefined;
      readonly parentMoved?: EnvironmentThreadShell["parentMoved"];
      readonly settledOverride?: EnvironmentThreadShell["settledOverride"] | undefined;
    },
>(threads: ReadonlyArray<T>, options?: FilterSearchableThreadsOptions): T[] {
  if (options?.includeChildThreads !== true) {
    return filterWithoutMovedCopies(
      threads,
      (thread) =>
        thread.archivedAt === null &&
        !isFoundUnderParent(thread) &&
        isListedThreadLineage(thread.lineage),
    );
  }

  const byKey = new Map<string, T>();
  const movedCopies = new Set<string>();
  for (const thread of threads) {
    byKey.set(threadKey({ environmentId: thread.environmentId, threadId: thread.id }), thread);
    if (thread.movedFrom !== undefined) {
      movedCopies.add(threadKey(thread.movedFrom));
    }
  }

  const ancestorSearchable = new Map<string, boolean>();
  const hasLiveListedAncestor = (thread: T): boolean => {
    const startKey = threadKey({ environmentId: thread.environmentId, threadId: thread.id });
    const cached = ancestorSearchable.get(startKey);
    if (cached !== undefined) return cached;

    const path: string[] = [startKey];
    const visited = new Set<string>(path);
    let current: T = thread;
    let valid = false;

    for (;;) {
      const parentId = current.lineage.parentThreadId;
      if (parentId === null) break;
      const parentKey = threadKey({ environmentId: current.environmentId, threadId: parentId });
      const cachedParent = ancestorSearchable.get(parentKey);
      if (cachedParent !== undefined) {
        valid = cachedParent;
        break;
      }
      if (visited.has(parentKey)) break;
      visited.add(parentKey);
      const parent = byKey.get(parentKey);
      if (
        parent === undefined ||
        parent.archivedAt !== null ||
        isFoundUnderParent(parent) ||
        parent.handoff?.state === "departed" ||
        movedCopies.has(parentKey) ||
        parent.lineage.workflowStep === true
      ) {
        break;
      }
      if (isListedThreadLineage(parent.lineage)) {
        valid = true;
        break;
      }
      path.push(parentKey);
      current = parent;
    }

    for (const key of path) {
      ancestorSearchable.set(key, valid);
    }
    return valid;
  };

  return filterWithoutMovedCopies(threads, (thread) => {
    if (thread.archivedAt !== null || isFoundUnderParent(thread)) return false;
    if (isListedThreadLineage(thread.lineage)) return true;
    return isSearchableChildLineage(thread.lineage) && hasLiveListedAncestor(thread);
  });
}

/**
 * Resolves the child kind and nearest live listed ancestor for a matched child
 * thread, or `null` for listed threads, workflow steps, or archived/missing parents.
 */
export function resolveSearchResultParentContext(
  thread: SearchResultParentContextThread,
  threadIndex: SearchResultThreadIndex<SearchResultParentContextThread>,
): SearchResultParentContext | null {
  const kind = resolveSearchResultChildKind(thread);
  if (kind === null) return null;

  const visited = new Set<string>([
    threadKey({ environmentId: thread.environmentId, threadId: thread.id }),
  ]);
  let current: SearchResultParentContextThread = thread;

  for (;;) {
    const parentId = current.lineage.parentThreadId;
    if (parentId === null) return null;
    const parentRef = scopeThreadRef(current.environmentId, parentId);
    const parentEntityKey = threadKey(parentRef);
    if (visited.has(parentEntityKey)) return null;
    visited.add(parentEntityKey);

    const parent = lookupThreadInIndex(threadIndex, parentRef);
    if (
      parent === undefined ||
      parent.archivedAt != null ||
      isFoundUnderParent(parent) ||
      parent.lineage.workflowStep === true
    ) {
      return null;
    }
    if (isListedThreadLineage(parent.lineage)) {
      return {
        kind,
        parentKey: scopedThreadKey(scopeThreadRef(parent.environmentId, parent.id)),
        parentTitle: parent.title,
      };
    }
    current = parent;
  }
}

/**
 * The caller's project scope, which limits message hits on every environment, and how a search
 * reaches environments whose shells omit older settled threads (others ignore it): its names for
 * environments, which its own ranking matches, and whether to skip message search.
 */
export const ThreadSearchScope = Schema.Struct({
  /** Per-environment project filter; environments absent from this map are skipped. */
  projectIdsByEnvironment: Schema.optionalKey(
    Schema.Record(Schema.String, Schema.Array(ProjectId)),
  ),
  environmentLabels: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
  titlesOnly: Schema.optionalKey(Schema.Boolean),
  /** User selection, independent of which environments are online right now. */
  selectionKey: Schema.optionalKey(Schema.String),
  selectedEnvironmentId: Schema.optionalKey(EnvironmentId),
});
export type ThreadSearchScope = typeof ThreadSearchScope.Type;

export function groupProjectIdsByEnvironment(
  refs: ReadonlyArray<ScopedProjectRef>,
): Readonly<Record<string, ReadonlyArray<ProjectId>>> {
  const grouped = new Map<string, ProjectId[]>();
  for (const ref of refs) {
    let existing = grouped.get(ref.environmentId);
    if (existing === undefined) {
      existing = [];
      grouped.set(ref.environmentId, existing);
    }
    if (!existing.includes(ref.projectId)) existing.push(ref.projectId);
  }
  const sortedEntries = [...grouped.entries()].sort(([left], [right]) => left.localeCompare(right));
  const result: Record<string, ProjectId[]> = {};
  for (const [environmentId, ids] of sortedEntries) {
    ids.sort((left, right) => left.localeCompare(right));
    result[environmentId] = ids;
  }
  return result;
}

export function makeThreadListSearchScope(
  environmentIds: ReadonlyArray<EnvironmentId>,
  environmentLabelById: ReadonlyMap<EnvironmentId, string> | undefined,
  projectRefs: ReadonlyArray<ScopedProjectRef> | null,
): ThreadSearchScope {
  const projects =
    projectRefs === null
      ? {}
      : { projectIdsByEnvironment: groupProjectIdsByEnvironment(projectRefs) };
  if (environmentLabelById === undefined) return projects;

  const labels: Array<[EnvironmentId, string]> = [];
  for (const environmentId of environmentIds) {
    const label = environmentLabelById.get(environmentId);
    if (label !== undefined) labels.push([environmentId, label]);
  }
  return { ...projects, environmentLabels: Object.fromEntries(labels) };
}

const ThreadSearchKey = Schema.fromJsonString(
  Schema.Tuple([
    Schema.Array(EnvironmentId),
    OrchestrationSearchThreadsInput.fields.query,
    ThreadSearchScope,
    Schema.Array(EnvironmentId),
  ]),
);
const decodeThreadSearchKey = Schema.decodeUnknownOption(ThreadSearchKey);
const EMPTY_SEARCH_ROWS: ThreadSearchResultsState["rows"] = [];
const EMPTY_READS: ReadonlyArray<OrchestrationV2ThreadFamily> = [];
const EMPTY_RESULT: ThreadSearchResultsState = {
  outcomes: [],
  matches: [],
  isLoading: false,
  failed: false,
  rows: EMPTY_SEARCH_ROWS,
};

const sortedIds = <T extends string>(ids: ReadonlyArray<T>) => [...new Set(ids)].sort();

export function makeThreadSearchKey(
  environmentIds: ReadonlyArray<EnvironmentId>,
  query: string,
  scope: ThreadSearchScope = {},
  retained: ReadonlyArray<EnvironmentId> = [],
): string {
  const ids = sortedIds(environmentIds);
  return JSON.stringify([
    ids,
    normalizeThreadSearchQuery(query),
    scope,
    sortedIds(retained.filter((id) => !ids.includes(id))),
  ]);
}

export interface ThreadSearchRound {
  readonly selection: string;
  readonly participants: ReadonlyArray<EnvironmentId>;
}

export function nextThreadSearchRound(
  previous: ThreadSearchRound | null,
  selection: string,
  participants: ReadonlyArray<EnvironmentId>,
): ThreadSearchRound {
  if (previous?.selection === selection) {
    if (participants.every((id) => previous.participants.includes(id))) {
      return previous;
    }
    return {
      selection,
      participants: sortedIds([...previous.participants, ...participants]),
    };
  }
  return { selection, participants };
}

interface SearchTarget {
  readonly environmentId: EnvironmentId;
  readonly input: OrchestrationV2SearchThreadsInput;
}

function planThreadSearch(
  key: string,
  context: (id: EnvironmentId) => {
    readonly before: string | null;
    readonly revision: string;
    readonly presentation: EnvironmentPresentation | null | undefined;
  },
) {
  const parsed = decodeThreadSearchKey(key);
  const targets: SearchTarget[] = [];
  const unavailable: SearchOutcome[] = [];
  const labels = new Map<EnvironmentId, string>();
  const revisions: string[] = [];
  if (Option.isNone(parsed))
    return {
      targets,
      unavailable,
      participants: [] as ReadonlyArray<EnvironmentId>,
      labels,
      scopeKey: "",
    };
  const [ids, query, scope, retained] = parsed.value;
  const searchMessages = !scope.titlesOnly && messageSearchTokens(query).long.length > 0;
  const selected = scope.selectedEnvironmentId;
  for (const environmentId of sortedIds([...ids, ...retained, ...(selected ? [selected] : [])])) {
    const projects = scope.projectIdsByEnvironment?.[environmentId];
    if (scope.projectIdsByEnvironment && !projects?.length && !retained.includes(environmentId))
      continue;
    const { before, revision, presentation } = context(environmentId);
    if (presentation === null || presentation?.connection.signInMissing) continue;
    const connected =
      ids.includes(environmentId) &&
      (!presentation || presentation.connection.phase === "connected");
    if (!searchMessages && before === null && (connected || !retained.includes(environmentId)))
      continue;
    const label = scope.environmentLabels?.[environmentId];
    labels.set(environmentId, presentation?.entry.target.label ?? label ?? environmentId);
    if (!connected) {
      if (retained.includes(environmentId) || selected === environmentId) {
        unavailable.push({ environmentId, state: "unavailable" });
      }
      continue;
    }
    revisions.push(revision);
    targets.push({
      environmentId,
      input: {
        query,
        ...(projects ? { projectIds: sortedIds(projects) } : {}),
        ...(before === null
          ? {}
          : {
              olderSettledBefore: before,
              ...(label === undefined ? {} : { environmentLabel: label }),
              ...(searchMessages ? {} : { titlesOnly: true }),
            }),
      },
    });
  }
  const scopeKey = JSON.stringify([
    scope.selectionKey,
    scope.selectedEnvironmentId,
    scope.titlesOnly,
    targets.map(({ environmentId, input: { query: _query, ...input } }) => [environmentId, input]),
    revisions,
    unavailable,
  ]);
  const participants = sortedIds([
    ...targets.map(({ environmentId }) => environmentId),
    ...unavailable.map(({ environmentId }) => environmentId),
  ]);
  return { targets, unavailable, participants, labels, scopeKey };
}

export function threadSearchMatchKey(
  match: Pick<EnvironmentThreadSearchMatch, "environmentId" | "threadId">,
): string {
  return JSON.stringify([match.environmentId, match.threadId]);
}

/**
 * Message matches from every environment, plus, from environments whose shells omit older settled
 * threads (`olderSettledBefore` is set), the rows of the best older matches. Callers mount those
 * rows (`rows`) so their own ranking sees them, as it sees shell rows.
 */
export function createThreadSearchResultsAtomFamily<E>(options: {
  readonly getSearchAtom: (
    environmentId: EnvironmentId,
    input: OrchestrationV2SearchThreadsInput,
  ) => Atom.Atom<AsyncResult.AsyncResult<OrchestrationV2SearchThreadsResult, E>>;
  readonly olderSettledBefore?: (environmentId: EnvironmentId) => Atom.Atom<string | null>;
  readonly presentation?: (
    environmentId: EnvironmentId,
  ) => Atom.Atom<EnvironmentPresentation | null>;
  readonly revision?: (environmentId: EnvironmentId) => Atom.Atom<string>;
  readonly retryOlder?: (
    registry: AtomRegistry.AtomRegistry,
    environmentId: EnvironmentId,
    input: OrchestrationV2SearchThreadsInput,
  ) => void;
  readonly labelPrefix: string;
}) {
  const plans = Atom.family((key: string) =>
    Atom.make((get) =>
      planThreadSearch(key, (id) => ({
        before: options.olderSettledBefore ? get(options.olderSettledBefore(id)) : null,
        revision: options.revision ? get(options.revision(id)) : "",
        presentation: options.presentation ? get(options.presentation(id)) : undefined,
      })),
    ),
  );
  const results = Atom.family((key: string) =>
    Atom.make((get): ThreadSearchResultsState => {
      const { targets, unavailable } = get(plans(key));
      const outcomes = [...unavailable];
      const matches: EnvironmentThreadSearchMatch[] = [];
      const rows: Array<ThreadSearchResultsState["rows"][number]> = [];
      for (const { environmentId, input } of targets) {
        const result = get(options.getSearchAtom(environmentId, input));
        outcomes.push(classifySearchResult(environmentId, result));
        if (!AsyncResult.isSuccess(result) || result.waiting) continue;
        const value = result.value;
        // Old servers ignore projectIds. A retry must never broaden a project's results.
        const projects = input.projectIds;
        if (!input.titlesOnly) {
          for (const match of value.matches) {
            if (!projects || projects.includes(match.projectId))
              matches.push({ ...match, environmentId });
          }
        }
        const threads = projects
          ? value.threads?.filter((thread) => projects.includes(thread.projectId))
          : value.threads;
        if (threads?.length) {
          rows.push({
            environmentId,
            read: { snapshotSequence: value.snapshotSequence ?? 0, threads },
          });
        }
      }
      outcomes.sort((left, right) => left.environmentId.localeCompare(right.environmentId));
      const { pending, failed } = summarizeThreadSearch(outcomes);
      return {
        outcomes,
        matches,
        isLoading: pending > 0,
        failed,
        rows: rows.length === 0 ? EMPTY_SEARCH_ROWS : rows,
      };
    }).pipe(Atom.withLabel(options.labelPrefix)),
  );
  const rowsAtom = Atom.family((rowsKey: string) => {
    const [key, environmentId] = JSON.parse(rowsKey) as [string, EnvironmentId];
    let previous = EMPTY_READS;
    return Atom.make((get) => {
      const next = get(results(key)).rows.flatMap((row) =>
        row.environmentId === environmentId ? [row.read] : [],
      );
      if (next.length === previous.length && next.every((read, index) => read === previous[index]))
        return previous;
      previous = next.length === 0 ? EMPTY_READS : next;
      return previous;
    }).pipe(Atom.withLabel(`${options.labelPrefix}-rows:${rowsKey}`));
  });
  const retry = (
    registry: AtomRegistry.AtomRegistry,
    key: string,
    scopeKey: string,
    environmentId: EnvironmentId,
  ) => {
    const plan = registry.get(plans(key));
    if (plan.scopeKey !== scopeKey) return;
    const target = plan.targets.find((item) => item.environmentId === environmentId);
    if (!target) return;
    const atom = options.getSearchAtom(environmentId, target.input);
    const outcome = classifySearchResult(environmentId, registry.get(atom));
    if (outcome.state !== "failed" || outcome.retrying || outcome.denied) return;
    if (target.input.olderSettledBefore !== undefined) {
      options.retryOlder?.(registry, environmentId, target.input);
    } else {
      registry.refresh(atom);
    }
  };
  const emptyPlan = Atom.make({
    targets: [] as ReadonlyArray<SearchTarget>,
    unavailable: [] as ReadonlyArray<SearchOutcome>,
    participants: [] as ReadonlyArray<EnvironmentId>,
    labels: new Map<EnvironmentId, string>() as ReadonlyMap<EnvironmentId, string>,
    scopeKey: "",
  });
  return {
    empty: Atom.make(EMPTY_RESULT),
    emptyPlan,
    prepare: (
      environmentIds: ReadonlyArray<EnvironmentId>,
      query: string,
      scope: ThreadSearchScope,
      previous: ThreadSearchRound | null,
    ) => {
      const selection = JSON.stringify([
        query,
        scope.selectionKey ?? scope.projectIdsByEnvironment,
        scope.selectedEnvironmentId,
        scope.titlesOnly,
      ]);
      const retained = previous?.selection === selection ? previous.participants : [];
      const key = makeThreadSearchKey(environmentIds, query, scope, retained);
      return { selection, key, plan: plans(key) };
    },
    retry,
    mount: (
      registry: AtomRegistry.AtomRegistry,
      key: string,
      mountRows: (
        registry: AtomRegistry.AtomRegistry,
        environmentId: EnvironmentId,
        name: string,
        rows: Atom.Atom<ReadonlyArray<OrchestrationV2ThreadFamily>>,
      ) => () => void,
    ) => {
      const plan = registry.get(plans(key));
      const releases = plan.targets.map(({ environmentId }) =>
        mountRows(
          registry,
          environmentId,
          `search:${key}`,
          rowsAtom(JSON.stringify([key, environmentId])),
        ),
      );
      let mounted = true;
      return {
        key,
        scopeKey: plan.scopeKey,
        release: () => {
          mounted = false;
          for (const release of releases) release();
        },
        retry: (environmentId: EnvironmentId) => {
          if (!mounted) return;
          retry(registry, key, plan.scopeKey, environmentId);
        },
      };
    },
    results,
    /** One environment's older settled rows for a search key, for `mountRows`. */
    rows: (key: string, environmentId: EnvironmentId) =>
      rowsAtom(JSON.stringify([key, environmentId])),
  };
}

export type ThreadSearchShell = Pick<
  EnvironmentThreadShell,
  | "environmentId"
  | "id"
  | "title"
  | "branch"
  | "createdAt"
  | "updatedAt"
  | "latestUserMessageAt"
  | "latestUserAuthoredMessageAt"
  | "opens"
> &
  Partial<
    Pick<
      EnvironmentThreadShell,
      | "projectId"
      | "settledOverride"
      | "pinnedAt"
      | "pullRequests"
      | "linkedPullRequest"
      | "branchPullRequest"
      | "issues"
    >
  >;

type ThreadRecency = Required<Pick<ThreadSearchSubject, "activityAt" | "opens">>;

function threadRecency(thread: ThreadSearchShell, localOpenedAt: number): ThreadRecency {
  const activityAt = getThreadSortTimestamp(thread, "updated_at");
  // This client's own latest open counts too: the server merged it, or has
  // no record yet (an older server ignores opens).
  const opens =
    localOpenedAt > (thread.opens?.openedAt ?? 0)
      ? {
          score: 1,
          picks: [],
          ...thread.opens,
          ...(thread.opens && thread.opens.scoredAt === undefined
            ? { scoredAt: thread.opens.openedAt }
            : {}),
          openedAt: localOpenedAt,
        }
      : (thread.opens ?? null);
  return { activityAt: Number.isFinite(activityAt) ? activityAt : null, opens };
}

function buildThreadSearchSubject(
  thread: ThreadSearchShell,
  projectTitle: string | null | undefined,
  environmentLabel: string | null | undefined,
  localOpenedAt: number,
): ThreadSearchSubject {
  const { activityAt, opens } = threadRecency(thread, localOpenedAt);
  const untouchedAutomated =
    thread.latestUserMessageAt !== null &&
    thread.latestUserAuthoredMessageAt === null &&
    opens === null;
  return {
    id: thread.id,
    title: thread.title,
    branch: thread.branch,
    projectTitle: projectTitle ?? null,
    environmentLabel: environmentLabel ?? null,
    pullRequests: threadSearchPullRequests(thread),
    ...(thread.issues?.length ? { issues: thread.issues } : {}),
    activityAt,
    opens,
    ...(untouchedAutomated ? { untouchedAutomated: true } : {}),
    ...(thread.settledOverride === "settled" ? { settled: true } : {}),
    ...(thread.pinnedAt != null ? { pinned: true } : {}),
  };
}

/** Message result keys in the order a search box last showed them for `query`. */
export interface ShownOrder {
  readonly query: string;
  readonly keys: ReadonlyArray<string>;
  /** How many of `keys` are on screen; only those hold their places. */
  readonly shown: number;
  /** The match that leads; see `leadFor`. */
  readonly lead: string | null;
}

// Rows past the limit a slower environment's best matches may take.
const LATE_ROOM = 3;

/**
 * How long multi-environment message results may freely re-rank after the first environment
 * responds, unless the user touches the results first. A server with a large history takes about
 * a second to answer.
 */
export const THREAD_SEARCH_SETTLE_MS = 2_000;

/**
 * The message match to list above threads matched only by project or environment name, or null
 * while the results on screen are for another query than `typed`. Keeping it for a longer query
 * could drop it after the user has moved into the rows below, which would then move.
 */
export function leadFor(order: ShownOrder, typed: string): string | null {
  return order.query === typed.trim() ? order.lead : null;
}

/**
 * `rows` with `lead` directly above the first other one matched only by name, whether or not the
 * rows hold it already. Never moves it down, and returns `rows` itself when nothing changes.
 */
export function insertLead<T>(
  rows: ReadonlyArray<T>,
  lead: T,
  onlyByName: (row: T) => boolean,
): ReadonlyArray<T> {
  const to = rows.findIndex((row) => row !== lead && onlyByName(row));
  const from = rows.indexOf(lead);
  if (to === -1 || (from !== -1 && from < to)) return rows;
  const rest = rows.filter((row) => row !== lead);
  return [...rest.slice(0, to), lead, ...rest.slice(to)];
}

/**
 * Re-ranks freely until `locked` (the settle window or user interaction), so faster environments
 * never lock out slower ones. Then shown rows and the lead hold their places, since a late result
 * above them would move the pointer or keyboard target. Reuses `previous` when unchanged.
 */
export function nextShownOrder(
  previous: ShownOrder | null,
  query: string,
  ranked: ReadonlyArray<string>,
  limit: number,
  options?: {
    readonly locked?: boolean;
    /** Whether a match may lead: a word match in another thread than the open and listed ones. */
    readonly canLead?: (key: string) => boolean;
  },
): ShownOrder {
  const locked = options?.locked ?? previous?.query === query;
  const heldLead = previous?.query === query ? previous.lead : null;
  const lead =
    ranked.find((key) => (locked ? key === heldLead : options?.canLead?.(key) === true)) ?? null;
  if (previous?.query !== query || options?.locked === false) {
    const shown = Math.min(limit, ranked.length);
    if (
      previous?.query === query &&
      shown === previous.shown &&
      lead === previous.lead &&
      ranked.length === previous.keys.length &&
      ranked.every((key, index) => key === previous.keys[index])
    ) {
      return previous;
    }
    return { query, keys: ranked, shown, lead };
  }
  const listed = new Set(ranked);
  const kept = previous.keys.slice(0, previous.shown).filter((key) => listed.has(key));
  const held = new Set(kept);
  const seen = new Set(previous.keys);
  const rest = ranked.filter((key) => !held.has(key));
  const arrived = rest.filter((key) => !seen.has(key)).length;
  const keys = [...kept, ...rest];
  const shown = Math.min(
    keys.length,
    limit + LATE_ROOM,
    Math.max(limit, kept.length + Math.min(arrived, LATE_ROOM)),
  );
  const unchanged =
    shown === previous.shown &&
    lead === previous.lead &&
    keys.length === previous.keys.length &&
    keys.every((key, index) => key === previous.keys[index]);
  return unchanged ? previous : { query, keys, shown, lead };
}

export interface SettledThreadSearch {
  readonly key: string;
  readonly scopeKey: string;
  readonly query: string;
  readonly matches: ReadonlyArray<EnvironmentThreadSearchMatch>;
}

/**
 * What a search box shows for `query`: its own results once they arrive
 * (`ready`), else the previous results if `query` refines or widens their
 * query, so result rows do not blink out and back on every keystroke.
 * Results for an unrelated query clear.
 */
export function visibleThreadSearch(
  query: string,
  ready: SettledThreadSearch | null,
  previous: SettledThreadSearch | null,
  scopeKey: string,
): SettledThreadSearch | null {
  if (ready !== null) return ready;
  const current = foldSearchQuery(query);
  const before = foldSearchQuery(previous?.query ?? "");
  return previous !== null &&
    previous.scopeKey === scopeKey &&
    current.length > 0 &&
    before.length > 0 &&
    (current.startsWith(before) || before.startsWith(current))
    ? previous
    : null;
}
