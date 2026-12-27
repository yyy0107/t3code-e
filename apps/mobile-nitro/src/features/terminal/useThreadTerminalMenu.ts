import { useAtomValue } from "@effect/atom-react";
import { AuthTerminalOperateScope, AuthTerminalReadScope } from "@t3tools/contracts/auth";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ProjectScript } from "@t3tools/contracts/project";
import {
  projectScriptCwd,
  projectScriptRuntimeEnv,
  projectScriptTerminalInput,
  resolveProjectScripts,
} from "@t3tools/shared/projectScripts";
import { projectScriptMenuLabel } from "@t3tools/shared/projectScriptsCopy";
import type { StackNavigationProp } from "nitro-ui-navigation";

import { useMessages } from "../../i18n/messages.ts";
import { randomUUID } from "../../platform/native.ts";
import type { DetailRoutes } from "../../routes.ts";
import {
  readEnvironmentScope,
  serverEnvironment,
  useEnvironmentScope,
} from "../../state/server.ts";
import { liveTerminalMenuItem, terminalChoices } from "@t3tools/client-runtime/state/terminal";
import { alert } from "../../ui/uikit.ts";
import { useKnownTerminalSessions } from "../../state/terminal.ts";
import {
  environmentThreadDetails,
  environmentThreadShells,
  projectAtomOrNone,
} from "../../state/threads.ts";
import type { MenuItem } from "../../ui/NavigationBar.tsx";
import { msg } from "gt-i18n";
import {
  resolvePreferredThreadWorktreePath,
  stagePendingTerminalLaunch,
} from "./terminalLaunchContext.ts";
import {
  getTerminalStatusLabel,
  nextOpenTerminalId,
  projectScriptMenuIcon,
  resolveProjectScriptTerminalId,
} from "./terminalMenu.ts";

/**
 * apps/mobile's thread Terminal menu (threadTerminalMenu): the thread's live shells and a new one
 * first, then the project's scripts, as rows of the thread bar's menu. Empty without terminal
 * access.
 */
export function useThreadTerminalMenu(input: {
  readonly threadRef: ScopedThreadRef;
  readonly navigation: StackNavigationProp<DetailRoutes>;
  readonly onOpenTerminal?: (terminalId?: string) => void;
}): ReadonlyArray<MenuItem> {
  const { threadRef, navigation } = input;
  const { environmentId, threadId } = threadRef;
  const m = useMessages();
  const canRead = useEnvironmentScope(environmentId, AuthTerminalReadScope);
  const canOperate = useEnvironmentScope(environmentId, AuthTerminalOperateScope);
  const shell = useAtomValue(environmentThreadShells.quietThreadShellAtom(threadRef));
  const thread = useAtomValue(environmentThreadDetails.threadOutlineAtom(threadRef));
  const detailWorktreePath = useAtomValue(environmentThreadDetails.worktreePathAtom(threadRef));
  const project = useAtomValue(
    projectAtomOrNone(environmentId, shell?.projectId ?? thread?.projection.thread.projectId),
  );
  const settings = useAtomValue(serverEnvironment.configValueAtom(environmentId))?.settings;
  const terminals = useKnownTerminalSessions(threadRef);
  const workspaceRoot = project?.workspaceRoot ?? null;
  if (workspaceRoot === null || project === null || (!canRead && !canOperate)) return [];

  const menuSessions = terminalChoices(threadRef, terminals.feed, "live", m);
  const listedIds = menuSessions.map((session) => session.terminalId);
  // Without the session list, a new id must not collide with a terminal it would have shown.
  const uniqueSuffix = () =>
    terminals.sessions === null || !readEnvironmentScope(environmentId, AuthTerminalReadScope)
      ? { uniqueSuffix: randomUUID() }
      : {};
  const open = (terminalId?: string) => {
    if (input.onOpenTerminal !== undefined) {
      input.onOpenTerminal(terminalId);
      return;
    }
    navigation.push("ThreadTerminal", {
      environmentId,
      threadId,
      ...(terminalId === undefined ? {} : { terminalId }),
    });
  };

  const runScript = (script: ProjectScript) => {
    if (!readEnvironmentScope(environmentId, AuthTerminalOperateScope)) return;
    const terminalId = resolveProjectScriptTerminalId({
      existingTerminalIds: listedIds,
      ...uniqueSuffix(),
      hasRunningTerminal: menuSessions.some(
        (session) => session.status === "running" || session.status === "starting",
      ),
    });
    const worktreePath = resolvePreferredThreadWorktreePath({
      threadShellWorktreePath: shell?.worktreePath ?? null,
      threadDetailWorktreePath: detailWorktreePath ?? null,
    });
    stagePendingTerminalLaunch({
      target: { environmentId, threadId, terminalId },
      launch: {
        cwd: projectScriptCwd({ project: { cwd: workspaceRoot }, worktreePath }),
        worktreePath,
        env: projectScriptRuntimeEnv({ project: { cwd: workspaceRoot }, worktreePath }),
        initialInput: projectScriptTerminalInput(script.command),
        stopOnSettle: script.stopOnSettle ?? false,
      },
    });
    open(terminalId);
  };

  const scripts = settings === undefined ? [] : resolveProjectScripts(settings, project);
  return [
    ...menuSessions.map((session) =>
      liveTerminalMenuItem(session, getTerminalStatusLabel(session, m), (selection) => {
        const terminalId = terminals.selectTerminal(selection, m, alert);
        if (terminalId !== null) open(terminalId);
      }),
    ),
    menuSessions.length === 0 && !canOperate
      ? {
          id: "terminal-open",
          title: m(msg("Terminal")),
          icon: "terminal",
          onPress: () => open(),
        }
      : {
          id: "terminal-new",
          title: m(msg("Open new terminal")),
          icon: "plus",
          subtitle: m(msg("Start another shell for this thread")),
          disabled: !canOperate,
          onPress: () => {
            if (!readEnvironmentScope(environmentId, AuthTerminalOperateScope)) return;
            open(nextOpenTerminalId({ listedTerminalIds: listedIds, ...uniqueSuffix() }));
          },
        },
    ...scripts.map((script) => ({
      id: `terminal-script:${script.id}`,
      title: projectScriptMenuLabel(script, m),
      icon: projectScriptMenuIcon(script.icon),
      subtitle: script.command,
      disabled: !canOperate,
      onPress: () => runScript(script),
    })),
  ];
}
