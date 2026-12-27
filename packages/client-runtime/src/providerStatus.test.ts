import type { AcpCapabilityReport } from "@t3tools/contracts/acpRegistry";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import { describe, expect, it } from "vite-plus/test";

import {
  isDiscoveringSignInMethods,
  providerAccountHasContent,
  signsInOutsideApp,
} from "./providerSignIn.ts";
import {
  acpDiagnosticIsStale,
  acpDiagnosticRows,
  acpLoadConfigurationOutcomeMessage,
  getProviderSummary,
} from "./providerStatus.ts";

const provider: ServerProvider = {
  instanceId: ProviderInstanceId.make("codex"),
  driver: ProviderDriverKind.make("codex"),
  enabled: true,
  installed: true,
  version: "1.0.0",
  status: "ready",
  auth: { status: "authenticated", label: "ChatGPT" },
  checkedAt: "2026-08-23T00:00:00.000Z",
  models: [],
  slashCommands: [],
  skills: [],
};

describe("getProviderSummary", () => {
  it("does not hide a provider error behind a previous authenticated state", () => {
    expect(
      getProviderSummary({
        ...provider,
        status: "error",
        message: "The provider process failed to start.",
      }),
    ).toEqual({
      headline: "Unavailable",
      detail: "The provider process failed to start.",
    });
  });

  it("keeps authentication failures actionable when their provider status is error", () => {
    expect(
      getProviderSummary({
        ...provider,
        status: "error",
        auth: { status: "unauthenticated" },
        message: "Run codex login.",
      }),
    ).toEqual({
      headline: "Not signed in",
      detail: "Run codex login.",
    });
  });
});

describe("ACP diagnostics and passive sign-in state", () => {
  const baseReport: AcpCapabilityReport = {
    instanceId: ProviderInstanceId.make("acpRegistry_hermes"),
    checkedAt: "2026-08-23T00:00:00.000Z",
    enabled: true,
    source: "local",
    revision: "11111111-1111-4111-8111-111111111111",
    executable: { at: "2026-08-23T00:00:00.000Z", stale: false, state: "found" },
    handshake: null,
    auth: "unknown",
    authCheckedAt: null,
    catalog: null,
    mcpConfigSentAt: null,
    t3ToolObservedAt: null,
    lastFailure: null,
  };

  it("reports executable, handshake, sign-in, models, and T3 tools independently", () => {
    const unknownRows = acpDiagnosticRows(baseReport);
    expect(unknownRows.map((row) => [row.key, row.value, row.tone])).toEqual([
      ["executable", "Found", "success"],
      ["handshake", "No handshake observed yet", "muted"],
      ["auth", "Sign-in not checked", "muted"],
      ["catalog", "No models reported yet", "muted"],
      ["mcp", "No tool call observed yet", "muted"],
    ]);
    expect(acpDiagnosticIsStale(baseReport)).toBe(false);

    const observed: AcpCapabilityReport = {
      ...baseReport,
      handshake: {
        at: "2026-08-23T00:00:00.000Z",
        stale: true,
        origin: "session",
        protocol: "v2",
        list: "advertised",
        load: "advertised",
        resume: "not_advertised",
        delete: "advertised",
        image: "advertised",
        audio: "not_advertised",
        httpMcp: "advertised",
        acpMcp: "not_advertised",
      },
      auth: "authenticated",
      catalog: {
        at: "2026-08-23T00:00:00.000Z",
        stale: false,
        origin: "session",
        state: "reported",
        count: 65535,
      },
      mcpConfigSentAt: "2026-08-23T00:00:00.000Z",
      t3ToolObservedAt: "2026-08-23T00:00:00.000Z",
    };
    expect(acpDiagnosticIsStale(observed)).toBe(true);
    expect(acpDiagnosticRows(observed).map((row) => [row.key, row.value, row.tone])).toEqual([
      ["executable", "Found", "success"],
      ["handshake", "ACP handshake completed", "success"],
      ["auth", "Signed in", "success"],
      ["catalog", "65535+ models", "success"],
      ["mcp", "T3 tool call observed", "success"],
    ]);
    expect(acpLoadConfigurationOutcomeMessage({ outcome: "busy", cleanup: "unneeded" })).toEqual({
      tone: "warning",
      text: "The agent is busy. Try again later.",
    });
  });

  it("does not spin forever or claim external-only sign-in while ACP methods are pending discovery", () => {
    const acpProvider: ServerProvider = {
      ...provider,
      instanceId: ProviderInstanceId.make("acpRegistry_hermes"),
      driver: ProviderDriverKind.make("acpRegistry"),
      auth: { status: "unknown" },
    };
    const pendingAuth = { phase: "idle" as const, methods: [], methodsPendingDiscovery: true };
    expect(isDiscoveringSignInMethods(acpProvider, pendingAuth)).toBe(false);
    expect(signsInOutsideApp(acpProvider, pendingAuth)).toBe(false);
    expect(providerAccountHasContent(acpProvider, pendingAuth)).toBe(true);

    const discoveredEmpty = { phase: "idle" as const, methods: [] };
    expect(signsInOutsideApp(acpProvider, discoveredEmpty)).toBe(true);
  });
});
