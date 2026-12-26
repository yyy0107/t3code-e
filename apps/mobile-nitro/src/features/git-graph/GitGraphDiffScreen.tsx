import { useAtomValue } from "@effect/atom-react";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { msg } from "gt-i18n";
import { useMemo, useState } from "react";
import { useRoute } from "nitro-ui-navigation";
import { Text, View } from "nitro-ui-renderer";

import { useLocale, useMessages } from "../../i18n/messages.ts";
import type { DetailRoutes } from "../../routes.ts";
import { formatQueryError } from "../../state/forge.ts";
import { gitGraphEnvironment } from "../../state/gitGraph.ts";
import { preferencesAtom } from "../../state/preferences.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { ActivityIndicator } from "../../ui/ActivityIndicator.tsx";
import { useAppearanceTypography } from "../../ui/fonts.ts";
import { Icon } from "../../ui/Icon.tsx";
import { NavigationBar } from "../../ui/NavigationBar.tsx";
import { ScrollPage } from "../../ui/ScrollPage.tsx";
import { colorWithAlpha, useTheme } from "../../ui/theme.ts";
import { copyText, hideToast, showToast } from "../../ui/uikit.ts";
import { ListMessage } from "../forge/ForgeUI.tsx";
import { getCachedNativeReviewDiffData } from "../review/nativeReviewDiffAdapter.ts";
import { ReviewDiffView } from "../review/ReviewDiffView.tsx";
import { getCachedReviewParsedDiff } from "../review/reviewModel.ts";
import { pathBasename } from "./gitGraphModel.ts";

function RawUnifiedDiffView(props: { readonly patch: string; readonly wordWrap: boolean }) {
  const theme = useTheme();
  const typography = useAppearanceTypography();
  const lines = useMemo(
    () =>
      props.patch.split("\n").map((text, lineNumber) => ({
        id: `raw-${lineNumber}`,
        text,
      })),
    [props.patch],
  );
  const addBg = colorWithAlpha(theme.done, 0.14);
  const delBg = colorWithAlpha(theme.danger, 0.14);
  const hunkBg = colorWithAlpha(theme.working, 0.12);

  return (
    <ScrollPage lazy paddingTop={8} paddingBottom={28} paddingHorizontal={0}>
      {lines.map((entry) => {
        const line = entry.text;
        const isAdd = line.startsWith("+") && !line.startsWith("+++");
        const isDel = line.startsWith("-") && !line.startsWith("---");
        const isHunk = line.startsWith("@@");
        const background = isAdd ? addBg : isDel ? delBg : isHunk ? hunkBg : theme.screenClear;
        const color = isAdd
          ? theme.done
          : isDel
            ? theme.danger
            : isHunk
              ? theme.working
              : theme.foreground;
        return (
          <View
            key={entry.id}
            layout={{ paddingLeft: 12, paddingRight: 12, paddingTop: 2, paddingBottom: 2 }}
            style={{ background }}
          >
            <Text
              font={typography.monoFont}
              fontSize={typography.appearance.codeFontSize}
              color={color}
              numberOfLines={props.wordWrap ? 0 : 1}
              ellipsizeMode="tail"
            >
              {line.length === 0 ? " " : line}
            </Text>
          </View>
        );
      })}
    </ScrollPage>
  );
}

/** Lazy file diff screen for a Git Graph commit file or working-tree file. */
export function GitGraphDiffScreen() {
  const theme = useTheme();
  const m = useMessages();
  const locale = useLocale();
  const params = useRoute().params as DetailRoutes["GitGraphFileDiff"];
  const defaultWordWrap = useAtomValue(preferencesAtom, (prefs) => prefs.codeWordBreak);
  const [wordWrapOverride, setWordWrapOverride] = useState<boolean | null>(null);
  const wordWrap = wordWrapOverride ?? defaultWordWrap;

  const diffAtom = useMemo(
    () =>
      gitGraphEnvironment.fileDiff({
        environmentId: params.environmentId,
        input: {
          cwd: params.cwd,
          target: params.target,
          path: params.path,
          ...(params.previousPath !== undefined ? { previousPath: params.previousPath } : {}),
        },
      }),
    [params.cwd, params.environmentId, params.path, params.previousPath, params.target],
  );
  const result = useAtomValue(diffAtom);
  const diff = AsyncResult.getOrElse(result, () => null);
  const loading = result._tag === "Initial" || (result.waiting && diff === null);
  const error =
    result._tag === "Failure" && diff === null ? formatQueryError(result.cause, m) : null;

  const scopeKey = useMemo(() => {
    const targetKey =
      params.target.kind === "commit"
        ? `commit:${params.target.sha}`
        : `wt:${params.target.section}`;
    return `git-graph:${params.environmentId}:${params.cwd}:${targetKey}:${params.path}`;
  }, [params.cwd, params.environmentId, params.path, params.target]);

  const parsed = useMemo(
    () =>
      diff === null || diff.isBinary
        ? { kind: "empty" as const }
        : getCachedReviewParsedDiff(diff.patch, scopeKey, m, locale),
    [diff, locale, m, scopeKey],
  );

  const nativeData = useMemo(
    () =>
      parsed.kind === "files"
        ? getCachedNativeReviewDiffData({ parsedDiff: parsed, locale, resolve: m })
        : null,
    [locale, m, parsed],
  );

  const subtitle =
    diff !== null && !diff.isBinary ? `+${diff.additions} -${diff.deletions}` : params.path;

  const refresh = () => {
    appAtomRegistry.refresh(diffAtom);
  };

  return (
    <View layout={{ flex: 1 }} style={{ background: theme.screen }}>
      <NavigationBar
        title={{ text: params.title ?? pathBasename(params.path), subtitle }}
        menu={{
          title: m(msg("Diff options")),
          items: [
            {
              id: "wrap",
              title: wordWrap ? m(msg("Disable word wrap")) : m(msg("Enable word wrap")),
              icon: "text.alignleft",
              selected: wordWrap,
              onPress: () => setWordWrapOverride((current) => !(current ?? defaultWordWrap)),
            },
            {
              id: "copy-path",
              title: m(msg("Copy file path")),
              icon: "doc.on.doc",
              onPress: () => {
                copyText(params.path);
                showToast({
                  message: m(msg("Copied file path")),
                  actionTitle: "",
                  onAction: () => {},
                  onDismiss: () => {},
                });
                setTimeout(() => hideToast(), 2_000);
              },
            },
            {
              id: "refresh",
              title: m(msg("Refresh diff")),
              icon: "arrow.clockwise",
              onPress: refresh,
            },
          ],
        }}
      />
      {diff?.truncated ? (
        <View
          layout={{
            flexDirection: "row",
            alignItems: "center",
            gap: 8,
            paddingLeft: 16,
            paddingRight: 16,
            paddingTop: 10,
            paddingBottom: 10,
          }}
          style={{ background: theme.warningBackground }}
        >
          <Icon name="exclamationmark.triangle" size={14} color={theme.warningForeground} />
          <Text
            fontSize={13}
            color={theme.warningForeground}
            numberOfLines={0}
            layout={{ flex: 1 }}
          >
            {m(msg("This diff was truncated due to size limits."))}
          </Text>
        </View>
      ) : null}
      {loading ? (
        <View layout={{ flex: 1, alignItems: "center", justifyContent: "center", gap: 12 }}>
          <ActivityIndicator />
          <Text fontSize={14} color={theme.secondary}>
            {m(msg("Loading diff…"))}
          </Text>
        </View>
      ) : error !== null ? (
        <ListMessage
          icon="exclamationmark.triangle"
          title={m(msg("Couldn't load diff"))}
          detail={error}
          actionLabel={m(msg("Try again"))}
          onAction={refresh}
        />
      ) : diff === null ? (
        <ListMessage icon="doc.plaintext" title={m(msg("No diff available"))} />
      ) : diff.isBinary ? (
        <ListMessage
          icon="doc"
          title={m(msg("Binary file"))}
          detail={m(msg("Binary file changes cannot be shown as a text diff."))}
        />
      ) : parsed.kind === "empty" ? (
        <ListMessage
          icon="doc.plaintext"
          title={m(msg("No textual changes"))}
          detail={params.path}
        />
      ) : nativeData !== null ? (
        <ReviewDiffView
          data={nativeData}
          contentResetKey={scopeKey}
          collapsedFileIds={[]}
          viewedFileIds={[]}
          wordWrap={wordWrap}
          onPullToRefresh={refresh}
          refreshing={result.waiting}
        />
      ) : (
        <RawUnifiedDiffView patch={diff.patch} wordWrap={wordWrap} />
      )}
    </View>
  );
}
