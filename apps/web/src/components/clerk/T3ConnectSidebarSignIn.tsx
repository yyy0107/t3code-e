import { UserButton } from "@clerk/react";
import { formatSelfHostedRelayHost } from "@t3tools/client-runtime/relay";
import { T, useGT, useMessages } from "gt-react";
import { LogInIcon, RotateCwIcon, ServerIcon } from "lucide-react";

import { hasCloudPublicConfig, hasSelfHostedCloudConfig } from "../../cloud/publicConfig";
import { openSelfHostedAccount, useSelfHostedAuthSnapshot } from "../../cloud/selfHostedAuth";
import { useCloudAuth } from "../../cloud/useCloudAuth";
import { useSelfHostedBoundCounts } from "../cloud/SelfHostedBoundDevicesSummary";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { SidebarMenu, SidebarMenuButton, SidebarMenuItem } from "../ui/sidebar";
import { retryClerkLoad, useClerkLoadFailed } from "./clerkLoadFailure";
import { T3_CONNECT_ACCOUNT_PAGES } from "./T3ConnectAccountPages";
import { useT3ConnectAuthPrompt } from "./useT3ConnectAuthPrompt";

export function T3ConnectSidebarSignIn() {
  if (!hasCloudPublicConfig()) return null;

  return <ConfiguredT3ConnectSidebarSignIn />;
}

export function T3ConnectSidebarAvatar() {
  if (!hasCloudPublicConfig()) return null;

  return hasSelfHostedCloudConfig() ? (
    <SelfHostedSidebarAvatar />
  ) : (
    <ConfiguredT3ConnectSidebarAvatar />
  );
}

function SelfHostedSidebarAvatar() {
  const gt = useGT();
  const snapshot = useSelfHostedAuthSnapshot();
  const { totalCount } = useSelfHostedBoundCounts();

  if (!snapshot.isLoaded || !snapshot.isSignedIn) return null;

  const relayUrl = snapshot.session?.relayUrl ?? snapshot.relayUrl;
  const hostLabel = relayUrl ? formatSelfHostedRelayHost(relayUrl) : gt`T3 Connect`;

  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      onClick={openSelfHostedAccount}
      title={relayUrl ?? hostLabel}
    >
      <ServerIcon className="size-4" />
      <span className="max-w-28 truncate">{hostLabel}</span>
      {totalCount !== null ? (
        <Badge variant="secondary" size="sm">
          {totalCount}
        </Badge>
      ) : null}
    </Button>
  );
}

function ConfiguredT3ConnectSidebarAvatar() {
  const { isLoaded, isSignedIn } = useCloudAuth();
  const m = useMessages();

  if (!isLoaded || !isSignedIn) return null;

  return (
    <UserButton
      appearance={{
        elements: {
          avatarBox: "size-7",
          // Clerk's unlayered trigger reset (padding, radius, background) beats layered utilities.
          userButtonTrigger: "mb-1! rounded-lg! p-1! hover:bg-sidebar-row-hover!",
        },
      }}
    >
      {T3_CONNECT_ACCOUNT_PAGES.map((page) => (
        <UserButton.UserProfilePage
          key={page.url}
          label={m(page.label)}
          labelIcon={page.icon}
          url={page.url}
        >
          {page.content}
        </UserButton.UserProfilePage>
      ))}
    </UserButton>
  );
}

function ConfiguredT3ConnectSidebarSignIn() {
  const { isLoaded, isSignedIn } = useCloudAuth();
  const loadFailed = useClerkLoadFailed();
  const { openAuthPrompt } = useT3ConnectAuthPrompt();

  if (loadFailed) {
    return (
      <SidebarMenu>
        <SidebarMenuItem>
          <SidebarMenuButton onClick={retryClerkLoad}>
            <RotateCwIcon />
            <span>
              <T>Retry T3 Connect</T>
            </span>
          </SidebarMenuButton>
        </SidebarMenuItem>
      </SidebarMenu>
    );
  }
  if (!isLoaded || isSignedIn) return null;

  return (
    <SidebarMenu>
      <SidebarMenuItem>
        <SidebarMenuButton onClick={openAuthPrompt}>
          <LogInIcon />
          <span>
            <T>Sign in to T3 Connect</T>
          </span>
        </SidebarMenuButton>
      </SidebarMenuItem>
    </SidebarMenu>
  );
}
