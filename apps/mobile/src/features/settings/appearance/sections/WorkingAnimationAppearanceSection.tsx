import { useAtomValue } from "@effect/atom-react";
import { WORKING_INDICATOR_ANIMATION_OPTIONS } from "@t3tools/client-runtime/working-indicator-animation";
import { DEFAULT_WORKING_INDICATOR_ANIMATION } from "@t3tools/contracts/settings";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { T, useGT, useMessages } from "gt-react-native";
import { View } from "react-native";

import { AppText as Text } from "../../../../components/ui/AppText";
import { ListChoiceRow } from "../../../../components/ui/ListChoiceRow";
import { WorkingIndicatorIcon } from "../../../../components/ui/WorkingIndicatorIcon";
import { mobilePreferencesAtom, saveMobilePreferences } from "../../../../state/preferences";
import { useAtomCommand } from "../../../../state/use-atom-command";
import { SettingsSection } from "../../components/SettingsSection";
import { SettingsSwitchRow } from "../../components/SettingsSwitchRow";

export function WorkingAnimationAppearanceSection() {
  const gt = useGT();
  const m = useMessages();
  const savePreferences = useAtomCommand(saveMobilePreferences);
  const preferences = useAtomValue(mobilePreferencesAtom);
  const selected = AsyncResult.isSuccess(preferences)
    ? (preferences.value.workingIndicatorAnimation ?? DEFAULT_WORKING_INDICATOR_ANIMATION)
    : null;
  const iconOnly = AsyncResult.isSuccess(preferences)
    ? preferences.value.workingIndicatorIconOnly === true
    : false;

  return (
    <View className="gap-3">
      <SettingsSection title={gt`Working animation`}>
        {WORKING_INDICATOR_ANIMATION_OPTIONS.map((option, index) => (
          <ListChoiceRow
            key={option.value}
            label={m(option.label)}
            leading={
              <WorkingIndicatorIcon
                animation={option.value}
                size={16}
                colorClassName="text-adaptive-sky-600-400"
                tintColorClassName="accent-adaptive-sky-600-400"
              />
            }
            selected={selected === option.value}
            separated={index > 0}
            disabled={selected === null}
            onPress={() => {
              void savePreferences({ workingIndicatorAnimation: option.value });
            }}
          />
        ))}
      </SettingsSection>
      <Text className="px-2 text-sm text-foreground-muted">
        <T>Choose the animation shown next to Working threads in the thread list.</T>
      </Text>
      <SettingsSection>
        <SettingsSwitchRow
          disabled={selected === null}
          label={gt`Hide Working text`}
          subtitle={gt`Show only the animation icon next to Working threads in the thread list.`}
          value={iconOnly}
          onValueChange={(workingIndicatorIconOnly) => {
            void savePreferences({ workingIndicatorIconOnly });
          }}
        />
      </SettingsSection>
    </View>
  );
}
