import { useClerk } from "@clerk/react";

import { hasSelfHostedCloudConfig } from "../../cloud/publicConfig";

function selfHostedLoadFailed(): boolean {
  return false;
}

function useClerkInstanceLoadFailed(): boolean {
  return useClerk().status === "error";
}

export const useClerkLoadFailed: () => boolean = hasSelfHostedCloudConfig()
  ? selfHostedLoadFailed
  : useClerkInstanceLoadFailed;

export function retryClerkLoad() {
  // Clerk never retries a failed script load. managedAuth starts it over when the
  // network returns; for any other failure a reload is the only recovery.
  window.location.reload();
}
