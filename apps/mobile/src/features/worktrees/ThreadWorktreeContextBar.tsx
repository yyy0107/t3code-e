import { useAtomValue } from "@effect/atom-react";
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/shell";
import { buildProjectSiblingWorktrees } from "@t3tools/client-runtime/state/worktrees-overview";
import { useGT, useMessages } from "gt-react-native";
import { useMemo, useState } from "react";
import { Platform, Pressable, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { cn } from "../../lib/cn";
import { environmentThreadShells } from "../../state/threads";
import { useThreadListNow } from "../threads/use-thread-list-now";
import { WorktreeQuickSwitcherSheet } from "./WorktreeQuickSwitcherSheet";

/** Vertical height reserved for the slim pill bar so feed insets and floating browser clear it. */
export const THREAD_WORKTREE_CONTEXT_BAR_HEIGHT = 38;

export function shouldShowThreadWorktreeContextBar(input: {
  readonly project: EnvironmentProject | null;
  readonly thread: EnvironmentThreadShell;
  readonly worktreePath: string | null;
}): boolean {
  if (input.project === null) return false;
  if (!input.project.isScratch) return true;
  return input.worktreePath !== null || input.thread.branch !== null;
}

export function ThreadWorktreeContextBar(props: {
  readonly project: EnvironmentProject;
  readonly thread: EnvironmentThreadShell;
  readonly worktreePath: string | null;
  /** On iOS the pill floats below the translucent navigation header; on Android it sits in-flow. */
  readonly topOffset?: number;
}) {
  const gt = useGT();
  const m = useMessages();
  const [sheetOpen, setSheetOpen] = useState(false);
  const threads = useAtomValue(environmentThreadShells.quietThreadShellsAtom);
  const now = useThreadListNow(threads);

  // Uses already-synced thread shells only — disk worktrees are fetched lazily when sheet opens.
  const currentCheckout = useMemo(() => {
    const result = buildProjectSiblingWorktrees({
      project: props.project,
      threads,
      currentThreadId: props.thread.id,
      currentWorktreePath: props.worktreePath,
      now,
      resolve: m,
    });
    return (
      result.checkouts.find((checkout) => checkout.isCurrentCheckout) ?? result.checkouts[0] ?? null
    );
  }, [m, now, props.project, props.thread.id, props.worktreePath, threads]);

  const isWorktree = currentCheckout ? !currentCheckout.isMain : props.worktreePath !== null;
  const branchName = currentCheckout?.branch ?? props.thread.branch ?? null;
  const displayName = currentCheckout?.displayName ?? null;
  const primaryLabel = isWorktree
    ? branchName && displayName && branchName !== displayName
      ? `${displayName} · ${branchName}`
      : (branchName ?? displayName ?? gt({ context: "linked git worktree badge" })`Worktree`)
    : branchName
      ? `${gt({ context: "main repository checkout badge" })`Local`} · ${branchName}`
      : gt({ context: "main repository checkout badge" })`Local`;

  const activeAgentCount = currentCheckout?.activeAgentCount ?? 1;
  const hasContention = activeAgentCount >= 2;
  const runningContention = currentCheckout?.contentionLevel === "running";

  const pill = (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={gt`Switch worktree or agent: ${{ label: primaryLabel }}`}
      hitSlop={4}
      onPress={() => setSheetOpen(true)}
      className={cn(
        "max-w-full flex-row items-center gap-1.5 rounded-full border px-2.5 py-1 active:opacity-70",
        hasContention
          ? runningContention
            ? "border-amber-500/50 bg-card"
            : "border-amber-500/35 bg-card"
          : "border-border bg-card",
      )}
    >
      <SymbolView
        name={isWorktree ? "square.stack.3d.up" : "folder"}
        size={12}
        tintColorClassName={isWorktree ? "accent-primary" : "accent-foreground-muted"}
      />
      <Text numberOfLines={1} className="shrink text-xs font-t3-medium text-foreground">
        {primaryLabel}
      </Text>
      {hasContention ? (
        <View className="flex-row items-center gap-1 rounded-full bg-adaptive-amber-500-a12-a16 px-1.5 py-0.5">
          <SymbolView
            name="exclamationmark.triangle"
            size={10}
            tintColorClassName="accent-warning-foreground"
          />
          <Text className="text-2xs font-t3-semibold text-adaptive-amber-700-300 tabular-nums">
            {activeAgentCount}
          </Text>
        </View>
      ) : null}
      <SymbolView name="chevron.down" size={10} tintColorClassName="accent-foreground-muted" />
    </Pressable>
  );

  return (
    <>
      {Platform.OS === "ios" ? (
        <View
          pointerEvents="box-none"
          className="absolute left-3 right-3 z-20 flex-row items-center justify-center"
          style={{
            top: (props.topOffset ?? 0) + 4,
            height: THREAD_WORKTREE_CONTEXT_BAR_HEIGHT - 6,
          }}
        >
          {pill}
        </View>
      ) : (
        <View
          className="flex-row items-center border-b border-border-subtle bg-header px-3 py-1.5"
          style={{ minHeight: THREAD_WORKTREE_CONTEXT_BAR_HEIGHT }}
        >
          {pill}
        </View>
      )}

      {sheetOpen ? (
        <WorktreeQuickSwitcherSheet
          project={props.project}
          currentThreadId={props.thread.id}
          currentWorktreePath={props.worktreePath}
          onClose={() => setSheetOpen(false)}
        />
      ) : null}
    </>
  );
}
