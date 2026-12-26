import { T, useGT } from "gt-react";
import { LanguagesIcon } from "lucide-react";
import { memo } from "react";

import { useAutoTranslationSettings } from "~/translation/translationSettings";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { ComposerControl, ComposerControlIcon } from "./ComposerControl";

export const ComposerTranslationToggle = memo(function ComposerTranslationToggle() {
  const gt = useGT();
  const [settings, setSettings] = useAutoTranslationSettings();
  const enabled = settings.enabled;

  const toggle = () => {
    setSettings((current) => ({ ...current, enabled: !current.enabled }));
  };

  return (
    <SharedTooltipTrigger
      side="top"
      render={
        <ComposerControl
          type="button"
          size="sm"
          aria-pressed={enabled}
          aria-label={
            enabled
              ? gt`Turn off auto-translation (Chinese ↔ English)`
              : gt`Turn on auto-translation (Chinese ↔ English)`
          }
          data-composer-auto-translate-toggle="true"
          onPointerDown={(event) => event.preventDefault()}
          onClick={toggle}
        />
      }
      label={
        enabled ? (
          <T>Auto-translate on (Chinese ↔ English). Click to turn off.</T>
        ) : (
          <T>Auto-translate off. Click to translate outgoing Chinese and incoming replies.</T>
        )
      }
    >
      <ComposerControlIcon icon={LanguagesIcon} size="sm" />
      <span data-composer-control-label className="hidden sm:inline">
        <T>Translate</T>
      </span>
    </SharedTooltipTrigger>
  );
});
