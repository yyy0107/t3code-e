import type { ViewProps } from "nitro-ui-renderer";
import type { Theme } from "../../ui/theme.ts";

export type CardPosition = "single" | "first" | "middle" | "last";

type MaskedCorners = NonNullable<NonNullable<ViewProps["style"]>["maskedCorners"]>;

export const GROUPED_CARD_INSET = 10;
export const GROUPED_CARD_INNER_INSET = 12;
export const GROUPED_CARD_RADIUS = 16;
export const GROUPED_CARD_GAP = 10;

const ALL_CORNERS: MaskedCorners = ["topLeft", "topRight", "bottomLeft", "bottomRight"];
const TOP_CORNERS: MaskedCorners = ["topLeft", "topRight"];
const BOTTOM_CORNERS: MaskedCorners = ["bottomLeft", "bottomRight"];

export const CARD_WRAPPER_LAYOUT = {
  marginLeft: GROUPED_CARD_INSET,
  marginRight: GROUPED_CARD_INSET,
} as const;

export const CARD_WRAPPER_TOP_GAP_LAYOUT = {
  marginLeft: GROUPED_CARD_INSET,
  marginRight: GROUPED_CARD_INSET,
  marginTop: GROUPED_CARD_GAP,
} as const;

export function cardWrapperLayout(topGap?: boolean) {
  return topGap === true ? CARD_WRAPPER_TOP_GAP_LAYOUT : CARD_WRAPPER_LAYOUT;
}

export function hasCardTrailingSeparator(position: CardPosition | undefined): boolean {
  return position === "first" || position === "middle";
}

const CARD_CLIP_STYLES = {
  single: {
    cornerRadius: GROUPED_CARD_RADIUS,
    maskedCorners: ALL_CORNERS,
    cornerCurve: "continuous" as const,
  },
  first: {
    cornerRadius: GROUPED_CARD_RADIUS,
    maskedCorners: TOP_CORNERS,
    cornerCurve: "continuous" as const,
  },
  middle: {
    cornerRadius: 0,
    maskedCorners: ALL_CORNERS,
    cornerCurve: "continuous" as const,
  },
  last: {
    cornerRadius: GROUPED_CARD_RADIUS,
    maskedCorners: BOTTOM_CORNERS,
    cornerCurve: "continuous" as const,
  },
} as const;

export function cardClipStyle(position: CardPosition) {
  return CARD_CLIP_STYLES[position];
}

function buildCardSurfaceStyles(theme: Theme) {
  const surface = (background: string, position: CardPosition) => ({
    background,
    ...CARD_CLIP_STYLES[position],
  });
  return {
    card: {
      single: surface(theme.listCard, "single"),
      first: surface(theme.listCard, "first"),
      middle: surface(theme.listCard, "middle"),
      last: surface(theme.listCard, "last"),
    },
    selected: {
      single: surface(theme.splitSelection, "single"),
      first: surface(theme.splitSelection, "first"),
      middle: surface(theme.splitSelection, "middle"),
      last: surface(theme.splitSelection, "last"),
    },
    separatorBg: { background: theme.separator },
  };
}

const cardStylesCache = new WeakMap<Theme, ReturnType<typeof buildCardSurfaceStyles>>();

export function themeCardStyles(theme: Theme) {
  let cached = cardStylesCache.get(theme);
  if (cached === undefined) {
    cached = buildCardSurfaceStyles(theme);
    cardStylesCache.set(theme, cached);
  }
  return cached;
}
