import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { buildProjectSiblingWorktrees } from "@t3tools/client-runtime/state/worktrees-overview";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import { msg } from "gt-i18n";
import { memo, useMemo } from "react";
import { Text, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import { useThreadListNow } from "../../state/threadList.ts";
import { environmentThreadShells } from "../../state/threads.ts";
import { appleLiquidGlassStyle } from "../../ui/GlassSurface.tsx";
import { Icon } from "../../ui/Icon.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { colorWithAlpha, useTheme } from "../../ui/theme.ts";

/**
 * Slim `Worktree · Branch` context pill rendered above a thread timeline.
 * Reads only in-memory thread shells (no eager `vcs.listWorktrees` RPC on thread open);
 * tapping opens `WorktreeQuickSwitcherSheet` which lazily fetches disk worktrees.
 */
export const ThreadWorktreeContextPill = memo(function ThreadWorktreeContextPill(props: {
  readonly project: EnvironmentProject;
  readonly threadId: ThreadId;
  readonly worktreePath: string | null;
  readonly branch: string | null;
  readonly minimalAndroidHeader: boolean;
  readonly topSafeInset: number;
  readonly contentSidesLeft: number;
  readonly contentSidesRight: number;
  readonly onPress: () => void;
}) {
  const {
    project,
    threadId,
    worktreePath,
    branch,
    minimalAndroidHeader,
    topSafeInset,
    contentSidesLeft,
    contentSidesRight,
    onPress,
  } = props;
  const theme = useTheme();
  const m = useMessages();
  const threads = useAtomValue(environmentThreadShells.quietThreadShellsAtom);
  const now = useThreadListNow(threads);

  const currentCheckout = useMemo(() => {
    const result = buildProjectSiblingWorktrees({
      project,
      threads,
      currentThreadId: threadId,
      currentWorktreePath: worktreePath,
      now,
      resolve: m,
    });
    return (
      result.checkouts.find((checkout) => checkout.isCurrentCheckout) ?? result.checkouts[0] ?? null
    );
  }, [m, now, project, threadId, threads, worktreePath]);

  const isMain = currentCheckout?.isMain ?? worktreePath === null;
  const checkoutLabel =
    currentCheckout?.displayName ??
    (isMain
      ? m(msg({ context: "main repository checkout, not a linked worktree" })`Local`)
      : (worktreePath
          ?.replace(/[\\/]+$/, "")
          .split(/[\\/]/)
          .at(-1) ?? m(msg({ context: "linked git worktree badge" })`Worktree`)));
  const branchLabel = branch ?? currentCheckout?.branch ?? null;
  const contentionLevel = currentCheckout?.contentionLevel ?? "none";
  const activeAgentCount = currentCheckout?.activeAgentCount ?? 0;

  const contentionColor =
    contentionLevel === "running"
      ? theme.danger
      : contentionLevel === "active"
        ? theme.warning
        : null;

  const pillSurfaceStyle = minimalAndroidHeader
    ? {
        ...appleLiquidGlassStyle(theme, 15),
        ...(contentionColor !== null ? { borderColor: colorWithAlpha(contentionColor, 0.55) } : {}),
      }
    : {
        background: theme.listCard,
        borderColor:
          contentionColor !== null ? colorWithAlpha(contentionColor, 0.55) : theme.borderSubtle,
        cornerRadius: 15,
      };

  const pill = (
    <Pressable
      onPress={onPress}
      accessibilityTitle={m(msg("Switch worktree or agent"))}
      layout={{
        flexDirection: "row",
        alignItems: "center",
        gap: 6,
        height: 30,
        paddingLeft: 10,
        paddingRight: 9,
        borderWidth: 1,
        maxWidth: "100%",
      }}
      style={pillSurfaceStyle}
    >
      <Icon
        name={isMain ? "folder" : "square.on.square"}
        size={12}
        color={isMain ? theme.iconMuted : theme.primaryText}
      />
      <Text
        fontSize={12.5}
        fontWeight="semibold"
        color={theme.foreground}
        numberOfLines={1}
        iosRenderer="label"
        ellipsizeMode="tail"
        layout={{ flexShrink: 1 }}
      >
        {checkoutLabel}
      </Text>
      {branchLabel !== null ? (
        <>
          <Text fontSize={12} color={theme.dotSeparator} numberOfLines={1}>
            {"·"}
          </Text>
          <Icon name="arrow.triangle.branch" size={11} color={theme.iconMuted} />
          <Text
            fontSize={12.5}
            fontWeight="medium"
            color={theme.secondary}
            numberOfLines={1}
            iosRenderer="label"
            ellipsizeMode="tail"
            layout={{ flexShrink: 2 }}
          >
            {branchLabel}
          </Text>
        </>
      ) : null}
      {contentionColor !== null ? (
        <View
          layout={{
            flexDirection: "row",
            alignItems: "center",
            gap: 3,
            paddingLeft: 5,
            paddingRight: 5,
            paddingTop: 1,
            paddingBottom: 1,
          }}
          style={{
            background: colorWithAlpha(contentionColor, 0.16),
            cornerRadius: 8,
          }}
        >
          <View
            layout={{ width: 6, height: 6 }}
            style={{ background: contentionColor, cornerRadius: 3 }}
          />
          <Text fontSize={10.5} fontWeight="bold" color={contentionColor} numberOfLines={1}>
            {String(activeAgentCount)}
          </Text>
        </View>
      ) : null}
      <Icon name="chevron.up.chevron.down" size={10} color={theme.iconMuted} />
    </Pressable>
  );

  if (minimalAndroidHeader) {
    return (
      <View
        layout={{
          position: "absolute",
          top: topSafeInset + 58,
          left: contentSidesLeft + 14,
          right: contentSidesRight + 14,
          alignItems: "flex-start",
        }}
      >
        {pill}
      </View>
    );
  }

  return (
    <View
      layout={{
        paddingTop: topSafeInset + 4,
        paddingBottom: 6,
        paddingLeft: contentSidesLeft + 14,
        paddingRight: contentSidesRight + 14,
        alignItems: "flex-start",
      }}
      style={{ background: theme.screen }}
    >
      {pill}
    </View>
  );
});
