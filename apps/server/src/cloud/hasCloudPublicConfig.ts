import { normalizeSecureRelayUrl } from "@t3tools/shared/relayUrl";

declare const __T3CODE_BUILD_RELAY_URL__: string | undefined;
declare const __T3CODE_BUILD_CLERK_PUBLISHABLE_KEY__: string | undefined;
declare const __T3CODE_BUILD_CLERK_CLI_OAUTH_CLIENT_ID__: string | undefined;

export function readBuildTimeValue(value: string | undefined): string {
  return typeof value === "undefined" ? "" : value.trim();
}

export const buildTimeRelayUrl =
  typeof __T3CODE_BUILD_RELAY_URL__ === "undefined"
    ? ""
    : (normalizeSecureRelayUrl(__T3CODE_BUILD_RELAY_URL__) ?? "");

export const buildTimeClerkPublishableKey = readBuildTimeValue(
  typeof __T3CODE_BUILD_CLERK_PUBLISHABLE_KEY__ === "undefined"
    ? undefined
    : __T3CODE_BUILD_CLERK_PUBLISHABLE_KEY__,
);

export const buildTimeClerkCliOAuthClientId = readBuildTimeValue(
  typeof __T3CODE_BUILD_CLERK_CLI_OAUTH_CLIENT_ID__ === "undefined"
    ? undefined
    : __T3CODE_BUILD_CLERK_CLI_OAUTH_CLIENT_ID__,
);

const resolvedRelayUrl =
  normalizeSecureRelayUrl(process.env.T3CODE_RELAY_URL ?? "") ?? buildTimeRelayUrl;
const resolvedClerkPublishableKey =
  process.env.T3CODE_CLERK_PUBLISHABLE_KEY?.trim() || buildTimeClerkPublishableKey;
const resolvedClerkCliOAuthClientId =
  process.env.T3CODE_CLERK_CLI_OAUTH_CLIENT_ID?.trim() || buildTimeClerkCliOAuthClientId;

export const isSelfHostedCloudAuth = Boolean(
  resolvedRelayUrl && (process.env.T3CODE_SELF_HOSTED_AUTH === "1" || !resolvedClerkPublishableKey),
);

export function resolveSelfHostedReleaseFeedUrl(
  env: Readonly<Record<string, string | undefined>> = process.env,
): string | null {
  const explicit = env.T3CODE_DESKTOP_UPDATE_URL?.trim().replace(/\/+$/u, "") ?? "";
  if (explicit.length > 0) return explicit;
  const relayUrl = normalizeSecureRelayUrl(env.T3CODE_RELAY_URL ?? "") ?? buildTimeRelayUrl;
  const clerkKey = env.T3CODE_CLERK_PUBLISHABLE_KEY?.trim() || buildTimeClerkPublishableKey;
  const selfHosted = Boolean(
    relayUrl &&
    (env.T3CODE_SELF_HOSTED_AUTH === "1" ||
      env.T3CODE_SELF_HOSTED_AUTH?.toLowerCase() === "true" ||
      !clerkKey),
  );
  return selfHosted ? `${relayUrl}/releases` : null;
}

export const hasCloudPublicConfig = Boolean(
  resolvedRelayUrl &&
  (isSelfHostedCloudAuth || (resolvedClerkPublishableKey && resolvedClerkCliOAuthClientId)),
);
