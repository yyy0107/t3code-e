import { useAtomValue } from "@effect/atom-react";
import {
  type GitGraphThreadBadge,
  matchThreadsToCommits,
} from "@t3tools/client-runtime/git-graph-layout";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { AuthSourceControlWriteScope } from "@t3tools/contracts/auth";
import type {
  GitGraphChangedFile,
  GitGraphCommitSha,
  GitGraphFileDiffTarget,
  GitGraphRef,
  GitGraphWorkingTreeSection,
} from "@t3tools/contracts/gitGraph";
import { sanitizeNewRefName } from "@t3tools/shared/git";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { msg, part, plural } from "gt-i18n";
import { useMemo, useState } from "react";
import { type StackNavigationProp, useNavigation, useRoute } from "nitro-ui-navigation";
import { Text, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import { useIsFocused } from "../../lib/screenState.ts";
import { useAtomValueWhileVisible } from "../../lib/useAtomValueWhileVisible.ts";
import { openAppLink, openNewChatWithDraft } from "../../navigation/rootNavigation.ts";
import type { DetailRoutes } from "../../routes.ts";
import { formatQueryError } from "../../state/forge.ts";
import { bumpGitGraphRefresh, gitGraphEnvironment } from "../../state/gitGraph.ts";
import { beginNewChat, selectNewChatProject, updateNewChat } from "../../state/newChat.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { useEnvironmentScope } from "../../state/server.ts";
import { environmentThreadShells } from "../../state/threads.ts";
import { ActivityIndicator } from "../../ui/ActivityIndicator.tsx";
import { useAppearanceTypography } from "../../ui/fonts.ts";
import { GroupedRow, GroupedSection } from "../../ui/Grouped.tsx";
import { fileIconName, Icon } from "../../ui/Icon.tsx";
import { NavigationBar } from "../../ui/NavigationBar.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { RelativeTimeText } from "../../ui/RelativeTimeText.tsx";
import { ScrollPage } from "../../ui/ScrollPage.tsx";
import { colorWithAlpha, type Theme, useTheme } from "../../ui/theme.ts";
import {
  alert,
  chooseOption,
  copyText,
  hideToast,
  prompt,
  showAlert,
  showToast,
} from "../../ui/uikit.ts";
import { ListMessage } from "../forge/ForgeUI.tsx";
import {
  gitGraphCommandError,
  gitGraphFileStatusBadge,
  pathBasename,
  pickCommitCheckoutTargets,
} from "./gitGraphModel.ts";

function showBriefToast(message: string) {
  showToast({
    message,
    actionTitle: "",
    onAction: () => {},
    onDismiss: () => {},
  });
  setTimeout(() => hideToast(), 2_400);
}

function refPillColor(
  theme: Theme,
  ref: GitGraphRef,
): { readonly bg: string; readonly fg: string } {
  if (ref.isCurrent || ref.kind === "head") {
    return { bg: colorWithAlpha(theme.primary, 0.16), fg: theme.primaryText };
  }
  if (ref.kind === "tag") {
    return { bg: colorWithAlpha(theme.warning, 0.16), fg: theme.warning };
  }
  if (ref.kind === "remote") {
    return { bg: colorWithAlpha(theme.merged, 0.16), fg: theme.merged };
  }
  return { bg: colorWithAlpha(theme.done, 0.15), fg: theme.done };
}

function statusBadgeColor(theme: Theme, tone: ReturnType<typeof gitGraphFileStatusBadge>["tone"]) {
  switch (tone) {
    case "added":
      return theme.done;
    case "deleted":
      return theme.danger;
    case "renamed":
      return theme.merged;
    case "modified":
      return theme.warning;
    case "muted":
      return theme.muted;
  }
}

function ChangedFileRow(props: {
  readonly file: GitGraphChangedFile;
  readonly onPress: () => void;
}) {
  const theme = useTheme();
  const m = useMessages();
  const badge = gitGraphFileStatusBadge(props.file.status);
  const badgeColor = statusBadgeColor(theme, badge.tone);
  const title = pathBasename(props.file.path);
  const subtitle = props.file.previousPath
    ? `${props.file.previousPath} → ${props.file.path}`
    : props.file.path !== title
      ? props.file.path
      : undefined;

  return (
    <GroupedRow
      icon={fileIconName(props.file.path)}
      title={title}
      {...(subtitle === undefined ? {} : { subtitle, subtitleLines: 1 })}
      chevron
      onPress={props.onPress}
      accessory={
        <View layout={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
          {props.file.isBinary ? (
            <Text fontSize={11} fontWeight="medium" color={theme.muted}>
              {m(msg("Binary"))}
            </Text>
          ) : (
            <View layout={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
              {props.file.additions > 0 ? (
                <Text fontSize={11} fontWeight="semibold" color={theme.done}>
                  {`+${props.file.additions}`}
                </Text>
              ) : null}
              {props.file.deletions > 0 ? (
                <Text fontSize={11} fontWeight="semibold" color={theme.danger}>
                  {`-${props.file.deletions}`}
                </Text>
              ) : null}
            </View>
          )}
          <View
            layout={{
              width: 20,
              height: 20,
              alignItems: "center",
              justifyContent: "center",
            }}
            style={{
              background: colorWithAlpha(badgeColor, 0.15),
              cornerRadius: 5,
            }}
          >
            <Text fontSize={11} fontWeight="bold" color={badgeColor}>
              {badge.code}
            </Text>
          </View>
        </View>
      }
    />
  );
}

const DETAIL_FILES_PAGE_SIZE = 50;
const MAX_DETAIL_REF_PILLS = 24;

/** Commit detail screen pushed when tapping a commit in the Git Graph list. */
export function GitGraphCommitDetailScreen() {
  const theme = useTheme();
  const typography = useAppearanceTypography();
  const m = useMessages();
  const navigation = useNavigation<StackNavigationProp<DetailRoutes>>();
  const params = useRoute().params as DetailRoutes["GitGraphCommitDetail"];
  const focused = useIsFocused();
  const canWrite = useEnvironmentScope(params.environmentId, AuthSourceControlWriteScope);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [visibleFilesLimit, setVisibleFilesLimit] = useState(DETAIL_FILES_PAGE_SIZE);

  const detailAtom = useMemo(
    () =>
      gitGraphEnvironment.commitDetail({
        environmentId: params.environmentId,
        input: { cwd: params.cwd, sha: params.sha },
      }),
    [params.cwd, params.environmentId, params.sha],
  );
  const result = useAtomValue(detailAtom);
  const detail = AsyncResult.getOrElse(result, () => null);
  const loading = result._tag === "Initial" || (result.waiting && detail === null);
  const error =
    result._tag === "Failure" && detail === null ? formatQueryError(result.cause, m) : null;

  const allThreads = useAtomValueWhileVisible(environmentThreadShells.threadShellsAtom, focused);
  const linkedThreads: ReadonlyArray<GitGraphThreadBadge> = useMemo(() => {
    if (detail === null) return [];
    const projectThreads = allThreads
      .filter(
        (thread) =>
          thread.environmentId === params.environmentId &&
          thread.projectId === params.projectId &&
          thread.archivedAt == null,
      )
      .map((thread) => ({
        id: thread.id,
        title: thread.title || m(msg("Untitled thread")),
        branch: thread.branch,
        worktreePath: thread.worktreePath,
      }));
    const worktrees = (params.worktreePaths ?? []).map((worktreePath) => ({
      path: worktreePath,
      branch: null,
      headSha: params.sha,
      isMain: false,
      isBare: false,
      isDetached: false,
    }));
    return (
      matchThreadsToCommits({
        refs: detail.commit.refs,
        worktrees,
        threads: projectThreads,
      }).get(detail.commit.sha) ?? []
    );
  }, [
    allThreads,
    detail,
    m,
    params.environmentId,
    params.projectId,
    params.sha,
    params.worktreePaths,
  ]);

  const checkoutTargets = useMemo(
    () => (detail === null ? [] : pickCommitCheckoutTargets(detail.commit.refs)),
    [detail],
  );

  const refresh = () => {
    setRefreshing(true);
    appAtomRegistry.refresh(detailAtom);
    setTimeout(() => setRefreshing(false), 350);
  };

  const openFileDiff = (file: GitGraphChangedFile) => {
    const target: GitGraphFileDiffTarget = { kind: "commit", sha: params.sha };
    navigation.push("GitGraphFileDiff", {
      environmentId: params.environmentId,
      cwd: params.cwd,
      target,
      path: file.path,
      previousPath: file.previousPath,
      title: pathBasename(file.path),
    });
  };

  const openParentCommit = (parentSha: GitGraphCommitSha) => {
    navigation.push("GitGraphCommitDetail", {
      environmentId: params.environmentId,
      projectId: params.projectId,
      projectTitle: params.projectTitle,
      cwd: params.cwd,
      sha: parentSha,
      shortSha: parentSha.slice(0, 7),
    });
  };

  const handleCopySha = () => {
    copyText(detail?.commit.sha ?? params.sha);
    showBriefToast(m(msg("Copied commit SHA")));
  };

  const handleCheckout = async () => {
    if (!canWrite || busyAction !== null || checkoutTargets.length === 0) return;
    let chosen = checkoutTargets[0];
    if (checkoutTargets.length > 1) {
      const index = await chooseOption(
        m(msg("Checkout branch")),
        checkoutTargets.map((target) => ({ title: target.label, selected: false })),
      );
      if (index < 0) return;
      chosen = checkoutTargets[index];
    }
    if (!chosen) return;
    setBusyAction(m(msg("Checking out…")));
    const outcome = await runAtomCommand(
      appAtomRegistry,
      gitGraphEnvironment.checkoutBranch,
      {
        environmentId: params.environmentId,
        input: {
          cwd: params.cwd,
          refName: chosen.refName,
          isRemote: chosen.isRemote,
          ...(chosen.remoteName ? { remoteName: chosen.remoteName } : {}),
        },
      },
      { reportFailure: false },
    );
    setBusyAction(null);
    const failure = gitGraphCommandError(outcome, m);
    if (failure !== null) {
      alert(
        failure.isDirtyWorkingTree ? m(msg("Uncommitted changes")) : m(msg("Checkout failed")),
        failure.message,
      );
      return;
    }
    bumpGitGraphRefresh();
    appAtomRegistry.refresh(detailAtom);
    showBriefToast(m(msg`Checked out ${{ branch: chosen.label }}`));
  };

  const handleCreateBranch = async () => {
    if (!canWrite || busyAction !== null) return;
    const raw = await prompt({
      title: m(msg("Create branch")),
      message: m(msg`Create a new branch at ${{ sha: params.shortSha }}.`),
      placeholder: "feature/my-branch",
      initialValue: "",
      confirmText: m(msg("Create & checkout")),
    });
    if (raw === undefined) return;
    const branchName = sanitizeNewRefName(raw);
    if (branchName.length === 0) {
      alert(m(msg("Invalid branch name")), m(msg("Enter a valid Git branch name.")));
      return;
    }
    setBusyAction(m(msg("Creating branch…")));
    const outcome = await runAtomCommand(
      appAtomRegistry,
      gitGraphEnvironment.createBranch,
      {
        environmentId: params.environmentId,
        input: {
          cwd: params.cwd,
          branchName,
          startPoint: params.sha,
          checkout: true,
        },
      },
      { reportFailure: false },
    );
    setBusyAction(null);
    const failure = gitGraphCommandError(outcome, m);
    if (failure !== null) {
      if (failure.isDirtyWorkingTree) {
        const choice = await showAlert(m(msg("Uncommitted changes")), failure.message, [
          { title: m(msg("Cancel")), style: "cancel" },
          { title: m(msg("Create without checkout")), style: "default" },
        ]);
        if (choice === 1) {
          setBusyAction(m(msg("Creating branch…")));
          const createOnly = await runAtomCommand(
            appAtomRegistry,
            gitGraphEnvironment.createBranch,
            {
              environmentId: params.environmentId,
              input: {
                cwd: params.cwd,
                branchName,
                startPoint: params.sha,
                checkout: false,
              },
            },
            { reportFailure: false },
          );
          setBusyAction(null);
          const createOnlyFailure = gitGraphCommandError(createOnly, m);
          if (createOnlyFailure !== null) {
            alert(m(msg("Could not create branch")), createOnlyFailure.message);
            return;
          }
          bumpGitGraphRefresh();
          appAtomRegistry.refresh(detailAtom);
          showBriefToast(m(msg`Created branch ${{ branch: branchName }}`));
        }
        return;
      }
      alert(m(msg("Could not create branch")), failure.message);
      return;
    }
    bumpGitGraphRefresh();
    appAtomRegistry.refresh(detailAtom);
    showBriefToast(m(msg`Checked out ${{ branch: branchName }}`));
  };

  const handleStartNewThread = () => {
    const branchRef =
      detail?.commit.refs.find((ref) => ref.kind === "local") ??
      detail?.commit.refs.find((ref) => ref.kind === "remote");
    beginNewChat();
    selectNewChatProject(params.environmentId, params.projectId);
    if (branchRef) {
      updateNewChat({ baseBranch: branchRef.name, workspaceMode: "worktree" });
    }
    openNewChatWithDraft();
  };

  const commit = detail?.commit ?? null;
  const totalFileCount = detail ? (detail.totalFileCount ?? detail.files.length) : 0;
  const visibleFiles = detail ? detail.files.slice(0, visibleFilesLimit) : [];
  const hiddenLoadedFiles = detail ? Math.max(0, detail.files.length - visibleFiles.length) : 0;
  const serverTruncatedFiles = detail ? Math.max(0, totalFileCount - detail.files.length) : 0;
  const noWriteSubtitle = m(msg("This connection cannot change source control."));

  return (
    <View layout={{ flex: 1 }} style={{ background: theme.screen }}>
      <NavigationBar
        title={{
          text: commit?.shortSha ?? params.shortSha,
          subtitle: busyAction ?? params.projectTitle,
        }}
        actions={{
          items: [{ id: "copy-sha", title: m(msg("Copy SHA")), systemImage: "doc.on.doc" }],
          onSelect: handleCopySha,
        }}
      />
      {loading ? (
        <View layout={{ flex: 1, alignItems: "center", justifyContent: "center", gap: 12 }}>
          <ActivityIndicator />
          <Text fontSize={14} color={theme.secondary}>
            {m(msg("Loading commit…"))}
          </Text>
        </View>
      ) : error !== null ? (
        <ListMessage
          icon="exclamationmark.triangle"
          title={m(msg("Couldn't load commit"))}
          detail={error}
          actionLabel={m(msg("Try again"))}
          onAction={refresh}
        />
      ) : commit === null || detail === null ? (
        <ListMessage icon="git.commit" title={m(msg("Commit not found"))} />
      ) : (
        <ScrollPage
          lazy
          gap={20}
          paddingTop={16}
          paddingBottom={32}
          paddingHorizontal={16}
          refreshControl={{ refreshing, onRefresh: refresh }}
        >
          <GroupedSection key="summary">
            <View
              layout={{
                paddingLeft: 16,
                paddingRight: 16,
                paddingTop: 14,
                paddingBottom: 14,
                gap: 10,
              }}
            >
              {commit.refs.length > 0 ? (
                <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                  {commit.refs.slice(0, MAX_DETAIL_REF_PILLS).map((ref) => {
                    const colors = refPillColor(theme, ref);
                    return (
                      <View
                        key={ref.fullName}
                        layout={{
                          flexDirection: "row",
                          alignItems: "center",
                          gap: 4,
                          paddingLeft: 8,
                          paddingRight: 8,
                          paddingTop: 3,
                          paddingBottom: 3,
                        }}
                        style={{ background: colors.bg, cornerRadius: 8 }}
                      >
                        <Icon
                          name={ref.kind === "tag" ? "tag" : "arrow.triangle.branch"}
                          size={11}
                          color={colors.fg}
                        />
                        <Text
                          fontSize={12}
                          fontWeight="semibold"
                          color={colors.fg}
                          numberOfLines={1}
                        >
                          {ref.isCurrent ? m(msg`HEAD → ${{ name: ref.name }}`) : ref.name}
                        </Text>
                      </View>
                    );
                  })}
                  {commit.refs.length > MAX_DETAIL_REF_PILLS ? (
                    <View
                      layout={{
                        paddingLeft: 8,
                        paddingRight: 8,
                        paddingTop: 3,
                        paddingBottom: 3,
                      }}
                      style={{ background: theme.subtle, cornerRadius: 8 }}
                    >
                      <Text fontSize={12} fontWeight="semibold" color={theme.secondary}>
                        {`+${commit.refs.length - MAX_DETAIL_REF_PILLS}`}
                      </Text>
                    </View>
                  ) : null}
                </View>
              ) : null}
              <Text fontSize={17} fontWeight="semibold" color={theme.foreground} numberOfLines={0}>
                {commit.subject || m(msg("(no commit message)"))}
              </Text>
              {commit.body && commit.body.trim().length > 0 ? (
                <Text fontSize={14} color={theme.secondary} numberOfLines={0}>
                  {commit.body.trim()}
                </Text>
              ) : null}
              <View layout={{ gap: 4, paddingTop: 4 }}>
                <View layout={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                  <Icon name="person" size={13} color={theme.iconMuted} />
                  <Text
                    fontSize={13}
                    color={theme.secondary}
                    numberOfLines={1}
                    layout={{ flex: 1 }}
                  >
                    {commit.authorEmail
                      ? `${commit.authorName} <${commit.authorEmail}>`
                      : commit.authorName}
                  </Text>
                </View>
                <View layout={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                  <Icon name="clock" size={13} color={theme.iconMuted} />
                  <RelativeTimeText
                    timestamp={commit.authorDate}
                    fontSize={13}
                    color={theme.secondary}
                  />
                  <Text fontSize={12} color={theme.tertiary} numberOfLines={1} layout={{ flex: 1 }}>
                    {`· ${commit.authorDate}`}
                  </Text>
                </View>
                {commit.committerName && commit.committerName !== commit.authorName ? (
                  <View layout={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                    <Icon name="checkmark.circle" size={13} color={theme.iconMuted} />
                    <Text
                      fontSize={12}
                      color={theme.tertiary}
                      numberOfLines={1}
                      layout={{ flex: 1 }}
                    >
                      {m(msg`Committed by ${{ name: commit.committerName }}`)}
                    </Text>
                  </View>
                ) : null}
                <View layout={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                  <Icon name="git.commit" size={13} color={theme.iconMuted} />
                  <Text
                    font={typography.monoFont}
                    fontSize={12}
                    color={theme.muted}
                    numberOfLines={1}
                    ellipsizeMode="tail"
                    layout={{ flex: 1 }}
                  >
                    {commit.sha}
                  </Text>
                </View>
              </View>
              {commit.parents.length > 0 ? (
                <View
                  layout={{
                    flexDirection: "row",
                    flexWrap: "wrap",
                    alignItems: "center",
                    gap: 6,
                    paddingTop: 2,
                  }}
                >
                  <Text fontSize={12} color={theme.tertiary}>
                    {m(
                      msg`${plural({ count: commit.parents.length }, { one: "Parent", other: "Parents" })}`,
                    )}
                  </Text>
                  {commit.parents.map((parentSha) => (
                    <Pressable
                      key={parentSha}
                      onPress={() => openParentCommit(parentSha)}
                      layout={{
                        paddingLeft: 8,
                        paddingRight: 8,
                        paddingTop: 3,
                        paddingBottom: 3,
                      }}
                      style={{ background: theme.subtle, cornerRadius: 6 }}
                    >
                      <Text font={typography.monoFont} fontSize={12} color={theme.primaryText}>
                        {parentSha.slice(0, 7)}
                      </Text>
                    </Pressable>
                  ))}
                </View>
              ) : null}
            </View>
          </GroupedSection>

          {linkedThreads.length > 0 ? (
            <GroupedSection key="threads" title={m(msg("Linked threads"))}>
              {linkedThreads.map((thread) => (
                <GroupedRow
                  key={thread.threadId}
                  icon="text.bubble"
                  title={thread.title}
                  {...(thread.branch ? { subtitle: thread.branch } : {})}
                  chevron
                  onPress={() =>
                    openAppLink({
                      kind: "thread",
                      environmentId: params.environmentId,
                      threadId: thread.threadId,
                    })
                  }
                />
              ))}
            </GroupedSection>
          ) : null}

          <GroupedSection key="actions" title={m(msg("Actions"))}>
            <GroupedRow
              icon="doc.on.doc"
              title={m(msg("Copy SHA"))}
              detail={commit.shortSha}
              onPress={handleCopySha}
            />
            {checkoutTargets.length > 0 ? (
              <GroupedRow
                icon="arrow.triangle.branch"
                title={
                  checkoutTargets.length === 1
                    ? m(msg`Checkout ${{ branch: checkoutTargets[0]!.label }}`)
                    : m(msg("Checkout branch…"))
                }
                {...(!canWrite ? { subtitle: noWriteSubtitle } : {})}
                disabled={!canWrite || busyAction !== null}
                onPress={() => void handleCheckout()}
              />
            ) : null}
            <GroupedRow
              icon="plus"
              title={m(msg("Create branch"))}
              {...(!canWrite ? { subtitle: noWriteSubtitle } : {})}
              disabled={!canWrite || busyAction !== null}
              onPress={() => void handleCreateBranch()}
            />
            <GroupedRow
              icon="square.and.pencil"
              title={m(msg("Start new thread"))}
              onPress={handleStartNewThread}
            />
          </GroupedSection>

          <GroupedSection
            key="files"
            title={m(
              msg`${plural({ count: totalFileCount }, { one: part`${{ count: totalFileCount }} changed file`, other: part`${{ count: totalFileCount }} changed files` })} · +${{ additions: detail.totalAdditions }} -${{ deletions: detail.totalDeletions }}`,
            )}
          >
            {detail.files.length === 0 ? (
              <View
                layout={{ paddingLeft: 16, paddingRight: 16, paddingTop: 14, paddingBottom: 14 }}
              >
                <Text fontSize={14} color={theme.secondary}>
                  {m(msg("No changed files in this commit."))}
                </Text>
              </View>
            ) : (
              <>
                {visibleFiles.map((file) => (
                  <ChangedFileRow
                    key={`${file.status}:${file.previousPath ?? ""}:${file.path}`}
                    file={file}
                    onPress={() => openFileDiff(file)}
                  />
                ))}
                {hiddenLoadedFiles > 0 ? (
                  <GroupedRow
                    icon="chevron.down"
                    title={m(
                      msg`Show ${{ count: Math.min(DETAIL_FILES_PAGE_SIZE, hiddenLoadedFiles) }} more`,
                    )}
                    detail={`${visibleFiles.length}/${detail.files.length}`}
                    onPress={() => setVisibleFilesLimit((limit) => limit + DETAIL_FILES_PAGE_SIZE)}
                  />
                ) : null}
                {hiddenLoadedFiles === 0 && serverTruncatedFiles > 0 ? (
                  <View
                    layout={{
                      paddingLeft: 16,
                      paddingRight: 16,
                      paddingTop: 10,
                      paddingBottom: 10,
                    }}
                  >
                    <Text fontSize={12} color={theme.tertiary}>
                      {m(
                        msg`Showing first ${{ shown: detail.files.length }} of ${{ total: totalFileCount }} changed files.`,
                      )}
                    </Text>
                  </View>
                ) : null}
              </>
            )}
          </GroupedSection>
        </ScrollPage>
      )}
    </View>
  );
}

/** Read-only working tree detail screen grouped into Staged, Unstaged, and Untracked files. */
export function GitGraphWorkingTreeScreen() {
  const theme = useTheme();
  const m = useMessages();
  const navigation = useNavigation<StackNavigationProp<DetailRoutes>>();
  const params = useRoute().params as DetailRoutes["GitGraphWorkingTreeDetail"];
  const [refreshing, setRefreshing] = useState(false);
  const [sectionLimits, setSectionLimits] = useState<{
    readonly staged: number;
    readonly unstaged: number;
    readonly untracked: number;
  }>({
    staged: DETAIL_FILES_PAGE_SIZE,
    unstaged: DETAIL_FILES_PAGE_SIZE,
    untracked: DETAIL_FILES_PAGE_SIZE,
  });

  const workingTreeAtom = useMemo(
    () =>
      gitGraphEnvironment.workingTree({
        environmentId: params.environmentId,
        input: { cwd: params.cwd },
      }),
    [params.cwd, params.environmentId],
  );
  const result = useAtomValue(workingTreeAtom);
  const workingTree = AsyncResult.getOrElse(result, () => null);
  const loading = result._tag === "Initial" || (result.waiting && workingTree === null);
  const error =
    result._tag === "Failure" && workingTree === null ? formatQueryError(result.cause, m) : null;

  const refresh = () => {
    setRefreshing(true);
    appAtomRegistry.refresh(workingTreeAtom);
    setTimeout(() => setRefreshing(false), 350);
  };

  const openFileDiff = (section: GitGraphWorkingTreeSection, file: GitGraphChangedFile) => {
    navigation.push("GitGraphFileDiff", {
      environmentId: params.environmentId,
      cwd: params.cwd,
      target: { kind: "working-tree", section },
      path: file.path,
      previousPath: file.previousPath,
      title: pathBasename(file.path),
    });
  };

  const summary = workingTree?.summary ?? null;
  const subtitle =
    workingTree !== null
      ? `${workingTree.branch ?? m(msg("Detached HEAD"))} · +${workingTree.summary.insertions} -${workingTree.summary.deletions}`
      : params.projectTitle;

  return (
    <View layout={{ flex: 1 }} style={{ background: theme.screen }}>
      <NavigationBar
        title={{ text: m(msg("Uncommitted changes")), subtitle }}
        actions={{
          items: [{ id: "refresh", title: m(msg("Refresh")), systemImage: "arrow.clockwise" }],
          onSelect: refresh,
        }}
      />
      {loading ? (
        <View layout={{ flex: 1, alignItems: "center", justifyContent: "center", gap: 12 }}>
          <ActivityIndicator />
          <Text fontSize={14} color={theme.secondary}>
            {m(msg("Loading working tree…"))}
          </Text>
        </View>
      ) : error !== null ? (
        <ListMessage
          icon="exclamationmark.triangle"
          title={m(msg("Couldn't load uncommitted changes"))}
          detail={error}
          actionLabel={m(msg("Try again"))}
          onAction={refresh}
        />
      ) : workingTree === null || summary === null || summary.totalCount === 0 ? (
        <ListMessage
          icon="checkmark.circle"
          title={m(msg("Working tree is clean"))}
          detail={m(msg("No staged, unstaged, or untracked changes."))}
        />
      ) : (
        <ScrollPage
          lazy
          gap={20}
          paddingTop={16}
          paddingBottom={32}
          paddingHorizontal={16}
          refreshControl={{ refreshing, onRefresh: refresh }}
        >
          {workingTree.staged.length > 0 ? (
            <GroupedSection key="staged" title={m(msg`Staged (${{ count: summary.stagedCount }})`)}>
              {workingTree.staged.slice(0, sectionLimits.staged).map((file) => (
                <ChangedFileRow
                  key={`staged:${file.path}`}
                  file={file}
                  onPress={() => openFileDiff("staged", file)}
                />
              ))}
              {workingTree.staged.length > sectionLimits.staged ? (
                <GroupedRow
                  icon="chevron.down"
                  title={m(
                    msg`Show ${{ count: Math.min(DETAIL_FILES_PAGE_SIZE, workingTree.staged.length - sectionLimits.staged) }} more`,
                  )}
                  onPress={() =>
                    setSectionLimits((current) => ({
                      ...current,
                      staged: current.staged + DETAIL_FILES_PAGE_SIZE,
                    }))
                  }
                />
              ) : null}
            </GroupedSection>
          ) : null}
          {workingTree.unstaged.length > 0 ? (
            <GroupedSection
              key="unstaged"
              title={m(msg`Unstaged (${{ count: summary.unstagedCount }})`)}
            >
              {workingTree.unstaged.slice(0, sectionLimits.unstaged).map((file) => (
                <ChangedFileRow
                  key={`unstaged:${file.path}`}
                  file={file}
                  onPress={() => openFileDiff("unstaged", file)}
                />
              ))}
              {workingTree.unstaged.length > sectionLimits.unstaged ? (
                <GroupedRow
                  icon="chevron.down"
                  title={m(
                    msg`Show ${{ count: Math.min(DETAIL_FILES_PAGE_SIZE, workingTree.unstaged.length - sectionLimits.unstaged) }} more`,
                  )}
                  onPress={() =>
                    setSectionLimits((current) => ({
                      ...current,
                      unstaged: current.unstaged + DETAIL_FILES_PAGE_SIZE,
                    }))
                  }
                />
              ) : null}
            </GroupedSection>
          ) : null}
          {workingTree.untracked.length > 0 ? (
            <GroupedSection
              key="untracked"
              title={m(msg`Untracked (${{ count: summary.untrackedCount }})`)}
            >
              {workingTree.untracked.slice(0, sectionLimits.untracked).map((file) => (
                <ChangedFileRow
                  key={`untracked:${file.path}`}
                  file={file}
                  onPress={() => openFileDiff("untracked", file)}
                />
              ))}
              {workingTree.untracked.length > sectionLimits.untracked ? (
                <GroupedRow
                  icon="chevron.down"
                  title={m(
                    msg`Show ${{ count: Math.min(DETAIL_FILES_PAGE_SIZE, workingTree.untracked.length - sectionLimits.untracked) }} more`,
                  )}
                  onPress={() =>
                    setSectionLimits((current) => ({
                      ...current,
                      untracked: current.untracked + DETAIL_FILES_PAGE_SIZE,
                    }))
                  }
                />
              ) : null}
            </GroupedSection>
          ) : null}
        </ScrollPage>
      )}
    </View>
  );
}
