import { useAtomValue } from "@effect/atom-react";
import { matchThreadsToCommits } from "@t3tools/client-runtime/git-graph-layout";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  GitGraphChangedFile,
  GitGraphFileDiffTarget,
  GitGraphRef,
  GitGraphWorkingTreeSection,
} from "@t3tools/contracts/gitGraph";
import {
  StackActions,
  useFocusEffect,
  useNavigation,
  type StaticScreenProps,
} from "@react-navigation/native";
import * as Clipboard from "expo-clipboard";
import * as Haptics from "expo-haptics";
import { useGT } from "gt-react-native";
import { useCallback, useMemo, useRef, useState } from "react";
import { Pressable, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { RelativeTime } from "../../components/RelativeTime";
import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { AppBar } from "../../components/ui/AppBar";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { EmptyState } from "../../components/ui/EmptyState";
import { RefreshControl } from "../../components/ui/RefreshControl";
import { ScreenContent } from "../../components/ui/ScreenContent";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { cn } from "../../lib/cn";
import { uuidv4 } from "../../lib/uuid";
import { useProjects, useVisibleThreadShells } from "../../state/entities";
import { gitGraphEnvironment } from "../../state/gitGraph";
import { readNewThreadProject } from "../../state/new-thread-project";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { useSelectWorkspaceDetail } from "../layout/workspace/useSelectWorkspaceDetail";
import { GitGraphFileDiffPreview } from "./GitGraphFileDiffPreview";
import {
  extractGitGraphActionError,
  formatCommitTimestamp,
  getCheckoutableBranches,
  gitGraphFileStatusBadge,
} from "./gitGraphHelpers";

const MAX_DETAIL_REF_PILLS = 24;

export type GitGraphDetailParams =
  | {
      readonly kind: "commit";
      readonly environmentId: string;
      readonly projectId: string;
      readonly cwd: string;
      readonly sha: string;
      readonly currentBranch?: string | null;
    }
  | {
      readonly kind: "working-tree";
      readonly environmentId: string;
      readonly projectId: string;
      readonly cwd: string;
      readonly branch?: string | null;
    };

function RefPill(props: { readonly gitRef: GitGraphRef }) {
  const { gitRef } = props;
  const isCurrent = gitRef.isCurrent || gitRef.kind === "head";
  const isTag = gitRef.kind === "tag";
  const isRemote = gitRef.kind === "remote";
  return (
    <View
      className={cn(
        "flex-row items-center gap-1 rounded-full px-2.5 py-0.5",
        isCurrent
          ? "bg-primary/15"
          : isTag
            ? "bg-amber-500/15"
            : isRemote
              ? "bg-subtle"
              : "bg-subtle-strong",
      )}
    >
      <SymbolView
        name={isTag ? "tag" : "arrow.triangle.branch"}
        size={11}
        tintColorClassName={
          isCurrent
            ? "accent-primary"
            : isTag
              ? "accent-warning-foreground"
              : "accent-foreground-muted"
        }
      />
      <Text
        numberOfLines={1}
        className={cn(
          "max-w-[180px] text-xs font-t3-medium",
          isCurrent
            ? "text-primary"
            : isTag
              ? "text-warning-foreground"
              : isRemote
                ? "text-foreground-muted"
                : "text-foreground",
        )}
      >
        {gitRef.name}
      </Text>
    </View>
  );
}

function ChangedFileRow(props: {
  readonly environmentId: EnvironmentId;
  readonly cwd: string;
  readonly target: GitGraphFileDiffTarget;
  readonly file: GitGraphChangedFile;
  readonly expanded: boolean;
  readonly separated: boolean;
  readonly onToggle: () => void;
}) {
  const gt = useGT();
  const badge = gitGraphFileStatusBadge(props.file.status);

  return (
    <View className={cn(props.separated && "border-t border-border-subtle")}>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: props.expanded }}
        onPress={props.onToggle}
        className="flex-row items-center gap-2.5 px-4 py-3 active:bg-subtle"
      >
        <View
          className={cn(
            "h-5 w-5 shrink-0 items-center justify-center rounded-md",
            badge.badgeClassName,
          )}
        >
          <Text className={cn("font-mono text-2xs font-t3-bold", badge.textClassName)}>
            {badge.code}
          </Text>
        </View>
        <View className="min-w-0 flex-1">
          <Text className="font-mono text-xs text-foreground" numberOfLines={2}>
            {props.file.path}
          </Text>
          {props.file.previousPath ? (
            <Text className="font-mono text-2xs text-foreground-muted" numberOfLines={1}>
              {gt`from ${{ path: props.file.previousPath }}`}
            </Text>
          ) : null}
        </View>
        <View className="shrink-0 flex-row items-center gap-1.5">
          {props.file.isBinary ? (
            <Text className="text-2xs text-foreground-muted">{gt`Binary`}</Text>
          ) : (
            <>
              {props.file.additions > 0 ? (
                <Text className="font-mono text-2xs font-t3-medium text-adaptive-emerald-600-400">
                  +{props.file.additions}
                </Text>
              ) : null}
              {props.file.deletions > 0 ? (
                <Text className="font-mono text-2xs font-t3-medium text-adaptive-rose-600-400">
                  -{props.file.deletions}
                </Text>
              ) : null}
            </>
          )}
          <SymbolView
            name={props.expanded ? "chevron.up" : "chevron.down"}
            size={12}
            tintColorClassName="accent-foreground-muted"
          />
        </View>
      </Pressable>
      {props.expanded ? (
        <GitGraphFileDiffPreview
          environmentId={props.environmentId}
          cwd={props.cwd}
          target={props.target}
          path={props.file.path}
          previousPath={props.file.previousPath}
        />
      ) : null}
    </View>
  );
}

function CommitDetailContent(props: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly cwd: string;
  readonly sha: string;
  readonly currentBranch?: string | null;
}) {
  const gt = useGT();
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const selectDetail = useSelectWorkspaceDetail();
  const projects = useProjects();
  const threads = useVisibleThreadShells();

  const detailQuery = useEnvironmentQuery(
    gitGraphEnvironment.commitDetail({
      environmentId: props.environmentId,
      input: { cwd: props.cwd, sha: props.sha },
    }),
  );

  // Refresh metadata when returning from Create Branch sheet.
  const hasFocusedRef = useRef(false);
  useFocusEffect(
    useCallback(() => {
      if (hasFocusedRef.current) {
        detailQuery.refresh();
      } else {
        hasFocusedRef.current = true;
      }
    }, [detailQuery]),
  );

  const canCheckout = useAtomValue(
    gitGraphEnvironment.checkoutBranch.permissionAtom(props.environmentId),
  );
  const canCreateBranch = useAtomValue(
    gitGraphEnvironment.createBranch.permissionAtom(props.environmentId),
  );
  const checkoutBranch = useAtomCommand(gitGraphEnvironment.checkoutBranch, {
    label: "git-graph:checkout-branch",
    reportFailure: false,
  });

  const [expandedFiles, setExpandedFiles] = useState<ReadonlySet<string>>(() => new Set());
  const [copiedSha, setCopiedSha] = useState(false);
  const [checkingOut, setCheckingOut] = useState(false);

  const project = useMemo(
    () =>
      projects.find(
        (candidate) =>
          candidate.environmentId === props.environmentId && candidate.id === props.projectId,
      ) ?? null,
    [projects, props.environmentId, props.projectId],
  );

  const commit = detailQuery.data?.commit ?? null;
  const files = detailQuery.data?.files ?? [];

  const linkedThreads = useMemo(() => {
    if (!commit) return [];
    const projectThreads = threads.filter(
      (thread) =>
        thread.environmentId === props.environmentId && thread.projectId === props.projectId,
    );
    const matched = matchThreadsToCommits({
      refs: commit.refs,
      worktrees: [],
      threads: projectThreads.map((thread) => ({
        id: thread.id,
        title: thread.title,
        branch: thread.branch,
        worktreePath: thread.worktreePath,
      })),
    });
    return matched.get(commit.sha) ?? [];
  }, [commit, props.environmentId, props.projectId, threads]);

  const checkoutableBranches = useMemo(
    () => (commit ? getCheckoutableBranches(commit.refs) : []),
    [commit],
  );

  const runCheckout = async (ref: GitGraphRef) => {
    if (!canCheckout || checkingOut) return;
    setCheckingOut(true);
    const result = await checkoutBranch({
      environmentId: props.environmentId,
      input: {
        cwd: props.cwd,
        refName: ref.name,
        isRemote: ref.isRemote,
        ...(ref.remoteName ? { remoteName: ref.remoteName } : {}),
      },
    });
    setCheckingOut(false);

    const failure = extractGitGraphActionError(result, gt`Could not switch branch.`);
    if (failure) {
      Dialog.alert(
        failure.isDirtyWorkingTree ? gt`Uncommitted changes` : gt`Checkout failed`,
        failure.message,
      );
      return;
    }

    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    detailQuery.refresh();
  };

  const handleCheckoutPress = () => {
    if (checkoutableBranches.length === 0) return;
    if (checkoutableBranches.length === 1) {
      void runCheckout(checkoutableBranches[0]!);
      return;
    }
    void Dialog.choose(
      gt`Checkout branch`,
      checkoutableBranches.map((ref) => ({
        text: ref.name,
        onPress: () => void runCheckout(ref),
      })),
    );
  };

  const handleCopySha = async () => {
    if (!commit) return;
    await Clipboard.setStringAsync(commit.sha);
    void Haptics.selectionAsync();
    setCopiedSha(true);
    setTimeout(() => setCopiedSha(false), 1800);
  };

  const handleStartNewThread = () => {
    if (!project || !commit) return;
    const targetProject = readNewThreadProject(project);
    const branchRef =
      commit.refs.find((ref) => ref.kind === "local" && ref.isCurrent) ??
      commit.refs.find((ref) => ref.kind === "local");
    selectDetail({
      name: "Thread",
      params: {
        draft: {
          requestId: uuidv4(),
          environmentId: targetProject.environmentId,
          projectId: targetProject.id,
          title: targetProject.title,
          branch: branchRef?.name ?? props.currentBranch ?? null,
          worktreePath: props.cwd,
        },
      },
    });
  };

  const toggleFile = (fileKey: string) => {
    setExpandedFiles((current) => {
      const next = new Set(current);
      if (next.has(fileKey)) next.delete(fileKey);
      else next.add(fileKey);
      return next;
    });
  };

  return (
    <View className="flex-1 bg-screen">
      <AppBar
        title={commit ? commit.shortSha : props.sha.slice(0, 7)}
        subtitle={project?.title}
        refresh={{
          accessibilityLabel: gt`Refresh commit`,
          disabled: detailQuery.isPending,
          onPress: detailQuery.refresh,
        }}
      />
      <ScreenContent surface="screen">
        <ScreenScrollView
          contentInsetAdjustmentBehavior="automatic"
          refreshControl={
            <RefreshControl
              refreshing={detailQuery.isPending && detailQuery.data !== null}
              onRefresh={detailQuery.refresh}
            />
          }
          contentContainerClassName="gap-4 px-4 pt-3"
          contentContainerStyle={{ paddingBottom: insets.bottom + 32 }}
        >
          {detailQuery.isPending && detailQuery.data === null ? (
            <View className="items-center py-12">
              <AppActivityIndicator />
            </View>
          ) : detailQuery.error && detailQuery.data === null ? (
            <EmptyState
              variant="plain"
              title={gt`Could not load commit`}
              detail={detailQuery.error}
              actionLabel={gt`Retry`}
              onAction={detailQuery.refresh}
            />
          ) : commit ? (
            <>
              <View className="gap-3 rounded-2xl border border-border bg-card p-4">
                <Text selectable className="text-lg font-t3-bold text-foreground">
                  {commit.subject}
                </Text>

                {commit.body && commit.body.trim().length > 0 ? (
                  <Text
                    selectable
                    className="font-sans text-sm leading-relaxed text-foreground-secondary"
                  >
                    {commit.body.trim()}
                  </Text>
                ) : null}

                {commit.refs.length > 0 ? (
                  <View className="flex-row flex-wrap gap-1.5">
                    {commit.refs.slice(0, MAX_DETAIL_REF_PILLS).map((ref) => (
                      <RefPill key={ref.fullName} gitRef={ref} />
                    ))}
                    {commit.refs.length > MAX_DETAIL_REF_PILLS ? (
                      <View className="rounded-md bg-surface-muted px-2 py-0.5">
                        <Text className="text-xs font-t3-medium text-foreground-secondary">
                          {`+${commit.refs.length - MAX_DETAIL_REF_PILLS}`}
                        </Text>
                      </View>
                    ) : null}
                  </View>
                ) : null}

                <View className="gap-1.5 border-t border-border-subtle pt-3">
                  <View className="flex-row items-center justify-between gap-2">
                    <Text className="min-w-0 flex-1 text-sm font-t3-medium text-foreground">
                      {commit.authorName}
                    </Text>
                    <Text className="text-xs text-foreground-muted">
                      <RelativeTime timestamp={commit.authorDate} />
                    </Text>
                  </View>
                  {commit.authorEmail ? (
                    <Text selectable className="text-xs text-foreground-muted">
                      {commit.authorEmail}
                    </Text>
                  ) : null}
                  <Text className="text-xs text-foreground-muted">
                    {formatCommitTimestamp(commit.authorDate)}
                  </Text>
                  <Text selectable className="mt-1 font-mono text-xs text-foreground-secondary">
                    {commit.sha}
                  </Text>
                </View>

                {commit.parents.length > 0 ? (
                  <View className="flex-row flex-wrap items-center gap-1.5 border-t border-border-subtle pt-2.5">
                    <Text className="text-xs text-foreground-muted">{gt`Parents`}:</Text>
                    {commit.parents.map((parentSha) => (
                      <Pressable
                        key={parentSha}
                        accessibilityRole="button"
                        onPress={() =>
                          navigation.dispatch(
                            StackActions.push("GitGraphDetail", {
                              kind: "commit",
                              environmentId: props.environmentId,
                              projectId: props.projectId,
                              cwd: props.cwd,
                              sha: parentSha,
                              currentBranch: props.currentBranch,
                            }),
                          )
                        }
                        className="rounded-lg bg-subtle px-2 py-0.5 active:opacity-70"
                      >
                        <Text className="font-mono text-xs text-primary">
                          {parentSha.slice(0, 7)}
                        </Text>
                      </Pressable>
                    ))}
                  </View>
                ) : null}

                {linkedThreads.length > 0 ? (
                  <View className="gap-1.5 border-t border-border-subtle pt-2.5">
                    <Text className="text-xs font-t3-medium text-foreground-muted">
                      {gt`Linked threads`}
                    </Text>
                    <View className="flex-row flex-wrap gap-1.5">
                      {linkedThreads.map((badge) => (
                        <Pressable
                          key={badge.threadId}
                          accessibilityRole="button"
                          onPress={() =>
                            selectDetail({
                              name: "Thread",
                              params: {
                                environmentId: props.environmentId,
                                threadId: ThreadId.make(badge.threadId),
                              },
                            })
                          }
                          className="flex-row items-center gap-1.5 rounded-full bg-primary/12 px-2.5 py-1 active:opacity-70"
                        >
                          <SymbolView
                            name="text.bubble"
                            size={12}
                            tintColorClassName="accent-primary"
                          />
                          <Text
                            numberOfLines={1}
                            className="max-w-[200px] text-xs font-t3-medium text-primary"
                          >
                            {badge.title}
                          </Text>
                        </Pressable>
                      ))}
                    </View>
                  </View>
                ) : null}
              </View>

              <View className="flex-row flex-wrap gap-2">
                <Button
                  size="compact"
                  tone="secondary"
                  icon={copiedSha ? "checkmark" : "doc.on.doc"}
                  label={copiedSha ? gt`Copied SHA` : gt`Copy SHA`}
                  onPress={() => void handleCopySha()}
                />
                {checkoutableBranches.length > 0 ? (
                  <Button
                    size="compact"
                    tone="secondary"
                    icon="arrow.triangle.branch"
                    label={
                      checkoutableBranches.length === 1
                        ? gt`Checkout ${{ branch: checkoutableBranches[0]!.name }}`
                        : gt`Checkout branch`
                    }
                    disabled={!canCheckout || checkingOut}
                    loading={checkingOut}
                    onPress={handleCheckoutPress}
                  />
                ) : null}
                <Button
                  size="compact"
                  tone="secondary"
                  icon="plus"
                  label={gt`Create branch`}
                  disabled={!canCreateBranch}
                  onPress={() =>
                    navigation.navigate("GitGraphCreateBranch", {
                      environmentId: props.environmentId,
                      cwd: props.cwd,
                      startPoint: commit.sha,
                      startPointLabel: commit.shortSha,
                    })
                  }
                />
                {project ? (
                  <Button
                    size="compact"
                    tone="primary"
                    icon="square.and.pencil"
                    label={gt`New thread`}
                    onPress={handleStartNewThread}
                  />
                ) : null}
              </View>

              <View className="overflow-hidden rounded-2xl border border-border bg-card">
                <View className="flex-row items-center justify-between border-b border-border-subtle px-4 py-3">
                  <Text className="text-sm font-t3-bold text-foreground">
                    {gt`Changed files (${{ count: detailQuery.data?.totalFileCount ?? files.length }})`}
                  </Text>
                  <View className="flex-row items-center gap-2">
                    {detailQuery.data && detailQuery.data.totalAdditions > 0 ? (
                      <Text className="font-mono text-xs font-t3-medium text-adaptive-emerald-600-400">
                        +{detailQuery.data.totalAdditions}
                      </Text>
                    ) : null}
                    {detailQuery.data && detailQuery.data.totalDeletions > 0 ? (
                      <Text className="font-mono text-xs font-t3-medium text-adaptive-rose-600-400">
                        -{detailQuery.data.totalDeletions}
                      </Text>
                    ) : null}
                  </View>
                </View>

                {files.length === 0 ? (
                  <View className="px-4 py-5">
                    <Text className="text-sm text-foreground-muted">
                      {gt`No file changes in this commit.`}
                    </Text>
                  </View>
                ) : (
                  files.slice(0, 100).map((file, index) => {
                    const key = `${file.status}:${file.path}`;
                    return (
                      <ChangedFileRow
                        key={key}
                        environmentId={props.environmentId}
                        cwd={props.cwd}
                        target={{ kind: "commit", sha: commit.sha }}
                        file={file}
                        expanded={expandedFiles.has(key)}
                        separated={index > 0}
                        onToggle={() => toggleFile(key)}
                      />
                    );
                  })
                )}
              </View>
            </>
          ) : null}
        </ScreenScrollView>
      </ScreenContent>
    </View>
  );
}

function WorkingTreeDetailContent(props: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly cwd: string;
  readonly branch?: string | null;
}) {
  const gt = useGT();
  const insets = useSafeAreaInsets();
  const projects = useProjects();

  const workingTreeQuery = useEnvironmentQuery(
    gitGraphEnvironment.workingTree({
      environmentId: props.environmentId,
      input: { cwd: props.cwd },
    }),
  );

  const [expandedFiles, setExpandedFiles] = useState<ReadonlySet<string>>(() => new Set());

  const project = useMemo(
    () =>
      projects.find(
        (candidate) =>
          candidate.environmentId === props.environmentId && candidate.id === props.projectId,
      ) ?? null,
    [projects, props.environmentId, props.projectId],
  );

  const toggleFile = (fileKey: string) => {
    setExpandedFiles((current) => {
      const next = new Set(current);
      if (next.has(fileKey)) next.delete(fileKey);
      else next.add(fileKey);
      return next;
    });
  };

  const data = workingTreeQuery.data;
  const sections: ReadonlyArray<{
    readonly key: GitGraphWorkingTreeSection;
    readonly title: string;
    readonly files: ReadonlyArray<GitGraphChangedFile>;
  }> = data
    ? (
        [
          { key: "staged" as const, title: gt`Staged`, files: data.staged },
          { key: "unstaged" as const, title: gt`Unstaged`, files: data.unstaged },
          { key: "untracked" as const, title: gt`Untracked`, files: data.untracked },
        ] satisfies ReadonlyArray<{
          readonly key: GitGraphWorkingTreeSection;
          readonly title: string;
          readonly files: ReadonlyArray<GitGraphChangedFile>;
        }>
      ).filter((section) => section.files.length > 0)
    : [];

  return (
    <View className="flex-1 bg-screen">
      <AppBar
        title={gt`Uncommitted changes`}
        subtitle={data?.branch ?? props.branch ?? project?.title ?? undefined}
        refresh={{
          accessibilityLabel: gt`Refresh working tree`,
          disabled: workingTreeQuery.isPending,
          onPress: workingTreeQuery.refresh,
        }}
      />
      <ScreenContent surface="screen">
        <ScreenScrollView
          contentInsetAdjustmentBehavior="automatic"
          refreshControl={
            <RefreshControl
              refreshing={workingTreeQuery.isPending && workingTreeQuery.data !== null}
              onRefresh={workingTreeQuery.refresh}
            />
          }
          contentContainerClassName="gap-4 px-4 pt-3"
          contentContainerStyle={{ paddingBottom: insets.bottom + 32 }}
        >
          {workingTreeQuery.isPending && data === null ? (
            <View className="items-center py-12">
              <AppActivityIndicator />
            </View>
          ) : workingTreeQuery.error && data === null ? (
            <EmptyState
              variant="plain"
              title={gt`Could not load working tree`}
              detail={workingTreeQuery.error}
              actionLabel={gt`Retry`}
              onAction={workingTreeQuery.refresh}
            />
          ) : data && sections.length === 0 ? (
            <EmptyState
              variant="plain"
              title={gt`Working tree clean`}
              detail={gt`There are no staged, unstaged, or untracked files right now.`}
            />
          ) : data ? (
            <>
              <View className="flex-row items-center justify-between rounded-2xl border border-border bg-card px-4 py-3">
                <Text className="text-sm font-t3-medium text-foreground">
                  {gt`${{ count: data.summary.totalCount }} changed files`}
                </Text>
                <View className="flex-row items-center gap-2">
                  {data.summary.insertions > 0 ? (
                    <Text className="font-mono text-xs font-t3-medium text-adaptive-emerald-600-400">
                      +{data.summary.insertions}
                    </Text>
                  ) : null}
                  {data.summary.deletions > 0 ? (
                    <Text className="font-mono text-xs font-t3-medium text-adaptive-rose-600-400">
                      -{data.summary.deletions}
                    </Text>
                  ) : null}
                </View>
              </View>

              {sections.map((section) => (
                <View
                  key={section.key}
                  className="overflow-hidden rounded-2xl border border-border bg-card"
                >
                  <View className="border-b border-border-subtle px-4 py-2.5">
                    <Text className="text-xs font-t3-bold tracking-wide uppercase text-foreground-muted">
                      {section.title} ({section.files.length})
                    </Text>
                  </View>
                  {section.files.map((file, index) => {
                    const key = `${section.key}:${file.status}:${file.path}`;
                    return (
                      <ChangedFileRow
                        key={key}
                        environmentId={props.environmentId}
                        cwd={props.cwd}
                        target={{ kind: "working-tree", section: section.key }}
                        file={file}
                        expanded={expandedFiles.has(key)}
                        separated={index > 0}
                        onToggle={() => toggleFile(key)}
                      />
                    );
                  })}
                </View>
              ))}
            </>
          ) : null}
        </ScreenScrollView>
      </ScreenContent>
    </View>
  );
}

export function GitGraphDetailScreen(props: StaticScreenProps<GitGraphDetailParams>) {
  const params = props.route.params;
  const environmentId = EnvironmentId.make(params.environmentId);
  const projectId = ProjectId.make(params.projectId);

  if (params.kind === "working-tree") {
    return (
      <WorkingTreeDetailContent
        environmentId={environmentId}
        projectId={projectId}
        cwd={params.cwd}
        branch={params.branch}
      />
    );
  }

  return (
    <CommitDetailContent
      environmentId={environmentId}
      projectId={projectId}
      cwd={params.cwd}
      sha={params.sha}
      currentBranch={params.currentBranch}
    />
  );
}
