import { useAtomValue } from "@effect/atom-react";
import type { WorkingIndicatorAnimation } from "@t3tools/contracts/settings";
import { WorkingIndicatorView } from "app-t3uikit";
import { memo } from "react";
import { registerView, type SharedViewProps, viewPropsSetters } from "nitro-ui-renderer";

import { preferencesAtom } from "../state/preferences.ts";

interface NativeWorkingIndicatorProps extends SharedViewProps {
  animation?: string;
  size?: number;
  color?: string;
}

declare module "nitro-ui-renderer" {
  interface ViewDefinitionMap {
    WorkingIndicatorView: { view: WorkingIndicatorView; props: NativeWorkingIndicatorProps };
  }
}

const NativeWorkingIndicator = registerView(
  "WorkingIndicatorView",
  () => new WorkingIndicatorView(),
  {
    ...viewPropsSetters,
    animation: (view, value) => {
      view.animation = value ?? "spinner";
    },
    size: (view, value) => {
      view.size = value ?? 13;
    },
    color: (view, value) => {
      view.color = value ?? "";
    },
  },
);

const layoutBySize = new Map<number, { readonly width: number; readonly height: number }>();
const opacityByValue = new Map<number, { readonly opacity: number }>();

function indicatorLayout(size: number) {
  let layout = layoutBySize.get(size);
  if (layout === undefined) {
    layout = { width: size, height: size };
    layoutBySize.set(size, layout);
  }
  return layout;
}

function indicatorOpacityStyle(opacity: number | undefined) {
  if (opacity === undefined || opacity === 1) return undefined;
  let style = opacityByValue.get(opacity);
  if (style === undefined) {
    style = { opacity };
    opacityByValue.set(opacity, style);
  }
  return style;
}

function WorkingIndicatorIconView(props: {
  readonly animation?: WorkingIndicatorAnimation;
  readonly size: number;
  readonly color: string;
  readonly opacity?: number;
}) {
  const configured = useAtomValue(preferencesAtom, (prefs) => prefs.workingIndicatorAnimation);
  const animation = props.animation ?? configured;
  const style = indicatorOpacityStyle(props.opacity);

  return (
    <NativeWorkingIndicator
      animation={animation}
      size={props.size}
      color={props.color}
      layout={indicatorLayout(props.size)}
      {...(style === undefined ? {} : { style })}
    />
  );
}

export const WorkingIndicatorIcon = memo(WorkingIndicatorIconView);
