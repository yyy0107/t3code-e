import { Android, iOS } from "nitro-core";
import type { View } from "nitro-ui-renderer/hybrids";

export * from "#nitro/WorkingIndicatorView";

/**
 * Native 60/120fps animated working status indicator (`spinner`, `dashed`, `pulse`, `dots`,
 * `bars`, `none`). Runs on Core Animation (iOS) and ValueAnimator/Canvas (Android) with zero JS
 * thread timers, pausing automatically when offscreen, backgrounded, or Reduce Motion is on.
 */
@iOS({ language: "swift", implementation: { className: "HybridWorkingIndicatorView" } })
@Android({ language: "kotlin", implementation: { className: "HybridWorkingIndicatorView" } })
export declare class WorkingIndicatorView extends View {
  public constructor();
  animation: string;
  size: number;
  color: string;
}
