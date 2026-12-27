import type { M } from "gt-react-native";
import { appAtomRegistry } from "./atom-registry";
import {
  combineTerminalSessionState,
  EMPTY_TERMINAL_BUFFER_STATE,
  EMPTY_TERMINAL_SESSION_STATE,
  terminalOutputReplay,
  selectKnownTerminalSessions,
  selectLiveTerminal,
  type TerminalSelection,
  type TerminalSessionState,
} from "@t3tools/client-runtime/state/terminal";
import { AuthTerminalReadScope, AuthTerminalOperateScope } from "@t3tools/contracts/auth";
import type { ThreadId, EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { TerminalAttachInput } from "@t3tools/contracts/terminal";
import { useMemo } from "react";

import { useEnvironmentQuery } from "./query";
import { terminalEnvironment } from "./terminal";
import { readEnvironmentScope, useEnvironmentScope } from "./session";

type LegacyTerminalSessionState = TerminalSessionState & { readonly buffer: string };
const EMPTY_LEGACY_TERMINAL_SESSION_STATE: LegacyTerminalSessionState = {
  ...EMPTY_TERMINAL_SESSION_STATE,
  buffer: "",
};

export function useAttachedTerminalSession(input: {
  readonly environmentId: EnvironmentId | null;
  readonly terminal: TerminalAttachInput | null;
  readonly materializeBuffer?: boolean;
}): LegacyTerminalSessionState {
  const canRead = useEnvironmentScope(input.environmentId, AuthTerminalReadScope);
  const canOperate = useEnvironmentScope(input.environmentId, AuthTerminalOperateScope);
  const attach = useEnvironmentQuery(
    input.environmentId !== null && input.terminal !== null
      ? canOperate
        ? terminalEnvironment.attach({
            environmentId: input.environmentId,
            input: input.terminal,
          })
        : canRead
          ? terminalEnvironment.observe({
              environmentId: input.environmentId,
              input: { threadId: input.terminal.threadId, terminalId: input.terminal.terminalId },
            })
          : null
      : null,
  );
  const metadata = useEnvironmentQuery(
    input.environmentId === null || !canRead
      ? null
      : terminalEnvironment.metadata({
          environmentId: input.environmentId,
          input: null,
        }),
  );
  const output = attach.data?.output ?? EMPTY_TERMINAL_BUFFER_STATE.output;
  const materializeBuffer = input.materializeBuffer ?? true;
  // Older installed binaries are fed this as initialBuffer; clearing it would recreate their emulator.
  const buffer = materializeBuffer ? terminalOutputReplay(output) : "";

  return useMemo(() => {
    if (input.environmentId === null || input.terminal === null) {
      return EMPTY_LEGACY_TERMINAL_SESSION_STATE;
    }
    const summary =
      metadata.data?.find(
        (terminal) =>
          terminal.threadId === input.terminal?.threadId &&
          terminal.terminalId === input.terminal?.terminalId,
      ) ?? null;
    const state = {
      ...combineTerminalSessionState(summary, attach.data ?? EMPTY_TERMINAL_BUFFER_STATE),
      buffer,
    };
    return attach.error === null ? state : { ...state, error: attach.error, status: "error" };
  }, [attach.data, attach.error, buffer, input.environmentId, input.terminal, metadata.data]);
}

export function useKnownTerminalSessions(input: {
  readonly environmentId: EnvironmentId | null;
  readonly threadId: ThreadId | null;
}) {
  const { environmentId, threadId } = input;
  const canRead = useEnvironmentScope(environmentId, AuthTerminalReadScope);
  const metadata = useEnvironmentQuery(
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
