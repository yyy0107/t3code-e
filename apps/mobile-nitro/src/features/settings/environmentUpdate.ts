import {
  findSelfHostedEnvironmentUpdate,
  SelfHostedReleaseLookupError,
  type SelfHostedEnvironmentPlatform,
} from "@t3tools/client-runtime/relay";
import { createRuntimeCommand } from "@t3tools/client-runtime/state/runtime";
import {
  CLI_RELEASES_PAGE_URL,
  cliReleaseChannelOf,
  cliReleaseIndexPageUrl,
} from "@t3tools/shared/cliRelease";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Schema from "effect/Schema";
import { msg } from "gt-i18n";

import { getActiveRelayUrl, IS_SELF_HOSTED_AUTH } from "../../cloud/config.ts";
import { connectionAtomRuntime } from "../../connection/runtime.ts";
import { m } from "../../i18n/messages.ts";
import { readSelfHostedAccessToken } from "../../state/cloud.ts";
import { newerRelease, Release, releasesFromFeed } from "./environmentUpdate.logic.ts";

const isSelfHostedReleaseLookupError = Schema.is(SelfHostedReleaseLookupError);

export interface CheckEnvironmentUpdateInput {
  readonly currentVersion: string;
  readonly platform?: SelfHostedEnvironmentPlatform | undefined;
}

export class ReleaseNotFoundError extends Schema.TaggedError<ReleaseNotFoundError>()(
  "ReleaseNotFoundError",
  { channel: Schema.String },
) {
  override get message() {
    return m(msg`No ${{ channel: this.channel }} release was found.`);
  }
}

const get = (url: string, accept: string) =>
  HttpClient.get(url, { headers: { Accept: accept } }).pipe(
    Effect.flatMap(HttpClientResponse.filterStatusOk),
  );

/**
 * The RN app's release lookup: public release pages first, which avoid the anonymous API quota
 * shared by devices on one network, then the API index when the feed holds no release on the channel.
 * Self-hosted builds query the configured self-hosted relay release feed instead of upstream GitHub.
 */
const findEnvironmentUpdate = Effect.fn("NitroSettings.findEnvironmentUpdate")(function* (
  input: CheckEnvironmentUpdateInput,
) {
  const { currentVersion, platform } = input;
  if (IS_SELF_HOSTED_AUTH) {
    return yield* Effect.tryPromise({
      try: async (signal) => {
        const accessToken = await readSelfHostedAccessToken();
        return findSelfHostedEnvironmentUpdate({
          relayUrl: getActiveRelayUrl(),
          currentVersion,
          platform,
          accessToken,
          signal,
        });
      },
      catch: (cause) =>
        isSelfHostedReleaseLookupError(cause)
          ? cause
          : new SelfHostedReleaseLookupError({
              reason:
                cause instanceof Error
                  ? cause.message
                  : "Could not check self-hosted releases. Try again.",
              cause,
            }),
    });
  }
  const stable = cliReleaseChannelOf(currentVersion) === "stable";
  const first = stable
    ? [
        yield* get(`${CLI_RELEASES_PAGE_URL}/latest`, "application/json").pipe(
          Effect.flatMap(HttpClientResponse.schemaBodyJson(Release)),
        ),
      ]
    : releasesFromFeed(
        yield* get(`${CLI_RELEASES_PAGE_URL}.atom`, "application/atom+xml").pipe(
          Effect.flatMap((response) => response.text),
        ),
      );
  let result = newerRelease(currentVersion, first);
  for (let page = 1; result === undefined; page++) {
    const releases = yield* get(cliReleaseIndexPageUrl(page), "application/vnd.github+json").pipe(
      Effect.flatMap(HttpClientResponse.schemaBodyJson(Schema.Array(Release))),
    );
    result = newerRelease(currentVersion, releases);
    if (releases.length < 100) break;
  }
  if (result === undefined) {
    return yield* new ReleaseNotFoundError({ channel: cliReleaseChannelOf(currentVersion) });
  }
  return result;
});

export const checkEnvironmentUpdate = createRuntimeCommand(connectionAtomRuntime, {
  label: "nitro:settings:check-environment-update",
  concurrency: {
    mode: "singleFlight",
    key: (input: CheckEnvironmentUpdateInput) =>
      `${input.currentVersion}:${input.platform?.os ?? "unknown"}:${input.platform?.arch ?? "other"}`,
  },
  execute: (input: CheckEnvironmentUpdateInput) =>
    findEnvironmentUpdate(input).pipe(Effect.timeout("20 seconds")),
});
