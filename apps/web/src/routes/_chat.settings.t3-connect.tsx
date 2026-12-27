import { createFileRoute } from "@tanstack/react-router";
import { T3ConnectSettingsPanel } from "../components/settings/T3ConnectSettingsPanel";

export const Route = createFileRoute("/_chat/settings/t3-connect")({
  component: T3ConnectSettingsPanel,
});
