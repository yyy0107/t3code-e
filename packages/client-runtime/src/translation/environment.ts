import type { EnvironmentTranslationRequest } from "@t3tools/contracts/translation";
import * as Effect from "effect/Effect";

import * as RemoteEnvironmentAuthorization from "../authorization/service.ts";
import type { PreparedConnection } from "../connection/model.ts";
import * as ManagedRelay from "../relay/managedRelay.ts";
import { executeAuthenticatedEnvironmentHttpRequest } from "../state/environmentHttpAuth.ts";

const DEFAULT_TRANSLATION_TIMEOUT_MS = 90_000;

export function supportsEnvironmentTranslation(
  prepared: Pick<PreparedConnection, "descriptor"> | null | undefined,
): boolean {
  return prepared?.descriptor?.capabilities.translation === true;
}

/** Sends a direct translation request to `POST /api/translation/translate` on `prepared`. */
export const translateEnvironmentText = Effect.fn("clientRuntime.translation.translate")(function* (
  prepared: PreparedConnection,
  payload: EnvironmentTranslationRequest,
  options?: {
    readonly canSend?: () => boolean;
    readonly timeoutMs?: number;
  },
) {
  return yield* executeAuthenticatedEnvironmentHttpRequest({
    group: "translation",
    prepared,
    signer: yield* Effect.serviceOption(ManagedRelay.ManagedRelayDpopSigner),
    remoteAuthorization: yield* Effect.serviceOption(
      RemoteEnvironmentAuthorization.RemoteEnvironmentAuthorization,
    ),
    method: "POST",
    url: (urls) => urls.translate(),
    timeoutMs: options?.timeoutMs ?? DEFAULT_TRANSLATION_TIMEOUT_MS,
    requestInit: { redirect: "error" },
    request: ({ client, headers }) =>
      Effect.suspend(() =>
        options?.canSend?.() === false ? Effect.interrupt : client.translate({ headers, payload }),
      ),
  });
});
