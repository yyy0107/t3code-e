import {
  confirmReviewRebind,
  isCurrentReviewRebind,
  nativeReviewAnchorSection,
  nativeReviewRebindRows,
  resolveReviewAnchors,
  selectNativeReviewAnchor,
  type ReviewRebind,
} from "@t3tools/client-runtime/review-anchors";
import {
  reviewAnchorCopy as copy,
  reviewCommentRangeText,
} from "@t3tools/client-runtime/review-anchor-copy";
import { ScrollPage } from "../../ui/ScrollPage.tsx";
import { environmentPresentations } from "../../state/environments.ts";
import {
  type FileDiffFoldChoices,
  isFileDiffCollapsed,
  withFileDiffFold,
} from "@t3tools/client-runtime/pull-request-diff-fold";
import { useAtomValue } from "@effect/atom-react";
import { deriveThreadCheckpointSummaries } from "@t3tools/client-runtime/state/thread-checkpoints";
import {
  resolveThreadGitCheckout,
  reviewRepositoryChoices,
  reviewSectionForRepository,
  reviewTurnDiffText,
} from "@t3tools/client-runtime/state/thread-repositories";
import { buildCheckpointDiffTargets } from "@t3tools/client-runtime/state/threads";
import {
  branchChangesStatusRevision,
  revisionedQuery,
  workingTreeStatusRevision,
} from "@t3tools/client-runtime/state/revisionedQuery";
import { executeAtomQuery } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { VcsStatusResult } from "@t3tools/contracts/git";
import {
  buildReviewCommentTarget,
  formatReviewSelectedRangeLabel,
  getSelectedReviewCommentLines,
} from "@t3tools/shared/reviewCommentFormat";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { msg, plural, part } from "gt-i18n";
import { useEffect, useMemo, useRef, useState } from "react";
import { Platform } from "nitro-ui-core";
import { type StackNavigationProp, useNavigation, useRoute } from "nitro-ui-navigation";
import { Text, View } from "nitro-ui-renderer";

import { useLocale, useMessages } from "../../i18n/messages.ts";
import { usePullRefresh } from "../../lib/usePullRefresh.ts";
import {
  SplitInspector,
  type SplitInspectorConfig,
  useCanUseSplitInspector,
  useOptionalSplitView,
} from "../../navigation/splitView.ts";
import type { DetailRoutes } from "../../routes.ts";
import { filesystemEnvironment, useFilesystemReadAccess } from "../../state/filesystem.ts";
import { formatQueryError } from "../../state/forge.ts";
import { useOptionalAtomValue } from "../../state/optionalAtom.ts";
import { orchestrationEnvironment } from "../../state/orchestration.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { reviewEnvironment } from "../../state/review.ts";
import { vcsEnvironment } from "../../state/vcs.ts";
import {
  addReviewComment,
  pendingReviewCommentsAtom,
  removeReviewComment,
  replaceReviewComments,
  reviewCommentsReadyAtom,
} from "../../state/reviewComments.ts";
import { Button } from "../../ui/Button.tsx";
import { OfflineFallback } from "../connection/OfflineFallback.tsx";
import { Icon } from "../../ui/Icon.tsx";
import { NavigationBar } from "../../ui/NavigationBar.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { preferencesAtom, readPreferences, savePreferences } from "../../state/preferences.ts";
import { useTheme } from "../../ui/theme.ts";
import { alert, chooseOption } from "../../ui/uikit.ts";
import { ListMessage } from "../forge/ForgeUI.tsx";
import { useThreadWorkspace } from "../files/threadWorkspace.ts";
import { ChangedFilesInspectorPane } from "./ChangedFilesInspectorPane.tsx";
import { getCachedNativeReviewDiffData } from "./nativeReviewDiffAdapter.ts";
import {
  EMPTY_REVIEW_COMMENT_SELECTION,
  isSameReviewCommentSelectionScope,
  reviewCommentSelectionAtom,
} from "./reviewCommentSelection.ts";
import { type ReviewDiffHandle, ReviewDiffView } from "./ReviewDiffView.tsx";
import {
  applyReviewDiffMetadata,
  buildReviewSectionItems,
  getCachedReviewParsedDiff,
  getReadyReviewCheckpoints,
  getReviewSectionIdForCheckpoint,
  type ReviewGitSectionKind,
  resolveReviewSelectedSectionId,
  reviewDefaultSectionFor,
} from "./reviewModel.ts";
import { useFloatingBottom } from "../../ui/bottomInsets.ts";
import { useSafeArea } from "../../ui/safeArea.ts";

/**
 * A git preview of the thread's folder, or nothing while it cannot be read. It follows Git
 * status too: a checkout, pull or reset outside a turn moves no workspace mutation id.
 */
function useGitPreview(
  environmentId: EnvironmentId,
  cwd: string | null,
  sourceKind: ReviewGitSectionKind,
  status: VcsStatusResult | null,
  ignoreWhitespace: boolean,
) {
  const detail =
    sourceKind === "working-tree"
      ? workingTreeStatusRevision(status)
      : branchChangesStatusRevision(status);
  const atom =
    cwd === null
      ? null
      : revisionedQuery(
          reviewEnvironment.diffPreview({
            environmentId,
            input: { cwd, sourceKind, ...(ignoreWhitespace ? { ignoreWhitespace } : {}) },
          }),
          null,
          detail === undefined ? {} : { detail },
        );
  return { atom, result: useOptionalAtomValue(atom) };
}

export interface ThreadReviewInspectorProps {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly onMaximize: () => void;
}

/**
 * apps/mobile's ReviewSheet for a thread: each turn's diff, its branch's changes and its
 * uncommitted files in the native diff. Tapping a line (or a long press, then the range's end)
 * comments on it; comments wait in the thread's next message.
 */
export function ThreadReviewScreen(props?: { readonly inspector?: ThreadReviewInspectorProps }) {
  const m = useMessages();
  const locale = useLocale();
  const theme = useTheme();
  const insets = useSafeArea("left", "right");
  const selectionBarBottom = useFloatingBottom(12);
  const quoteBarBottom = useFloatingBottom(16);
  const navigation = useNavigation<StackNavigationProp<DetailRoutes>>();
  const routeParams = useRoute().params as DetailRoutes["ThreadReview"];
  const inspector = props?.inspector;
  const environmentId = inspector?.environmentId ?? routeParams.environmentId;
  const threadId = inspector?.threadId ?? routeParams.threadId;
  const canUseInspector = useCanUseSplitInspector() && inspector === undefined;
  const split = useOptionalSplitView();
  const threadRef = useMemo<ScopedThreadRef>(
    () => ({ environmentId, threadId }),
    [environmentId, threadId],
  );
  const { thread, cwd, projectName, project, worktreePath } = useThreadWorkspace(threadRef);
  const access = useFilesystemReadAccess(environmentId);
  const [repositoryPath, setRepositoryPath] = useState<string | null>(null);
  const taskFolderAtom =
    access.canReadFiles && worktreePath != null
      ? filesystemEnvironment.taskFolder({ environmentId, input: { worktreePath } })
      : null;
  const foldersAtom =
    access.canReadFiles && worktreePath == null && project?.trackedFolders?.length
      ? filesystemEnvironment.listFolders({ environmentId, input: { projectId: project.id } })
      : null;
  const taskFolder = useOptionalAtomValue(taskFolderAtom);
  const folders = useOptionalAtomValue(foldersAtom);
  const discovery = taskFolder ?? folders;
  const rootStatus = useOptionalAtomValue(
    access.canReadFiles && cwd !== null
      ? vcsEnvironment.status({ environmentId, input: { cwd, includeRemote: false } })
      : null,
  );
  const checkout = resolveThreadGitCheckout({
    projection: thread?.projection ?? null,
    taskFolder:
      taskFolder === null
        ? null
        : (AsyncResult.getOrElse(taskFolder, () => null)?.taskFolder ?? null),
    folders:
      folders === null ? null : (AsyncResult.getOrElse(folders, () => null)?.folders ?? null),
    threadCwd: cwd,
    threadFolderIsRepo:
      rootStatus === null || (AsyncResult.getOrElse(rootStatus, () => null)?.isRepo ?? true),
    repositoryPath,
    isPending: discovery?._tag === "Initial",
    discoveryError: discovery?._tag === "Failure" ? formatQueryError(discovery.cause) : null,
  });
  const choices = reviewRepositoryChoices(checkout, projectName);
  const gitCwd = access.canReadFiles ? checkout.gitCwd : null;
  const repositoryStatus = useOptionalAtomValue(
    gitCwd !== null && checkout.gitRepository !== null
      ? vcsEnvironment.status({ environmentId, input: { cwd: gitCwd, includeRemote: false } })
      : null,
  );
  const statusResult = checkout.gitRepository === null ? rootStatus : repositoryStatus;
  const status = statusResult === null ? null : AsyncResult.getOrElse(statusResult, () => null);
  const ignoreWhitespace = useAtomValue(preferencesAtom, (p) => p.diffIgnoreWhitespace);
  const workingTree = useGitPreview(
    environmentId,
    gitCwd,
    "working-tree",
    status,
    ignoreWhitespace,
  );
  const branch = useGitPreview(environmentId, gitCwd, "branch-range", status, ignoreWhitespace);
  const previewFor = (kind: ReviewGitSectionKind) =>
    kind === "working-tree" ? workingTree : branch;
  const gitSections = [workingTree, branch].flatMap(
    ({ result }) =>
      AsyncResult.getOrElse(result ?? AsyncResult.initial(), () => null)?.sources ?? [],
  );
  const gitState = (kind: ReviewGitSectionKind) => {
    if (access.isPending || checkout.gitRepositoryResolving) return "loading" as const;
    if (checkout.gitRepositoryError) return "failed" as const;
    const { result } = previewFor(kind);
    if (result === null) return null;
    if (result._tag === "Failure") return "failed" as const;
    return result._tag === "Initial" || result.waiting ? ("loading" as const) : null;
  };

  const checkpoints = useMemo(
    () =>
      getReadyReviewCheckpoints(
        thread === null ? [] : deriveThreadCheckpointSummaries(thread.projection),
      ),
    [thread],
  );
  // A file link's Open diff names a turn and a file in it; the selection starts on that turn.
  const target = inspector === undefined ? routeParams : null;
  const [storedSectionId, setStoredSectionId] = useState<string | null>(() =>
    target?.turnCount === undefined
      ? null
      : getReviewSectionIdForCheckpoint({ checkpointTurnCount: target.turnCount }),
  );
  const baseSections = buildReviewSectionItems({
    checkpoints,
    gitSections,
    turnDiffById: {},
    gitSectionStates: {
      "working-tree": gitState("working-tree"),
      "branch-range": gitState("branch-range"),
    },
    rootName: projectName,
    resolve: m,
  });
  const defaultSection = useAtomValue(preferencesAtom, (p) => p.reviewDefaultSection);
  const selectedId = resolveReviewSelectedSectionId(baseSections, storedSectionId, defaultSection);
  const checkpoint =
    checkpoints.find((item) => getReviewSectionIdForCheckpoint(item) === selectedId) ?? null;

  const turnAtom = useMemo(() => {
    const targets = buildCheckpointDiffTargets({
      environmentId,
      threadId,
      fromTurnCount: checkpoint === null ? null : Math.max(0, checkpoint.checkpointTurnCount - 1),
      toTurnCount: checkpoint?.checkpointTurnCount ?? null,
      ignoreWhitespace,
    });
    return targets.fullThread !== null
      ? orchestrationEnvironment.fullThreadDiff(targets.fullThread)
      : targets.turn !== null
        ? orchestrationEnvironment.turnDiff(targets.turn)
        : null;
  }, [checkpoint, environmentId, ignoreWhitespace, threadId]);
  const turnResult = useOptionalAtomValue(turnAtom);
  const turnDiff = turnResult === null ? null : AsyncResult.getOrElse(turnResult, () => null);
  const turnText = useMemo(
    () => (turnDiff === null ? null : reviewTurnDiffText(turnDiff)),
    [turnDiff],
  );

  const baseSection = baseSections.find((item) => item.id === selectedId) ?? null;
  const section =
    baseSection?.kind === "turn" && turnText !== null
      ? { ...baseSection, diff: turnText }
      : baseSection === null
        ? null
        : reviewSectionForRepository(baseSection, checkout.gitRepository);
  const sectionKey = JSON.stringify([
    environmentId,
    threadId,
    cwd,
    checkout.gitRepository?.repositoryPath ?? null,
    section?.id,
    section?.source?.baseRef,
  ]);
  const diffText = section?.diff;
  const files = section?.files;
  const truncated = section?.truncated;
  const source = section?.source;
  const parsed = useMemo(
    () =>
      applyReviewDiffMetadata(
        getCachedReviewParsedDiff(diffText, sectionKey, m, locale),
        {
          ...(files === undefined ? {} : { files }),
          ...(truncated === undefined ? {} : { truncated }),
          ...(source === undefined ? {} : { source }),
        },
        m,
      ),
    [diffText, files, truncated, source, sectionKey, m, locale],
  );
  const pending = useAtomValue(pendingReviewCommentsAtom(threadRef));
  const ready = useAtomValue(reviewCommentsReadyAtom);
  const connected = useAtomValue(
    environmentPresentations.connectionAtom(environmentId),
    (connection) => connection?.phase === "connected",
  );
  const query =
    section?.kind === "turn" ? turnResult : section ? previewFor(section.kind).result : null;
  const incomplete = section && section.kind !== "turn" ? previewFor(section.kind).result : null;
  const anchorSection = useMemo(
    () =>
      nativeReviewAnchorSection({
        scopeKey: sectionKey,
        sectionId: section?.id,
        repository: section?.repositoryGroups
          ? { selected: null, folders: section.repositoryGroups.map((item) => item.relativePath) }
          : undefined,
        pending: !ready || !query || query._tag === "Initial" || query.waiting || diffText == null,
        failed:
          !connected ||
          query?._tag === "Failure" ||
          (section?.kind !== "turn" && !access.canReadFiles),
        incomplete:
          !!truncated ||
          !!source?.patchesDeferred ||
          !!section?.unlistedRepositories?.length ||
          (incomplete?._tag === "Success" && !!incomplete.value.incomplete),
        parsed,
      }),
    [
      sectionKey,
      section?.id,
      ready,
      query,
      diffText,
      connected,
      section?.kind,
      access.canReadFiles,
      truncated,
      source?.patchesDeferred,
      section?.unlistedRepositories,
      section?.repositoryGroups,
      incomplete,
      parsed,
    ],
  );
  const anchors = useMemo(
    () =>
      resolveReviewAnchors(
        anchorSection,
        pending.map(({ record }) => record),
      ),
    [anchorSection, pending],
  );
  const [intent, setIntent] = useState<ReviewRebind | null>(null);
  const [checkList, setCheckList] = useState<string | null>(null);
  const [changed, setChanged] = useState(false);
  if (intent && !isCurrentReviewRebind(anchorSection, anchors, intent)) {
    setIntent(null);
    setChanged(intent.issue.scopeKey === sectionKey);
  }
  if (checkList && (checkList !== sectionKey || !anchors.issues.length)) setCheckList(null);
  useEffect(() => {
    if (anchors.changes.length) replaceReviewComments(threadRef, anchors.changes);
  }, [anchors.changes, threadRef]);
  const data = useMemo(
    () =>
      getCachedNativeReviewDiffData({
        parsedDiff: parsed,
        placements: anchors.placements,
        locale,
        resolve: m,
      }),
    [parsed, anchors.placements, locale, m],
  );

  const defaultWordWrap = useAtomValue(preferencesAtom, (p) => p.codeWordBreak);
  const [wordWrapOverride, setWordWrapOverride] = useState<boolean | null>(null);
  const wordWrap = wordWrapOverride ?? defaultWordWrap;
  const setWordWrap = (update: (current: boolean) => boolean) =>
    setWordWrapOverride((current) => update(current ?? defaultWordWrap));
  const startsFolded = useAtomValue(preferencesAtom, (p) => p.diffFilesCollapsed);
  const [folds, setFolds] = useState<FileDiffFoldChoices>(new Map());
  const openedFileId =
    target?.path !== undefined &&
    target.turnCount !== undefined &&
    section?.id === getReviewSectionIdForCheckpoint({ checkpointTurnCount: target.turnCount })
      ? data.files.find((file) => file.path === target.path)?.id
      : undefined;
  const collapsed = data.files
    .filter((file) =>
      isFileDiffCollapsed(
        file.id,
        startsFolded && file.id !== openedFileId ? "folded" : null,
        folds,
      ),
    )
    .map((file) => file.id);
  const [collapsedComments, setCollapsedComments] = useState<ReadonlySet<string>>(new Set());
  // Like apps/mobile's review sheet, viewed marks are the reader's own and last for the screen.
  const [viewed, setViewed] = useState<ReadonlySet<string>>(new Set());
  const handle = useRef<ReviewDiffHandle | null>(null);

  const scope =
    section === null
      ? null
      : {
          key: JSON.stringify([environmentId, threadId, section.id]),
          content: section.source?.diffHash ?? section.diff,
        };
  const storedSelection = useAtomValue(reviewCommentSelectionAtom);
  const selection = isSameReviewCommentSelectionScope(storedSelection.scope, scope)
    ? storedSelection
    : EMPTY_REVIEW_COMMENT_SELECTION;
  const rangeTarget =
    selection.target !== null && selection.target.startIndex !== selection.target.endIndex
      ? selection.target
      : null;
  const selectedRowIds = rangeTarget
    ? getSelectedReviewCommentLines(rangeTarget).flatMap((line) => {
        const rowId = data.rowIdByCommentLineId.get(line.id);
        return rowId === undefined ? [] : [rowId];
      })
    : selection.pending
      ? [selection.pending.rowId]
      : [];
  const openComment = () => navigation.push("ThreadReviewComment", { ...threadRef });
  const clearSelection = () =>
    appAtomRegistry.set(reviewCommentSelectionAtom, EMPTY_REVIEW_COMMENT_SELECTION);
  const [quotedCount, setQuotedCount] = useState(0);
  useEffect(() => {
    if (quotedCount === 0) return;
    const timer = setTimeout(() => setQuotedCount(0), 2200);
    return () => clearTimeout(timer);
  }, [quotedCount]);
  const quoteRange = () => {
    if (rangeTarget === null) return;
    if (!addReviewComment(threadRef, rangeTarget, "")) {
      alert(
        m(msg("Too many context items")),
        m(msg("Remove some context from the draft and try again.")),
      );
      return;
    }
    clearSelection();
    setQuotedCount((count) => count + 1);
  };
  const quoteIcon = Platform.OS === "ios" ? "quote.bubble" : "text.bubble";

  const onPressLine = (rowId: string, gesture: "tap" | "longPress") => {
    if (section === null || scope === null) return;
    const target = data.commentTargetsByRowId.get(rowId);
    if (target === undefined) return;
    if (intent) {
      setIntent(selectNativeReviewAnchor(anchorSection, intent, target, gesture === "longPress"));
      return;
    }
    const base = {
      sectionId: section.id,
      sectionTitle: section.title,
      filePath: target.filePath,
      lines: target.lines,
    };
    if (gesture === "longPress") {
      appAtomRegistry.set(reviewCommentSelectionAtom, {
        scope,
        target: null,
        pending: { ...base, lineIndex: target.lineIndex, rowId },
      });
      return;
    }
    const pendingRange = selection.pending;
    // A type change has two blocks at one path. Resolve both rows in the current diff.
    if (
      pendingRange !== null &&
      data.commentTargetsByRowId.get(pendingRange.rowId)?.lines === target.lines
    ) {
      appAtomRegistry.set(reviewCommentSelectionAtom, {
        scope,
        target: buildReviewCommentTarget(pendingRange, pendingRange.lineIndex, target.lineIndex),
        pending: pendingRange,
      });
      return;
    }
    appAtomRegistry.set(reviewCommentSelectionAtom, {
      scope,
      target: { ...base, startIndex: target.lineIndex, endIndex: target.lineIndex },
      pending: null,
    });
    openComment();
  };

  const loading =
    section?.kind === "turn"
      ? turnResult === null || turnResult._tag === "Initial" || turnResult.waiting
      : section !== null && (section.isLoading || access.isPending);
  const error =
    section?.kind === "turn"
      ? turnResult?._tag === "Failure"
        ? formatQueryError(turnResult.cause)
        : null
      : section !== null
        ? (() => {
            if (checkout.gitRepositoryError) return checkout.gitRepositoryError;
            const { result } = previewFor(section.kind);
            return result?._tag === "Failure" ? formatQueryError(result.cause) : null;
          })()
        : !access.canReadFiles && !access.isPending
          ? (access.error ?? m(msg("This connection cannot read local diffs.")))
          : null;
  const empty =
    data.rows.length === 0
      ? error
        ? {
            icon: "exclamationmark.triangle",
            title: m(msg("Couldn't load changes")),
            detail: error,
          }
        : section === null && cwd === null
          ? { icon: "ellipsis", title: m(msg("Loading the thread's folder")), detail: "" }
          : loading || (section === null && access.isPending)
            ? { icon: "ellipsis", title: m(msg("Loading changes")), detail: "" }
            : section === null
              ? { icon: "checkmark.circle", title: m(msg("No changes")), detail: "" }
              : {
                  icon: "checkmark.circle",
                  title:
                    section.kind === "working-tree"
                      ? m(msg("No uncommitted changes"))
                      : m(msg("No changes")),
                  detail: section.subtitle ?? "",
                }
      : null;

  const [selectedFileId, setSelectedFileId] = useState<string | null>(null);
  const scrollToChangedFile = (fileId: string) => {
    setSelectedFileId(fileId);
    setFolds((current) => withFileDiffFold(current, fileId, false));
    handle.current?.scrollToFile(fileId);
  };
  const jumpToFile = () => {
    if (canUseInspector && split !== null && data.files.length > 0) {
      if (split.isInspectorVisible) split.hideInspector();
      else split.showInspector();
      return;
    }
    void chooseOption(
      m(msg("Jump to file")),
      data.files.map((file) => ({
        title: `${file.path}  +${file.additions} −${file.deletions}`,
        selected: viewed.has(file.id),
      })),
    ).then((index) => {
      const file = data.files[index];
      if (file === undefined) return;
      scrollToChangedFile(file.id);
    });
  };
  const filesRevision = `${sectionKey}:${data.files.length}:${viewed.size}:${selectedFileId ?? ""}`;
  const inspectorConfig: SplitInspectorConfig | null =
    !canUseInspector || data.files.length === 0
      ? null
      : {
          active: "changes",
          revealKey: `${environmentId}:${threadId}`,
          revision: filesRevision,
          panes: [
            {
              key: "changes",
              title: m(msg("Changed files")),
              render: () => (
                <ChangedFilesInspectorPane
                  files={data.files}
                  viewedIds={viewed}
                  selectedFileId={selectedFileId}
                  onSelectFile={scrollToChangedFile}
                />
              ),
            },
          ],
        };

  const reload = async () => {
    const options = { refresh: true, reportFailure: false, reportDefect: false };
    if (section?.kind === "turn") {
      if (turnAtom !== null) await executeAtomQuery(appAtomRegistry, turnAtom, options);
      return;
    }
    if (checkout.gitRepositoryError) {
      if (taskFolderAtom) appAtomRegistry.refresh(taskFolderAtom);
      if (foldersAtom) appAtomRegistry.refresh(foldersAtom);
      return;
    }
    const { atom } = section === null ? branch : previewFor(section.kind);
    if (atom !== null) await executeAtomQuery(appAtomRegistry, atom, options);
  };
  const pull = usePullRefresh(reload);

  const commentCount = pending.length;
  const sectionSubtitle =
    section?.kind === "working-tree" && checkout.gitRepository
      ? status?.refName
      : section?.subtitle;
  const subtitle = [
    section?.kind === "turn" ? null : checkout.gitRepository?.name,
    anchors.issues.length ? m(copy.count(anchors.issues.length)) : sectionSubtitle,
    commentCount > 0
      ? m(
          msg`${plural({ count: commentCount }, { one: part`${{ count: commentCount }} comment`, other: part`${{ count: commentCount }} comments` })}`,
        )
      : null,
  ]
    .filter(Boolean)
    .join(" · ");
  const selectionTitle = rangeTarget
    ? m(msg`Comment on ${{ range: formatReviewSelectedRangeLabel(rangeTarget) }}`)
    : selection.pending
      ? m(msg("Select range end"))
      : null;

  return (
    <View layout={{ flex: 1 }} style={{ background: theme.codeBackground }}>
      {canUseInspector ? <SplitInspector config={inspectorConfig} /> : null}
      <NavigationBar
        title={{
          text: baseSection?.title ?? m(msg("Review changes")),
          ...(subtitle ? { subtitle } : {}),
        }}
        actions={{
          items: [
            ...(anchors.issues.length && !intent
              ? [
                  {
                    id: "checks",
                    title: m(copy.title),
                    systemImage: checkList ? "xmark" : "exclamationmark.bubble",
                  },
                ]
              : []),
            ...(inspector === undefined
              ? [{ id: "files", title: m(msg("Jump to file")), systemImage: "list.bullet" }]
              : [
                  {
                    id: "maximize",
                    title: m(msg("Expand")),
                    systemImage: "arrow.up.left.and.arrow.down.right",
                  },
                ]),
          ],
          onSelect: (id) => {
            if (id === "checks") {
              clearSelection();
              setChanged(false);
              setCheckList(checkList ? null : sectionKey);
            } else if (id === "maximize") inspector?.onMaximize();
            else jumpToFile();
          },
        }}
        filters={{
          items: [
            ...baseSections.map((option) => ({
              id: option.id,
              title: option.title,
              ...(option.subtitle ? { subtitle: option.subtitle } : {}),
              group: m(msg({ context: "menu section, diff selection" })`Diff`),
              on: option.id === selectedId,
            })),
            ...choices.map((choice, index) => ({
              id: `repository:${index}`,
              title: choice.name,
              group: m(msg("Repositories")),
              on: choice.selected && section?.kind !== "turn",
            })),
            {
              id: "word-wrap",
              title: m(msg("Word wrap")),
              group: m(msg({ context: "menu section, display options" })`View`),
              on: wordWrap,
            },
          ],
          onSelect: (id) => {
            if (id === "word-wrap") return setWordWrap((wrap) => !wrap);
            const choice = choices.find((_, index) => id === `repository:${index}`);
            if (choice) {
              clearSelection();
              setRepositoryPath(choice.repositoryPath);
              if (!section || section.kind === "turn") setStoredSectionId("git:working-tree");
              return;
            }
            if (baseSections.some((option) => option.id === id)) {
              clearSelection();
              setStoredSectionId(id);
              const reviewDefaultSection = reviewDefaultSectionFor(baseSections, id);
              if (
                reviewDefaultSection !== null &&
                readPreferences().reviewDefaultSection !== reviewDefaultSection
              ) {
                void savePreferences({ reviewDefaultSection });
              }
            }
          },
        }}
      />
      {empty ? (
        <OfflineFallback environmentId={environmentId} resource="review">
          <ListMessage
            {...empty}
            {...(error && checkout.gitRepositoryError && section?.kind !== "turn"
              ? { actionLabel: m(msg("Retry")), onAction: pull.onRefresh }
              : {})}
          />
        </OfflineFallback>
      ) : (
        <ReviewDiffView
          data={data}
          contentResetKey={sectionKey}
          initialFileId={openedFileId}
          collapsedFileIds={collapsed}
          viewedFileIds={[...viewed]}
          selectedRowIds={
            intent ? nativeReviewRebindRows(intent, data.rowIdByCommentLineId) : selectedRowIds
          }
          collapsedCommentIds={[...collapsedComments]}
          wordWrap={wordWrap}
          extraBottomInset={intent ? 160 : selectionTitle !== null ? 80 : 0}
          handle={handle}
          refreshing={loading || pull.refreshing}
          onPressLine={onPressLine}
          onToggleComment={(commentId) =>
            setCollapsedComments((current) => toggled(current, commentId))
          }
          onToggleFile={(fileId) =>
            setFolds((current) => withFileDiffFold(current, fileId, !collapsed.includes(fileId)))
          }
          onToggleViewedFile={(fileId) => {
            const marking = !viewed.has(fileId);
            setViewed((current) => toggled(current, fileId));
            // Marking a file viewed closes it; unmarking opens it again.
            setFolds((current) => withFileDiffFold(current, fileId, marking));
          }}
          onPullToRefresh={pull.onRefresh}
        />
      )}
      {checkList ? (
        <View
          layout={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0 }}
          style={{ background: theme.screen }}
        >
          <ScrollPage
            lazy
            gap={16}
            paddingTop={16}
            paddingHorizontal={16}
            paddingBottom={selectionBarBottom}
          >
            <Button compact label={m(copy.cancel)} onPress={() => setCheckList(null)} />
            <Text fontSize={15} color={theme.secondary} numberOfLines={0}>
              {m(copy.sending)}
            </Text>
            {anchors.issues.map((issue) => (
              <View
                key={issue.note.contextId}
                layout={{ gap: 10, padding: 12 }}
                style={{ background: theme.groupedCard, cornerRadius: 14 }}
              >
                <Text fontSize={15} fontWeight="medium" color={theme.foreground} numberOfLines={0}>
                  {issue.note.filePath} {reviewCommentRangeText(issue.note.rangeLabel, m)}
                </Text>
                <Text fontSize={14} color={theme.secondary} numberOfLines={0}>
                  {m(copy.reason(issue.reason))}
                </Text>
                {issue.targetPath && issue.targetPath !== issue.note.filePath ? (
                  <Text fontSize={14} color={theme.foreground} numberOfLines={0}>
                    {issue.targetPath}
                  </Text>
                ) : null}
                <Text fontSize={13} color={theme.foreground} numberOfLines={0}>
                  {issue.note.diff}
                </Text>
                {issue.note.text ? (
                  <Text fontSize={15} color={theme.foreground} numberOfLines={0}>
                    {issue.note.text}
                  </Text>
                ) : null}
                <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                  {issue.targetPath ? (
                    <Button
                      compact
                      tone="primary"
                      label={m(copy.select)}
                      onPress={() => {
                        setCheckList(null);
                        setIntent({ issue });
                        const file = data.files.find((file) => file.path === issue.targetPath);
                        if (file) scrollToChangedFile(file.id);
                      }}
                    />
                  ) : null}
                  <Button
                    compact
                    tone="danger"
                    label={m(copy.remove)}
                    onPress={() => removeReviewComment(threadRef, issue.note.contextId)}
                  />
                </View>
              </View>
            ))}
            <Button label={m(copy.cancel)} onPress={() => setCheckList(null)} />
          </ScrollPage>
        </View>
      ) : intent || changed ? (
        <View
          layout={{
            position: "absolute",
            left: insets.left + 16,
            right: insets.right + 16,
            bottom: selectionBarBottom,
            padding: 12,
            gap: 8,
          }}
          style={{ background: theme.groupedCard, cornerRadius: 20 }}
        >
          {intent ? (
            <Text fontSize={14} color={theme.foreground} numberOfLines={1}>
              {intent.issue.targetPath ?? intent.issue.note.filePath}{" "}
              {reviewCommentRangeText(intent.target?.replacement?.rangeLabel ?? "", m)}
            </Text>
          ) : null}
          <Text fontSize={13} color={theme.secondary} numberOfLines={3}>
            {changed
              ? m(copy.changed)
              : intent?.target
                ? (intent.target.replacement?.diff ?? m(copy.shorter))
                : m(copy.select)}
          </Text>
          <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
            {intent ? (
              <Button
                label={m(copy.confirm)}
                tone="primary"
                compact
                disabled={!intent.target?.replacement}
                onPress={() => {
                  const change = confirmReviewRebind(anchorSection, anchors, intent);
                  if (!change || !replaceReviewComments(threadRef, [change])) setChanged(true);
                  setIntent(null);
                }}
              />
            ) : null}
            <Button
              label={m(copy.cancel)}
              compact
              onPress={() => {
                setIntent(null);
                setChanged(false);
              }}
            />
          </View>
        </View>
      ) : selectionTitle === null ? null : (
        <View
          layout={{
            position: "absolute",
            left: insets.left + 16,
            right: insets.right + 16,
            bottom: selectionBarBottom,
            flexDirection: "row",
            alignItems: "center",
            gap: 8,
            paddingLeft: 16,
            paddingRight: 8,
            paddingTop: 8,
            paddingBottom: 8,
          }}
          style={{ background: theme.groupedCard, cornerRadius: 28 }}
        >
          <Text
            fontSize={15}
            fontWeight="medium"
            color={theme.foreground}
            numberOfLines={1}
            iosRenderer="core-text"
            layout={{ flex: 1 }}
          >
            {selectionTitle}
          </Text>
          {rangeTarget ? (
            <>
              <Button
                label={m(msg({ context: "verb, quotes selected code into the prompt" })`Quote`)}
                icon={quoteIcon}
                tone="primary"
                compact
                onPress={quoteRange}
              />
              <Button
                label={m(msg({ context: "verb, submit button" })`Comment`)}
                icon="text.bubble"
                tone="secondary"
                compact
                onPress={openComment}
              />
            </>
          ) : null}
          <Pressable
            onPress={clearSelection}
            accessibilityTitle={m(msg("Clear line selection"))}
            layout={{ width: 40, height: 40, alignItems: "center", justifyContent: "center" }}
          >
            <Icon name="xmark" size={15} color={theme.secondary} />
          </Pressable>
        </View>
      )}
      {!checkList && !intent && !changed && selectionTitle === null && quotedCount > 0 ? (
        <View
          layout={{
            position: "absolute",
            left: insets.left + 24,
            right: insets.right + 24,
            bottom: quoteBarBottom,
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "center",
            gap: 8,
            paddingLeft: 16,
            paddingRight: 16,
            paddingTop: 10,
            paddingBottom: 10,
          }}
          style={{ background: theme.groupedCard, cornerRadius: 22 }}
        >
          <Icon name="checkmark.circle" size={16} color={theme.foreground} />
          <Text fontSize={14} fontWeight="medium" color={theme.foreground} iosRenderer="label">
            {m(msg("Quoted in draft"))}
          </Text>
        </View>
      ) : null}
    </View>
  );
}

function toggled(set: ReadonlySet<string>, id: string): ReadonlySet<string> {
  const next = new Set(set);
  if (!next.delete(id)) next.add(id);
  return next;
}
