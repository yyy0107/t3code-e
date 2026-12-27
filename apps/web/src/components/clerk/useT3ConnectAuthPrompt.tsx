import { useClerk } from "@clerk/react";
import { useLocation, useNavigate } from "@tanstack/react-router";

import { hasSelfHostedCloudConfig } from "../../cloud/publicConfig";
import { openSelfHostedSignIn } from "../../cloud/selfHostedAuth";
import { isElectron } from "../../env";
import { resolveClerkSignInProps } from "./authRedirect";
import { retryClerkLoad } from "./clerkLoadFailure";

function useSelfHostedAuthPrompt() {
  const navigate = useNavigate();
  const pathname = useLocation({ select: (location) => location.pathname });
  const inSettings = pathname === "/settings" || pathname.startsWith("/settings/");

  const openAuthPrompt = () => {
    if (inSettings) {
      void navigate({
        to: "/settings/t3-connect",
        hash: "",
        replace: true,
        hashScrollIntoView: false,
      });
      return;
    }
    openSelfHostedSignIn();
  };
  return { openAuthPrompt };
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
  hasSelfHostedCloudConfig() ? useSelfHostedAuthPrompt : useClerkAuthPrompt;
