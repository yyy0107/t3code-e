import { useAtomValue } from "@effect/atom-react";
import { canPerformChildThreadAction } from "@t3tools/client-runtime/sidebar-child-selection";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { ThreadListChildRowItem } from "@t3tools/client-runtime/state/thread-list-child-rows";
import { resolveThreadActivityTimestamp } from "@t3tools/client-runtime/state/thread-sort";
import type { ThreadListStatus } from "@t3tools/client-runtime/state/thread-status";
import { flattenThemeColor, themeColorWithAlpha } from "@t3tools/shared/mobileTheme";
import { msg, part, plural, type Msg } from "gt-i18n";
import { memo } from "react";
import { Platform } from "nitro-ui-core";
import { Text, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import { preferencesAtom } from "../../state/preferences.ts";
import { ContextMenu, type MenuEntry } from "../../ui/ContextMenu.tsx";
import { Icon, preloadIcons } from "../../ui/Icon.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { RelativeTimeText } from "../../ui/RelativeTimeText.tsx";
import { type Theme, useTheme } from "../../ui/theme.ts";
import { WorkingIndicatorIcon } from "../../ui/WorkingIndicatorIcon.tsx";
import {
  GROUPED_CARD_INNER_INSET,
  cardClipStyle,
  cardWrapperLayout,
  hasCardTrailingSeparator,
  themeCardStyles,
  type CardPosition,
} from "./threadListCard.ts";

export type NitroSidebarChildThreadItem = Extract<
  ThreadListChildRowItem,
  { readonly kind: "child-thread" }
>;

export type NitroSidebarChildToggleItem = Exclude<
  ThreadListChildRowItem,
  { readonly kind: "child-thread" }
>;

export interface NitroSidebarChildThreadRowProps {
  readonly item: NitroSidebarChildThreadItem;
  readonly onPress: (thread: EnvironmentThreadShell) => void;
  readonly onOpenMain?: ((thread: EnvironmentThreadShell) => void) | undefined;
  readonly onRename?: ((thread: EnvironmentThreadShell) => void) | undefined;
  readonly onStop?: ((thread: EnvironmentThreadShell) => void) | undefined;
  readonly onArchive?: ((thread: EnvironmentThreadShell) => void) | undefined;
  readonly canOperate?: boolean | undefined;
  readonly timeLabel?: string | undefined;
  readonly sidebarPane?: boolean | undefined;
  readonly cardPosition?: CardPosition | undefined;
}

export interface NitroSidebarChildToggleRowProps {
  readonly item: NitroSidebarChildToggleItem;
  readonly onPress: () => void;
  readonly sidebarPane?: boolean | undefined;
  readonly cardPosition?: CardPosition | undefined;
}

const CHILD_ROW_MIN_HEIGHT = Platform.OS === "android" ? 40 : 36;
const SIDEBAR_CHILD_RADIUS = 10;
const SIDEBAR_ROW_LAYOUT = { marginLeft: 8, marginRight: 8 } as const;

const RAIL_ELBOW_WIDTH = 8;
const RAIL_RADIUS = 4;
const RAIL_STROKE = 1;

const SCREEN_CONTENT_LAYOUT = {
  minHeight: CHILD_ROW_MIN_HEIGHT,
  flexDirection: "row" as const,
  alignItems: "center" as const,
  gap: 7,
  paddingLeft: 40,
  paddingRight: 20,
  paddingTop: 6,
  paddingBottom: 6,
};
const GROUPED_CONTENT_LAYOUT = {
  ...SCREEN_CONTENT_LAYOUT,
  paddingLeft: GROUPED_CARD_INNER_INSET + 22,
  paddingRight: GROUPED_CARD_INNER_INSET,
};
const SIDEBAR_CONTENT_LAYOUT = {
  ...SCREEN_CONTENT_LAYOUT,
  paddingLeft: 30,
  paddingRight: 12,
};

const RAIL_SCREEN_LAYOUT = {
  position: "absolute" as const,
  left: 26,
  top: 0,
  bottom: 0,
  width: RAIL_ELBOW_WIDTH,
};
const RAIL_GROUPED_LAYOUT = {
  position: "absolute" as const,
  left: GROUPED_CARD_INNER_INSET + 8,
  top: 0,
  bottom: 0,
  width: RAIL_ELBOW_WIDTH,
};
const RAIL_SIDEBAR_LAYOUT = {
  position: "absolute" as const,
  left: 16,
  top: 0,
  bottom: 0,
  width: RAIL_ELBOW_WIDTH,
};
const RAIL_CONTINUATION_LAYOUT = {
  position: "absolute" as const,
  left: 0,
  top: "50%" as const,
  marginTop: -RAIL_RADIUS,
  bottom: 0,
  width: RAIL_STROKE,
};
const RAIL_ELBOW_CLIP_LAYOUT = {
  position: "absolute" as const,
  left: 0,
  top: 0,
  width: RAIL_ELBOW_WIDTH,
  height: "50%" as const,
  overflow: "hidden" as const,
};
// Only the left edge, bottom edge, and their corner show through the clipping parent.
const RAIL_ELBOW_INNER_LAYOUT = {
  position: "absolute" as const,
  left: 0,
  bottom: 0,
  top: -(RAIL_RADIUS + 2),
  right: -(RAIL_RADIUS + 2),
  borderWidth: RAIL_STROKE,
};

const SECONDARY_ACCENT_BAR_LAYOUT = {
  position: "absolute" as const,
  left: 0,
  top: 4,
  bottom: 4,
  width: 2.5,
};
const ICON_SLOT_LAYOUT = {
  width: 16,
  alignItems: "center" as const,
  justifyContent: "center" as const,
  flexShrink: 0,
};
const TITLE_LAYOUT = { flex: 1 } as const;
const STATUS_CLUSTER_LAYOUT = {
  flexDirection: "row" as const,
  alignItems: "center" as const,
  gap: 4,
  flexShrink: 0,
};
const CARD_SEPARATOR_LAYOUT = {
  height: 1,
  marginLeft: GROUPED_CARD_INNER_INSET + 22,
};

const RAIL_OPACITY = Platform.OS === "android" ? 0.24 : 0.18;
const RAIL_OPACITY_DARK = 0.2;
const OPACITY_FULL = { opacity: 1 } as const;
const OPACITY_DIM = { opacity: 0.72 } as const;

const MENU_ACTION_IDS = {
  open: "child:open",
  openMain: "child:open-main",
  rename: "child:rename",
  stop: "child:stop",
  archive: "child:archive",
} as const;

interface ChildRowTone {
  readonly foreground: string;
  readonly secondary: string;
  readonly muted: string;
  readonly tertiary: string;
  readonly time: string;
  readonly status: string | null;
}

interface ChildStatusSpec {
  readonly label: string | Msg;
  readonly icon: string;
  readonly color: (theme: Theme) => string;
  readonly animatedWorking?: boolean;
}

const CONNECTION_SPEC = { icon: "wifi.slash", color: (theme: Theme) => theme.muted };

const CHILD_STATUS_BY_STATUS: Partial<Record<ThreadListStatus, ChildStatusSpec>> = {
  connecting: { ...CONNECTION_SPEC, label: msg({ context: "connection status" })`Connecting` },
  reconnecting: {
    ...CONNECTION_SPEC,
    label: msg({ context: "connection status" })`Reconnecting`,
  },
  offline: { ...CONNECTION_SPEC, label: msg({ context: "connection status" })`Offline` },
  approval: {
    label: msg({ context: "thread status, waiting for approval" })`Approval`,
    icon: "exclamationmark.shield.fill",
    color: (theme) => theme.warningForeground,
  },
  input: {
    label: msg({ context: "thread status, waiting for user input" })`Input`,
    icon: "questionmark.circle.fill",
    color: (theme) => theme.input,
  },
  action: {
    label: msg({
      context: "thread status, the agent waits until the user does something outside the thread",
    })`Needs you`,
    icon: "person.crop.circle.badge.exclamationmark.fill",
    color: (theme) => theme.input,
  },
  request: {
    label: msg({ context: "thread status, a guest request is waiting" })`Request`,
    icon: "person.fill",
    color: (theme) => theme.request,
  },
  preparing: {
    label: msg({ context: "thread status, its workspace is being set up" })`Setting up`,
    icon: "circle.dashed",
    color: (theme) => theme.working,
    animatedWorking: true,
  },
  working: {
    label: msg({ context: "thread status" })`Working`,
    icon: "circle.dashed",
    color: (theme) => theme.working,
    animatedWorking: true,
  },
  waiting: {
    label: msg({ context: "thread status" })`Waiting`,
    icon: "circle.dashed.inset.filled",
    color: (theme) => theme.muted,
  },
  failed: {
    label: msg({ context: "thread status" })`Failed`,
    icon: "exclamationmark.circle.fill",
    color: (theme) => theme.danger,
  },
  limited: {
    label: msg({ context: "thread status, usage limit reached" })`Limited`,
    icon: "exclamationmark.circle.fill",
    color: (theme) => theme.warningForeground,
  },
};

function buildChildThemeStyles(theme: Theme) {
  const secondaryAlpha = theme.appearance === "dark" ? 0.16 : 0.09;
  const secondaryTint = themeColorWithAlpha(theme.primary, secondaryAlpha);
  const screenSecondaryBg = flattenThemeColor(secondaryTint, theme.screen);
  const cardSecondaryBg = flattenThemeColor(secondaryTint, theme.listCard);
  const sidebarSecondaryBg = flattenThemeColor(secondaryTint, theme.drawer);

  const screenTone: ChildRowTone = {
    foreground: theme.foreground,
    secondary: theme.secondary,
    muted: theme.muted,
    tertiary: theme.tertiary,
    time: theme.tertiary,
    status: null,
  };
  const sidebarTone: ChildRowTone = {
    foreground: theme.drawerForeground,
    secondary: theme.drawerForegroundMuted,
    muted: theme.drawerForegroundMuted,
    tertiary: theme.drawerForegroundMuted,
    time: theme.drawerForegroundMuted,
    status: null,
  };
  const sidebarPrimaryTone: ChildRowTone = {
    foreground: theme.threadSelectedForeground,
    secondary: theme.threadSelectedForeground,
    muted: theme.threadSelectedForegroundMuted,
    tertiary: theme.threadSelectedForegroundMuted,
    time: theme.threadSelectedForeground,
    status: theme.threadSelectedForeground,
  };

  return {
    screenBg: { background: theme.screen },
    screenPrimaryBg: { background: theme.splitSelection },
    screenSecondaryBg: { background: screenSecondaryBg },
    sidebarBg: { background: theme.drawer, cornerRadius: SIDEBAR_CHILD_RADIUS },
    sidebarPrimaryBg: { background: theme.threadSelected, cornerRadius: SIDEBAR_CHILD_RADIUS },
    sidebarSecondaryBg: { background: sidebarSecondaryBg, cornerRadius: SIDEBAR_CHILD_RADIUS },
    cardSecondary: {
      single: { background: cardSecondaryBg, ...cardClipStyle("single") },
      first: { background: cardSecondaryBg, ...cardClipStyle("first") },
      middle: { background: cardSecondaryBg, ...cardClipStyle("middle") },
      last: { background: cardSecondaryBg, ...cardClipStyle("last") },
    },
    accentBar: { background: theme.primary, cornerRadius: 1.5 },
    railOpacity: { opacity: theme.appearance === "dark" ? RAIL_OPACITY_DARK : RAIL_OPACITY },
    screenRailColor: theme.foreground,
    sidebarRailColor: theme.drawerForeground,
    screenTone,
    sidebarTone,
    sidebarPrimaryTone,
  };
}

const childThemeStylesCache = new WeakMap<Theme, ReturnType<typeof buildChildThemeStyles>>();

function childThemeStyles(theme: Theme) {
  let cached = childThemeStylesCache.get(theme);
  if (cached === undefined) {
    cached = buildChildThemeStyles(theme);
    childThemeStylesCache.set(theme, cached);
  }
  return cached;
}

const preloadedTones = new WeakSet<ChildRowTone>();

function preloadChildIcons(theme: Theme, tone: ChildRowTone) {
  if (preloadedTones.has(tone)) return;
  preloadedTones.add(tone);
  preloadIcons([
    { name: "bubble.left.and.bubble.right", size: 13, color: tone.muted },
    { name: "robot", size: 13, color: tone.muted },
    { name: "chevron.right", size: 11, color: tone.muted },
    { name: "chevron.down", size: 11, color: tone.muted },
    { name: "chevron.up", size: 11, color: tone.muted },
    ...Object.values(CHILD_STATUS_BY_STATUS).map((spec) => ({
      name: spec.icon,
      size: 12,
      color: tone.status ?? spec.color(theme),
    })),
  ]);
}

function ChildTreeConnector(props: {
  readonly isLastInParent: boolean;
  readonly sidebarPane: boolean;
  readonly groupedCard: boolean;
  readonly theme: Theme;
}) {
  const styles = childThemeStyles(props.theme);
  const color = props.sidebarPane ? styles.sidebarRailColor : styles.screenRailColor;
  return (
    <View
      isUserInteractionEnabled={false}
      layout={
        props.sidebarPane
          ? RAIL_SIDEBAR_LAYOUT
          : props.groupedCard
            ? RAIL_GROUPED_LAYOUT
            : RAIL_SCREEN_LAYOUT
      }
      style={styles.railOpacity}
    >
      {props.isLastInParent ? null : (
        <View layout={RAIL_CONTINUATION_LAYOUT} style={{ background: color }} />
      )}
      <View layout={RAIL_ELBOW_CLIP_LAYOUT}>
        <View
          layout={RAIL_ELBOW_INNER_LAYOUT}
          style={{ borderColor: color, cornerRadius: RAIL_RADIUS }}
        />
      </View>
    </View>
  );
}

function childActivityIso(
  thread: EnvironmentThreadShell,
  activityTimestampMs: number,
): string | null {
  if (Number.isFinite(activityTimestampMs) && activityTimestampMs > 0) {
    return new Date(activityTimestampMs).toISOString();
  }
  return resolveThreadActivityTimestamp(thread) ?? thread.createdAt;
}

export function nitroSidebarChildThreadRowsEqual(
  left: NitroSidebarChildThreadRowProps,
  right: NitroSidebarChildThreadRowProps,
): boolean {
  return (
    left.item.key === right.item.key &&
    left.item.parentKey === right.item.parentKey &&
    left.item.isLastInParent === right.item.isLastInParent &&
    left.item.highlight === right.item.highlight &&
    left.item.entry.thread === right.item.entry.thread &&
    left.item.entry.kind === right.item.entry.kind &&
    left.item.entry.status === right.item.entry.status &&
    left.item.entry.needsAttention === right.item.entry.needsAttention &&
    left.item.entry.isActive === right.item.entry.isActive &&
    left.item.entry.activityTimestampMs === right.item.entry.activityTimestampMs &&
    left.canOperate === right.canOperate &&
    left.timeLabel === right.timeLabel &&
    left.sidebarPane === right.sidebarPane &&
    left.cardPosition === right.cardPosition &&
    left.onPress === right.onPress &&
    left.onOpenMain === right.onOpenMain &&
    left.onRename === right.onRename &&
    left.onStop === right.onStop &&
    left.onArchive === right.onArchive
  );
}

export function nitroSidebarChildToggleRowsEqual(
  left: NitroSidebarChildToggleRowProps,
  right: NitroSidebarChildToggleRowProps,
): boolean {
  const leftItem = left.item;
  const rightItem = right.item;
  if (
    leftItem.kind !== rightItem.kind ||
    leftItem.key !== rightItem.key ||
    leftItem.parentKey !== rightItem.parentKey ||
    leftItem.expanded !== rightItem.expanded ||
    leftItem.isLastInParent !== rightItem.isLastInParent ||
    left.sidebarPane !== right.sidebarPane ||
    left.cardPosition !== right.cardPosition ||
    left.onPress !== right.onPress
  ) {
    return false;
  }
  if (leftItem.kind === "child-overflow-toggle" && rightItem.kind === "child-overflow-toggle") {
    return leftItem.hiddenCount === rightItem.hiddenCount;
  }
  if (leftItem.kind === "child-completed-toggle" && rightItem.kind === "child-completed-toggle") {
    return leftItem.completedCount === rightItem.completedCount;
  }
  return false;
}

function NitroSidebarChildThreadRowView(props: NitroSidebarChildThreadRowProps) {
  const theme = useTheme();
  const m = useMessages();
  const workingIndicatorIconOnly = useAtomValue(
    preferencesAtom,
    (prefs) => prefs.workingIndicatorIconOnly,
  );
  const { item } = props;
  const { entry, highlight, isLastInParent } = item;
  const { thread, kind, status, needsAttention, isActive } = entry;
  const sidebarPane = props.sidebarPane === true;
  const cardPosition = sidebarPane ? undefined : props.cardPosition;
  const canOperate = props.canOperate !== false;

  const styles = childThemeStyles(theme);
  const cardStyles = themeCardStyles(theme);
  const tone = !sidebarPane
    ? styles.screenTone
    : highlight === "primary"
      ? styles.sidebarPrimaryTone
      : styles.sidebarTone;
  preloadChildIcons(theme, tone);

  const isReadOnlyProvider = kind === "provider-subagent";
  const statusSpec = CHILD_STATUS_BY_STATUS[status];
  const statusColor =
    tone.status ?? (statusSpec !== undefined ? statusSpec.color(theme) : tone.time);
  const iconName = kind === "side-chat" ? "bubble.left.and.bubble.right" : "robot";
  const iconColor =
    highlight === "primary"
      ? tone.foreground
      : isReadOnlyProvider
        ? tone.tertiary
        : highlight === "secondary"
          ? theme.primaryText
          : tone.muted;
  const iconOpacity = isReadOnlyProvider && highlight !== "primary" ? 0.6 : 1;
  const titleColor =
    highlight === "primary"
      ? tone.foreground
      : isReadOnlyProvider && !needsAttention && highlight !== "secondary"
        ? tone.secondary
        : tone.foreground;
  const titleWeight =
    highlight === "primary" || needsAttention
      ? "semibold"
      : highlight === "secondary"
        ? "medium"
        : "regular";
  const titleDimmed = (isActive && highlight === null) || thread.titleRegeneration != null;

  const background = sidebarPane
    ? highlight === "primary"
      ? styles.sidebarPrimaryBg
      : highlight === "secondary"
        ? styles.sidebarSecondaryBg
        : styles.sidebarBg
    : cardPosition !== undefined
      ? highlight === "primary"
        ? cardStyles.selected[cardPosition]
        : highlight === "secondary"
          ? styles.cardSecondary[cardPosition]
          : cardStyles.card[cardPosition]
      : highlight === "primary"
        ? styles.screenPrimaryBg
        : highlight === "secondary"
          ? styles.screenSecondaryBg
          : styles.screenBg;

  const menuItems = (): ReadonlyArray<MenuEntry> => {
    const entries: MenuEntry[] = [];
    if (canPerformChildThreadAction(thread, "open-panel")) {
      entries.push({
        id: MENU_ACTION_IDS.open,
        title: m(msg({ context: "verb, opens a child thread" })`Open`),
        systemImage: "arrow.up.right",
      });
    }
    if (props.onOpenMain !== undefined && canPerformChildThreadAction(thread, "open-main")) {
      entries.push({
        id: MENU_ACTION_IDS.openMain,
        title: m(msg("Open in full screen")),
        systemImage: "arrow.up.right.square",
      });
    }
    if (props.onRename !== undefined && canPerformChildThreadAction(thread, "rename")) {
      entries.push({
        id: MENU_ACTION_IDS.rename,
        title: m(msg({ context: "verb, thread action" })`Rename`),
        systemImage: "square.and.pencil",
        disabled: !canOperate,
      });
    }
    if (props.onStop !== undefined && canPerformChildThreadAction(thread, "stop")) {
      entries.push({
        id: MENU_ACTION_IDS.stop,
        title: m(msg({ context: "verb, stops a running child thread" })`Stop`),
        systemImage: "stop.fill",
        destructive: true,
        disabled: !canOperate,
      });
    }
    if (props.onArchive !== undefined && canPerformChildThreadAction(thread, "archive")) {
      entries.push({
        id: MENU_ACTION_IDS.archive,
        title: m(msg({ context: "verb, thread action" })`Archive`),
        systemImage: "archivebox",
        disabled: !canOperate,
      });
    }
    return entries;
  };

  const handleMenuSelect = (id: string) => {
    switch (id) {
      case MENU_ACTION_IDS.open:
        props.onPress(thread);
        return;
      case MENU_ACTION_IDS.openMain:
        props.onOpenMain?.(thread);
        return;
      case MENU_ACTION_IDS.rename:
        if (canOperate && canPerformChildThreadAction(thread, "rename")) {
          props.onRename?.(thread);
        }
        return;
      case MENU_ACTION_IDS.stop:
        if (canOperate && canPerformChildThreadAction(thread, "stop")) {
          props.onStop?.(thread);
        }
        return;
      case MENU_ACTION_IDS.archive:
        if (canOperate && canPerformChildThreadAction(thread, "archive")) {
          props.onArchive?.(thread);
        }
        return;
    }
  };

  const activityIso =
    statusSpec === undefined && props.timeLabel === undefined
      ? childActivityIso(thread, entry.activityTimestampMs)
      : null;

  const contentLayout = sidebarPane
    ? SIDEBAR_CONTENT_LAYOUT
    : cardPosition !== undefined
      ? GROUPED_CONTENT_LAYOUT
      : SCREEN_CONTENT_LAYOUT;

  const row = (
    <ContextMenu
      items={menuItems}
      onSelect={handleMenuSelect}
      {...(sidebarPane
        ? { layout: SIDEBAR_ROW_LAYOUT }
        : cardPosition !== undefined
          ? { layout: cardWrapperLayout(false) }
          : {})}
    >
      <Pressable onPress={() => props.onPress(thread)} style={background}>
        {highlight === "secondary" ? (
          <View
            isUserInteractionEnabled={false}
            layout={SECONDARY_ACCENT_BAR_LAYOUT}
            style={styles.accentBar}
          />
        ) : null}
        <ChildTreeConnector
          isLastInParent={isLastInParent}
          sidebarPane={sidebarPane}
          groupedCard={cardPosition !== undefined}
          theme={theme}
        />
        <View layout={contentLayout}>
          <View layout={ICON_SLOT_LAYOUT}>
            <Icon name={iconName} size={13} color={iconColor} opacity={iconOpacity} />
          </View>
          <Text
            fontSize={14}
            lineHeight={19}
            fontWeight={titleWeight}
            color={titleColor}
            numberOfLines={1}
            ellipsizeMode="tail"
            iosRenderer="core-text"
            layout={TITLE_LAYOUT}
            style={titleDimmed ? OPACITY_DIM : OPACITY_FULL}
          >
            {thread.title}
          </Text>
          <View layout={STATUS_CLUSTER_LAYOUT}>
            {statusSpec !== undefined ? (
              <>
                {statusSpec.animatedWorking === true ? (
                  <WorkingIndicatorIcon size={12} color={statusColor} />
                ) : (
                  <Icon name={statusSpec.icon} size={12} color={statusColor} />
                )}
                {statusSpec.animatedWorking === true && workingIndicatorIconOnly ? null : (
                  <Text
                    fontSize={12}
                    fontWeight="semibold"
                    color={statusColor}
                    numberOfLines={1}
                    iosRenderer="core-text"
                  >
                    {m(statusSpec.label)}
                  </Text>
                )}
              </>
            ) : props.timeLabel !== undefined ? (
              <Text fontSize={12} color={tone.time} numberOfLines={1} iosRenderer="core-text">
                {props.timeLabel}
              </Text>
            ) : activityIso !== null ? (
              <RelativeTimeText
                timestamp={activityIso}
                fontSize={12}
                color={tone.time}
                numberOfLines={1}
                iosRenderer="core-text"
              />
            ) : null}
          </View>
        </View>
        {cardPosition !== undefined && hasCardTrailingSeparator(cardPosition) ? (
          <View layout={CARD_SEPARATOR_LAYOUT} style={cardStyles.separatorBg} />
        ) : null}
      </Pressable>
    </ContextMenu>
  );

  return row;
}

function NitroSidebarChildToggleRowView(props: NitroSidebarChildToggleRowProps) {
  const theme = useTheme();
  const m = useMessages();
  const { item } = props;
  const sidebarPane = props.sidebarPane === true;
  const cardPosition = sidebarPane ? undefined : props.cardPosition;

  const styles = childThemeStyles(theme);
  const cardStyles = themeCardStyles(theme);
  const tone = sidebarPane ? styles.sidebarTone : styles.screenTone;
  preloadChildIcons(theme, tone);

  const isOverflow = item.kind === "child-overflow-toggle";
  const iconName = isOverflow
    ? item.expanded
      ? "chevron.up"
      : "chevron.down"
    : item.expanded
      ? "chevron.down"
      : "chevron.right";
  const label = isOverflow
    ? item.expanded
      ? m(msg("Show fewer"))
      : m(msg`+${{ count: item.hiddenCount }} more`)
    : (() => {
        const count = item.completedCount;
        return m(
          msg`${plural(
            { count },
            {
              one: part`${{ count }} completed subagent`,
              other: part`${{ count }} completed subagents`,
            },
          )}`,
        );
      })();

  const color = sidebarPane
    ? theme.drawerForegroundMuted
    : isOverflow && cardPosition !== undefined
      ? theme.primaryText
      : theme.muted;

  const background = sidebarPane
    ? styles.sidebarBg
    : cardPosition !== undefined
      ? cardStyles.card[cardPosition]
      : styles.screenBg;

  const contentLayout = sidebarPane
    ? SIDEBAR_CONTENT_LAYOUT
    : cardPosition !== undefined
      ? GROUPED_CONTENT_LAYOUT
      : SCREEN_CONTENT_LAYOUT;

  return (
    <View
      {...(sidebarPane
        ? { layout: SIDEBAR_ROW_LAYOUT }
        : cardPosition !== undefined
          ? { layout: cardWrapperLayout(false) }
          : {})}
    >
      <Pressable onPress={props.onPress} style={background}>
        <ChildTreeConnector
          isLastInParent={item.isLastInParent}
          sidebarPane={sidebarPane}
          groupedCard={cardPosition !== undefined}
          theme={theme}
        />
        <View layout={contentLayout}>
          <View layout={ICON_SLOT_LAYOUT}>
            <Icon name={iconName} size={11} color={color} />
          </View>
          <Text
            fontSize={13}
            lineHeight={18}
            fontWeight="medium"
            color={color}
            numberOfLines={1}
            ellipsizeMode="tail"
            iosRenderer="core-text"
            layout={TITLE_LAYOUT}
          >
            {label}
          </Text>
        </View>
        {cardPosition !== undefined && hasCardTrailingSeparator(cardPosition) ? (
          <View layout={CARD_SEPARATOR_LAYOUT} style={cardStyles.separatorBg} />
        ) : null}
      </Pressable>
    </View>
  );
}

export const NitroSidebarChildThreadRow = memo(
  NitroSidebarChildThreadRowView,
  nitroSidebarChildThreadRowsEqual,
);

export const NitroSidebarChildToggleRow = memo(
  NitroSidebarChildToggleRowView,
  nitroSidebarChildToggleRowsEqual,
);
