import { createCloudLinkCommands } from "@t3tools/client-runtime/cloud-link";
import * as Effect from "effect/Effect";
import { getMessages } from "gt-react";

import { connectionAtomRuntime } from "../connection/runtime";
import { hasSelfHostedCloudConfig, resolveCloudPublicConfig } from "./publicConfig";
import { ensureRelayClientAvailable } from "./relayClientInstall";

export const cloudLinkCommands = createCloudLinkCommands(
  connectionAtomRuntime,
  "web",
  Effect.map(
    Effect.promise(() => getMessages()),
    (m) => {
      const config = resolveCloudPublicConfig();
      const selfHosted = hasSelfHostedCloudConfig(config);
      return {
        relayUrl: config.relayUrl,
        m,
        managedProviderKind: selfHosted ? ("t3_relay" as const) : ("cloudflare_tunnel" as const),
        prepareTunnel: selfHosted ? () => Effect.void : ensureRelayClientAvailable,
      };
    },
  ),
);

export const {
  link: linkEnvironment,
  unlink: unlinkEnvironment,
  updatePreferences: updateEnvironmentPreferences,
  checkReachability,
  readLinkState,
} = cloudLinkCommands;
