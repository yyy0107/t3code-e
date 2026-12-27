import { useAtomValue } from "@effect/atom-react";
import { useIsFocused, useNavigation, useRoute } from "@react-navigation/native";
import {
  projectReturnLabel,
  sameProjectReturnThread,
} from "@t3tools/client-runtime/state/project-return";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { useMessages } from "gt-react-native";
import { use, useLayoutEffect } from "react";

import * as Dialog from "../../components/ui/Dialog";
import { isAppActive, useAppActive } from "../../lib/appState";
import { useStableCallback } from "../../lib/useStableCallback";
import { NativeWorkspaceTabActivityContext } from "../../native/v5-workspace-context";
import { projectReturn } from "../../state/projectReturn";
import { useHardwareKeyboardCommand } from "../keyboard/hardwareKeyboardCommands";
import { threadSelectionDeferral } from "../layout/deferred-navigation";
import { useSelectWorkspaceDetail } from "../layout/workspace/useSelectWorkspaceDetail";
import { activeThreadRef } from "../shortcuts/appShortcuts";

export function useProjectReturn(thread: EnvironmentThreadShell | undefined) {
  const navigation = useNavigation();
  const route = useRoute();
  const tab = use(NativeWorkspaceTabActivityContext);
  const focused = useIsFocused();
  const foreground = useAppActive();
  const m = useMessages();
  const selectDetail = useStableCallback(useSelectWorkspaceDetail());
  const environmentId = thread?.environmentId;
  const threadId = thread?.id;
  const visible = focused && foreground && route.name === "Thread" && (tab?.active ?? true);
  const tabActive = useStableCallback(() => tab?.isActive() ?? true);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- register only the displayed main chat with the navigation root
  useLayoutEffect(() => {
    if (!visible || !environmentId || !threadId) return;
    const ref = { environmentId, threadId };
    return projectReturn.observeMain({
      ref,
      active: () => {
        const state = navigation.getState();
        if (!state) return false;
        return (
          isAppActive() &&
          navigation.isFocused() &&
          tabActive() &&
          state.routes[state.index]?.key === route.key &&
          sameProjectReturnThread(ref, activeThreadRef(state))
        );
      },
      defer: threadSelectionDeferral.run,
      open: (target) => {
        selectDetail({ name: "Thread", params: target });
        return true;
      },
      notify: (message) => Dialog.alert(m(projectReturnLabel), m(message)),
    });
  }, [environmentId, m, navigation, route.key, selectDetail, tabActive, threadId, visible]);

  const action = useAtomValue(projectReturn.actionAtom);
  const switchBack =
    visible &&
    action?.source.environmentId === environmentId &&
    action?.source.threadId === threadId
      ? action
      : null;
  useHardwareKeyboardCommand(switchBack ? "project.switchBack" : [], () => switchBack?.run());
  return switchBack;
}
