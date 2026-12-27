import { useState } from "react";

interface TerminalLocationLike {
  readonly cwd: string;
  readonly worktreePath: string | null;
}

import type { PendingTerminalLaunch } from "@t3tools/client-runtime/state/terminal";

export {
  hasPendingTerminalLaunch,
  stagePendingTerminalLaunch,
  takePendingTerminalLaunch,
  type PendingTerminalLaunch,
} from "@t3tools/client-runtime/state/terminal";

export function resolvePreferredThreadWorktreePath(input: {
  readonly threadShellWorktreePath: string | null;
  readonly threadDetailWorktreePath: string | null;
}): string | null {
  return input.threadDetailWorktreePath ?? input.threadShellWorktreePath ?? null;
}

export function resolveTerminalOpenLocation(input: {
  readonly terminalLocation: TerminalLocationLike | null;
  readonly activeSessionLocation: TerminalLocationLike | null;
  readonly workspaceRoot: string;
  readonly threadShellWorktreePath: string | null;
  readonly threadDetailWorktreePath: string | null;
}): {
  readonly cwd: string;
  readonly worktreePath: string | null;
} {
  const sessionLocation = input.terminalLocation ?? input.activeSessionLocation;

  // Keep cwd paired with its identity; null identifies the project checkout.
  if (sessionLocation !== null) {
    return { cwd: sessionLocation.cwd, worktreePath: sessionLocation.worktreePath };
  }
  const preferredThreadWorktreePath = resolvePreferredThreadWorktreePath({
    threadShellWorktreePath: input.threadShellWorktreePath,
    threadDetailWorktreePath: input.threadDetailWorktreePath,
  });
  return {
    cwd: preferredThreadWorktreePath ?? input.workspaceRoot,
    worktreePath: preferredThreadWorktreePath,
  };
}

/** The first location resolved for a terminal target stays fixed for that target. */
export function useInitialTerminalLaunchLocation(input: {
  readonly targetKey: string;
  readonly pendingLaunch: PendingTerminalLaunch | null;
  readonly isAuthenticated: boolean;
  readonly canRead: boolean;
  readonly canOperate: boolean;
  readonly hasLoadedSessions: boolean;
  readonly location: Parameters<typeof resolveTerminalOpenLocation>[0] | null;
}) {
  let candidate: TerminalLocationLike | null = null;
  if (input.location !== null && input.isAuthenticated && (input.canRead || input.canOperate)) {
    if (input.pendingLaunch !== null) {
      candidate = {
        cwd: input.pendingLaunch.cwd,
        worktreePath: input.pendingLaunch.worktreePath,
      };
    } else if (!input.canRead || input.hasLoadedSessions) {
      // Metadata must establish whether this target has a location before we retain a fallback.
      candidate = resolveTerminalOpenLocation(input.location);
    }
  }
  const [entry, setEntry] = useState(() => ({ key: input.targetKey, location: candidate }));
  if (entry.key !== input.targetKey || (entry.location === null && candidate !== null)) {
    setEntry({ key: input.targetKey, location: candidate });
    return candidate;
  }
  return entry.location;
}
