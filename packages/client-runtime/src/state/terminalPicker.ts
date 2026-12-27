import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import {
  DEFAULT_TERMINAL_ID,
  type TerminalMetadataStreamEvent,
  type TerminalSummary,
} from "@t3tools/contracts/terminal";
import { fileBasename, isWindowsAbsolutePath } from "@t3tools/shared/path";
import { nextTerminalId, terminalNumber } from "@t3tools/shared/terminalLabels";
import { getTerminalLabel, resolveTerminalSessionLabel } from "@t3tools/shared/terminalLabelsCopy";
import { type M, msg } from "gt-i18n";

import {
  applyTerminalMetadataStreamEvent,
  selectKnownTerminalSessions,
  type KnownTerminalSession,
  type KnownTerminalSessionTarget,
  type TerminalSessionState,
} from "./terminalSession.ts";

type Purpose = "live" | "running";

export interface TerminalMetadataFeed {
  readonly environmentId: EnvironmentId;
  readonly terminals: readonly TerminalSummary[];
  readonly snapshotId: string | symbol;
  readonly epoch: symbol;
  readonly membershipOf: (summary: TerminalSummary, purpose: Purpose) => number | undefined;
}

// Native menus dispatch string IDs against the latest items. Never recycle a token across
// subscriptions, even when the host reuses a terminal ID and shell PID.
let nextMembership = 0;

function isLive(status: TerminalSessionState["status"]) {
  return status === "starting" || status === "running";
}

function isRunning(summary: TerminalSummary) {
  return summary.status === "running" && summary.hasRunningSubprocess;
}

export function createTerminalMetadataReducer(environmentId: EnvironmentId) {
  const memberships = new WeakMap<TerminalSummary, { live: number; running?: number }>();
  function track(summary: TerminalSummary, previous?: TerminalSummary) {
    if (!isLive(summary.status)) return;
    const retained =
      previous &&
      (previous.pid === summary.pid || (previous.status === "starting" && previous.pid === null))
        ? memberships.get(previous)
        : undefined;
    memberships.set(summary, {
      live: retained?.live ?? ++nextMembership,
      ...(isRunning(summary) ? { running: retained?.running ?? ++nextMembership } : {}),
    });
  }
  return (
    feed: TerminalMetadataFeed | null,
    event: TerminalMetadataStreamEvent,
  ): TerminalMetadataFeed | null => {
    if (event.type === "snapshot") {
      for (const summary of event.terminals) track(summary);
      return {
        environmentId,
        terminals: event.terminals,
        snapshotId: event.managerId ?? Symbol(),
        epoch: Symbol(),
        membershipOf: (summary, purpose) => memberships.get(summary)?.[purpose],
      };
    }
    if (feed === null) return null;
    const terminals = applyTerminalMetadataStreamEvent(feed.terminals, event, (previous) => {
      if (event.type === "upsert") track(event.terminal, previous);
    });
    return { ...feed, terminals };
  };
}

export interface TerminalSelection {
  readonly target: KnownTerminalSessionTarget;
  readonly purpose: Purpose;
  readonly membership: number;
  readonly epoch: symbol;
  readonly snapshotId: string | symbol;
  readonly shellPid: number | null;
}

function matchingSessions(ref: ScopedThreadRef, feed: TerminalMetadataFeed | null) {
  if (feed === null || feed.environmentId !== ref.environmentId) return [];
  return selectKnownTerminalSessions(feed.terminals, ref.environmentId, ref.threadId);
}

export function terminalSelections(
  ref: ScopedThreadRef,
  feed: TerminalMetadataFeed | null,
  purpose: Purpose,
) {
  const selections: TerminalSelection[] = [];
  if (!feed) return selections;
  const sessions = matchingSessions(ref, feed);
  if (sessions.length === 0) return selections;
  const seen = new Set<string>();
  for (const {
    target,
    state: { summary },
  } of sessions) {
    if (!summary || seen.has(target.terminalId)) continue;
    const membership = feed.membershipOf(summary, purpose);
    if (membership === undefined) continue;
    seen.add(target.terminalId);
    selections.push({
      target,
      purpose,
      membership,
      epoch: feed.epoch,
      snapshotId: feed.snapshotId,
      shellPid: summary.pid,
    });
  }
  return selections;
}

export function sameTerminalSelections(
  left: readonly TerminalSelection[],
  right: readonly TerminalSelection[],
) {
  return (
    left.length === right.length &&
    left.every(
      (selection, index) =>
        selection.membership === right[index]?.membership &&
        selection.epoch === right[index]?.epoch,
    )
  );
}

export function validateTerminalChoice(
  ref: ScopedThreadRef,
  choice: TerminalSelection,
  latest: TerminalMetadataFeed | null,
  purpose: Purpose,
): "ok" | "unavailable" | "stale" {
  if (!latest) return "unavailable";
  const { target } = choice;
  if (
    choice.purpose !== purpose ||
    target.environmentId !== ref.environmentId ||
    target.threadId !== ref.threadId ||
    latest.epoch !== choice.epoch ||
    latest.snapshotId !== choice.snapshotId
  )
    return "stale";
  const summary = matchingSessions(ref, latest).find(
    (session) => session.target.terminalId === target.terminalId,
  )?.state.summary;
  if (
    !summary ||
    !isLive(summary.status) ||
    (purpose === "running" && !isRunning(summary)) ||
    latest.membershipOf(summary, purpose) !== choice.membership ||
    (choice.shellPid !== null && choice.shellPid !== summary.pid)
  )
    return "stale";
  return "ok";
}

export function terminalDirectory(input: string | null): string | null {
  if (!input) return null;
  // Backslashes are legal in POSIX folder names.
  if (isWindowsAbsolutePath(input)) return fileBasename(input);
  const normalized = input.replace(/\/+$/, "");
  return normalized.length === 0 ? "/" : normalized.slice(normalized.lastIndexOf("/") + 1);
}

export interface TerminalMenuSession {
  readonly terminalId: string;
  readonly cwd: string | null;
  readonly status: TerminalSessionState["status"];
  readonly hasRunningSubprocess: boolean;
  readonly displayLabel: string;
  readonly updatedAt: string | null;
}

export interface TerminalChoice extends TerminalMenuSession {
  readonly selection: TerminalSelection | null;
  readonly qualifier: string | null;
  readonly directory: string | null;
}

export function terminalChoices(
  ref: ScopedThreadRef | null,
  feed: TerminalMetadataFeed | null,
  purpose: Purpose,
  resolve: M,
  current?: TerminalMenuSession,
): readonly TerminalChoice[] {
  const sessions = ref ? matchingSessions(ref, feed) : [];
  const selections = ref ? terminalSelections(ref, feed, purpose) : [];
  const byId = new Map(sessions.map(({ target, state }) => [target.terminalId, state.summary]));
  const rows: Array<TerminalMenuSession & { selection: TerminalSelection | null }> = selections.map(
    (selection) => {
      const { terminalId } = selection.target;
      const summary = byId.get(terminalId)!;
      return {
        terminalId,
        selection,
        cwd: summary.cwd,
        status: summary.status,
        displayLabel: resolveTerminalSessionLabel(terminalId, summary, resolve),
        hasRunningSubprocess: summary.hasRunningSubprocess,
        updatedAt: summary.updatedAt,
      };
    },
  );
  if (current && purpose === "live" && !rows.some((row) => row.terminalId === current.terminalId)) {
    rows.push({ ...current, selection: null });
    rows.sort(compareTerminals);
  }
  const labels = new Set<string>();
  const duplicates = new Set<string>();
  const numbers = new Set<string>();
  let usePositions = false;
  const names = rows.map(({ terminalId, displayLabel }, index) => {
    const number = terminalNumber(terminalId);
    if (!number || numbers.has(number)) usePositions = true;
    if (number) numbers.add(number);
    const name =
      !number && displayLabel === terminalId
        ? getTerminalLabel(`term-${index + 1}`, resolve)
        : displayLabel;
    if (labels.has(name)) duplicates.add(name);
    labels.add(name);
    return name;
  });
  return rows.map((row, index) => {
    const displayLabel = names[index]!;
    const number = usePositions ? index + 1 : terminalNumber(row.terminalId);
    return {
      ...row,
      displayLabel,
      qualifier: duplicates.has(displayLabel) ? `#${number}` : null,
      directory: terminalDirectory(row.cwd),
    };
  });
}

function compareTerminals(
  left: { readonly terminalId: string },
  right: { readonly terminalId: string },
) {
  return left.terminalId.localeCompare(right.terminalId, undefined, { numeric: true });
}

export function pickRunningTerminalSessionForBootstrap(sessions: readonly KnownTerminalSession[]) {
  const running = sessions.filter((session) => isLive(session.state.status));
  return (
    running.find((session) => session.target.terminalId === DEFAULT_TERMINAL_ID) ??
    running[0] ??
    null
  );
}

/** Only a real exit can switch to a neighboring terminal. */
export function previousLiveTerminalId(input: {
  readonly sessions: readonly Pick<TerminalMenuSession, "status" | "terminalId">[];
  readonly exitedTerminalId: string;
}): string | null {
  const live = input.sessions
    .filter((session) => session.terminalId !== input.exitedTerminalId && isLive(session.status))
    .sort(compareTerminals);
  const previous = live.findLast(
    (session) =>
      session.terminalId.localeCompare(input.exitedTerminalId, undefined, { numeric: true }) < 0,
  );
  return (previous ?? live[0])?.terminalId ?? null;
}

export const terminalUnavailableMessage = msg(
  "This terminal is no longer available. Choose a terminal again.",
);

/** Count the mounted terminal before sessions load, or new-terminal navigation may replace it with itself. */
export function nextOpenTerminalId(input: {
  readonly listedTerminalIds: ReadonlyArray<string>;
  readonly activeRouteTerminalId?: string | null;
  readonly uniqueSuffix?: string;
}): string {
  const listed = input.listedTerminalIds.filter((id) => id.trim().length > 0);
  const routeId = input.activeRouteTerminalId?.trim() ? input.activeRouteTerminalId : null;

  if (!routeId || listed.includes(routeId)) {
    return nextTerminalId(listed, input.uniqueSuffix);
  }

  return nextTerminalId([...listed, routeId], input.uniqueSuffix);
}

export function resolveProjectScriptTerminalId(input: {
  readonly existingTerminalIds: ReadonlyArray<string>;
  readonly hasRunningTerminal: boolean;
  readonly uniqueSuffix?: string;
}): string {
  if (!input.hasRunningTerminal && input.uniqueSuffix === undefined) {
    return DEFAULT_TERMINAL_ID;
  }

  return nextTerminalId(input.existingTerminalIds, input.uniqueSuffix);
}

export interface PendingTerminalLaunch {
  readonly cwd: string;
  readonly worktreePath: string | null;
  readonly env?: Record<string, string>;
  readonly initialInput?: string;
  readonly stopOnSettle?: boolean;
}

const pendingTerminalLaunches = new Map<string, PendingTerminalLaunch>();

function pendingTerminalLaunchKey(input: KnownTerminalSessionTarget): string {
  return JSON.stringify([input.environmentId, input.threadId, input.terminalId]);
}

export function stagePendingTerminalLaunch(input: {
  readonly target: KnownTerminalSessionTarget;
  readonly launch: PendingTerminalLaunch;
}) {
  pendingTerminalLaunches.set(pendingTerminalLaunchKey(input.target), {
    ...input.launch,
    ...(input.launch.env && { env: { ...input.launch.env } }),
  });
}

export function takePendingTerminalLaunch(
  target: KnownTerminalSessionTarget,
): PendingTerminalLaunch | null {
  const key = pendingTerminalLaunchKey(target);
  const launch = pendingTerminalLaunches.get(key) ?? null;
  if (launch) {
    pendingTerminalLaunches.delete(key);
  }

  return launch;
}

export function hasPendingTerminalLaunch(target: KnownTerminalSessionTarget) {
  return pendingTerminalLaunches.has(pendingTerminalLaunchKey(target));
}

export function liveTerminalMenuItem(
  choice: TerminalChoice,
  status: string,
  select: (selection: TerminalSelection) => void,
  currentId?: string,
) {
  const { selection, displayLabel, qualifier, directory } = choice;
  return {
    id: selection ? `terminal-session:${selection.membership}` : "terminal-current",
    title: qualifier ? `${qualifier} · ${displayLabel}` : displayLabel,
    icon: "terminal",
    subtitle: [status, directory].filter(Boolean).join(" · "),
    selected: choice.terminalId === currentId,
    disabled: !selection,
    onPress: () => {
      if (selection) select(selection);
    },
  };
}

export function selectLiveTerminal(
  ref: ScopedThreadRef,
  selection: TerminalSelection,
  latest: TerminalMetadataFeed | null,
  resolve: M,
  alert: (title: string, message: string) => void,
): string | null {
  if (validateTerminalChoice(ref, selection, latest, "live") !== "ok") {
    alert(resolve(msg("Terminal")), resolve(terminalUnavailableMessage));
    return null;
  }
  if (hasPendingTerminalLaunch(selection.target)) {
    alert(
      resolve(msg("Terminal")),
      resolve(msg("A terminal launch is pending. Wait for it to finish and choose again.")),
    );
    return null;
  }
  return selection.target.terminalId;
}
