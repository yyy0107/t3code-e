import { useAtomValue } from "@effect/atom-react";
import {
  acpDiagnosticFailureMessage,
  acpDiagnosticIsStale,
  acpDiagnosticProbeErrorMessage,
  acpDiagnosticRows,
  acpLoadConfigurationOutcomeMessage,
} from "@t3tools/client-runtime/provider-status";
import {
  isAtomCommandInterrupted,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { AcpCapabilityReport } from "@t3tools/contracts/acpRegistry";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { msg } from "gt-i18n";
import { useRef, useState } from "react";

import { useMessages } from "../../i18n/messages.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment } from "../../state/server.ts";
import { GroupedRow, GroupedSection } from "../../ui/Grouped.tsx";
import { confirm } from "../../ui/uikit.ts";
import { ActionRow, StatusRow } from "./controls.tsx";
import { ProblemRow } from "./ProblemRow.tsx";
import { footerOf } from "./ProviderFields.tsx";
import { ProviderStatusDot } from "./ProviderStatusDot.tsx";

export function AcpCapabilitiesSection({
  environmentId,
  instanceId,
  locked,
}: {
  readonly environmentId: EnvironmentId;
  readonly instanceId: ProviderInstanceId;
  readonly locked: boolean;
}) {
  return (
    <InstanceAcpCapabilities
      key={JSON.stringify([environmentId, instanceId])}
      environmentId={environmentId}
      instanceId={instanceId}
      locked={locked}
    />
  );
}

function InstanceAcpCapabilities({
  environmentId,
  instanceId,
  locked,
}: {
  readonly environmentId: EnvironmentId;
  readonly instanceId: ProviderInstanceId;
  readonly locked: boolean;
}) {
  const m = useMessages();
  const serverConfig = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const supportsDiagnostics = serverConfig?.acpDiagnosticsV1 === true;
  const canRead = useAtomValue(
    serverEnvironment.probeAcpCapabilities.permissionAtom(environmentId),
  );
  const hasManagePermission = useAtomValue(
    serverEnvironment.loadAcpConfiguration.permissionAtom(environmentId),
  );
  const canManage = !locked && hasManagePermission;

  const [report, setReport] = useState<AcpCapabilityReport | null>(null);
  const [probing, setProbing] = useState(false);
  const [loadingConfig, setLoadingConfig] = useState(false);
  const [probeError, setProbeError] = useState<string | null>(null);
  const [loadMessage, setLoadMessage] = useState<string | null>(null);
  const requestSeq = useRef(0);

  if (!canRead) return null;

  const runProbe = async () => {
    if (probing || loadingConfig) return;
    const seq = ++requestSeq.current;
    setProbing(true);
    setProbeError(null);
    const result = await runAtomCommand(
      appAtomRegistry,
      serverEnvironment.probeAcpCapabilities,
      { environmentId, input: { instanceId } },
      { reportFailure: false, reportDefect: false },
    );
    if (seq !== requestSeq.current) return;
    setProbing(false);
    if (result._tag === "Success") {
      setReport(result.value);
      return;
    }
    if (!isAtomCommandInterrupted(result)) {
      setProbeError(acpDiagnosticProbeErrorMessage(squashAtomCommandFailure(result), m));
    }
  };

  const runLoadConfiguration = async () => {
    if (!report || !report.enabled || loadingConfig || probing) return;
    const revision = report.revision;
    const confirmed = await confirm({
      title: m(msg("Load models and sign-in methods")),
      message: m(msg("This starts the agent and may create a session that stays in its history.")),
      confirmText: m(msg("Run on the selected environment")),
    });
    if (!confirmed) return;
    const seq = ++requestSeq.current;
    setLoadingConfig(true);
    setLoadMessage(null);
    setProbeError(null);
    const result = await runAtomCommand(
      appAtomRegistry,
      serverEnvironment.loadAcpConfiguration,
      { environmentId, input: { instanceId, revision } },
      { reportFailure: false, reportDefect: false },
    );
    if (seq !== requestSeq.current) return;
    setLoadingConfig(false);
    if (result._tag === "Success") {
      setLoadMessage(acpLoadConfigurationOutcomeMessage(result.value, m).text);
      await runProbe();
      return;
    }
    if (!isAtomCommandInterrupted(result)) {
      setProbeError(acpDiagnosticProbeErrorMessage(squashAtomCommandFailure(result), m));
    }
  };

  const rows = report ? acpDiagnosticRows(report, m) : null;
  const stale = report ? acpDiagnosticIsStale(report) : false;
  const failureMessage = report ? acpDiagnosticFailureMessage(report, m) : null;

  return (
    <GroupedSection
      title={m(msg("ACP capabilities"))}
      separated
      {...footerOf(
        !supportsDiagnostics
          ? m(msg("Update the server to check ACP capabilities."))
          : m(msg("This check reads existing information without starting the agent.")),
        stale ? m(msg("These results may be out of date.")) : undefined,
        loadMessage ?? undefined,
      )}
    >
      {!supportsDiagnostics ? (
        <GroupedRow
          title={m(msg("Check ACP capabilities"))}
          detail={m(msg({ context: "provider status" })`Unavailable`)}
        />
      ) : (
        <>
          <ActionRow
            icon="magnifyingglass"
            title={m(msg("Check ACP capabilities"))}
            busy={probing}
            disabled={probing || loadingConfig}
            onPress={() => void runProbe()}
          />
          {probeError ? (
            <ProblemRow
              title={m(msg("Check ACP capabilities"))}
              reason={probeError}
              retry={() => void runProbe()}
            />
          ) : null}
          {failureMessage ? (
            <ProblemRow title={m(msg("Last error"))} reason={failureMessage} />
          ) : null}
          {rows
            ? rows.map((row) => (
                <StatusRow
                  key={row.key}
                  mark={<ProviderStatusDot tone={row.tone} />}
                  title={row.label}
                  value={row.value}
                  line={row.detail ?? undefined}
                />
              ))
            : null}
          {canManage && report?.enabled ? (
            <ActionRow
              icon="arrow.clockwise"
              title={m(msg("Load models and sign-in methods"))}
              busy={loadingConfig}
              disabled={loadingConfig || probing}
              onPress={() => void runLoadConfiguration()}
            />
          ) : null}
        </>
      )}
    </GroupedSection>
  );
}
