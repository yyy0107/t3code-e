import type { M } from "gt-i18n";
import { appAtomRegistry } from "./registry.ts";
import { useAtomValue } from "@effect/atom-react";
import {
  combineTerminalSessionState,
  createTerminalEnvironmentAtoms,
  EMPTY_TERMINAL_BUFFER_STATE,
  EMPTY_TERMINAL_SESSION_STATE,
  selectKnownTerminalSessions,
  selectLiveTerminal,
  type TerminalSelection,
  type TerminalSessionState,
} from "@t3tools/client-runtime/state/terminal";
import { AuthTerminalOperateScope, AuthTerminalReadScope } from "@t3tools/contracts/auth";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { TerminalAttachInput } from "@t3tools/contracts/terminal";
import * as Cause from "effect/Cause";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { msg } from "gt-i18n";
import { useMemo } from "react";

import { connectionAtomRuntime } from "../connection/runtime.ts";
import { m } from "../i18n/messages.ts";
import { readEnvironmentScope, useEnvironmentScope } from "./server.ts";

export const terminalEnvironment = createTerminalEnvironmentAtoms(connectionAtomRuntime);

const NO_RESULT = Atom.make(AsyncResult.initial<never, never>(false)).pipe(
  Atom.withLabel("nitro:terminal:none"),
);

/** apps/mobile's useEnvironmentQuery, for the terminal's attach and metadata feeds. */
function useResult<A, E>(atom: Atom.Atom<AsyncResult.AsyncResult<A, E>> | null) {
  const result = useAtomValue(atom ?? NO_RESULT);
  return {
    data: AsyncResult.getOrElse(result, () => null),
    error: result._tag === "Failure" ? terminalErrorText(result.cause) : null,
    isPending: atom !== null && result.waiting,
  };
}

function terminalErrorText(cause: Cause.Cause<unknown>): string {
  if (Cause.hasInterruptsOnly(cause)) return m(msg("The connection dropped before this finished."));
  const error = Cause.squash(cause);
  return error instanceof Error && error.message.trim().length > 0
    ? error.message
    : m(msg("The environment request failed."));
}

/** apps/mobile's useAttachedTerminalSession, streaming only: output goes to the native view. */
export function useAttachedTerminalSession(input: {
  readonly environmentId: EnvironmentId | null;
  readonly terminal: TerminalAttachInput | null;
}): TerminalSessionState {
  const canRead = useEnvironmentScope(input.environmentId, AuthTerminalReadScope);
  const canOperate = useEnvironmentScope(input.environmentId, AuthTerminalOperateScope);
  const attach = useResult(
    input.environmentId !== null && input.terminal !== null
      ? canOperate
        ? terminalEnvironment.attach({ environmentId: input.environmentId, input: input.terminal })
        : canRead
          ? terminalEnvironment.observe({
              environmentId: input.environmentId,
              input: { threadId: input.terminal.threadId, terminalId: input.terminal.terminalId },
            })
          : null
      : null,
  );
  const metadata = useResult(
    input.environmentId === null || !canRead
      ? null
      : terminalEnvironment.metadata({ environmentId: input.environmentId, input: null }),
  );

  return useMemo(() => {
    if (input.environmentId === null || input.terminal === null) {
      return EMPTY_TERMINAL_SESSION_STATE;
    }
    const summary =
      metadata.data?.find(
        (terminal) =>
          terminal.threadId === input.terminal?.threadId &&
          terminal.terminalId === input.terminal?.terminalId,
      ) ?? null;
    const state = combineTerminalSessionState(summary, attach.data ?? EMPTY_TERMINAL_BUFFER_STATE);
    return attach.error === null ? state : { ...state, error: attach.error, status: "error" };
  }, [attach.data, attach.error, input.environmentId, input.terminal, metadata.data]);
}

/** The thread's terminals the environment reports, by terminal id; null until they load. */
export function useKnownTerminalSessions(input: {
  readonly environmentId: EnvironmentId | null;
  readonly threadId: ThreadId | null;
}) {
  const { environmentId, threadId } = input;
  const canRead = useEnvironmentScope(environmentId, AuthTerminalReadScope);
  const metadata = useResult(
    environmentId !== null && canRead ? terminalEnvironment.pickerFeed(environmentId) : null,
  );
  const feed = metadata.error === null ? metadata.data : null;
  const sessions = feed && selectKnownTerminalSessions(feed.terminals, environmentId, threadId);
  const ref = environmentId && threadId ? { environmentId, threadId } : null;
  return {
    ref,
    feed,
    sessions,
    isPending: metadata.isPending && !feed,
    error: metadata.error,
    selectTerminal: (
      selection: TerminalSelection,
      resolve: M,
      alert: (title: string, message: string) => void,
    ) =>
      ref &&
      selectLiveTerminal(ref, selection, readTerminalPickerFeed(ref.environmentId), resolve, alert),
  };
}

export function readTerminalPickerFeed(environmentId: EnvironmentId) {
  return terminalEnvironment.readPickerFeed(appAtomRegistry, environmentId, readEnvironmentScope);
}
