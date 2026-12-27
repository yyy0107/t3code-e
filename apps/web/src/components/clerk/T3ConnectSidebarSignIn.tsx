import { UserButton } from "@clerk/react";
import { useLocation, useNavigate, useRouter } from "@tanstack/react-router";
import { formatSelfHostedRelayHost } from "@t3tools/client-runtime/relay";
import { T, useGT, useMessages } from "gt-react";
import { LogInIcon, RotateCwIcon, ServerIcon } from "lucide-react";

import { hasCloudPublicConfig, hasSelfHostedCloudConfig } from "../../cloud/publicConfig";
import { useSelfHostedAuthSnapshot } from "../../cloud/selfHostedAuth";
import { useCloudAuth } from "../../cloud/useCloudAuth";
import { cn } from "../../lib/utils";
import { useSelfHostedBoundCounts } from "../cloud/SelfHostedBoundDevicesSummary";
import { Badge } from "../ui/badge";
import { SidebarMenu, SidebarMenuButton, SidebarMenuItem } from "../ui/sidebar";
import { retryClerkLoad, useClerkLoadFailed } from "./clerkLoadFailure";
import { T3_CONNECT_ACCOUNT_PAGES } from "./T3ConnectAccountPages";
import { useT3ConnectAuthPrompt } from "./useT3ConnectAuthPrompt";

interface SidebarT3ConnectProps {
  readonly compact?: boolean;
  readonly onNavigate?: () => void;
}

export function T3ConnectSidebarSignIn(props: SidebarT3ConnectProps) {
  if (!hasCloudPublicConfig()) return null;

  return <ConfiguredT3ConnectSidebarSignIn {...props} />;
}

export function T3ConnectSidebarAvatar(props: SidebarT3ConnectProps) {
  if (!hasCloudPublicConfig()) return null;

  return hasSelfHostedCloudConfig() ? (
    <SelfHostedSidebarAvatar {...props} />
  ) : (
    <ConfiguredT3ConnectSidebarAvatar />
  );
}

function SelfHostedSidebarAvatar({ compact = false, onNavigate }: SidebarT3ConnectProps) {
  const gt = useGT();
  const navigate = useNavigate();
  const router = useRouter();
  const pathname = useLocation({ select: (location) => location.pathname });
  const snapshot = useSelfHostedAuthSnapshot();
  const { totalCount } = useSelfHostedBoundCounts();

  if (!snapshot.isLoaded || !snapshot.isSignedIn) return null;

  const relayUrl = snapshot.session?.relayUrl ?? snapshot.relayUrl;
  const hostLabel = relayUrl ? formatSelfHostedRelayHost(relayUrl) : gt`T3 Connect`;
  const isActive = pathname === "/settings/t3-connect";

  return (
    <SidebarMenu>
      <SidebarMenuItem>
        <SidebarMenuButton
          data-settings-section="/settings/t3-connect"
          aria-current={isActive ? "page" : undefined}
          isActive={isActive}
          title={relayUrl ?? hostLabel}
          onPointerEnter={() => void router.preloadRoute({ to: "/settings/t3-connect" })}
          onFocus={() => void router.preloadRoute({ to: "/settings/t3-connect" })}
          onClick={() => {
            onNavigate?.();
            void navigate({
              to: "/settings/t3-connect",
              hash: "",
              replace: true,
              hashScrollIntoView: false,
            });
          }}
        >
          <ServerIcon />
          <span className={cn("min-w-0 flex-1 truncate", compact && "max-md:sr-only")}>
            {hostLabel}
          </span>
          {totalCount !== null ? (
            <span className={cn("shrink-0", compact && "max-md:hidden")}>
              <Badge variant="secondary" size="sm">
                {totalCount}
              </Badge>
            </span>
          ) : null}
        </SidebarMenuButton>
      </SidebarMenuItem>
    </SidebarMenu>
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

function ConfiguredT3ConnectSidebarSignIn({ compact = false, onNavigate }: SidebarT3ConnectProps) {
  const { isLoaded, isSignedIn } = useCloudAuth();
  const loadFailed = useClerkLoadFailed();
  const { openAuthPrompt } = useT3ConnectAuthPrompt();
  const router = useRouter();
  const pathname = useLocation({ select: (location) => location.pathname });
  const selfHosted = hasSelfHostedCloudConfig();
  const isActive = selfHosted && pathname === "/settings/t3-connect";

  if (loadFailed) {
    return (
      <SidebarMenu>
        <SidebarMenuItem>
          <SidebarMenuButton onClick={retryClerkLoad}>
            <RotateCwIcon />
            <span className={cn("truncate", compact && "max-md:sr-only")}>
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
        <SidebarMenuButton
          data-settings-section={selfHosted ? "/settings/t3-connect" : undefined}
          aria-current={isActive ? "page" : undefined}
          isActive={isActive}
          onPointerEnter={
            selfHosted ? () => void router.preloadRoute({ to: "/settings/t3-connect" }) : undefined
          }
          onFocus={
            selfHosted ? () => void router.preloadRoute({ to: "/settings/t3-connect" }) : undefined
          }
          onClick={() => {
            onNavigate?.();
            openAuthPrompt();
          }}
        >
          <LogInIcon />
          <span className={cn("truncate", compact && "max-md:sr-only")}>
            <T>Sign in to T3 Connect</T>
          </span>
        </SidebarMenuButton>
      </SidebarMenuItem>
    </SidebarMenu>
  );
}
