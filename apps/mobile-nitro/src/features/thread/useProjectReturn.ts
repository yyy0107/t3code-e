import { useAtomValue } from "@effect/atom-react";
import {
  projectReturnLabel,
  sameProjectReturnThread,
} from "@t3tools/client-runtime/state/project-return";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useNavigation } from "nitro-ui-navigation";
import { useLayoutEffect, useSyncExternalStore } from "react";

import { useMessages } from "../../i18n/messages.ts";
import { useIsFocused } from "../../lib/screenState.ts";
import {
  activeNavigationRouteAtom,
  tryOpenExistingThreadNow,
} from "../../navigation/rootNavigation.ts";
import { currentAppState, onAppStateChange } from "../../platform/deviceSignals.ts";
import { projectReturn } from "../../state/projectReturn.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { alert } from "../../ui/uikit.ts";
import { useHardwareKeyboardCommand } from "../keyboard/hardwareKeyboardCommands.ts";

export function useProjectReturn(ref: ScopedThreadRef | null, terminalVisible: boolean) {
  const m = useMessages();
  const navigation = useNavigation();
  const focused = useIsFocused();
  const foreground = useSyncExternalStore(onAppStateChange, currentAppState) === "active";
  const route = useAtomValue(activeNavigationRouteAtom);
  const visible =
    ref !== null &&
    foreground &&
    focused &&
    route.name === "Thread" &&
    sameProjectReturnThread(ref, route.threadRef);

  useLayoutEffect(() => {
    if (!visible || !ref) return;
    return projectReturn.observeMain({
      ref,
      active: () => {
        const current = appAtomRegistry.get(activeNavigationRouteAtom);
        return (
          currentAppState() === "active" &&
          navigation.isFocused() &&
          current.name === "Thread" &&
          sameProjectReturnThread(ref, current.threadRef)
        );
      },
      open: (target) => tryOpenExistingThreadNow(ref, target),
      notify: (message) => alert(m(projectReturnLabel), m(message)),
    });
  }, [m, navigation, ref, visible]);

  const action = useAtomValue(projectReturn.actionAtom);
  const switchBack =
    visible && action && sameProjectReturnThread(action.source, ref) ? action : null;
  useHardwareKeyboardCommand(switchBack && !terminalVisible ? "project.switchBack" : [], () => {
    if (terminalVisible || !switchBack) return false;
    switchBack.run();
  });
  return switchBack
    ? { id: "project.switchBack", title: m(projectReturnLabel), onPress: switchBack.run }
    : null;
}
