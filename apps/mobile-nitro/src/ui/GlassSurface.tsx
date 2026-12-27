import type { ReactNode } from "react";
import { Platform } from "nitro-ui-core";
import { isLiquidGlassSupported, LiquidGlassView } from "nitro-ui-glass";
import { View, type ViewProps } from "nitro-ui-renderer";

import { type Theme, useTheme } from "./theme.ts";

const glassSupported = Platform.OS === "ios" && isLiquidGlassSupported;

/** Apple iOS 26 Liquid Glass sheen, specular rim border, and soft elevation shadow for Android. */
export function appleLiquidGlassStyle(theme: Theme, cornerRadius: number) {
  const dark = theme.appearance === "dark";
  return {
    cornerRadius,
    background: {
      type: "linear-gradient" as const,
      colors: dark
        ? ["rgba(46, 46, 52, 0.90)", "rgba(28, 28, 33, 0.84)"]
        : ["rgba(255, 255, 255, 0.92)", "rgba(244, 244, 248, 0.86)"],
      locations: [0, 1],
      start: { x: 0.5, y: 0 },
      end: { x: 0.5, y: 1 },
    },
    borderColor: dark ? "rgba(255, 255, 255, 0.22)" : "rgba(255, 255, 255, 0.88)",
    boxShadow: [
      {
        offsetX: 0,
        offsetY: 6,
        blurRadius: 22,
        color: dark ? "rgba(0, 0, 0, 0.45)" : "rgba(0, 0, 0, 0.14)",
      },
    ],
  };
}

/**
 * apps/mobile's floating glass: native Liquid Glass on iOS 26+, Apple Liquid Glass frosted sheen
 * with specular rim & ambient shadow on Android.
 */
export function GlassSurface(props: {
  readonly cornerRadius: number;
  readonly interactive?: boolean;
  readonly layout?: ViewProps["layout"];
  readonly children?: ReactNode;
}) {
  const theme = useTheme();
  if (glassSupported) {
    return (
      <LiquidGlassView
        interactive={props.interactive ?? false}
        style={{ cornerRadius: props.cornerRadius }}
        layout={props.layout}
      >
        {props.children}
      </LiquidGlassView>
    );
  }
  return (
    <View
      layout={{ ...props.layout, borderWidth: 1 }}
      style={appleLiquidGlassStyle(theme, props.cornerRadius)}
    >
      {props.children}
    </View>
  );
}
