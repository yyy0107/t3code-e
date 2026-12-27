import { fetchSelfHostedReleaseVersion } from "@t3tools/client-runtime/relay";
import { type ServerConfig, ServerNpmReleaseError } from "@t3tools/contracts/server";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Atom from "effect/reactivity/Atom";
import { mSource, msg } from "gt-react";

import { hasSelfHostedCloudConfig, resolveCloudPublicConfig } from "../cloud/publicConfig";
import { selfHostedAuthController } from "../cloud/selfHostedAuth";
import type { MessageResolver } from "../i18n/messages";

import { environmentSummaries } from "./presentation";
import { primaryEnvironmentIdAtom } from "./primaryEnvironment";
import { serverEnvironment } from "./server";

const isServerNpmReleaseError = Schema.is(ServerNpmReleaseError);

function unsupportedLookup(config: ServerConfig | null): ServerNpmReleaseError | null {
  if (config === null) {
    return new ServerNpmReleaseError({
      reason: msg("Connect to this server to check releases."),
    });
  }
  return config.environment.capabilities.npmReleaseLookup === true
    ? null
    : new ServerNpmReleaseError({
        reason: msg(
          "This server does not support registry lookups. Update it before switching tracks.",
        ),
      });
}

export function npmReleaseFailureMessage(
  cause: Cause.Cause<unknown>,
  resolve: MessageResolver = mSource,
): string {
  const error = Option.getOrUndefined(Cause.findErrorOption(cause));
  return isServerNpmReleaseError(error)
    ? new ServerNpmReleaseError({ reason: resolve(error.reason) }).message
    : resolve(
        msg(
          "Could not check this environment's npm registry. Check the connection and registry settings.",
        ),
      );
}

export const npmReleaseAtom = Atom.family((spec: string) =>
  Atom.make((get) => {
    const primary = get(primaryEnvironmentIdAtom);
    // With the desktop's local server turned off there is no primary, so a connected server answers.
    const candidates =
      primary === null ? get(environmentSummaries.connectedEnvironmentIdsAtom) : [primary];
    const environmentId =
      candidates.find(
        (id) => unsupportedLookup(get(serverEnvironment.configValueAtom(id))) === null,
      ) ?? candidates[0];
    if (hasSelfHostedCloudConfig()) {
      const relayUrl = resolveCloudPublicConfig().relayUrl;
      if (relayUrl) {
        const platform =
          environmentId === undefined
            ? undefined
            : get(serverEnvironment.configValueAtom(environmentId))?.environment.platform;
        const channel = spec === "nightly" || spec.includes("-nightly.") ? "nightly" : "latest";
        return Effect.tryPromise({
          try: async (signal) => {
            const accessToken = await selfHostedAuthController.readAccessToken().catch(() => null);
            const version = await fetchSelfHostedReleaseVersion({
              relayUrl,
              channel,
              platform,
              accessToken,
              signal,
            });
            if (version === null) return null;
            if (spec !== "latest" && spec !== "nightly" && version !== spec) return null;
            return { version, databaseMigration: undefined };
          },
          catch: (cause) =>
            new ServerNpmReleaseError({
              reason:
                cause instanceof Error
                  ? cause.message
                  : "Could not check self-hosted releases. Check the relay connection and sign-in state.",
            }),
        });
      }
    }
    if (environmentId === undefined) {
      return Effect.fail(
        new ServerNpmReleaseError({ reason: msg("Connect to a server to check releases.") }),
      );
    }
    const unsupported = unsupportedLookup(get(serverEnvironment.configValueAtom(environmentId)));
    if (unsupported !== null) return Effect.fail(unsupported);
    return get
      .result(serverEnvironment.npmRelease({ environmentId, input: { spec } }))
      .pipe(
        Effect.map((release) =>
          release === null
            ? null
            : { version: release.version, databaseMigration: release.databaseMigration },
        ),
      );
  }).pipe(Atom.withLabel(`npm-release:${spec}`)),
);
