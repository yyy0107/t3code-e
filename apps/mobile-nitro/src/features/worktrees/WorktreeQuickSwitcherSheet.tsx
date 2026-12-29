import { useAtomValue } from "@effect/atom-react";
import {
  buildProjectSiblingWorktrees,
  type WorktreesOverviewCheckout,
} from "@t3tools/client-runtime/state/worktrees-overview";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { msg } from "gt-i18n";
import { useMemo } from "react";
import { type StackNavigationProp, useNavigation, useRoute } from "nitro-ui-navigation";
import { Text, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import { openAppLink, openNewChatWithDraft } from "../../navigation/rootNavigation.ts";
import type { DetailRoutes } from "../../routes.ts";
import { beginNewChatInWorktree } from "../../state/newChat.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { useThreadListNow } from "../../state/threadList.ts";
import { environmentThreadShells, projectAtomOrNone } from "../../state/threads.ts";
import { vcsEnvironment } from "../../state/vcs.ts";
import { useBottomInset } from "../../ui/bottomInsets.ts";
import { Button } from "../../ui/Button.tsx";
import { Icon } from "../../ui/Icon.tsx";
import { NavigationBar } from "../../ui/NavigationBar.tsx";
import { ScrollPage } from "../../ui/ScrollPage.tsx";
import { useTheme } from "../../ui/theme.ts";
import { WorktreeCheckoutCard } from "./worktreeUi.tsx";

const NO_WORKTREES = Atom.make(AsyncResult.initial<never>());

/**
 * Sibling-worktree quick-switcher sheet opened from a thread's top context pill bar.
 * Lazily queries `vcs.listWorktrees` only while mounted so thread opens stay fast.
 */
export function WorktreeQuickSwitcherSheet() {
  const theme = useTheme();
  const m = useMessages();
  const bottomInset = useBottomInset();
  const navigation = useNavigation<StackNavigationProp<DetailRoutes>>();
  const params = useRoute().params as DetailRoutes["WorktreeQuickSwitcher"];

  const project = useAtomValue(projectAtomOrNone(params.environmentId, params.projectId));
  const threads = useAtomValue(environmentThreadShells.quietThreadShellsAtom);
  const now = useThreadListNow(threads);

  const liveListWorktreesAtom = useMemo(
    () =>
      project !== null && project.workspaceRoot.trim().length > 0
        ? vcsEnvironment.listWorktrees({
            environmentId: params.environmentId,
            input: { cwd: project.workspaceRoot },
          })
        : null,
    [params.environmentId, project],
  );
  const worktreesResult = useAtomValue(liveListWorktreesAtom ?? NO_WORKTREES);
  const diskWorktrees = AsyncResult.getOrElse(worktreesResult, () => null)?.worktrees;

  const siblings = useMemo(
    () =>
      project === null
        ? null
        : buildProjectSiblingWorktrees({
            project,
            threads,
            diskWorktrees,
            currentThreadId: params.threadId,
            currentWorktreePath: params.worktreePath,
            now,
            resolve: m,
          }),
    [diskWorktrees, m, now, params.threadId, params.worktreePath, project, threads],
  );

  const handleRefresh = () => {
    if (liveListWorktreesAtom !== null) {
      appAtomRegistry.refresh(liveListWorktreesAtom);
    }
  };

  const handleOpenThread = (environmentId: EnvironmentId, threadId: ThreadId) => {
    if (navigation.isFocused()) navigation.goBack();
    if (environmentId === params.environmentId && threadId === params.threadId) return;
    openAppLink({ kind: "thread", environmentId, threadId });
  };

  const handleStartNewThread = (checkout: WorktreesOverviewCheckout) => {
    beginNewChatInWorktree({
      environmentId: checkout.environmentId,
      projectId: checkout.projectId,
      branch: checkout.branch,
      worktreePath: checkout.isMain ? null : checkout.path,
    });
    if (navigation.isFocused()) navigation.goBack();
    openNewChatWithDraft();
  };

  const handleOpenOverview = () => {
    if (navigation.isFocused()) navigation.goBack();
    openAppLink({ kind: "worktrees" });
  };

  return (
    <View layout={{ flex: 1 }} style={{ background: theme.screen }}>
      <NavigationBar
        title={{
          text: project?.title ?? m(msg("Worktrees")),
          subtitle: m(msg("Switch worktree or agent")),
        }}
        actions={{
          items: [
            {
              id: "refresh",
              title: m(msg("Refresh")),
              systemImage: "arrow.clockwise",
            },
          ],
          onSelect: (id) => {
            if (id === "refresh") handleRefresh();
          },
        }}
      />
      <ScrollPage
        lazy
        gap={12}
        paddingTop={12}
        paddingBottom={bottomInset + 24}
        paddingHorizontal={16}
        background={theme.screen}
      >
        {siblings === null || siblings.checkouts.length === 0 ? (
          <View
            key="empty"
            layout={{ alignItems: "center", gap: 8, paddingTop: 32, paddingBottom: 32 }}
          >
            <Icon name="square.on.square" size={26} color={theme.iconMuted} />
            <Text fontSize={15} fontWeight="medium" color={theme.secondary} textAlign="center">
              {m(msg("No worktrees available for this project."))}
            </Text>
          </View>
        ) : (
          siblings.checkouts.map((checkout) => (
            <WorktreeCheckoutCard
              key={checkout.key}
              checkout={checkout}
              projectWorkspaceRoot={siblings.project.workspaceRoot}
              isCurrentCheckout={checkout.isCurrentCheckout}
              onOpenThread={handleOpenThread}
              onStartNewThread={handleStartNewThread}
              onWorktreeRemoved={handleRefresh}
            />
          ))
        )}
        <View key="open-overview" layout={{ paddingTop: 4 }}>
          <Button
            label={m(msg("Open Worktrees overview"))}
            icon="square.on.square"
            tone="secondary"
            fullWidth
            onPress={handleOpenOverview}
          />
        </View>
      </ScrollPage>
    </View>
  );
}
