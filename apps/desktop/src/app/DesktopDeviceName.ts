import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

export class DesktopDeviceName extends Context.Service<
  DesktopDeviceName,
  {
    readonly name: string | undefined;
  }
>()("@t3tools/desktop/app/DesktopDeviceName") {}

function normalizeDeviceName(value: string | null | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed && trimmed.length > 0 ? trimmed : undefined;
}

function parseMachineInfoPrettyHostname(raw: string): string | undefined {
  for (const line of raw.split(/\r?\n/g)) {
    const trimmed = line.trim();
    if (
      trimmed.length === 0 ||
      trimmed.startsWith("#") ||
      !trimmed.startsWith("PRETTY_HOSTNAME=")
    ) {
      continue;
    }
    const value = trimmed.slice("PRETTY_HOSTNAME=".length).trim();
    if (value.startsWith('"') && value.endsWith('"')) {
      return normalizeDeviceName(value.slice(1, -1).replace(/\\(["\\`$])/g, "$1"));
    }
    if (value.startsWith("'") && value.endsWith("'")) {
      return normalizeDeviceName(value.slice(1, -1));
    }
    return normalizeDeviceName(value);
  }
  return undefined;
}

const runNameQuery = Effect.fn("DesktopDeviceName.runNameQuery")(
  function* (command: string, args: readonly string[]) {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const output = yield* spawner.string(
      ChildProcess.make(command, [...args], {
        stdin: "ignore",
        stderr: "ignore",
        forceKillAfter: "1 second",
      }),
    );
    return normalizeDeviceName(output);
  },
  Effect.timeout("2 seconds"),
  Effect.orElseSucceed(() => undefined),
);

const readLinuxPrettyHostname = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const raw = yield* fileSystem
    .readFileString("/etc/machine-info")
    .pipe(Effect.orElseSucceed(() => undefined));
  const fromFile = raw ? parseMachineInfoPrettyHostname(raw) : undefined;
  if (fromFile) return fromFile;
  return yield* runNameQuery("hostnamectl", ["--pretty"]);
});

const make = Effect.gen(function* () {
  const platform = yield* HostProcess.Platform;
  // Resolved once at startup because the renderer reads client metadata synchronously.
  const friendly =
    platform === "darwin"
      ? yield* runNameQuery("scutil", ["--get", "ComputerName"])
      : platform === "linux"
        ? yield* readLinuxPrettyHostname
        : undefined;
  if (friendly) {
    return DesktopDeviceName.of({ name: friendly });
  }
  const hostname = normalizeDeviceName(yield* HostProcess.Hostname);
  const cleaned =
    platform === "darwin" && hostname?.endsWith(".local")
      ? normalizeDeviceName(hostname.slice(0, -".local".length))
      : hostname;
  return DesktopDeviceName.of({ name: cleaned });
});

export const layer = Layer.effect(DesktopDeviceName, make);
