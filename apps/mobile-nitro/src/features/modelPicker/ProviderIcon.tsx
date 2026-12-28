import {
  normalizeProviderAccentColor,
  providerAccentForegroundColor,
  providerInstanceInitials,
  providerInstanceTabMetrics,
} from "@t3tools/client-runtime/state/provider-instance-display";
import { resolveOfficialAcpRegistryIconUrl } from "@t3tools/contracts/acpRegistry";
import { memo, useSyncExternalStore } from "react";
import { Image, type ImageStyleProps, Text, View } from "nitro-ui-renderer";
import type { Image as NativeImage } from "nitro-ui-renderer/hybrids";

import { Icon } from "../../ui/Icon.tsx";
import { imageLoaderFor, svgImageLoaderFor } from "../../ui/RemoteImage.tsx";
import { useTheme } from "../../ui/theme.ts";
import { providerIcons } from "./icons/index.ts";

const boxLayoutBySize = new Map<number, { readonly width: number; readonly height: number }>();
function boxLayout(size: number) {
  let layout = boxLayoutBySize.get(size);
  if (layout === undefined) {
    layout = { width: size, height: size };
    boxLayoutBySize.set(size, layout);
  }
  return layout;
}

const OPACITY_STYLE_06 = { opacity: 0.6 } as const;
const OPACITY_STYLE_03 = { opacity: 0.3 } as const;
const acpStyleCache = new Map<string, ImageStyleProps>();

const DRIVER_ALIASES: Record<string, string> = {
  antigravity: "antigravity",
  claude: "claudeAgent",
  openai: "codex",
  xai: "grok",
};

function resolveBundledProviderIcon(driver: string) {
  const direct = providerIcons[driver];
  if (direct !== undefined) return direct;
  const trimmed = driver.trim();
  const alias = DRIVER_ALIASES[trimmed.toLowerCase()];
  return alias === undefined ? providerIcons[trimmed] : providerIcons[alias];
}

function isSvgIconUrl(url: string): boolean {
  try {
    return new URL(url).pathname.toLowerCase().endsWith(".svg");
  } catch {
    return false;
  }
}

function acpImageStyle(tintColor: string, opacity?: number): ImageStyleProps {
  const key = opacity === undefined || opacity === 1 ? tintColor : `${tintColor}@${opacity}`;
  let style = acpStyleCache.get(key);
  if (style === undefined) {
    if (acpStyleCache.size > 32) acpStyleCache.clear();
    style = opacity === undefined || opacity === 1 ? { tintColor } : { tintColor, opacity };
    acpStyleCache.set(key, style);
  }
  return style;
}

const MAX_ACP_ICON_STORES = 64;
const ACP_ICON_RETRY_MS = 15_000;

interface AcpIconStore {
  readonly subscribe: (listener: () => void) => () => void;
  readonly getSnapshot: () => NativeImage | null;
}

const acpIconStores = new Map<string, AcpIconStore>();

/**
 * Resolves a remote ACP registry icon to a ready native image while letting callers show the
 * bundled ACP mark immediately and on transient download failures instead of a blank box.
 */
function acpIconStoreFor(url: string, pixelSize: number): AcpIconStore {
  const key = `${pixelSize}:${url}`;
  const existing = acpIconStores.get(key);
  if (existing !== undefined) return existing;
  if (acpIconStores.size >= MAX_ACP_ICON_STORES) {
    acpIconStores.delete(acpIconStores.keys().next().value!);
  }
  const loader = isSvgIconUrl(url) ? svgImageLoaderFor(url, pixelSize) : imageLoaderFor(url);
  let resolved: NativeImage | null = null;
  let inFlight = false;
  let failedAt = 0;
  const listeners = new Set<() => void>();

  const ensureLoaded = () => {
    if (resolved !== null || inFlight) return;
    if (failedAt > 0 && Date.now() - failedAt < ACP_ICON_RETRY_MS) return;
    inFlight = true;
    void loader.loadImage().then(
      (image) => {
        inFlight = false;
        failedAt = 0;
        resolved = image;
        for (const listener of listeners) listener();
      },
      () => {
        inFlight = false;
        failedAt = Date.now();
      },
    );
  };

  const store: AcpIconStore = {
    subscribe: (listener) => {
      listeners.add(listener);
      ensureLoaded();
      return () => {
        listeners.delete(listener);
      };
    },
    getSnapshot: () => resolved,
  };
  ensureLoaded();
  acpIconStores.set(key, store);
  return store;
}

function AcpRegistryIcon(props: {
  readonly url: string;
  readonly size: number;
  readonly opacity?: number;
}) {
  const theme = useTheme();
  const pixelSize = Math.max(48, Math.round(props.size * 3));
  const store = acpIconStoreFor(props.url, pixelSize);
  const resolved = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
  const sizeLayout = boxLayout(props.size);
  if (resolved === null) {
    const fallback = providerIcons.acpRegistry;
    if (fallback === undefined) {
      return <Icon name="cpu" size={props.size} color={theme.secondary} opacity={props.opacity} />;
    }
    const opacityStyle =
      props.opacity === undefined || props.opacity === 1
        ? undefined
        : props.opacity === 0.6
          ? OPACITY_STYLE_06
          : props.opacity === 0.3
            ? OPACITY_STYLE_03
            : { opacity: props.opacity };
    return (
      <Image
        image={fallback[theme.appearance]}
        resizeMode="contain"
        layout={sizeLayout}
        {...(opacityStyle === undefined ? {} : { style: opacityStyle })}
      />
    );
  }
  return (
    <Image
      image={resolved}
      resizeMode="contain"
      layout={sizeLayout}
      style={acpImageStyle(theme.foreground, props.opacity)}
    />
  );
}

/**
 * The provider's mark from scripts/provider-icons.ts; drivers without one get a neutral glyph. An
 * ACP registry agent shows its official icon in the text color, as apps/mobile tints it.
 */
export const ProviderIcon = memo(function ProviderIcon(props: {
  readonly driver: string;
  readonly size: number;
  readonly iconUrl?: string | null | undefined;
  readonly opacity?: number;
}) {
  const theme = useTheme();
  const sizeLayout = boxLayout(props.size);
  const opacityStyle =
    props.opacity === undefined || props.opacity === 1
      ? undefined
      : props.opacity === 0.6
        ? OPACITY_STYLE_06
        : props.opacity === 0.3
          ? OPACITY_STYLE_03
          : { opacity: props.opacity };
  const acpIconUrl =
    props.driver === "acpRegistry" ? resolveOfficialAcpRegistryIconUrl(props.iconUrl) : null;
  if (acpIconUrl !== null) {
    return <AcpRegistryIcon url={acpIconUrl} size={props.size} opacity={props.opacity} />;
  }
  const icon = resolveBundledProviderIcon(props.driver);
  if (icon === undefined) {
    return <Icon name="cpu" size={props.size} color={theme.secondary} opacity={props.opacity} />;
  }
  return (
    <Image
      image={icon[theme.appearance]}
      resizeMode="contain"
      layout={sizeLayout}
      {...(opacityStyle === undefined ? {} : { style: opacityStyle })}
    />
  );
});

/**
 * apps/mobile's ProviderInstanceIcon: the provider's mark, with the instance's initials in its
 * accent color when several instances of a driver could be confused.
 */
export const ProviderInstanceIcon = memo(function ProviderInstanceIcon(props: {
  readonly driver: string;
  readonly size: number;
  readonly iconUrl?: string | null | undefined;
  readonly displayName: string;
  readonly accentColor?: string | undefined;
  readonly badgeText?: string | undefined;
  /** What the icon sits on; the ring around the badge matches it. */
  readonly surfaceColor?: string | undefined;
  readonly showBadge: boolean;
  readonly opacity?: number;
  /** Surface color behind the badge ring so the cutout matches grouped cards and sidebars. */
  readonly ringColor?: string | undefined;
  /** Anchors the initials badge at the icon's bottom-right corner inside a fixed-width slot. */
  readonly compactCorner?: boolean;
}) {
  const theme = useTheme();
  const isDarkMode = theme.appearance === "dark";
  const ringColor = props.ringColor ?? props.surfaceColor ?? theme.screen;
  if (!props.showBadge) {
    if (props.compactCorner === true) {
      return (
        <View
          layout={{
            width: props.size + 4,
            height: props.size + 4,
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          <ProviderIcon
            driver={props.driver}
            size={props.size}
            iconUrl={props.iconUrl}
            opacity={props.opacity}
          />
        </View>
      );
    }
    return (
      <ProviderIcon
        driver={props.driver}
        size={props.size}
        iconUrl={props.iconUrl}
        opacity={props.opacity}
      />
    );
  }
  const accentColor = normalizeProviderAccentColor(props.accentColor);
  const tab = providerInstanceTabMetrics(props.size);
  const badgeDim = props.opacity !== undefined && props.opacity !== 1;
  const badgeBackground = accentColor ?? (isDarkMode ? "#454545" : "#e4e4e7");
  const badgeForeground = accentColor
    ? providerAccentForegroundColor(accentColor)
    : isDarkMode
      ? "#ffffff"
      : "#171717";
  if (props.compactCorner === true) {
    const cornerHeight = 11;
    const cornerRing = 1.5;
    return (
      <View
        layout={{
          width: props.size + 4,
          height: props.size + 4,
          alignItems: "center",
          justifyContent: "center",
        }}
      >
        <ProviderIcon
          driver={props.driver}
          size={props.size}
          iconUrl={props.iconUrl}
          opacity={props.opacity}
        />
        <View
          layout={{
            position: "absolute",
            right: -4,
            bottom: -3,
            height: cornerHeight + cornerRing * 2,
            paddingLeft: 2.5,
            paddingRight: 2.5,
            borderWidth: cornerRing,
            alignItems: "center",
            justifyContent: "center",
          }}
          style={{
            background: badgeBackground,
            borderColor: ringColor,
            cornerRadius: 4 + cornerRing,
            ...(badgeDim ? { opacity: props.opacity } : {}),
          }}
        >
          <Text
            fontSize={8}
            lineHeight={cornerHeight}
            fontWeight="bold"
            color={badgeForeground}
            numberOfLines={1}
            iosRenderer="label"
          >
            {props.badgeText ?? providerInstanceInitials(props.displayName)}
          </Text>
        </View>
      </View>
    );
  }
  return (
    <View layout={{ flexDirection: "row", alignItems: "flex-end" }}>
      <ProviderIcon
        driver={props.driver}
        size={props.size}
        iconUrl={props.iconUrl}
        opacity={props.opacity}
      />
      <View
        layout={{
          height: tab.height + tab.ring * 2,
          paddingLeft: tab.paddingHorizontal,
          paddingRight: tab.paddingHorizontal,
          borderWidth: tab.ring,
          marginLeft: props.size <= 16 ? 1 : -tab.overlap + 2,
          marginBottom: -2,
          alignItems: "center",
          justifyContent: "center",
        }}
        style={{
          background: badgeBackground,
          borderColor: ringColor,
          cornerRadius: tab.borderRadius + tab.ring,
          ...(badgeDim ? { opacity: props.opacity } : {}),
        }}
      >
        <Text
          fontSize={tab.fontSize}
          lineHeight={tab.height}
          fontWeight="bold"
          color={badgeForeground}
          numberOfLines={1}
          iosRenderer="label"
        >
          {props.badgeText ?? providerInstanceInitials(props.displayName)}
        </Text>
      </View>
    </View>
  );
});
