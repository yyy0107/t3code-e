import { useAuth as useClerkAuth } from "@clerk/react";

import { hasSelfHostedCloudConfig, resolveRelayClerkTokenOptions } from "./publicConfig";
import { selfHostedAuthController, useSelfHostedAuthSnapshot } from "./selfHostedAuth";

export interface CloudAuthState {
  readonly isLoaded: boolean;
  readonly isSignedIn: boolean;
  readonly userId: string | null;
  readonly getToken: () => Promise<string | null>;
  readonly getRelayToken: () => Promise<string | null>;
  readonly signOut: (options?: { readonly redirectUrl?: string }) => Promise<void>;
}

function useSelfHostedCloudAuth(): CloudAuthState {
  const snapshot = useSelfHostedAuthSnapshot();
  return {
    isLoaded: snapshot.isLoaded,
    isSignedIn: snapshot.isSignedIn,
    userId: snapshot.user?.id ?? null,
    getToken: () => selfHostedAuthController.readAccessToken(),
    getRelayToken: () => selfHostedAuthController.readAccessToken(),
    signOut: () => selfHostedAuthController.signOut(),
  };
}

function useClerkCloudAuth(): CloudAuthState {
  const auth = useClerkAuth({ treatPendingAsSignedOut: false });
  return {
    isLoaded: auth.isLoaded,
    isSignedIn: auth.isSignedIn === true,
    userId: auth.userId ?? null,
    getToken: () => auth.getToken(),
    getRelayToken: () => auth.getToken(resolveRelayClerkTokenOptions()),
    signOut: (options) => auth.signOut(options),
  };
}

const isSelfHosted = hasSelfHostedCloudConfig();

export const useCloudAuth: () => CloudAuthState = isSelfHosted
  ? useSelfHostedCloudAuth
  : useClerkCloudAuth;
