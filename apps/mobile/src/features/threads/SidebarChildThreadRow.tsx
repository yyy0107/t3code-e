import { useAtomValue } from "@effect/atom-react";
import { canPerformChildThreadAction } from "@t3tools/client-runtime/sidebar-child-selection";
import type { SidebarChildThreadEntry } from "@t3tools/client-runtime/state/sidebar-child-threads";
import type { ThreadListChildRowItem } from "@t3tools/client-runtime/state/thread-list-child-rows";
import type { ThreadListStatus } from "@t3tools/client-runtime/state/thread-list";
import type { MenuAction } from "@react-native-menu/menu";
import * as Haptics from "expo-haptics";
import { msg, part, plural, useGT, useMessages, type Msg } from "gt-react-native";
import { memo, useMemo } from "react";
import { Platform, Pressable, View, type AccessibilityActionEvent } from "react-native";

import { RelativeTime } from "../../components/RelativeTime";
import { SymbolView, type AppSymbolName } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Menu } from "../../components/ui/Menu";
import { RowPressable } from "../../components/ui/RowPressable";
import { useControlTheme } from "../../components/ui/useControlTheme";
import { WorkingIndicatorIcon } from "../../components/ui/WorkingIndicatorIcon";
import { cn } from "../../lib/cn";
import { workingIndicatorIconOnlyAtom } from "../../state/preferences";
import {
  selectedThreadRowColors,
  THREAD_LIST_FOLDER_ROW_CONTENT_CLASS_NAME,
  THREAD_LIST_GROUP_INSETS,
  THREAD_LIST_GROUP_RAIL_LIGHT_OPACITY,
  THREAD_LIST_SIDEBAR_ROW_STYLE,
} from "./thread-list-row-appearance";

export type SidebarChildThreadRowItem = Extract<
  ThreadListChildRowItem,
  { readonly kind: "child-thread" }
>;

export type SidebarChildToggleRowItem = Extract<
  ThreadListChildRowItem,
  { readonly kind: "child-overflow-toggle" | "child-completed-toggle" }
>;

export interface SidebarChildThreadRowProps {
  readonly item: SidebarChildThreadRowItem;
  readonly pane?: "screen" | "sidebar";
  readonly timeLabel?: string;
  readonly canOperateThread?: boolean;
  readonly onPress: (entry: SidebarChildThreadEntry) => void;
  readonly onOpenFullScreen?: (entry: SidebarChildThreadEntry) => void;
  readonly onRename?: (entry: SidebarChildThreadEntry) => void;
  readonly onStop?: (entry: SidebarChildThreadEntry) => void;
  readonly onArchive?: (entry: SidebarChildThreadEntry) => void;
}

export interface SidebarChildToggleRowProps {
  readonly item: SidebarChildToggleRowItem;
  readonly pane?: "screen" | "sidebar";
  readonly onPress: (item: SidebarChildToggleRowItem) => void;
}

export interface ParentChildCollapseToggleProps {
  readonly collapsed: boolean;
  readonly childCount: number;
  readonly selected?: boolean;
  readonly pane?: "screen" | "sidebar";
  readonly onPress: () => void;
}

interface ChildStatusBadgeSpec {
  readonly label: string | Msg;
  readonly icon: AppSymbolName;
  readonly className: string;
  readonly iconTintClassName: string;
  readonly animatedWorking?: boolean;
}

const CHILD_STATUS_BADGE_BY_STATUS: Partial<Record<ThreadListStatus, ChildStatusBadgeSpec>> = {
  approval: {
    label: msg({ context: "thread status, waiting for approval" })`Approval`,
    icon: "exclamationmark.shield.fill",
    className: "text-warning-foreground",
    iconTintClassName: "accent-warning-foreground",
  },
  input: {
    label: msg({ context: "thread status, waiting for user input" })`Input`,
    icon: "questionmark.circle.fill",
    className: "text-adaptive-indigo-600-300",
    iconTintClassName: "accent-adaptive-indigo-600-300",
  },
  action: {
    label: msg({
      context: "thread status, the agent waits until the user does something outside the thread",
    })`Needs you`,
    icon: "person.crop.circle.badge.exclamationmark.fill",
    className: "text-adaptive-indigo-600-300",
    iconTintClassName: "accent-adaptive-indigo-600-300",
  },
  request: {
    label: msg({ context: "thread status, a guest request is waiting" })`Request`,
    icon: "person.fill",
    className: "text-adaptive-fuchsia-600-300",
    iconTintClassName: "accent-adaptive-fuchsia-600-300",
  },
  preparing: {
    label: msg({ context: "thread status, its workspace is being set up" })`Setting up`,
    icon: "circle.dashed",
    className: "text-adaptive-sky-600-400",
    iconTintClassName: "accent-adaptive-sky-600-400",
    animatedWorking: true,
  },
  working: {
    label: msg({ context: "thread status" })`Working`,
    icon: "circle.dashed",
    className: "text-adaptive-sky-600-400",
    iconTintClassName: "accent-adaptive-sky-600-400",
    animatedWorking: true,
  },
  waiting: {
    label: msg({ context: "thread status" })`Waiting`,
    icon: "circle.dashed.inset.filled",
    className: "text-foreground-muted",
    iconTintClassName: "accent-foreground-muted",
  },
  failed: {
    label: msg({ context: "thread status" })`Failed`,
    icon: "exclamationmark.circle.fill",
    className: "text-danger-foreground",
    iconTintClassName: "accent-danger-foreground",
  },
  limited: {
    label: msg({ context: "thread status, usage limit reached" })`Limited`,
    icon: "exclamationmark.circle.fill",
    className: "text-warning-foreground",
    iconTintClassName: "accent-warning-foreground",
  },
};

const CHILD_TREE_ELBOW_WIDTH = 8;
const CHILD_TREE_RADIUS = 4;
// Match Android Tabler glyph optical fill against SF Symbols.
const STATUS_ICON_SIZE = Platform.OS === "android" ? (12 * 24) / 20 : 12;

const CHILD_MENU_ACTION_IDS = {
  open: "child:open",
  openFullScreen: "child:open-full-screen",
  rename: "child:rename",
  stop: "child:stop",
  archive: "child:archive",
} as const;

function ChildTreeConnector(props: {
  readonly isLastInParent: boolean;
  readonly highlighted: boolean;
  readonly sidebarPane: boolean;
}) {
  const { colorScheme } = useControlTheme();
  const color = props.sidebarPane ? "border-drawer-foreground" : "border-foreground";
  const opacity =
    colorScheme === "dark" ? { idle: 0.2, active: 0.4 } : THREAD_LIST_GROUP_RAIL_LIGHT_OPACITY;
  return (
    <View
      pointerEvents="none"
      importantForAccessibility="no-hide-descendants"
      accessibilityElementsHidden
      className={props.sidebarPane ? undefined : THREAD_LIST_GROUP_INSETS.railClassName}
      style={{
        position: "absolute",
        ...(props.sidebarPane ? { left: THREAD_LIST_SIDEBAR_ROW_STYLE.paddingHorizontal } : {}),
        marginLeft: 6,
        top: 0,
        bottom: 0,
        width: CHILD_TREE_ELBOW_WIDTH,
        opacity: props.highlighted ? opacity.active : opacity.idle,
      }}
    >
      {props.isLastInParent ? null : (
        <View
          className={color}
          style={{
            position: "absolute",
            left: 0,
            top: "50%",
            marginTop: -CHILD_TREE_RADIUS,
            bottom: 0,
            borderLeftWidth: 1,
          }}
        />
      )}
      <View
        className={color}
        style={{
          position: "absolute",
          left: 0,
          top: 0,
          width: CHILD_TREE_ELBOW_WIDTH,
          height: "50%",
          borderLeftWidth: 1,
          borderBottomWidth: 1,
          borderBottomLeftRadius: CHILD_TREE_RADIUS,
        }}
      />
    </View>
  );
}

function ChildStatusIndicator(props: {
  readonly status: ThreadListStatus;
  readonly primarySelected: boolean;
}) {
  const m = useMessages();
  const workingIndicatorIconOnly = useAtomValue(workingIndicatorIconOnlyAtom);
  const spec = CHILD_STATUS_BADGE_BY_STATUS[props.status];
  if (!spec) return null;

  const hideLabel = Boolean(spec.animatedWorking) && workingIndicatorIconOnly;
  const colorClassName = props.primarySelected
    ? selectedThreadRowColors.foregroundClassName
    : spec.className;
  const tintColorClassName = props.primarySelected
    ? selectedThreadRowColors.iconTintClassName
    : spec.iconTintClassName;

  return (
    <View className="shrink-0 flex-row items-center gap-1">
      {spec.animatedWorking ? (
        <WorkingIndicatorIcon
          size={STATUS_ICON_SIZE}
          colorClassName={colorClassName}
          tintColorClassName={tintColorClassName}
        />
      ) : (
        <SymbolView
          name={spec.icon}
          size={STATUS_ICON_SIZE}
          tintColorClassName={tintColorClassName}
          type="monochrome"
          weight="semibold"
        />
      )}
      {hideLabel ? null : (
        <Text className={cn("text-xs font-t3-bold", colorClassName)} numberOfLines={1}>
          {m(spec.label)}
        </Text>
      )}
    </View>
  );
}

export const SidebarChildThreadRow = memo(function SidebarChildThreadRow(
  props: SidebarChildThreadRowProps,
) {
  const gt = useGT();
  const m = useMessages();
  const { item, onPress, onOpenFullScreen, onRename, onStop, onArchive } = props;
  const { entry, highlight, isLastInParent } = item;
  const { thread, kind, status } = entry;

  const sidebarPane = props.pane === "sidebar";
  const isPrimary = highlight === "primary";
  const isSecondary = highlight === "secondary";
  const isReadOnlyProviderSubagent = kind === "provider-subagent";
  const canOperate = props.canOperateThread !== false;

  const foregroundClassName = sidebarPane ? "text-drawer-foreground" : "text-foreground";
  const mutedForegroundClassName = sidebarPane
    ? "text-drawer-foreground-muted"
    : "text-foreground-muted";
  const tertiaryForegroundClassName = sidebarPane
    ? "text-drawer-foreground-muted"
    : "text-foreground-tertiary";
  const mutedIconTintClassName = sidebarPane
    ? "accent-drawer-foreground-muted"
    : "accent-foreground-muted";
  const tertiaryIconTintClassName = sidebarPane
    ? "accent-drawer-foreground-muted"
    : "accent-foreground-tertiary";
  const interactionClassName = sidebarPane ? "bg-thread-hover" : "bg-row-hover";

  const fallbackTitle = kind === "side-chat" ? gt`Side chat` : gt`Subagent`;
  const title = thread.title.trim() || fallbackTitle;
  const statusSpec = CHILD_STATUS_BADGE_BY_STATUS[status];
  const showStatus = statusSpec !== undefined && (entry.needsAttention || entry.isActive);
  const activityTimestamp =
    entry.activityTimestampMs > 0
      ? new Date(entry.activityTimestampMs).toISOString()
      : thread.createdAt;

  const kindLabel =
    kind === "side-chat"
      ? gt`Side chat`
      : kind === "provider-subagent"
        ? gt`Read-only provider subagent`
        : gt`Subagent`;
  const statusAccessibilityText = showStatus ? m(statusSpec.label) : undefined;
  const accessibilityLabel = [
    kindLabel,
    title,
    ...(statusAccessibilityText ? [statusAccessibilityText] : []),
    ...(isSecondary ? [gt`Open in inspector`] : []),
  ].join(", ");

  const menuActions = useMemo<MenuAction[]>(() => {
    const actions: MenuAction[] = [];
    if (canPerformChildThreadAction(thread, "open-panel")) {
      actions.push({
        id: CHILD_MENU_ACTION_IDS.open,
        title: gt({ context: "verb, opens a child thread" })`Open`,
        image: "arrow.up.right",
      });
    }
    if (onOpenFullScreen && canPerformChildThreadAction(thread, "open-main")) {
      actions.push({
        id: CHILD_MENU_ACTION_IDS.openFullScreen,
        title: gt`Open full screen`,
        image: "arrow.up.left.and.arrow.down.right",
      });
    }
    if (canOperate && onRename && canPerformChildThreadAction(thread, "rename")) {
      actions.push({
        id: CHILD_MENU_ACTION_IDS.rename,
        title: gt({ context: "verb, thread action" })`Rename`,
        image: "square.and.pencil",
      });
    }
    if (canOperate && onStop && canPerformChildThreadAction(thread, "stop")) {
      actions.push({
        id: CHILD_MENU_ACTION_IDS.stop,
        title: gt({ context: "verb, stops a running agent or thread" })`Stop`,
        image: "stop.fill",
        attributes: { destructive: true },
      });
    }
    if (canOperate && onArchive && canPerformChildThreadAction(thread, "archive")) {
      actions.push({
        id: CHILD_MENU_ACTION_IDS.archive,
        title: gt({ context: "verb, thread action" })`Archive`,
        image: "archivebox",
      });
    }
    return actions;
  }, [canOperate, gt, onArchive, onOpenFullScreen, onRename, onStop, thread]);

  const handleActionId = (actionId: string) => {
    switch (actionId) {
      case CHILD_MENU_ACTION_IDS.open:
        onPress(entry);
        return;
      case CHILD_MENU_ACTION_IDS.openFullScreen:
        onOpenFullScreen?.(entry);
        return;
      case CHILD_MENU_ACTION_IDS.rename:
        onRename?.(entry);
        return;
      case CHILD_MENU_ACTION_IDS.stop:
        onStop?.(entry);
        return;
      case CHILD_MENU_ACTION_IDS.archive:
        onArchive?.(entry);
        return;
    }
  };

  const accessibilityActions = useMemo(
    () => menuActions.map((action) => ({ name: action.id ?? "", label: action.title })),
    [menuActions],
  );
  const handleAccessibilityAction = (event: AccessibilityActionEvent) => {
    handleActionId(event.nativeEvent.actionName);
  };

  const containerClassName = cn(
    "overflow-hidden",
    sidebarPane
      ? "rounded-xl android:mx-2 android:rounded-[20px]"
      : "android:mx-2 android:rounded-[20px]",
  );
  const surfaceClassName = cn(
    sidebarPane ? "rounded-xl android:rounded-[20px]" : "android:rounded-[20px]",
    isPrimary ? "bg-thread-selected" : sidebarPane ? "bg-drawer" : "bg-screen",
  );

  const typeIconName: AppSymbolName =
    kind === "side-chat" ? "bubble.left.and.bubble.right" : "robot";
  const typeIconTintClassName = isPrimary
    ? isReadOnlyProviderSubagent
      ? selectedThreadRowColors.mutedIconTintClassName
      : selectedThreadRowColors.iconTintClassName
    : isReadOnlyProviderSubagent
      ? tertiaryIconTintClassName
      : mutedIconTintClassName;
  const titleColorClassName = isPrimary
    ? selectedThreadRowColors.foregroundClassName
    : isSecondary
      ? foregroundClassName
      : isReadOnlyProviderSubagent
        ? mutedForegroundClassName
        : foregroundClassName;

  const row = (
    <RowPressable
      accessibilityActions={accessibilityActions}
      accessibilityHint={gt`Opens the thread`}
      accessibilityLabel={accessibilityLabel}
      accessibilityRole="button"
      accessibilityState={{ selected: isPrimary || isSecondary }}
      className={surfaceClassName}
      interactionClassName={interactionClassName}
      interactionOpacity={isPrimary ? 0 : 1}
      onAccessibilityAction={handleAccessibilityAction}
      onPress={() => onPress(entry)}
    >
      <ChildTreeConnector
        isLastInParent={isLastInParent}
        highlighted={isPrimary || isSecondary}
        sidebarPane={sidebarPane}
      />
      <View
        className={cn(
          "min-h-[38px] flex-row items-center gap-2 py-1.5 android:min-h-[40px]",
          sidebarPane ? "pl-[34px] pr-3" : THREAD_LIST_FOLDER_ROW_CONTENT_CLASS_NAME,
        )}
      >
        <View className={cn("shrink-0", isReadOnlyProviderSubagent && !isPrimary && "opacity-60")}>
          <SymbolView
            name={typeIconName}
            size={13}
            tintColorClassName={typeIconTintClassName}
            type="monochrome"
          />
        </View>
        <Text
          numberOfLines={1}
          className={cn(
            "min-w-0 flex-1 text-sm",
            (isPrimary || isSecondary || entry.needsAttention) && "font-t3-medium",
            titleColorClassName,
            isReadOnlyProviderSubagent && !isPrimary && !isSecondary && "opacity-80",
          )}
        >
          {title}
        </Text>
        {showStatus ? (
          <ChildStatusIndicator status={status} primarySelected={isPrimary} />
        ) : (
          <Text
            numberOfLines={1}
            className={cn(
              "shrink-0 text-xs tabular-nums",
              isPrimary
                ? selectedThreadRowColors.mutedForegroundClassName
                : tertiaryForegroundClassName,
            )}
          >
            {props.timeLabel ?? <RelativeTime timestamp={activityTimestamp} />}
          </Text>
        )}
      </View>
    </RowPressable>
  );

  return (
    <View className={containerClassName}>
      {menuActions.length > 0 ? (
        <Menu
          accessibilityActions={accessibilityActions}
          accessibilityLabel={accessibilityLabel}
          actions={menuActions}
          onAccessibilityAction={handleAccessibilityAction}
          onPressAction={({ nativeEvent }) => handleActionId(nativeEvent.event)}
          shouldOpenOnLongPress
          title={title}
        >
          {row}
        </Menu>
      ) : (
        row
      )}
    </View>
  );
});

export const SidebarChildToggleRow = memo(function SidebarChildToggleRow(
  props: SidebarChildToggleRowProps,
) {
  const gt = useGT();
  const { item, onPress } = props;
  const sidebarPane = props.pane === "sidebar";
  const mutedForegroundClassName = sidebarPane
    ? "text-drawer-foreground-muted"
    : "text-foreground-muted";
  const mutedIconTintClassName = sidebarPane
    ? "accent-drawer-foreground-muted"
    : "accent-foreground-muted";
  const interactionClassName = sidebarPane ? "bg-thread-hover" : "bg-row-hover";
  const containerClassName = cn(
    "overflow-hidden",
    sidebarPane
      ? "rounded-xl android:mx-2 android:rounded-[20px]"
      : "android:mx-2 android:rounded-[20px]",
  );
  const surfaceClassName = cn(
    sidebarPane
      ? "rounded-xl bg-drawer android:rounded-[20px]"
      : "bg-screen android:rounded-[20px]",
  );

  const isCompletedToggle = item.kind === "child-completed-toggle";
  const label = isCompletedToggle
    ? gt`${plural(
        { count: item.completedCount },
        {
          one: part`${{ count: item.completedCount }} completed subagent`,
          other: part`${{ count: item.completedCount }} completed subagents`,
        },
      )}`
    : item.expanded
      ? gt`Show fewer`
      : gt`${plural(
          { count: item.hiddenCount },
          {
            one: part`+${{ count: item.hiddenCount }} more`,
            other: part`+${{ count: item.hiddenCount }} more`,
          },
        )}`;
  const iconName: AppSymbolName = isCompletedToggle
    ? item.expanded
      ? "chevron.down"
      : "chevron.right"
    : item.expanded
      ? "chevron.up"
      : "chevron.down";

  return (
    <View className={containerClassName}>
      <RowPressable
        accessibilityLabel={label}
        accessibilityRole="button"
        accessibilityState={{ expanded: item.expanded }}
        className={surfaceClassName}
        hitSlop={4}
        interactionClassName={interactionClassName}
        onPress={() => {
          void Haptics.selectionAsync();
          onPress(item);
        }}
      >
        <ChildTreeConnector
          isLastInParent={item.isLastInParent}
          highlighted={false}
          sidebarPane={sidebarPane}
        />
        <View
          className={cn(
            "min-h-[40px] flex-row items-center gap-1.5 py-2 android:min-h-[44px]",
            sidebarPane ? "pl-[34px] pr-3" : THREAD_LIST_FOLDER_ROW_CONTENT_CLASS_NAME,
          )}
        >
          <SymbolView
            name={iconName}
            size={11}
            tintColorClassName={mutedIconTintClassName}
            type="monochrome"
          />
          <Text
            numberOfLines={1}
            className={cn("min-w-0 flex-1 text-xs", mutedForegroundClassName)}
          >
            {label}
          </Text>
        </View>
      </RowPressable>
    </View>
  );
});

export const ParentChildCollapseToggle = memo(function ParentChildCollapseToggle(
  props: ParentChildCollapseToggleProps,
) {
  const gt = useGT();
  const { collapsed, childCount, selected = false, onPress } = props;
  const sidebarPane = props.pane === "sidebar";
  const tintColorClassName = selected
    ? selectedThreadRowColors.mutedIconTintClassName
    : sidebarPane
      ? "accent-drawer-foreground-muted"
      : "accent-foreground-muted";
  const accessibilityLabel = collapsed
    ? gt`${plural(
        { count: childCount },
        {
          one: part`Expand ${{ count: childCount }} child thread`,
          other: part`Expand ${{ count: childCount }} child threads`,
        },
      )}`
    : gt`${plural(
        { count: childCount },
        {
          one: part`Collapse ${{ count: childCount }} child thread`,
          other: part`Collapse ${{ count: childCount }} child threads`,
        },
      )}`;

  return (
    <Pressable
      accessibilityLabel={accessibilityLabel}
      accessibilityRole="button"
      accessibilityState={{ expanded: !collapsed }}
      className="h-7 w-5 shrink-0 items-center justify-center"
      hitSlop={{ top: 10, bottom: 10, left: 10, right: 8 }}
      onPress={(event) => {
        event.stopPropagation();
        void Haptics.selectionAsync();
        onPress();
      }}
      style={({ pressed }) => ({
        opacity: pressed ? 0.5 : collapsed ? 1 : selected ? 0.8 : 0.55,
      })}
    >
      <SymbolView
        name={collapsed ? "chevron.right" : "chevron.down"}
        size={11}
        tintColorClassName={tintColorClassName}
        type="monochrome"
      />
    </Pressable>
  );
});

export const ParentChildBranchStem = memo(function ParentChildBranchStem(props: {
  readonly indented: boolean;
  readonly selected?: boolean | undefined;
  readonly pane?: "screen" | "sidebar" | undefined;
}) {
  const { colorScheme } = useControlTheme();
  const sidebarPane = props.pane === "sidebar";
  const color = sidebarPane ? "border-drawer-foreground" : "border-foreground";
  const opacity =
    colorScheme === "dark" ? { idle: 0.2, active: 0.4 } : THREAD_LIST_GROUP_RAIL_LIGHT_OPACITY;

  return (
    <View
      pointerEvents="none"
      importantForAccessibility="no-hide-descendants"
      accessibilityElementsHidden
      className={sidebarPane ? undefined : THREAD_LIST_GROUP_INSETS.railClassName}
      style={{
        position: "absolute",
        ...(sidebarPane ? { left: THREAD_LIST_SIDEBAR_ROW_STYLE.paddingHorizontal } : {}),
        marginLeft: 6,
        bottom: 0,
        ...(props.indented ? { top: "50%", width: CHILD_TREE_ELBOW_WIDTH } : { height: 6 }),
        opacity: props.selected ? opacity.active : opacity.idle,
      }}
    >
      <View
        className={color}
        style={
          props.indented
            ? {
                position: "absolute",
                left: 0,
                top: 0,
                bottom: 0,
                width: CHILD_TREE_ELBOW_WIDTH,
                borderLeftWidth: 1,
                borderTopWidth: 1,
                borderTopLeftRadius: CHILD_TREE_RADIUS,
              }
            : {
                position: "absolute",
                left: 0,
                top: 0,
                bottom: 0,
                borderLeftWidth: 1,
              }
        }
      />
    </View>
  );
});
