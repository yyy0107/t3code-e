import { type EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  type TerminalAttachStreamEvent,
  type TerminalMetadataStreamEvent,
  type TerminalSessionSnapshot,
  type TerminalSummary,
  DEFAULT_MAX_TERMINAL_BUFFER_BYTES,
} from "@t3tools/contracts/terminal";
import {
  appendOutput,
  clearOutput,
  EMPTY_TERMINAL_OUTPUT_STATE,
  resetOutput,
  type TerminalOutputState,
} from "./terminalOutput.ts";

export {
  INITIAL_TERMINAL_OUTPUT_CURSOR,
  readTerminalOutputUpdate,
  terminalOutputReplay,
  terminalOutputText,
  type TerminalOutputCursor,
  type TerminalOutputState,
  type TerminalOutputUpdate,
} from "./terminalOutput.ts";
export { DEFAULT_MAX_TERMINAL_BUFFER_BYTES } from "@t3tools/contracts/terminal";

/** The PTY grid every renderer of a shared terminal draws. */
export interface TerminalGrid {
  readonly cols: number;
  readonly rows: number;
}

export interface TerminalSessionState {
  readonly summary: TerminalSummary | null;
  readonly pid: number | null;
  readonly supportsConditionalWrites: boolean;
  readonly output: TerminalOutputState;
  /** Null when the server predates shared terminal geometry. */
  readonly grid: TerminalGrid | null;
  readonly status: TerminalSessionSnapshot["status"] | "closed";
  readonly error: string | null;
  readonly hasRunningSubprocess: boolean;
  readonly updatedAt: string | null;
  readonly version: number;
  readonly lifecycleVersion: number;
  readonly attachGeneration: number;
  readonly sessionGeneration: string | null;
  readonly lastSequence: number | null;
}

export interface TerminalBufferState {
  readonly pid: number | null;
  readonly supportsConditionalWrites: boolean;
  readonly output: TerminalOutputState;
  readonly grid: TerminalGrid | null;
  readonly status: TerminalSessionSnapshot["status"] | "closed";
  readonly error: string | null;
  readonly updatedAt: string | null;
  readonly version: number;
  readonly lifecycleVersion: number;
  readonly attachGeneration: number;
  readonly sessionGeneration: string | null;
  readonly lastSequence: number | null;
}

export interface KnownTerminalSessionTarget {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly terminalId: string;
}

export interface KnownTerminalSession {
  readonly target: KnownTerminalSessionTarget;
  readonly state: TerminalSessionState;
}

const EMPTY_KNOWN_TERMINAL_SESSIONS = Object.freeze<ReadonlyArray<KnownTerminalSession>>([]);

interface TerminalMetadataIndex {
  readonly all: ReadonlyArray<TerminalSummary>;
  readonly byThreadId: ReadonlyMap<string, ReadonlyArray<TerminalSummary>>;
  readonly views: Map<EnvironmentId, Map<ThreadId | null, ReadonlyArray<KnownTerminalSession>>>;
}

const metadataIndexes = new WeakMap<ReadonlyArray<TerminalSummary>, TerminalMetadataIndex>();
const sessionsBySummary = new WeakMap<TerminalSummary, Map<EnvironmentId, KnownTerminalSession>>();
// Reuse held groups without retaining old members when their anchor survives in newer snapshots.
const groupsByAnchor = new WeakMap<
  TerminalSummary,
  Map<
    EnvironmentId,
    {
      readonly all?: WeakRef<ReadonlyArray<KnownTerminalSession>>;
      readonly thread?: WeakRef<ReadonlyArray<KnownTerminalSession>>;
    }
  >
>();

function knownSession(
  summary: TerminalSummary,
  environmentId: EnvironmentId,
): KnownTerminalSession {
  let byEnvironment = sessionsBySummary.get(summary);
  const previous = byEnvironment?.get(environmentId);
  if (previous) return previous;
  const session = {
    target: {
      environmentId,
      threadId: ThreadId.make(summary.threadId),
      terminalId: summary.terminalId,
    },
    state: combineTerminalSessionState(summary, EMPTY_TERMINAL_BUFFER_STATE),
  };
  if (!byEnvironment) {
    byEnvironment = new Map();
    sessionsBySummary.set(summary, byEnvironment);
  }
  byEnvironment.set(environmentId, session);
  return session;
}

export function terminalMetadataIndex(
  metadata: ReadonlyArray<TerminalSummary>,
): TerminalMetadataIndex {
  let index = metadataIndexes.get(metadata);
  if (!index) {
    const compare = new Intl.Collator(undefined, { numeric: true }).compare;
    const all = [...metadata].sort((left, right) => compare(left.terminalId, right.terminalId));
    const byThreadId = new Map<string, TerminalSummary[]>();
    for (const summary of all) {
      const group = byThreadId.get(summary.threadId);
      if (group) group.push(summary);
      else byThreadId.set(summary.threadId, [summary]);
    }
    index = { all, byThreadId, views: new Map() };
    metadataIndexes.set(metadata, index);
  }
  return index;
}

export function selectKnownTerminalSessions(
  metadata: ReadonlyArray<TerminalSummary> | null,
  environmentId: EnvironmentId | null,
  threadId: ThreadId | null,
): ReadonlyArray<KnownTerminalSession> {
  if (environmentId === null || metadata === null || metadata.length === 0) {
    return EMPTY_KNOWN_TERMINAL_SESSIONS;
  }
  const index = terminalMetadataIndex(metadata);
  let views = index.views.get(environmentId);
  const cached = views?.get(threadId);
  if (cached) return cached;
  const summaries = threadId === null ? index.all : index.byThreadId.get(threadId);
  if (!summaries || summaries.length === 0) return EMPTY_KNOWN_TERMINAL_SESSIONS;

  const anchor = summaries[0]!;
  const kind = threadId === null ? "all" : "thread";
  let groups = groupsByAnchor.get(anchor);
  const previousGroups = groups?.get(environmentId);
  const previous = previousGroups?.[kind]?.deref();
  const sessions =
    previous?.length === summaries.length &&
    previous.every((session, index) => session.state.summary === summaries[index])
      ? previous
      : summaries.map((summary) => knownSession(summary, environmentId));
  if (!groups) {
    groups = new Map();
    groupsByAnchor.set(anchor, groups);
  }
  if (sessions !== previous && typeof WeakRef !== "undefined") {
    groups.set(environmentId, { ...previousGroups, [kind]: new WeakRef(sessions) });
  }
  if (!views) {
    views = new Map();
    index.views.set(environmentId, views);
  }
  views.set(threadId, sessions);
  return sessions;
}

export function selectRunningSubprocessTerminalIds(
  sessions: ReadonlyArray<KnownTerminalSession>,
): ReadonlyArray<string> {
  return sessions
    .filter((session) => session.state.hasRunningSubprocess)
    .map((session) => session.target.terminalId);
}

export const EMPTY_TERMINAL_BUFFER_STATE = Object.freeze<TerminalBufferState>({
  pid: null,
  supportsConditionalWrites: false,
  output: EMPTY_TERMINAL_OUTPUT_STATE,
  grid: null,
  status: "closed",
  error: null,
  updatedAt: null,
  version: 0,
  lifecycleVersion: 0,
  attachGeneration: 0,
  sessionGeneration: null,
  lastSequence: null,
});

export const EMPTY_TERMINAL_SESSION_STATE = Object.freeze<TerminalSessionState>({
  summary: null,
  pid: null,
  supportsConditionalWrites: false,
  output: EMPTY_TERMINAL_OUTPUT_STATE,
  grid: null,
  status: "closed",
  error: null,
  hasRunningSubprocess: false,
  updatedAt: null,
  version: 0,
  lifecycleVersion: 0,
  attachGeneration: 0,
  sessionGeneration: null,
  lastSequence: null,
});

let terminalAttachGeneration = 0;

/** A reinstalled attach stream must not reuse an old renderer's output cursor. */
export function nextTerminalAttachSeedState(): TerminalBufferState {
  return {
    ...EMPTY_TERMINAL_BUFFER_STATE,
    output: {
      ...EMPTY_TERMINAL_OUTPUT_STATE,
      generation: ++terminalAttachGeneration,
    },
  };
}

function nextSequence(current: number | null, sequence: number | undefined): number | null {
  if (sequence === undefined) return current;
  return current === null || sequence > current ? sequence : current;
}

function terminalBufferStateFromSnapshot(
  snapshot: TerminalSessionSnapshot,
  maxBufferBytes: number,
  current: TerminalBufferState = EMPTY_TERMINAL_BUFFER_STATE,
): TerminalBufferState {
  return {
    pid: snapshot.pid,
    supportsConditionalWrites: snapshot.supportsConditionalWrites === true,
    output: resetOutput(current.output, snapshot, maxBufferBytes),
    grid: nextGrid(current.grid, snapshot),
    status: snapshot.status,
    error: snapshot.error ?? null,
    updatedAt: snapshot.updatedAt,
    version: current.version + 1,
    lifecycleVersion: current.lifecycleVersion,
    attachGeneration: current.attachGeneration + 1,
    sessionGeneration: snapshot.sessionGeneration ?? null,
    lastSequence: snapshot.sequence ?? null,
  };
}

function nextGrid(
  current: TerminalGrid | null,
  source: { readonly cols?: number | undefined; readonly rows?: number | undefined },
): TerminalGrid | null {
  if (source.cols === undefined || source.rows === undefined) return current;
  return current?.cols === source.cols && current.rows === source.rows
    ? current
    : { cols: source.cols, rows: source.rows };
}

function latestTimestamp(left: string | null, right: string | null): string | null {
  if (left === null) return right;
  if (right === null) return left;
  return Date.parse(left) >= Date.parse(right) ? left : right;
}

export function combineTerminalSessionState(
  summary: TerminalSummary | null,
  buffer: TerminalBufferState,
): TerminalSessionState {
  return {
    summary,
    pid: buffer.pid,
    supportsConditionalWrites: buffer.supportsConditionalWrites,
    output: buffer.output,
    grid: buffer.grid,
    status: buffer.version > 0 ? buffer.status : (summary?.status ?? buffer.status),
    error: buffer.error,
    hasRunningSubprocess: summary?.hasRunningSubprocess ?? false,
    updatedAt: latestTimestamp(summary?.updatedAt ?? null, buffer.updatedAt),
    version: buffer.version,
    lifecycleVersion: buffer.lifecycleVersion,
    attachGeneration: buffer.attachGeneration,
    sessionGeneration: buffer.sessionGeneration,
    lastSequence: buffer.lastSequence,
  };
}

export function applyTerminalAttachStreamEvent(
  current: TerminalBufferState,
  event: Exclude<TerminalAttachStreamEvent, { readonly type: "snapshotPart" }>,
  maxBufferBytes = DEFAULT_MAX_TERMINAL_BUFFER_BYTES,
): TerminalBufferState {
  switch (event.type) {
    case "snapshot": {
      if (current.version === 0) {
        return terminalBufferStateFromSnapshot(event.snapshot, maxBufferBytes, current);
      }
      if (
        event.snapshot.incremental === true &&
        event.snapshot.sessionGeneration !== undefined &&
        current.sessionGeneration === event.snapshot.sessionGeneration
      ) {
        const alreadyApplied =
          event.snapshot.sequence !== undefined &&
          current.lastSequence !== null &&
          event.snapshot.sequence <= current.lastSequence;
        return {
          ...current,
          pid: event.snapshot.pid,
          supportsConditionalWrites: event.snapshot.supportsConditionalWrites === true,
          output:
            !alreadyApplied && event.snapshot.history.length > 0
              ? appendOutput(current.output, event.snapshot.history, maxBufferBytes)
              : current.output,
          grid: nextGrid(current.grid, event.snapshot),
          status: event.snapshot.status,
          error: event.snapshot.error ?? null,
          updatedAt: event.snapshot.updatedAt,
          version: current.version + 1,
          attachGeneration: current.attachGeneration + 1,
          sessionGeneration: event.snapshot.sessionGeneration,
          lastSequence: nextSequence(current.lastSequence, event.snapshot.sequence),
        };
      }
      // A later full snapshot is a new server attachment, as after a socket reconnect or eviction.
      // It starts a new generation because viewers replay their measured grid once per generation.
      const reattached = {
        ...current,
        output: { ...current.output, generation: ++terminalAttachGeneration },
      };
      return {
        ...terminalBufferStateFromSnapshot(event.snapshot, maxBufferBytes, reattached),
        lifecycleVersion: current.lifecycleVersion + 1,
      };
    }
    case "restarted":
      return {
        ...terminalBufferStateFromSnapshot(event.snapshot, maxBufferBytes, current),
        lifecycleVersion: current.lifecycleVersion + 1,
      };
    case "output":
      if (
        event.sequence !== undefined &&
        current.lastSequence !== null &&
        event.sequence <= current.lastSequence
      ) {
        return current;
      }
      return {
        ...current,
        output: appendOutput(current.output, event.data, maxBufferBytes),
        status: current.status === "closed" ? "running" : current.status,
        error: null,
        version: current.version + 1,
        lastSequence: nextSequence(current.lastSequence, event.sequence),
      };
    case "cleared":
      return {
        ...current,
        output: clearOutput(current.output, maxBufferBytes, event.pendingControlSequence),
        error: null,
        version: current.version + 1,
        // Clear rotates the server's generation; drop the old token until the next snapshot.
        sessionGeneration: null,
        lastSequence: null,
      };
    case "exited":
      return {
        ...current,
        status: "exited",
        error: null,
        version: current.version + 1,
      };
    case "closed":
      return {
        ...current,
        status: "closed",
        error: null,
        version: current.version + 1,
        sessionGeneration: null,
        lastSequence: null,
      };
    case "error":
      return {
        ...current,
        status: "error",
        error: event.message,
        version: current.version + 1,
      };
    case "activity": {
      const grid = nextGrid(current.grid, event);
      return grid === current.grid ? current : { ...current, grid };
    }
  }
}

export function applyTerminalMetadataStreamEvent(
  current: ReadonlyArray<TerminalSummary>,
  event: TerminalMetadataStreamEvent,
  onUpsert?: (previous: TerminalSummary | undefined) => void,
): ReadonlyArray<TerminalSummary> {
  if (event.type === "snapshot") {
    return event.terminals;
  }
  if (event.type === "remove") {
    return current.filter(
      (terminal) =>
        terminal.threadId !== event.threadId || terminal.terminalId !== event.terminalId,
    );
  }
  let previous: TerminalSummary | undefined;
  const next = current.filter((terminal) => {
    if (
      terminal.threadId !== event.terminal.threadId ||
      terminal.terminalId !== event.terminal.terminalId
    )
      return true;
    previous = terminal;
    return false;
  });
  onUpsert?.(previous);
  next.push(event.terminal);
  return next;
}
