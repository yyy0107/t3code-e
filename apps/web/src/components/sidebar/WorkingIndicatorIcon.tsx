import type { WorkingIndicatorAnimation } from "@t3tools/contracts/settings";
import { CircleDashedIcon, LoaderCircleIcon } from "lucide-react";

import { useClientSettings } from "~/hooks/useSettings";
import { cn } from "~/lib/utils";
import { observeVisibleAnimation } from "~/lib/visibleAnimation";

// Keep layout offset on the static box so inner GPU transforms never fight subpixel translation.
const WRAPPER_CLASS =
  "inline-flex size-3.5 shrink-0 -translate-y-[0.5px] items-center justify-center";

export function WorkingIndicatorIcon(props: {
  readonly animation?: WorkingIndicatorAnimation | undefined;
  readonly className?: string | undefined;
}) {
  const configured = useClientSettings((settings) => settings.workingIndicatorAnimation);
  const animation = props.animation ?? configured;

  if (animation === "none") {
    return (
      <span aria-hidden className={cn(WRAPPER_CLASS, props.className)}>
        <CircleDashedIcon className="size-full" />
      </span>
    );
  }

  return (
    <span aria-hidden ref={observeVisibleAnimation} className={cn(WRAPPER_CLASS, props.className)}>
      {animation === "spinner" ? (
        <LoaderCircleIcon className="size-full motion-safe:working-indicator-spin" />
      ) : animation === "dashed" ? (
        <CircleDashedIcon className="size-full motion-safe:working-indicator-spin-slow" />
      ) : animation === "pulse" ? (
        <span className="relative flex size-full items-center justify-center">
          <span className="working-indicator-pulse-ring absolute size-2.5 rounded-full border border-current" />
          <span className="size-1.5 rounded-full bg-current" />
        </span>
      ) : animation === "dots" ? (
        <span className="inline-flex size-full items-center justify-center gap-0.5">
          <span className="working-indicator-dot size-[3px] rounded-full bg-current" />
          <span className="working-indicator-dot size-[3px] rounded-full bg-current" />
          <span className="working-indicator-dot size-[3px] rounded-full bg-current" />
        </span>
      ) : (
        <span className="inline-flex size-full items-center justify-center gap-0.5">
          <span className="working-indicator-bar h-2.5 w-0.5 rounded-full bg-current" />
          <span className="working-indicator-bar h-2.5 w-0.5 rounded-full bg-current" />
          <span className="working-indicator-bar h-2.5 w-0.5 rounded-full bg-current" />
        </span>
      )}
    </span>
  );
}
