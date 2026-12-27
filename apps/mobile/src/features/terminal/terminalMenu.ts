import {
  liveTerminalMenuItem,
  type TerminalSelection,
  type TerminalChoice,
  type TerminalMenuSession,
} from "@t3tools/client-runtime/state/terminal";
import type { ProjectScript } from "@t3tools/contracts/project";
import { projectScriptMenuLabel } from "@t3tools/shared/projectScriptsCopy";
import { mSource, msg } from "gt-react-native";

import type { AppBarMenu, AppBarMenuItem } from "../../components/ui/AppBar.types";
import type { MessageResolver } from "../../i18n/messages";

export { resolveTerminalSessionLabel } from "@t3tools/shared/terminalLabelsCopy";

export {
  terminalDirectory as basename,
  nextOpenTerminalId,
  previousLiveTerminalId,
  resolveProjectScriptTerminalId,
  type TerminalMenuSession,
} from "@t3tools/client-runtime/state/terminal";

export function getTerminalStatusLabel(
  input: {
    readonly status: TerminalMenuSession["status"];
    readonly hasRunningSubprocess?: boolean;
  },
  resolve: MessageResolver = mSource,
): string {
  if (input.status === "running") {
    return input.hasRunningSubprocess
      ? resolve(msg({ context: "terminal status" })`Task running`)
      : resolve(msg({ context: "terminal status" })`Ready`);
  }
  if (input.status === "starting") {
    return resolve(msg({ context: "terminal status" })`Starting`);
  }
  if (input.status === "exited") {
    return resolve(msg({ context: "terminal status" })`Exited`);
  }
  if (input.status === "error") {
    return resolve(msg({ context: "terminal status" })`Error`);
  }

  return resolve(msg({ context: "terminal status" })`Not started`);
}

export function projectScriptMenuIcon(icon: ProjectScript["icon"]) {
  if (icon === "test") return "flask";
  if (icon === "lint") return "checklist";
  if (icon === "configure") return "wrench.and.screwdriver";
  if (icon === "build") return "hammer";
  if (icon === "debug") return "ladybug";
  return "play";
}

export interface ThreadTerminalMenuInput {
  readonly canOpenTerminal: boolean;
  readonly canOperateTerminal: boolean;
  readonly projectScripts: ReadonlyArray<ProjectScript>;
  readonly terminalSessions: ReadonlyArray<TerminalChoice>;
  readonly onOpenTerminal: (selection: TerminalSelection) => void;
  readonly onOpenNewTerminal: () => void;
  readonly onRunProjectScript: (script: ProjectScript) => Promise<void>;
}

export function buildThreadTerminalMenu(
  props: ThreadTerminalMenuInput,
  resolve: MessageResolver = mSource,
): AppBarMenu | null {
  if (!props.canOpenTerminal) return null;
  const terminalItems: AppBarMenuItem[] = [
    ...props.terminalSessions.map((session) =>
      liveTerminalMenuItem(session, getTerminalStatusLabel(session, resolve), props.onOpenTerminal),
    ),
    {
      id: "terminal-new",
      title: resolve(msg("Open new terminal")),
      icon: "plus",
      subtitle: resolve(msg("Start another shell for this thread")),
      disabled: !props.canOperateTerminal,
      onPress: props.onOpenNewTerminal,
    },
  ];
  const scriptItems: AppBarMenuItem[] =
    props.projectScripts.length > 0
      ? props.projectScripts.map((script) => ({
          id: `script-${script.id}`,
          title: projectScriptMenuLabel(script, resolve),
          icon: projectScriptMenuIcon(script.icon),
          subtitle: script.command,
          disabled: !props.canOperateTerminal,
          onPress: () => void props.onRunProjectScript(script),
        }))
      : [
          {
            id: "script-none",
            title: resolve(msg("No project scripts")),
            icon: "play",
            subtitle: resolve(msg("This project has no saved scripts yet")),
            disabled: true,
            onPress: () => {},
          },
        ];
  return {
    title: resolve(msg("Terminal")),
    icon: "terminal",
    separateBackground: false,
    items: [
      {
        id: "terminals",
        inline: true,
        items: terminalItems,
      },
      {
        id: "scripts",
        inline: true,
        items: scriptItems,
      },
    ],
  };
}
