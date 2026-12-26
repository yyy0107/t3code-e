import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { GitGraphFileDiffTarget } from "@t3tools/contracts/gitGraph";
import { useGT } from "gt-react-native";
import { ScrollView, Text as NativeText, View } from "react-native";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { SymbolView } from "../../components/ui/AppSymbol";
import { cn } from "../../lib/cn";
import { MOBILE_CODE_SURFACE } from "../../lib/typography";
import { gitGraphEnvironment } from "../../state/gitGraph";
import { useEnvironmentQuery } from "../../state/query";
import { renderVisibleWhitespace } from "../review/reviewDiffRendering";
import { parseUnifiedDiffLines, type ParsedUnifiedDiffLine } from "./gitGraphHelpers";

function lineBackgroundClassName(kind: ParsedUnifiedDiffLine["kind"]): string {
  switch (kind) {
    case "add":
      return "bg-emerald-500/12";
    case "delete":
      return "bg-rose-500/12";
    case "hunk":
      return "bg-primary/10";
    case "meta":
      return "bg-subtle/60";
    case "context":
      return "bg-transparent";
  }
}

function lineTextClassName(kind: ParsedUnifiedDiffLine["kind"]): string {
  switch (kind) {
    case "add":
      return "text-adaptive-emerald-700-300";
    case "delete":
      return "text-adaptive-rose-700-300";
    case "hunk":
      return "text-primary font-t3-medium";
    case "meta":
      return "text-foreground-muted";
    case "context":
      return "text-foreground";
  }
}

export function GitGraphFileDiffPreview(props: {
  readonly environmentId: EnvironmentId;
  readonly cwd: string;
  readonly target: GitGraphFileDiffTarget;
  readonly path: string;
  readonly previousPath: string | null;
}) {
  const gt = useGT();
  const diffQuery = useEnvironmentQuery(
    gitGraphEnvironment.fileDiff({
      environmentId: props.environmentId,
      input: {
        cwd: props.cwd,
        target: props.target,
        path: props.path,
        ...(props.previousPath ? { previousPath: props.previousPath } : {}),
      },
    }),
  );

  if (diffQuery.isPending && diffQuery.data === null) {
    return (
      <View className="flex-row items-center gap-2 border-t border-border-subtle bg-subtle/40 px-4 py-3">
        <AppActivityIndicator size="small" />
        <Text className="text-xs text-foreground-muted">{gt`Loading diff…`}</Text>
      </View>
    );
  }

  if (diffQuery.error && diffQuery.data === null) {
    return (
      <View className="gap-2 border-t border-border-subtle bg-subtle/40 px-4 py-3">
        <Text className="text-xs text-danger-foreground">{diffQuery.error}</Text>
        <Button label={gt`Retry`} size="compact" tone="secondary" onPress={diffQuery.refresh} />
      </View>
    );
  }

  const diff = diffQuery.data;
  if (!diff) return null;

  if (diff.isBinary) {
    return (
      <View className="flex-row items-center gap-2 border-t border-border-subtle bg-subtle/40 px-4 py-3">
        <SymbolView name="doc" size={14} tintColorClassName="accent-foreground-muted" />
        <Text className="text-xs text-foreground-muted">
          {gt`Binary file: diff preview unavailable.`}
        </Text>
      </View>
    );
  }

  const lines = parseUnifiedDiffLines(diff.patch);

  if (lines.length === 0) {
    return (
      <View className="border-t border-border-subtle bg-subtle/40 px-4 py-3">
        <Text className="text-xs text-foreground-muted">{gt`No textual diff to display.`}</Text>
      </View>
    );
  }

  return (
    <View className="border-t border-border-subtle bg-card">
      {diff.truncated ? (
        <View className="flex-row items-center gap-2 border-b border-border-subtle bg-warning/15 px-3 py-2">
          <SymbolView
            name="exclamationmark.triangle"
            size={14}
            tintColorClassName="accent-warning-foreground"
          />
          <Text className="min-w-0 flex-1 text-xs text-warning-foreground">
            {gt`Diff truncated to fit preview limit.`}
          </Text>
        </View>
      ) : null}
      <ScrollView
        horizontal
        nestedScrollEnabled
        showsHorizontalScrollIndicator
        contentContainerStyle={{ minWidth: "100%" }}
      >
        <View className="py-1.5">
          {lines.map((line) => (
            <View
              key={line.key}
              className={cn("flex-row items-start px-2", lineBackgroundClassName(line.kind))}
            >
              <NativeText
                numberOfLines={1}
                className="w-9 pr-1.5 text-right font-mono text-foreground-muted/70 tabular-nums"
                style={{
                  fontSize: MOBILE_CODE_SURFACE.fontSize - 1,
                  lineHeight: MOBILE_CODE_SURFACE.rowHeight,
                }}
              >
                {line.oldLineNumber ?? ""}
              </NativeText>
              <NativeText
                numberOfLines={1}
                className="w-9 pr-2 text-right font-mono text-foreground-muted/70 tabular-nums"
                style={{
                  fontSize: MOBILE_CODE_SURFACE.fontSize - 1,
                  lineHeight: MOBILE_CODE_SURFACE.rowHeight,
                }}
              >
                {line.newLineNumber ?? ""}
              </NativeText>
              <NativeText
                selectable
                className={cn("font-mono", lineTextClassName(line.kind))}
                style={{
                  fontSize: MOBILE_CODE_SURFACE.fontSize,
                  lineHeight: MOBILE_CODE_SURFACE.rowHeight,
                }}
              >
                {renderVisibleWhitespace(line.text || " ")}
              </NativeText>
            </View>
          ))}
        </View>
      </ScrollView>
    </View>
  );
}
