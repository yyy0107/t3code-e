import { resolveBrowserAddressEdit } from "@t3tools/client-runtime/browser-address-edit";
import { isDarkThemeColor, themeColorWithAlpha } from "@t3tools/shared/mobileTheme";
import { msg } from "gt-i18n";
import type { ReactNode } from "react";
import { Platform } from "nitro-ui-core";
import { LiquidGlassView } from "nitro-ui-glass";
import { Text, TextInput, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import { Icon } from "../../ui/Icon.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { useBottomInset } from "../../ui/bottomInsets.ts";
import { useSafeArea } from "../../ui/safeArea.ts";
import { useTheme } from "../../ui/theme.ts";

const ROW_HEIGHT = 56;
const FIELD_HEIGHT = 44;
const ROUND_BUTTON = 40;

export type BrowserBarProps = {
  readonly url: string;
  readonly editable: boolean;
  readonly canGoBack: boolean;
  readonly onClose: () => void;
  readonly onBack: () => void;
  readonly onReload: () => void;
  readonly onSubmit: (value: string) => void;
  readonly trailing?: ReactNode;
  /** The page's theme or background color; the app's sheet color until the page reports one. */
  readonly pageColor?: string | null;
};

/**
 * apps/mobile's BrowserChrome for a full-screen browser: Safari's bar above the page, tinted by
 * `pageColor`, with round glass controls and the address in a glass capsule. The RN app's bar
 * also shrinks to a host pill while the page scrolls down; here it stays expanded.
 */
export function BrowserChrome(props: {
  readonly bar: BrowserBarProps;
  readonly children: ReactNode;
}) {
  const insets = useSafeArea("top", "left", "right");
  const bottomInset = useBottomInset();
  const theme = useTheme();
  const surface = props.bar.pageColor || theme.sheetSolid;
  return (
    <View
      layout={{ flex: 1, paddingLeft: insets.left, paddingRight: insets.right }}
      style={{ background: surface }}
    >
      <BrowserBar {...props.bar} surface={surface} topInset={insets.top} />
      <View layout={{ flex: 1, paddingBottom: bottomInset }}>{props.children}</View>
    </View>
  );
}

function BrowserBar(
  props: BrowserBarProps & { readonly surface: string; readonly topInset: number },
) {
  const m = useMessages();
  const dark = isDarkThemeColor(props.surface);
  const ink = dark ? "#ffffff" : "#000000";
  const scheme = dark ? "dark" : "light";
  return (
    <View
      layout={{
        paddingTop: props.topInset,
        height: props.topInset + ROW_HEIGHT,
        flexDirection: "row",
        alignItems: "center",
        gap: 8,
        paddingLeft: 12,
        paddingRight: 12,
      }}
      style={{ background: props.surface }}
    >
      <RoundButton icon="xmark" ink={ink} scheme={scheme} onPress={props.onClose} />
      {props.canGoBack ? (
        <RoundButton icon="chevron.left" ink={ink} scheme={scheme} onPress={props.onBack} />
      ) : null}
      <BrowserGlassPill
        cornerRadius={FIELD_HEIGHT / 2}
        scheme={scheme}
        layout={{
          flex: 1,
          minWidth: 0,
          height: FIELD_HEIGHT,
          flexDirection: "row",
          alignItems: "center",
          paddingLeft: 14,
        }}
      >
        {props.editable ? (
          <TextInput
            // A new page resets what the field shows; typing keeps its draft until then.
            key={props.url}
            multiline
            defaultValue={props.url}
            placeholder={m(msg("Enter a URL"))}
            // Return submits instead of adding a line; pasted line breaks are stripped.
            onBeforeTextChange={(edit) => {
              const result = resolveBrowserAddressEdit(edit);
              if (result.submit !== null) props.onSubmit(result.submit);
              return result.nextText;
            }}
            layout={{ flex: 1, height: FIELD_HEIGHT, paddingTop: 12, paddingBottom: 10 }}
          />
        ) : (
          <Text
            fontSize={15}
            color={themeColorWithAlpha(ink, props.url ? 0.85 : 0.45)}
            numberOfLines={1}
            iosRenderer="label"
            layout={{ flex: 1 }}
          >
            {hostOf(props.url) || m(msg("Enter a URL"))}
          </Text>
        )}
        <Pressable
          onPress={() => {
            if (props.editable) props.onReload();
          }}
          layout={{
            width: 36,
            height: FIELD_HEIGHT,
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          <Icon
            name="arrow.clockwise"
            size={16}
            color={themeColorWithAlpha(ink, props.editable ? 0.85 : 0.35)}
          />
        </Pressable>
      </BrowserGlassPill>
      {props.trailing}
    </View>
  );
}

function BrowserGlassPill(props: {
  readonly cornerRadius: number;
  readonly scheme: "light" | "dark";
  readonly layout: React.ComponentProps<typeof View>["layout"];
  readonly children: ReactNode;
}) {
  if (Platform.OS === "android") {
    const dark = props.scheme === "dark";
    return (
      <View
        layout={{ ...props.layout, borderWidth: 1 }}
        style={{
          cornerRadius: props.cornerRadius,
          background: {
            type: "linear-gradient",
            colors: dark
              ? ["rgba(50, 50, 56, 0.88)", "rgba(32, 32, 38, 0.82)"]
              : ["rgba(255, 255, 255, 0.90)", "rgba(242, 242, 247, 0.84)"],
            locations: [0, 1],
            start: { x: 0.5, y: 0 },
            end: { x: 0.5, y: 1 },
          },
          borderColor: dark ? "rgba(255, 255, 255, 0.22)" : "rgba(255, 255, 255, 0.85)",
        }}
      >
        {props.children}
      </View>
    );
  }
  return (
    <LiquidGlassView
      interactive
      colorScheme={props.scheme}
      style={{ cornerRadius: props.cornerRadius }}
      layout={props.layout}
    >
      {props.children}
    </LiquidGlassView>
  );
}

/** A round glass control in the bar, such as close, back, tabs or the tab's menu. */
export function RoundButton(props: {
  readonly icon: string;
  readonly ink: string;
  readonly scheme: "light" | "dark";
  readonly onPress?: () => void;
  readonly children?: ReactNode;
}) {
  const content = (
    <BrowserGlassPill
      cornerRadius={ROUND_BUTTON / 2}
      scheme={props.scheme}
      layout={{
        width: ROUND_BUTTON,
        height: ROUND_BUTTON,
        alignItems: "center",
        justifyContent: "center",
      }}
    >
      <Icon name={props.icon} size={17} color={props.ink} />
      {props.children}
    </BrowserGlassPill>
  );
  return props.onPress ? <Pressable onPress={props.onPress}>{content}</Pressable> : content;
}

/** The ink a control on `surface` draws with. */
export function browserInk(surface: string) {
  const dark = isDarkThemeColor(surface);
  return {
    ink: dark ? "#ffffff" : "#000000",
    scheme: dark ? ("dark" as const) : ("light" as const),
  };
}

function hostOf(value: string): string {
  try {
    return new URL(value).host;
  } catch {
    return value;
  }
}
