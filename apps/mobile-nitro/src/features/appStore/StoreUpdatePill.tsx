import { useAtomValue } from "@effect/atom-react";
import { keySelfHostedReleaseNotes } from "@t3tools/client-runtime/relay";
import { msg } from "gt-i18n";
import { useState } from "react";
import { ScrollView, ScrollViewContent, Text, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import { preferencesAtom, savePreferences } from "../../state/preferences.ts";
import { useFloatingBottom } from "../../ui/bottomInsets.ts";
import { Icon } from "../../ui/Icon.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { useSafeArea } from "../../ui/safeArea.ts";
import { useTheme } from "../../ui/theme.ts";
import {
  openStorePage,
  selfHostedReleaseAtom,
  storeUpdateAtom,
  storeUpdateInstallingAtom,
} from "./storeUpdate.ts";

/** The store release to offer, or null once the user has closed its notice. */
export function useOfferedStoreUpdate(): string | null {
  const update = useAtomValue(storeUpdateAtom);
  const dismissed = useAtomValue(preferencesAtom, (prefs) => prefs.dismissedStoreUpdate);
  return update === dismissed ? null : update;
}

/** Sits where HostPressurePill does, expanding in place to show release notes when present. */
export function StoreUpdatePill(props: { readonly update: string }) {
  const theme = useTheme();
  const m = useMessages();
  const installing = useAtomValue(storeUpdateInstallingAtom);
  const selfHostedRelease = useAtomValue(selfHostedReleaseAtom);
  const insets = useSafeArea("left", "right");
  const bottom = useFloatingBottom(12);
  const [expanded, setExpanded] = useState(false);

  const releaseNotes = selfHostedRelease?.releaseNotes ?? [];
  const hasReleaseNotes = releaseNotes.length > 0;
  const isExpanded = expanded && hasReleaseNotes;

  return (
    <View
      layout={{
        position: "absolute",
        left: insets.left + 16,
        right: insets.right + 16,
        bottom,
      }}
    >
      <View
        layout={{
          borderWidth: 1,
          overflow: "hidden",
        }}
        style={{
          background: theme.cardAlt,
          borderColor: theme.border,
          cornerRadius: isExpanded ? 18 : 22,
        }}
      >
        <View
          layout={{
            minHeight: 44,
            flexDirection: "row",
            alignItems: "center",
          }}
        >
          <Pressable
            disabled={!hasReleaseNotes}
            onPress={() => setExpanded((current) => !current)}
            layout={{
              flex: 1,
              minWidth: 0,
              height: 44,
              flexDirection: "row",
              alignItems: "center",
              gap: 8,
              paddingLeft: 14,
              paddingRight: 4,
            }}
          >
            <Icon name="arrow.down.circle" size={16} color={theme.icon} />
            <Text
              fontSize={13}
              fontWeight="medium"
              color={theme.foreground}
              numberOfLines={1}
              layout={{ flex: 1, minWidth: 0 }}
            >
              {m(msg("Update available"))}
            </Text>
            {hasReleaseNotes ? (
              <Icon
                name={isExpanded ? "chevron.up" : "chevron.down"}
                size={11}
                color={theme.muted}
              />
            ) : null}
          </Pressable>
          <Pressable
            onPress={openStorePage}
            disabled={installing}
            layout={{ height: 44, justifyContent: "center", paddingLeft: 12, paddingRight: 12 }}
          >
            <Text
              fontSize={13}
              fontWeight="medium"
              color={installing ? theme.muted : theme.primaryText}
            >
              {installing ? m(msg("Downloading…")) : m(msg("Update"))}
            </Text>
          </Pressable>
          <Pressable
            onPress={() => void savePreferences({ dismissedStoreUpdate: props.update })}
            layout={{ width: 44, height: 44, alignItems: "center", justifyContent: "center" }}
          >
            <Icon name="xmark" size={12} color={theme.muted} />
          </Pressable>
        </View>
        {isExpanded && selfHostedRelease !== null ? (
          <View>
            <View layout={{ height: 1 }} style={{ background: theme.borderSubtle }} />
            <View
              layout={{
                gap: 8,
                paddingLeft: 14,
                paddingRight: 14,
                paddingTop: 10,
                paddingBottom: 12,
              }}
            >
              <View layout={{ gap: 2 }}>
                <Text fontSize={12} fontWeight="semibold" color={theme.foreground}>
                  {m(msg("What's changed"))}
                </Text>
                <Text fontSize={11} color={theme.muted} numberOfLines={1}>
                  {selfHostedRelease.versionName}
                </Text>
              </View>
              {/* Nitro defaults to flex: 1, which collapses inside this auto-height card. */}
              <ScrollView
                contentInsetAdjustmentBehavior="never"
                isNestedScrollingEnabled
                layout={{ flex: 0, maxHeight: 240 }}
              >
                <ScrollViewContent layout={{ gap: 6 }}>
                  {keySelfHostedReleaseNotes(releaseNotes).map(({ item, key }) => (
                    <Text
                      key={key}
                      fontSize={13}
                      lineHeight={18}
                      color={theme.secondary}
                      numberOfLines={0}
                    >
                      {`• ${item}`}
                    </Text>
                  ))}
                </ScrollViewContent>
              </ScrollView>
            </View>
          </View>
        ) : null}
      </View>
    </View>
  );
}
