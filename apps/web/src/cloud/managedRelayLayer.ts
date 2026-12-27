import { DpopProof, ManagedRelay } from "@t3tools/client-runtime/relay";
import { RelayWebClientId } from "@t3tools/contracts/relay";
import * as Layer from "effect/Layer";

import { loadOrCreateProofKey } from "./dpop";
import { hasSelfHostedCloudConfig } from "./publicConfig";

const layerRelayDpopSigner = DpopProof.layerSigner({
  keyStore: "indexed-db",
  loadOrCreateKey: loadOrCreateProofKey(),
});

export const layer = (relayUrl: string, resolveRelayUrl?: () => string | null | undefined) =>
  ManagedRelay.layer({
    relayUrl,
    ...(resolveRelayUrl ? { resolveRelayUrl } : {}),
    clientId: RelayWebClientId,
    isSelfHosted: hasSelfHostedCloudConfig,
  }).pipe(Layer.provideMerge(layerRelayDpopSigner));
