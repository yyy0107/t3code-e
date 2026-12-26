declare const __T3_SELF_HOSTED_RELAY_URL__: string | undefined;
declare const __T3_SELF_HOSTED_AUTH__: boolean | undefined;

const injectedRelayUrl =
  typeof __T3_SELF_HOSTED_RELAY_URL__ === "string" && __T3_SELF_HOSTED_RELAY_URL__.trim().length > 0
    ? __T3_SELF_HOSTED_RELAY_URL__.trim().replace(/\/+$/u, "")
    : null;

export const IS_SELF_HOSTED_AUTH =
  typeof __T3_SELF_HOSTED_AUTH__ === "boolean" ? __T3_SELF_HOSTED_AUTH__ : false;

// Production T3 Connect public configuration, the same values the store builds embed.
export const CLERK_PUBLISHABLE_KEY = IS_SELF_HOSTED_AUTH ? "" : "pk_live_Y2xlcmsudDMuY29kZXMk";
export const CLERK_RELAY_JWT_TEMPLATE = IS_SELF_HOSTED_AUTH ? "" : "t3-relay";
export const RELAY_URL = injectedRelayUrl ?? "https://relay.t3.codes";

let activeRelayUrlOverride: string | null = null;

export function getActiveRelayUrl(): string {
  return activeRelayUrlOverride ?? RELAY_URL;
}

export function setActiveRelayUrl(relayUrl: string | null): void {
  const trimmed = relayUrl?.trim().replace(/\/+$/u, "") ?? "";
  activeRelayUrlOverride = trimmed.length > 0 ? trimmed : null;
}
