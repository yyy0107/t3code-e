import { useAtomValue } from "@effect/atom-react";
import {
  acpDiagnosticFailureMessage,
  acpDiagnosticIsStale,
  acpDiagnosticProbeErrorMessage,
  acpDiagnosticRows,
  acpLoadConfigurationOutcomeMessage,
  type AcpDiagnosticTone,
} from "@t3tools/client-runtime/provider-status";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { AcpCapabilityReport } from "@t3tools/contracts/acpRegistry";
import { AuthOrchestrationReadScope, AuthProvidersManageScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { T, useGT, useMessages } from "gt-react";
import { useRef, useState } from "react";

import { ensureLocalApi } from "../../localApi";
import { serverEnvironment } from "../../state/server";
import { readEnvironmentScope, useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { Alert, AlertDescription } from "../ui/alert";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { SettingsRow, SettingsSection } from "./settingsLayout";

function badgeVariant(tone: AcpDiagnosticTone): "success" | "warning" | "error" | "secondary" {
  switch (tone) {
    case "success":
      return "success";
    case "warning":
      return "warning";
    case "danger":
      return "error";
    case "muted":
      return "secondary";
  }
}

export function AcpCapabilitiesSection({
  environmentId,
  instanceId,
  readOnly,
}: {
  readonly environmentId: EnvironmentId;
  readonly instanceId: ProviderInstanceId;
  readonly readOnly: boolean;
}) {
  return (
    <InstanceAcpCapabilities
      key={JSON.stringify([environmentId, instanceId])}
      environmentId={environmentId}
      instanceId={instanceId}
      readOnly={readOnly}
    />
  );
}

function InstanceAcpCapabilities({
  environmentId,
  instanceId,
  readOnly,
}: {
  readonly environmentId: EnvironmentId;
  readonly instanceId: ProviderInstanceId;
  readonly readOnly: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const serverConfig = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const supportsDiagnostics = serverConfig?.acpDiagnosticsV1 === true;
  const canRead = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  const hasManageScope = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  const canManage = !readOnly && hasManageScope;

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
  const [loadMessage, setLoadMessage] = useState<{
    readonly tone: "success" | "warning" | "danger";
    readonly text: string;
  } | null>(null);
  const requestSeq = useRef(0);

  if (!canRead) return null;

  const runProbe = async () => {
    if (!readEnvironmentScope(environmentId, AuthOrchestrationReadScope)) return;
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

  const runLoadConfiguration = async () => {
    if (!report || !report.enabled || loadingConfig || probing) return;
    if (!readEnvironmentScope(environmentId, AuthProvidersManageScope)) return;
    const confirmed = await ensureLocalApi().dialogs.confirm(
      gt`This starts the agent and may create a session that stays in its history.`,
      { initialFocus: "cancel" },
    );
    if (!confirmed || !readEnvironmentScope(environmentId, AuthProvidersManageScope)) return;
    const seq = ++requestSeq.current;
    setLoadingConfig(true);
    setLoadMessage(null);
    setProbeError(null);
    const result = await loadConfiguration({
      environmentId,
      input: { instanceId, revision: report.revision },
    });
    if (seq !== requestSeq.current) return;
    setLoadingConfig(false);
    if (result._tag === "Success") {
      setLoadMessage(acpLoadConfigurationOutcomeMessage(result.value, m));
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
    <SettingsSection title={gt`ACP capabilities`}>
      {!supportsDiagnostics ? (
        <SettingsRow
          title={gt`Check ACP capabilities`}
          description={gt`Update the server to check ACP capabilities.`}
        />
      ) : (
        <>
          <SettingsRow
            title={gt`Check ACP capabilities`}
            description={gt`This check reads existing information without starting the agent.`}
            control={
              <Button
                size="sm"
                variant="outline"
                disabled={probing || loadingConfig}
                onClick={() => void runProbe()}
              >
                {probing ? <Spinner aria-hidden /> : null}
                <T>Check ACP capabilities</T>
              </Button>
            }
          />
          {probeError ? (
            <div className="px-3 pb-3 sm:px-4">
              <Alert variant="error" role="status">
                <AlertDescription>{probeError}</AlertDescription>
              </Alert>
            </div>
          ) : null}
          {loadMessage ? (
            <div className="px-3 pb-3 sm:px-4">
              <Alert
                variant={
                  loadMessage.tone === "success"
                    ? "info"
                    : loadMessage.tone === "warning"
                      ? "warning"
                      : "error"
                }
                role="status"
              >
                <AlertDescription>{loadMessage.text}</AlertDescription>
              </Alert>
            </div>
          ) : null}
          {stale ? (
            <div className="px-3 pb-3 sm:px-4">
              <Alert variant="warning" role="status">
                <AlertDescription>
                  <T>These results may be out of date.</T>
                </AlertDescription>
              </Alert>
            </div>
          ) : null}
          {failureMessage ? (
            <div className="px-3 pb-3 sm:px-4">
              <Alert variant="warning" role="status">
                <AlertDescription>{failureMessage}</AlertDescription>
              </Alert>
            </div>
          ) : null}
          {rows
            ? rows.map((row) => (
                <SettingsRow
                  key={row.key}
                  title={row.label}
                  description={row.detail ?? undefined}
                  control={
                    <Badge variant={badgeVariant(row.tone)} size="sm">
                      {row.value}
                    </Badge>
                  }
                />
              ))
            : null}
          {canManage && report?.enabled ? (
            <SettingsRow
              title={gt`Load models and sign-in methods`}
              description={gt`This starts the agent and may create a session that stays in its history.`}
              control={
                <Button
                  size="sm"
                  variant="outline"
                  disabled={loadingConfig || probing}
                  onClick={() => void runLoadConfiguration()}
                >
                  {loadingConfig ? <Spinner aria-hidden /> : null}
                  <T>Load models and sign-in methods</T>
                </Button>
              }
            />
          ) : null}
        </>
      )}
    </SettingsSection>
  );
}
