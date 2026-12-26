import { useAuth as useClerkAuth, useUser as useClerkUser } from "@clerk/expo";

import { hasSelfHostedCloudConfig, resolveRelayClerkTokenOptions } from "./publicConfig";
import { selfHostedAuthController, useSelfHostedAuthSnapshot } from "./selfHostedAuth";

export interface CloudAuthState {
  readonly isLoaded: boolean;
  readonly isSignedIn: boolean;
  readonly userId: string | null;
  readonly getToken: () => Promise<string | null>;
  readonly getRelayToken: () => Promise<string | null>;
}

export interface CloudUserInfo {
  readonly displayLabel: string | null;
  readonly username: string | null;
}

function useSelfHostedCloudAuth(): CloudAuthState {
  const snapshot = useSelfHostedAuthSnapshot();
  return {
    isLoaded: snapshot.isLoaded,
    isSignedIn: snapshot.isSignedIn,
    userId: snapshot.user?.id ?? null,
    getToken: () => selfHostedAuthController.readAccessToken(),
    getRelayToken: () => selfHostedAuthController.readAccessToken(),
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
  };
}

function useSelfHostedCloudUser(): { readonly user: CloudUserInfo | null } {
  const snapshot = useSelfHostedAuthSnapshot();
  return {
    user: snapshot.user
      ? {
          displayLabel: snapshot.user.displayName || snapshot.user.username,
          username: snapshot.user.username,
        }
      : null,
  };
}

function useClerkCloudUser(): { readonly user: CloudUserInfo | null } {
  const { user } = useClerkUser();
  return {
    user: user
      ? {
          displayLabel: user.primaryEmailAddress?.emailAddress ?? user.username ?? null,
          username: user.username ?? null,
        }
      : null,
  };
}

const isSelfHosted = hasSelfHostedCloudConfig();

export const useCloudAuth: () => CloudAuthState = isSelfHosted
  ? useSelfHostedCloudAuth
  : useClerkCloudAuth;

export const useCloudUser: () => { readonly user: CloudUserInfo | null } = isSelfHosted
  ? useSelfHostedCloudUser
  : useClerkCloudUser;
