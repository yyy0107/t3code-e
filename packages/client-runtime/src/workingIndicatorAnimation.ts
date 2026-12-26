import type { WorkingIndicatorAnimation } from "@t3tools/contracts/settings";
import { msg, type Msg } from "gt-i18n";

export interface WorkingIndicatorAnimationOption {
  readonly value: WorkingIndicatorAnimation;
  readonly label: string | Msg;
}

export const WORKING_INDICATOR_ANIMATION_OPTIONS: ReadonlyArray<WorkingIndicatorAnimationOption> = [
  {
    value: "spinner",
    label: msg({ context: "working status icon animation style: classic spinner" })`Loading`,
  },
  {
    value: "dashed",
    label: msg({
      context: "working status icon animation style: spinning dashed circle",
    })`Spinning ring`,
  },
  {
    value: "pulse",
    label: msg({ context: "working status icon animation style: pulsing dot and halo" })`Pulse`,
  },
  {
    value: "dots",
    label: msg({ context: "working status icon animation style: three bouncing dots" })`Dots`,
  },
  {
    value: "bars",
    label: msg({ context: "working status icon animation style: three equalizer bars" })`Bars`,
  },
  {
    value: "none",
    label: msg({
      context: "working status icon animation style: static icon without motion",
    })`Static`,
  },
];

export const WORKING_INDICATOR_ANIMATION_LABELS: Readonly<
  Record<WorkingIndicatorAnimation, string | Msg>
> = Object.fromEntries(
  WORKING_INDICATOR_ANIMATION_OPTIONS.map((option) => [option.value, option.label]),
) as Record<WorkingIndicatorAnimation, string | Msg>;
