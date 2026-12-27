import { RegistryContext, useAtom, useAtomValue } from "@effect/atom-react";
import { useIsFocused } from "@react-navigation/native";
import {
  contentSearchOptions,
  contentSearchRuns,
  contentSearchSummary,
  contentSearchTruncated,
  createFilesSearch,
  idleContentSearch,
  searchFileContentsLabel,
  searchFileNamesLabel,
} from "@t3tools/client-runtime/project-content-search";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useGT, useMessages } from "gt-react-native";
import { use, useEffect, useMemo, useRef } from "react";
import {
  BackHandler,
  Pressable,
  type TextInputInstance,
  type ScrollViewInstance,
  View,
} from "react-native";

import { AppText as Text, AppTextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { useContentBottomInset, useContentTopInset } from "../../components/ui/useBarInset";
import { useAppForeground } from "../../lib/appState";
import { NativeScrollView } from "../../native/NativeScrollViewMarker";
import { environmentPresentations } from "../../state/presentation";
import { projectEnvironment } from "../../state/projects";
import { serverEnvironment } from "../../state/server";
import { environmentSession } from "../../state/session";
import { useHardwareKeyboardCommand } from "../keyboard/hardwareKeyboardCommands";

const fileSearch = createFilesSearch({
  projectEnvironment,
  environmentSession,
  serverEnvironment,
  environmentPresentations,
});

export function useFilesContentSearch(
  environmentId: EnvironmentId | null,
  cwd: string | null,
  scope: string,
  requested = false,
) {
  const search = useMemo(() => fileSearch(environmentId, cwd, scope), [environmentId, cwd, scope]);
  const [active, setActive] = useAtom(search.active);
  const focused = useIsFocused();
  const foreground = useAppForeground();
  const visible = focused && foreground && cwd !== null;
  const input = useRef<TextInputInstance>(null);
  const open = () => {
    setActive(true);
    input.current?.focus();
  };
  const close = () => setActive(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a command can open the route before its workspace is loaded
  useEffect(() => {
    if (requested && cwd !== null) setActive(true);
  }, [requested, cwd, setActive]);
  useHardwareKeyboardCommand(visible ? "searchFileContents" : [], () => {
    open();
    return true;
  });
  useHardwareKeyboardCommand(visible && active ? ["back", "paletteDismiss"] : [], () => {
    close();
    return true;
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Android back exits search before popping the file browser
  useEffect(() => {
    if (!visible || !active) return;
    const subscription = BackHandler.addEventListener("hardwareBackPress", () => {
      setActive(false);
      return true;
    });
    return () => subscription.remove();
  }, [active, visible, setActive]);
  return { search, active, visible, input, open, close };
}

export function FilesContentSearch(props: {
  readonly controls: ReturnType<typeof useFilesContentSearch>;
  readonly cwd: string;
  readonly onSelectFile: (path: string, line: number) => void;
}) {
  const m = useMessages();
  const gt = useGT();
  const registry = use(RegistryContext);
  const { search, visible, close, input } = props.controls;
  const draft = useAtomValue(search.draft);
  const view = useAtomValue(visible ? search.results : idleContentSearch);
  const top = useContentTopInset();
  const bottom = useContentBottomInset();
  const summary = contentSearchSummary(view, m);
  const cursor = useAtomValue(search.cursor);
  const list = useRef<ScrollViewInstance>(null);
  const positions = useRef(new Map<number, number>());
  useHardwareKeyboardCommand(
    visible && view.rows.length ? ["paletteNext", "palettePrevious"] : [],
    (command) => {
      const row = search.move(registry, command === "paletteNext" ? 1 : -1);
      if (!row) return false;
      const y = positions.current.get(row.resultIndex);
      if (y !== undefined) list.current?.scrollTo({ y, animated: false });
      return true;
    },
  );
  return (
    <View className="flex-1 px-3" style={{ paddingTop: top }}>
      <AppTextInput
        ref={input}
        autoFocus={visible}
        onSubmitEditing={() => {
          if (!visible) return;
          const row = search.move(registry, 0);
          if (row && search.select(registry, row.match))
            props.onSelectFile(row.match.path, row.match.lineNumber);
        }}
        autoCorrect={false}
        autoCapitalize="none"
        accessibilityLabel={m(searchFileContentsLabel)}
        placeholder={m(searchFileContentsLabel)}
        value={draft.query}
        onChangeText={(query) => search.change(registry, { query })}
      />
      <View className="flex-row items-center gap-1">
        <Pressable
          accessibilityRole="button"
          className="min-h-11 flex-1 justify-center"
          onPress={close}
        >
          <Text numberOfLines={1} className="text-sm text-primary-text">
            {m(searchFileNamesLabel)}
          </Text>
        </Pressable>
        {contentSearchOptions.map(({ key, label, symbol }) => (
          <Pressable
            key={key}
            accessibilityRole="button"
            accessibilityLabel={m(label)}
            accessibilityState={{ selected: draft[key] }}
            className="min-h-11 min-w-11 items-center justify-center"
            onPress={() => search.change(registry, { [key]: !draft[key] })}
          >
            <Text
              className={
                draft[key] ? "font-t3-bold text-primary-text underline" : "text-foreground-muted"
              }
            >
              {symbol}
            </Text>
          </Pressable>
        ))}
      </View>
      <Text numberOfLines={1} ellipsizeMode="middle" className="text-xs text-foreground-muted">
        {props.cwd}
      </Text>
      {view.status === "regex" ? (
        <Button
          label={summary}
          tone="text"
          onPress={() => search.change(registry, { useRegex: false })}
        />
      ) : (
        <View className="flex-row items-center">
          <Text
            accessibilityLiveRegion="polite"
            className="flex-1 py-2 text-sm text-foreground-muted"
          >
            {summary}
          </Text>
          {view.query && (
            <Button
              size="compact"
              label={gt`Refresh files`}
              tone="text"
              onPress={() => {
                if (view.query) registry.refresh(view.query);
              }}
            />
          )}
        </View>
      )}
      {view.truncated && (
        <Text className="text-xs text-foreground-muted">{m(contentSearchTruncated)}</Text>
      )}
      {view.groups.length > 0 && (
        <NativeScrollView
          ref={list}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
          contentContainerStyle={{ paddingBottom: bottom }}
          contentOffset={{ x: 0, y: registry.get(search.scroll) }}
          onScroll={(event) => registry.set(search.scroll, event.nativeEvent.contentOffset.y)}
        >
          {view.groups.flatMap((group) =>
            group.matches.map(({ match, resultIndex }, index) => (
              <View
                key={resultIndex}
                onLayout={(event) => positions.current.set(resultIndex, event.nativeEvent.layout.y)}
              >
                {index === 0 && (
                  <Text className="py-2 font-t3-bold" numberOfLines={1}>
                    {group.name}{" "}
                    <Text className="text-xs text-foreground-muted">{group.directory}</Text>
                  </Text>
                )}
                <Pressable
                  accessibilityState={{ selected: cursor === resultIndex }}
                  accessibilityRole="button"
                  accessibilityLabel={gt`${{ path: match.path }}, line ${{ line: match.lineNumber }}, ${{ text: match.lineContent }}`}
                  className={
                    cursor === resultIndex
                      ? "min-h-11 flex-row items-center gap-2 bg-row-hover"
                      : "min-h-11 flex-row items-center gap-2 active:bg-row-hover"
                  }
                  onPress={() => {
                    if (visible && search.select(registry, match))
                      props.onSelectFile(match.path, match.lineNumber);
                  }}
                >
                  <Text className="text-xs text-foreground-muted">{match.lineNumber}</Text>
                  <Text className="flex-1 font-mono text-xs" numberOfLines={2}>
                    {contentSearchRuns(match).map((run) =>
                      run.matched ? (
                        <Text key={run.start} className="font-t3-bold text-primary-text underline">
                          {run.text}
                        </Text>
                      ) : (
                        run.text
                      ),
                    )}
                  </Text>
                </Pressable>
              </View>
            )),
          )}
        </NativeScrollView>
      )}
    </View>
  );
}
