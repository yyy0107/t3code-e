import { useAtomValue } from "@effect/atom-react";
import {
  combineTerminalSessionState,
  EMPTY_TERMINAL_BUFFER_STATE,
  EMPTY_TERMINAL_SESSION_STATE,
  selectRunningSubprocessTerminalIds,
  selectKnownTerminalSessions,
  terminalMetadataIndex,
  terminalSelections,
  sameTerminalSelections,
  type TerminalSelection,
  type KnownTerminalSession,
  type TerminalSessionState,
} from "@t3tools/client-runtime/state/terminal";
import { AuthTerminalReadScope, AuthTerminalOperateScope } from "@t3tools/contracts/auth";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { TerminalAttachInput } from "@t3tools/contracts/terminal";

import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import { appAtomRegistry } from "../rpc/atomRegistry";
import { formatEnvironmentQueryError } from "./query";
import { terminalEnvironment } from "./terminal";
import { environmentAtomList, environmentIdsKey } from "./environmentAtomList";
import {
  environmentSession,
  readEnvironmentScope,
  sessionHasScope,
  useEnvironmentScope,
  useEnvironmentsWithScope,
} from "./session";
import { mSource, msg } from "gt-react";

export { selectKnownTerminalSessions } from "@t3tools/client-runtime/state/terminal";

const EMPTY_TERMINAL_SESSION_ATOM = Atom.make(EMPTY_TERMINAL_SESSION_STATE).pipe(
  Atom.withLabel("web-terminal-session:empty"),
);

const decodeAttachKey = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Tuple([EnvironmentId, TerminalAttachInput])),
);

const SESSION_KEYS = Object.keys(EMPTY_TERMINAL_SESSION_STATE) as Array<keyof TerminalSessionState>;
const sameTerminalSession = (a: TerminalSessionState, b: TerminalSessionState) =>
  SESSION_KEYS.every((key) => a[key] === b[key]);

// The family key carries the whole launch so an idle atom leaves nothing behind.
const attachedTerminalSessionFamily = Atom.family((key: string) => {
  const decoded = decodeAttachKey(key);
  if (Option.isNone(decoded)) {
    return Atom.make<TerminalSessionState>({
      ...EMPTY_TERMINAL_SESSION_STATE,
      error: msg("Invalid terminal launch input"),
      status: "error",
    }).pipe(Atom.withLabel(`web-terminal-session:${key}`));
  }
  const [environmentId, terminal] = decoded.value;
  const metadataAtom = terminalEnvironment.metadata({ environmentId, input: null });
  const summaryAtom = Atom.map(metadataAtom, (result) => {
    const metadata = AsyncResult.getOrElse(result, () => null);
    const group = metadata && terminalMetadataIndex(metadata).byThreadId.get(terminal.threadId);
    return group?.find((candidate) => candidate.terminalId === terminal.terminalId) ?? null;
  });
  return Atom.make((get): TerminalSessionState => {
    const session = get(environmentSession.sessionStateAtom(environmentId));
    const canRead = sessionHasScope(session, AuthTerminalReadScope);
    const canOperate = sessionHasScope(session, AuthTerminalOperateScope);
    const attach = canOperate
      ? get(terminalEnvironment.attach({ environmentId, input: terminal }))
      : canRead
        ? get(
            terminalEnvironment.observe({
              environmentId,
              input: { threadId: terminal.threadId, terminalId: terminal.terminalId },
            }),
          )
        : null;
    const summary = canRead ? get(summaryAtom) : null;
    const buffer =
      attach === null
        ? EMPTY_TERMINAL_BUFFER_STATE
        : AsyncResult.getOrElse(attach, () => EMPTY_TERMINAL_BUFFER_STATE);
    const state = combineTerminalSessionState(summary, buffer);
    return attach?._tag === "Failure"
      ? { ...state, error: formatEnvironmentQueryError(attach.cause, mSource), status: "error" }
      : state;
  }).pipe(Atom.withEquality(sameTerminalSession), Atom.withLabel(`web-terminal-session:${key}`));
});

/**
 * One shown terminal's session: its attach (or read-only observe) buffer
 * combined with the metadata summary. Surfaces subscribe to it imperatively so
 * output chunks never re-render React.
 */
export function attachedTerminalSessionAtom(
  environmentId: EnvironmentId | null,
  terminal: TerminalAttachInput | null,
): Atom.Atom<TerminalSessionState> {
  if (environmentId === null || terminal === null) return EMPTY_TERMINAL_SESSION_ATOM;
  return attachedTerminalSessionFamily(JSON.stringify([environmentId, terminal]));
}

const NO_KNOWN_TERMINAL_SESSIONS_ATOM = Atom.make<ReadonlyArray<KnownTerminalSession> | null>(null);

const decodeKnownSessionsKey = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Tuple([EnvironmentId, Schema.NullOr(ThreadId)])),
);

// Derived per thread, so a terminal update elsewhere in the environment notifies no one here.
const knownTerminalSessionsFamily = Atom.family((key: string) => {
  const [environmentId, threadId] = Option.getOrThrow(decodeKnownSessionsKey(key));
  return Atom.make((get) => {
    const metadata = get(terminalEnvironment.metadata({ environmentId, input: null }));
    return metadata._tag === "Success"
      ? selectKnownTerminalSessions(metadata.value, environmentId, threadId)
      : null;
  }).pipe(Atom.withLabel(`web-known-terminal-sessions:${key}`));
});

export function knownTerminalSessionsAtom(
  environmentId: EnvironmentId,
  threadId: ThreadId | null,
): Atom.Atom<ReadonlyArray<KnownTerminalSession> | null> {
  return knownTerminalSessionsFamily(JSON.stringify([environmentId, threadId]));
}

export function useKnownTerminalSessions(input: {
  readonly environmentId: EnvironmentId | null;
  readonly threadId: ThreadId | null;
}): ReadonlyArray<KnownTerminalSession> | null {
  const canRead = useEnvironmentScope(input.environmentId, AuthTerminalReadScope);
  return useAtomValue(
    input.environmentId === null || !canRead
      ? NO_KNOWN_TERMINAL_SESSIONS_ATOM
      : knownTerminalSessionsAtom(input.environmentId, input.threadId),
  );
}

interface TerminalDrawerSessions {
  readonly sessions: ReadonlyArray<KnownTerminalSession>;
  readonly snapshotId: string | symbol;
}

const noTerminalDrawerSessions = Atom.make<TerminalDrawerSessions | null>(null);

const terminalDrawerSessionsFamily = Atom.family((key: string) => {
  const [environmentId, threadId] = Option.getOrThrow(decodeKnownSessionsKey(key));
  return Atom.make((get): TerminalDrawerSessions | null => {
    const metadata = get(terminalEnvironment.metadataFeed({ environmentId, input: null }));
    if (!AsyncResult.isSuccess(metadata)) return null;
    const { terminals, snapshotId } = metadata.value;
    return {
      sessions: selectKnownTerminalSessions(terminals, environmentId, threadId),
      snapshotId,
    };
  }).pipe(
    Atom.withEquality<TerminalDrawerSessions | null>(
      (left, right) => left?.sessions === right?.sessions && left?.snapshotId === right?.snapshotId,
    ),
    Atom.withLabel(`web-terminal-drawer-sessions:${key}`),
  );
});

export function useTerminalDrawerSessions(environmentId: EnvironmentId, threadId: ThreadId) {
  const canRead = useEnvironmentScope(environmentId, AuthTerminalReadScope);
  return useAtomValue(
    canRead
      ? terminalDrawerSessionsFamily(JSON.stringify([environmentId, threadId]))
      : noTerminalDrawerSessions,
  );
}

const noRunningTerminals = Atom.make<readonly TerminalSelection[]>([]);
const runningTerminalsFamily = Atom.family((key: string) => {
  const [environmentId, threadId] = Option.getOrThrow(decodeKnownSessionsKey(key));
  const feed = terminalEnvironment.pickerFeed(environmentId);
  return Atom.make((get): readonly TerminalSelection[] => {
    const result = get(feed);
    if (threadId === null || !AsyncResult.isSuccess(result)) return [];
    return terminalSelections({ environmentId, threadId }, result.value, "running");
  }).pipe(
    Atom.withEquality(sameTerminalSelections),
    Atom.withLabel(`web-running-terminals:${key}`),
  );
});

export function useThreadRunningTerminals(ref: ScopedThreadRef) {
  const canRead = useEnvironmentScope(ref.environmentId, AuthTerminalReadScope);
  return useAtomValue(
    canRead
      ? runningTerminalsFamily(JSON.stringify([ref.environmentId, ref.threadId]))
      : noRunningTerminals,
  );
}

export function readTerminalPickerFeed(environmentId: EnvironmentId) {
  return terminalEnvironment.readPickerFeed(appAtomRegistry, environmentId, readEnvironmentScope);
}

const EMPTY_RUNNING_TERMINAL_IDS: ReadonlyArray<string> = [];

export function useThreadRunningTerminalIds(input: {
  readonly environmentId: EnvironmentId | null;
  readonly threadId: ThreadId | null;
}): ReadonlyArray<string> {
  const canRead = useEnvironmentScope(input.environmentId, AuthTerminalReadScope);
  const encoded = useAtomValue(
    input.environmentId === null || !canRead
      ? NO_KNOWN_TERMINAL_SESSIONS_ATOM
      : knownTerminalSessionsAtom(input.environmentId, input.threadId),
    (sessions) => {
      const ids = selectRunningSubprocessTerminalIds(sessions ?? []);
      return ids.length === 0 ? "" : JSON.stringify(ids);
    },
  );
  return encoded === ""
    ? EMPTY_RUNNING_TERMINAL_IDS
    : (JSON.parse(encoded) as ReadonlyArray<string>);
}

// A string so status updates that keep every label notify no one.
const terminalLabelsFamily = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get) => {
    const metadata = get(terminalEnvironment.metadata({ environmentId, input: null }));
    if (metadata._tag !== "Success") return "[]";
    return JSON.stringify(
      Array.from(terminalMetadataIndex(metadata.value).byThreadId, ([threadId, summaries]) => [
        threadId,
        summaries[0]!.label,
      ]),
    );
  }).pipe(Atom.withLabel(`web-terminal-labels:${environmentId}`)),
);
const terminalLabelsListAtom = environmentAtomList("web-terminal-labels", terminalLabelsFamily);
const EMPTY_TERMINAL_LABELS: ReadonlyMap<string, string> = new Map();

/** First terminal label of each thread that has one, keyed `${environmentId}:${threadId}`. */
export function useTerminalLabelsByThreadKey(
  environmentIds: ReadonlyArray<EnvironmentId>,
  wantedThreadKeys?: ReadonlySet<string>,
): ReadonlyMap<string, string> {
  const readable = useEnvironmentsWithScope(
    environmentIds.map((environmentId) => ({ environmentId })),
    AuthTerminalReadScope,
  );
  const readableIds = environmentIds.filter((environmentId) => readable.has(environmentId));
  const encoded = useAtomValue(
    terminalLabelsListAtom(environmentIdsKey(readableIds)),
    (results) => {
      const entries: Array<[string, string]> = [];
      results.forEach((raw, index) => {
        const environmentId = readableIds[index];
        for (const [threadId, label] of JSON.parse(raw) as Array<[string, string]>) {
          const key = `${environmentId}:${threadId}`;
          if (wantedThreadKeys === undefined || wantedThreadKeys.has(key)) {
            entries.push([key, label]);
          }
        }
      });
      return entries.length === 0 ? "" : JSON.stringify(entries);
    },
  );
  return encoded === ""
    ? EMPTY_TERMINAL_LABELS
    : new Map(JSON.parse(encoded) as Array<[string, string]>);
}
