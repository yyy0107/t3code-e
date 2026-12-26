import { useClerk } from "@clerk/react";

import { hasSelfHostedCloudConfig } from "../../cloud/publicConfig";
import { openSelfHostedSignIn } from "../../cloud/selfHostedAuth";
import { isElectron } from "../../env";
import { resolveClerkSignInProps } from "./authRedirect";
import { retryClerkLoad } from "./clerkLoadFailure";

const SELF_HOSTED_AUTH_PROMPT = { openAuthPrompt: openSelfHostedSignIn } as const;

function selfHostedAuthPrompt() {
  return SELF_HOSTED_AUTH_PROMPT;
}

function useClerkAuthPrompt() {
  const clerk = useClerk();
  const openAuthPrompt = () => {
    if (clerk.status === "error") {
      retryClerkLoad();
      return;
    }
    clerk.openSignIn(resolveClerkSignInProps(window.location.href, isElectron));
  };
  return { openAuthPrompt };
}

export const useT3ConnectAuthPrompt: () => { readonly openAuthPrompt: () => void } =
  hasSelfHostedCloudConfig() ? selfHostedAuthPrompt : useClerkAuthPrompt;
