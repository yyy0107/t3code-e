import { describe, expect, it } from "vite-plus/test";

import { isSecureRelayUrl, normalizeSecureRelayUrl } from "./relayUrl.ts";

describe("normalizeSecureRelayUrl", () => {
  it("normalizes secure relay origins", () => {
    expect(normalizeSecureRelayUrl(" https://relay.example.test/// ")).toBe(
      "https://relay.example.test",
    );
    expect(normalizeSecureRelayUrl("https://relay.example.test:8443/")).toBe(
      "https://relay.example.test:8443",
    );
    expect(normalizeSecureRelayUrl("http://10.222.222.10:8787/")).toBe("http://10.222.222.10:8787");
    expect(normalizeSecureRelayUrl("http://47.100.1.2:8787")).toBe("http://47.100.1.2:8787");
    expect(normalizeSecureRelayUrl("http://127.0.0.1:8787")).toBe("http://127.0.0.1:8787");
  });

  it.each([
    "http://relay.example.test",
    "https://user:password@relay.example.test",
    "https://relay.example.test/path",
  ])("rejects unsafe relay URL %s", (value) => {
    expect(normalizeSecureRelayUrl(value)).toBeNull();
    expect(isSecureRelayUrl(value)).toBe(false);
  });
});
