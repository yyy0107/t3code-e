import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useRouter } from "@tanstack/react-router";
import { useMessages } from "gt-react";
import { useLayoutEffect, useSyncExternalStore } from "react";

import { getDocumentActivity, subscribeDocumentActivity } from "../lib/documentActivity";
import { selectThreadRightPanelState, useRightPanelStore } from "../rightPanelStore";
import { projectReturn } from "../state/projectReturn";
import { isThreadPoppedOut } from "../threadPopoutStore";
import { buildThreadRouteParams, isThreadRoutePathname } from "../threadRoutes";
import { toastManager } from "./ui/toast";

export function ProjectReturnObserver({ threadRef }: { readonly threadRef: ScopedThreadRef }) {
  const router = useRouter();
  const m = useMessages();
  const { environmentId, threadId } = threadRef;
  const { visible, focused } = useSyncExternalStore(subscribeDocumentActivity, getDocumentActivity);
  const covered = useRightPanelStore((state) => {
    const panel = selectThreadRightPanelState(state.byThreadKey, threadRef);
    return panel.isOpen && panel.maximized === true;
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- register the foreground main route with the window's navigation history
  useLayoutEffect(() => {
    if (!visible || !focused || covered) return;
    const ref = { environmentId, threadId };
    return projectReturn.observeMain({
      ref,
      active: () =>
        !router.state.isLoading &&
        isThreadRoutePathname(router.state.location.pathname, ref) &&
        document.hasFocus() &&
        getDocumentActivity().visible &&
        !isThreadPoppedOut(ref),
      open: async (target) => {
        if (isThreadPoppedOut(target)) return false;
        await router.navigate({
          to: "/$environmentId/$threadId",
          params: buildThreadRouteParams(target),
        });
        return isThreadRoutePathname(router.state.location.pathname, target);
      },
      notify: (message) => toastManager.add({ type: "warning", title: m(message) }),
    });
  }, [covered, environmentId, focused, m, router, threadId, visible]);
  return null;
}
