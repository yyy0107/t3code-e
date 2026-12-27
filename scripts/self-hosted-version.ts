import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Console from "effect/Console";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import { nextSelfHostedNightlyRelease } from "./lib/self-hosted-version.ts";

const DesktopPackageJson = Schema.fromJsonString(Schema.Struct({ version: Schema.String }));
const decodeDesktopPackageJson = Schema.decodeUnknownEffect(DesktopPackageJson);
const encodeNextReleaseJson = Schema.encodeEffect(
  Schema.fromJsonString(
    Schema.Struct({
      coreVersion: Schema.String,
      versionName: Schema.String,
      versionCode: Schema.Number,
    }),
  ),
);

function readArg(flag: string): string | undefined {
  const index = process.argv.indexOf(flag);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

const main = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const desktopPkgPath = path.resolve(import.meta.dirname, "../apps/desktop/package.json");
  const desktopPkg = yield* decodeDesktopPackageJson(yield* fs.readFileString(desktopPkgPath));
  const currentVersionName = readArg("--current-version");
  const rawCode = readArg("--current-code");
  const currentVersionCode = rawCode !== undefined ? Number(rawCode) : undefined;
  const now = yield* DateTime.now;
  const next = nextSelfHostedNightlyRelease({
    desktopPackageVersion: desktopPkg.version,
    currentVersionName,
    currentVersionCode,
    now,
  });
  yield* Console.log(yield* encodeNextReleaseJson(next));
}).pipe(Effect.provide(NodeServices.layer));

NodeRuntime.runMain(main);
