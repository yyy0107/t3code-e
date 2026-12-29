import { describe, expect, it } from "@effect/vitest";
import * as Schema from "effect/Schema";

import {
  AcpCapabilityProbeInput,
  AcpLoadConfigurationInput,
  isDirectAcpCommand,
  AcpRegistryManagedBinaryUninstallInput,
  AcpRegistryManagedBinaryUninstallResult,
  officialAcpRegistryIconUrlForAgentId,
  resolveOfficialAcpRegistryIconUrl,
} from "./acpRegistry.ts";

const decodeUninstallInput = Schema.decodeUnknownSync(AcpRegistryManagedBinaryUninstallInput);
const decodeUninstallResult = Schema.decodeUnknownSync(AcpRegistryManagedBinaryUninstallResult);

describe("ACP Registry contracts", () => {
  it("rejects extra execution fields on both ACP requests and wrappers on quick setup", () => {
    const read = Schema.decodeUnknownSync(AcpCapabilityProbeInput);
    const setup = Schema.decodeUnknownSync(AcpLoadConfigurationInput);
    const target = { instanceId: "acp-test" };
    const confirmed = { ...target, revision: "7733812b-496e-4927-a775-62e330f85b27" };
    expect(read(target)).toEqual(target);
    expect(setup(confirmed)).toEqual(confirmed);
    for (const key of [
      "command",
      "args",
      "env",
      "cwd",
      "force",
      "agentId",
      "timeout",
      "environmentId",
    ]) {
      expect(() => read({ ...target, [key]: "forbidden" })).toThrow();
      expect(() => setup({ ...confirmed, [key]: "forbidden" })).toThrow();
    }
    expect(isDirectAcpCommand("/Applications/My Agent/agent", ["", " $HOME ", "'quoted'"])).toBe(
      true,
    );
    for (const command of [
      "sh",
      "/bin/bash",
      "../other",
      "cmd.exe",
      "pwsh",
      "npx",
      "hermes acp",
      "agent.cmd",
      "python3",
    ]) {
      expect(isDirectAcpCommand(command, ["-c", "fake"])).toBe(false);
    }
  });
  it("accepts only official Registry icon URLs and safe agent IDs", () => {
    expect(officialAcpRegistryIconUrlForAgentId("antigravity-acp")).toBe(
      "https://cdn.agentclientprotocol.com/registry/v1/latest/antigravity-acp.svg",
    );
    expect(officialAcpRegistryIconUrlForAgentId("../antigravity-acp")).toBeNull();
    expect(
      resolveOfficialAcpRegistryIconUrl(
        "https://cdn.agentclientprotocol.com/registry/v1/latest/pi-acp.svg",
      ),
    ).toBe("https://cdn.agentclientprotocol.com/registry/v1/latest/pi-acp.svg");
    expect(
      resolveOfficialAcpRegistryIconUrl(
        "https://cdn.agentclientprotocol.com/registry/icons/gemini.png",
      ),
    ).toBe("https://cdn.agentclientprotocol.com/registry/icons/gemini.png");
    expect(
      resolveOfficialAcpRegistryIconUrl("http://cdn.agentclientprotocol.com/icon.png"),
    ).toBeNull();
    expect(
      resolveOfficialAcpRegistryIconUrl("https://cdn.agentclientprotocol.com:8443/icon.png"),
    ).toBeNull();
    expect(
      resolveOfficialAcpRegistryIconUrl(
        "https://cdn.agentclientprotocol.com.evil/registry/v1/latest/pi-acp.svg",
      ),
    ).toBeNull();
    expect(
      resolveOfficialAcpRegistryIconUrl(
        "https://user@cdn.agentclientprotocol.com/registry/v1/latest/pi-acp.svg",
      ),
    ).toBeNull();
  });

  it("decodes managed binary uninstall payloads and rejects unsafe agent IDs", () => {
    expect(decodeUninstallInput({ agentId: "  example-agent  " })).toEqual({
      agentId: "example-agent",
    });
    expect(decodeUninstallResult({ agentId: "example-agent", removed: false })).toEqual({
      agentId: "example-agent",
      removed: false,
    });
    expect(() => decodeUninstallInput({ agentId: "../example-agent" })).toThrow();
  });
});
