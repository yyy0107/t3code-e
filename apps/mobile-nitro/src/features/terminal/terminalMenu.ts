import type { TerminalMenuSession } from "@t3tools/client-runtime/state/terminal";
import type { ProjectScript } from "@t3tools/contracts/project";
import { msg } from "gt-i18n";

import { m, type MessageResolver } from "../../i18n/messages.ts";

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
  resolve: MessageResolver = m,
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
