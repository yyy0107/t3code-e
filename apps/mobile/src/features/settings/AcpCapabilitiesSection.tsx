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
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { AcpCapabilityReport } from "@t3tools/contracts/acpRegistry";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { useGT, useMessages } from "gt-react-native";
import { useRef, useState } from "react";

import * as Dialog from "../../components/ui/Dialog";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListRowLayout } from "../../components/ui/ListRowLayout";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { ProblemRow } from "./components/ProblemRow";
import { ProviderStatusDot } from "./components/ProviderStatusDot";
import { SettingsSection } from "./components/SettingsSection";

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
  const gt = useGT();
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

  const probeCapabilities = useAtomCommand(serverEnvironment.probeAcpCapabilities, {
    reportFailure: false,
    reportDefect: false,
  });
  const loadConfiguration = useAtomCommand(serverEnvironment.loadAcpConfiguration, {
    reportFailure: false,
    reportDefect: false,
  });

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
    const result = await probeCapabilities({ environmentId, input: { instanceId } });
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

  const runLoadConfiguration = () => {
    if (!report || !report.enabled || loadingConfig || probing) return;
    const revision = report.revision;
    void Dialog.confirm({
      title: gt`Load models and sign-in methods`,
      message: gt`This starts the agent and may create a session that stays in its history.`,
      confirmText: gt`Run on the selected environment`,
      onConfirm: () => {
        void (async () => {
          const seq = ++requestSeq.current;
          setLoadingConfig(true);
          setLoadMessage(null);
          setProbeError(null);
          const result = await loadConfiguration({
            environmentId,
            input: { instanceId, revision },
          });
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
        })();
      },
    });
  };

  const rows = report ? acpDiagnosticRows(report, m) : null;
  const stale = report ? acpDiagnosticIsStale(report) : false;
  const failureMessage = report ? acpDiagnosticFailureMessage(report, m) : null;
  const footer = !supportsDiagnostics
    ? gt`Update the server to check ACP capabilities.`
    : [
        gt`This check reads existing information without starting the agent.`,
        stale ? gt`These results may be out of date.` : undefined,
        loadMessage ?? undefined,
      ]
        .filter(Boolean)
        .join("\n");

  return (
    <SettingsSection title={gt`ACP capabilities`} separated footer={footer}>
      {!supportsDiagnostics ? (
        <ListRowLayout label={gt`Check ACP capabilities`} detail={gt`Unavailable`} />
      ) : (
        <>
          <ListActionRow
            icon="magnifyingglass"
            label={gt`Check ACP capabilities`}
            loading={probing}
            disabled={probing || loadingConfig}
            onPress={() => void runProbe()}
          />
          {probeError ? (
            <ProblemRow
              title={gt`Check ACP capabilities`}
              reason={probeError}
              retry={() => void runProbe()}
            />
          ) : null}
          {failureMessage ? <ProblemRow title={gt`Last error`} reason={failureMessage} /> : null}
          {rows
            ? rows.map((row) => (
                <ListRowLayout
                  key={row.key}
                  mark={<ProviderStatusDot tone={row.tone} />}
                  label={row.label}
                  detail={row.value}
                  description={row.detail ?? undefined}
                />
              ))
            : null}
          {canManage && report?.enabled ? (
            <ListActionRow
              icon="arrow.clockwise"
              label={gt`Load models and sign-in methods`}
              loading={loadingConfig}
              disabled={loadingConfig || probing}
              onPress={runLoadConfiguration}
            />
          ) : null}
        </>
      )}
    </SettingsSection>
  );
}
