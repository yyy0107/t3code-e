// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-console, effecttsgo/global-fetch -- standalone release CLI orchestrating local builds, scp/ssh publishing, and HTTP verification.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeTimersPromises from "node:timers/promises";
import * as NodeUtil from "node:util";
import { compareSemverVersions } from "@t3tools/shared/semver";
import * as DateTime from "effect/DateTime";

import {
  extractReleaseNotesFromUpdateYaml,
  injectReleaseNotesIntoUpdateYaml,
  parseAndroidManifest,
  parseSelfHostedReleaseNoteItems,
  preprocessNotesArgv,
  renderSelfHostedIndexHtml,
  resolveRequiredReleaseNotes,
  type RemoteFileEntry,
} from "./lib/self-hosted-release-notes.ts";
import { nextSelfHostedNightlyRelease } from "./lib/self-hosted-version.ts";

type DesktopTarget = "mac" | "win";

const REPO_ROOT = NodePath.resolve(import.meta.dirname, "..");
const DEFAULT_OUTPUT_DIR = NodePath.join(REPO_ROOT, "apps/mobile/dist/desktop");
const DEFAULT_RELAY_URL = (process.env.T3CODE_RELAY_URL ?? "http://47.100.0.130").replace(
  /\/+$/,
  "",
);
const DEFAULT_SSH_HOST = "ali";
const DEFAULT_REMOTE_DIR = "/var/www/t3-releases";
const DEFAULT_CSC_NAME = process.env.CSC_NAME ?? "T3 Code Local Signer";
const PRIVATE_FEED_URL = "http://127.0.0.1:19477/nightly-mac.yml";
const MAX_VERSIONS_PER_PLATFORM = 3;
const FEED_VERSION_PATTERN = /^\s*version\s*:\s*['"]?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)['"]?\s*$/m;
const SEMVER_PATTERN = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const MAC_DMG_PATTERN = /^T3-Code-(\d+\.\d+\.\d+-nightly\.\d{8}\.\d+)-arm64\.dmg$/;
const WIN_EXE_PATTERN = /^T3-Code-(\d+\.\d+\.\d+-nightly\.\d{8}\.\d+)-x64\.exe$/;
const ANDROID_APK_PATTERN =
  /^t3code-nitro-nightly-(\d+\.\d+\.\d+-nightly\.\d{8}\.\d+)-([0-9a-f]+)-arm64-release\.apk$/;

interface ParsedOptions {
  readonly targets: ReadonlyArray<DesktopTarget>;
  readonly explicitVersion: string | undefined;
  readonly outputDir: string;
  readonly relayUrl: string;
  readonly sshHost: string;
  readonly remoteDir: string;
  readonly cscName: string;
  readonly releaseNotes: string;
  readonly skipBuild: boolean;
  readonly waitPrivate: boolean;
  readonly dryRun: boolean;
}

function parseTargets(raw: string | undefined): ReadonlyArray<DesktopTarget> {
  const parts = (raw ?? "mac,win")
    .split(",")
    .map((part) => part.trim().toLowerCase())
    .filter((part) => part.length > 0);
  const targets: DesktopTarget[] = [];
  for (const part of parts) {
    if (part !== "mac" && part !== "win") {
      throw new Error(`Unsupported target '${part}'. Expected 'mac', 'win', or 'mac,win'.`);
    }
    if (!targets.includes(part)) targets.push(part);
  }
  if (targets.length === 0) {
    throw new Error("At least one target ('mac' or 'win') must be specified.");
  }
  return targets;
}

function parseCliOptions(): ParsedOptions {
  const optionDefs = {
    targets: { type: "string" },
    version: { type: "string" },
    "output-dir": { type: "string" },
    "relay-url": { type: "string" },
    "ssh-host": { type: "string" },
    "remote-dir": { type: "string" },
    "csc-name": { type: "string" },
    notes: { type: "string" },
    "notes-file": { type: "string" },
    "skip-build": { type: "boolean", default: false },
    "no-wait-private": { type: "boolean", default: false },
    "dry-run": { type: "boolean", default: false },
  } as const;
  const knownFlags = new Set(Object.keys(optionDefs).map((key) => `--${key}`));
  const { values } = NodeUtil.parseArgs({
    args: preprocessNotesArgv(process.argv.slice(2), knownFlags),
    options: optionDefs,
  });
  const explicitVersion = values.version?.trim();
  if (explicitVersion && !SEMVER_PATTERN.test(explicitVersion)) {
    throw new Error(`Invalid --version '${explicitVersion}'.`);
  }
  const releaseNotes = resolveRequiredReleaseNotes({
    notes: values.notes,
    notesFile: values["notes-file"],
    cwd: process.cwd(),
  });
  return {
    targets: parseTargets(values.targets),
    explicitVersion,
    outputDir: NodePath.resolve(values["output-dir"] ?? DEFAULT_OUTPUT_DIR),
    relayUrl: (values["relay-url"] ?? DEFAULT_RELAY_URL).replace(/\/+$/, ""),
    sshHost: values["ssh-host"] ?? DEFAULT_SSH_HOST,
    remoteDir: (values["remote-dir"] ?? DEFAULT_REMOTE_DIR).replace(/\/+$/, ""),
    cscName: values["csc-name"] ?? DEFAULT_CSC_NAME,
    releaseNotes,
    skipBuild: values["skip-build"],
    waitPrivate: !values["no-wait-private"],
    dryRun: values["dry-run"],
  };
}

function runInherit(program: string, args: ReadonlyArray<string>, env?: NodeJS.ProcessEnv): void {
  const result = NodeChildProcess.spawnSync(program, args, {
    cwd: REPO_ROOT,
    stdio: "inherit",
    env: env ?? process.env,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`${program} ${args.join(" ")} exited with code ${result.status ?? "null"}`);
  }
}

function runCapture(program: string, args: ReadonlyArray<string>, input?: string): string {
  const result = NodeChildProcess.spawnSync(program, args, {
    cwd: REPO_ROOT,
    encoding: "utf8",
    input,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(
      `${program} ${args.join(" ")} failed (${result.status ?? "null"}): ${result.stderr.trim()}`,
    );
  }
  return result.stdout;
}

async function fetchTextOrNull(url: string, timeoutMs = 15_000): Promise<string | null> {
  try {
    const response = await fetch(url, {
      signal: AbortSignal.timeout(timeoutMs),
      headers: { "Cache-Control": "no-cache" },
    });
    if (!response.ok) return null;
    return await response.text();
  } catch {
    return null;
  }
}

function extractFeedVersion(yamlText: string | null): string | null {
  if (!yamlText) return null;
  return FEED_VERSION_PATTERN.exec(yamlText)?.[1]?.trim() ?? null;
}

async function resolveReleaseVersion(options: ParsedOptions): Promise<string> {
  if (options.explicitVersion) return options.explicitVersion;
  const desktopPkgRaw = NodeFS.readFileSync(
    NodePath.join(REPO_ROOT, "apps/desktop/package.json"),
    "utf8",
  );
  const desktopPkg = JSON.parse(desktopPkgRaw) as { version?: unknown };
  if (typeof desktopPkg.version !== "string") {
    throw new Error("apps/desktop/package.json is missing a string version.");
  }

  const [macYaml, winYaml, androidJson] = await Promise.all([
    fetchTextOrNull(`${options.relayUrl}/releases/nightly-mac.yml`),
    fetchTextOrNull(`${options.relayUrl}/releases/nightly.yml`),
    fetchTextOrNull(`${options.relayUrl}/releases/android-nightly.json`),
  ]);

  const candidates = [
    extractFeedVersion(macYaml),
    extractFeedVersion(winYaml),
    parseAndroidManifest(androidJson)?.versionName ?? null,
  ].filter((version): version is string => version !== null && SEMVER_PATTERN.test(version));

  candidates.sort((a, b) => compareSemverVersions(b, a));
  const highestExisting = candidates[0];
  return nextSelfHostedNightlyRelease({
    desktopPackageVersion: desktopPkg.version,
    currentVersionName: highestExisting,
  }).versionName;
}

function expectedFilesForTarget(
  target: DesktopTarget,
  version: string,
): {
  readonly binaries: ReadonlyArray<string>;
  readonly manifest: string;
} {
  if (target === "mac") {
    return {
      binaries: [
        `T3-Code-${version}-arm64.dmg`,
        `T3-Code-${version}-arm64.dmg.blockmap`,
        `T3-Code-${version}-arm64.zip`,
        `T3-Code-${version}-arm64.zip.blockmap`,
      ],
      manifest: "nightly-mac.yml",
    };
  }
  return {
    binaries: [`T3-Code-${version}-x64.exe`, `T3-Code-${version}-x64.exe.blockmap`],
    manifest: "nightly.yml",
  };
}

function buildTargets(options: ParsedOptions, version: string): void {
  const baseEnv: NodeJS.ProcessEnv = {
    ...process.env,
    T3CODE_SELF_HOSTED_AUTH: "1",
    T3CODE_RELAY_URL: options.relayUrl,
    T3CODE_DESKTOP_UPDATE_URL: `${options.relayUrl}/releases`,
  };
  let builtBundleOnce = false;

  for (const target of options.targets) {
    const args =
      target === "mac"
        ? [
            "scripts/build-desktop-artifact.ts",
            "--platform",
            "mac",
            "--target",
            "dmg",
            "--arch",
            "arm64",
            "--build-version",
            version,
            "--output-dir",
            options.outputDir,
            "--signed",
          ]
        : [
            "scripts/build-desktop-artifact.ts",
            "--platform",
            "win",
            "--target",
            "nsis",
            "--arch",
            "x64",
            "--build-version",
            version,
            "--output-dir",
            options.outputDir,
          ];
    if (builtBundleOnce) {
      args.push("--skip-build");
    }
    const targetEnv: NodeJS.ProcessEnv =
      target === "mac" ? { ...baseEnv, CSC_NAME: options.cscName } : baseEnv;
    console.log(`\n==> Building ${target} desktop artifact (${version})...`);
    runInherit(process.execPath, args, targetEnv);
    builtBundleOnce = true;
  }
}

function uploadArtifacts(options: ParsedOptions, version: string): void {
  const binaryPaths: string[] = [];
  const manifestUploads: Array<{ readonly localPath: string; readonly name: string }> = [];

  for (const target of options.targets) {
    const expected = expectedFilesForTarget(target, version);
    for (const fileName of expected.binaries) {
      const fullPath = NodePath.join(options.outputDir, fileName);
      if (!NodeFS.existsSync(fullPath)) {
        throw new Error(`Missing expected build artifact: ${fullPath}`);
      }
      binaryPaths.push(fullPath);
    }
    const manifestPath = NodePath.join(options.outputDir, expected.manifest);
    if (!NodeFS.existsSync(manifestPath)) {
      throw new Error(`Missing expected update manifest: ${manifestPath}`);
    }
    const manifestYaml = NodeFS.readFileSync(manifestPath, "utf8");
    const manifestVersion = extractFeedVersion(manifestYaml);
    if (manifestVersion !== version) {
      throw new Error(
        `${manifestPath} has version '${manifestVersion ?? "unknown"}', expected '${version}'.`,
      );
    }
    const yamlWithReleaseNotes = injectReleaseNotesIntoUpdateYaml(
      manifestYaml,
      options.releaseNotes,
    );
    NodeFS.writeFileSync(manifestPath, yamlWithReleaseNotes, "utf8");
    manifestUploads.push({ localPath: manifestPath, name: expected.manifest });
  }

  console.log(
    `\n==> Uploading ${binaryPaths.length} artifact files to ${options.sshHost}:${options.remoteDir}/...`,
  );
  runInherit("scp", [...binaryPaths, `${options.sshHost}:${options.remoteDir}/`]);

  for (const manifest of manifestUploads) {
    const tempRemote = `${options.remoteDir}/.${manifest.name}.tmp`;
    const finalRemote = `${options.remoteDir}/${manifest.name}`;
    runInherit("scp", [manifest.localPath, `${options.sshHost}:${tempRemote}`]);
    runInherit("ssh", [options.sshHost, `mv -f '${tempRemote}' '${finalRemote}'`]);
  }
}

function listRemoteFiles(sshHost: string, remoteDir: string): ReadonlyArray<RemoteFileEntry> {
  const output = runCapture("ssh", [
    sshHost,
    `find '${remoteDir}' -maxdepth 1 -type f -printf '%f\\t%s\\n'`,
  ]);
  return output
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .map((line) => {
      const [name = "", sizeRaw = "0"] = line.split("\t");
      return { name, sizeBytes: Number(sizeRaw) };
    })
    .filter((entry) => entry.name.length > 0 && Number.isFinite(entry.sizeBytes));
}

function formatBeijingTimestamp(date: Date): string {
  const parts = new Intl.DateTimeFormat("sv-SE", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(date);
  const pick = (type: string) => parts.find((part) => part.type === type)?.value ?? "00";
  return `${pick("year")}-${pick("month")}-${pick("day")} ${pick("hour")}:${pick("minute")}`;
}

function pruneRemoteDesktopVersions(
  options: ParsedOptions,
  activeMacVersion: string | null,
  activeWinVersion: string | null,
): ReadonlyArray<RemoteFileEntry> {
  const files = listRemoteFiles(options.sshHost, options.remoteDir);
  const toDelete: string[] = [];

  const macVersions = Array.from(
    new Set(
      files
        .map((file) => MAC_DMG_PATTERN.exec(file.name)?.[1] ?? null)
        .filter((version): version is string => version !== null),
    ),
  ).sort((a, b) => compareSemverVersions(b, a));
  const keepMac = new Set(macVersions.slice(0, MAX_VERSIONS_PER_PLATFORM));
  if (activeMacVersion) keepMac.add(activeMacVersion);
  for (const version of macVersions) {
    if (keepMac.has(version)) continue;
    for (const suffix of [
      "-arm64.dmg",
      "-arm64.dmg.blockmap",
      "-arm64.zip",
      "-arm64.zip.blockmap",
    ]) {
      toDelete.push(`T3-Code-${version}${suffix}`);
    }
  }

  const winVersions = Array.from(
    new Set(
      files
        .map((file) => WIN_EXE_PATTERN.exec(file.name)?.[1] ?? null)
        .filter((version): version is string => version !== null),
    ),
  ).sort((a, b) => compareSemverVersions(b, a));
  const keepWin = new Set(winVersions.slice(0, MAX_VERSIONS_PER_PLATFORM));
  if (activeWinVersion) keepWin.add(activeWinVersion);
  for (const version of winVersions) {
    if (keepWin.has(version)) continue;
    for (const suffix of ["-x64.exe", "-x64.exe.blockmap"]) {
      toDelete.push(`T3-Code-${version}${suffix}`);
    }
  }

  const existingNames = new Set(files.map((file) => file.name));
  const deletable = toDelete.filter((name) => existingNames.has(name));
  if (deletable.length > 0) {
    console.log(`==> Pruning ${deletable.length} stale desktop files on ${options.sshHost}...`);
    const quoted = deletable.map((name) => `'${options.remoteDir}/${name}'`).join(" ");
    runInherit("ssh", [options.sshHost, `rm -f ${quoted}`]);
    return listRemoteFiles(options.sshHost, options.remoteDir);
  }
  return files;
}

async function updateRemoteIndexHtml(options: ParsedOptions): Promise<void> {
  const [macYaml, winYaml, androidJson] = await Promise.all([
    fetchTextOrNull(`${options.relayUrl}/releases/nightly-mac.yml`),
    fetchTextOrNull(`${options.relayUrl}/releases/nightly.yml`),
    fetchTextOrNull(`${options.relayUrl}/releases/android-nightly.json`),
  ]);
  const macVersion = extractFeedVersion(macYaml);
  const winVersion = extractFeedVersion(winYaml);
  const android = parseAndroidManifest(androidJson);
  const files = pruneRemoteDesktopVersions(options, macVersion, winVersion);

  const shortSha = runCapture("git", ["rev-parse", "--short=11", "HEAD"]).trim();
  const updatedAt = formatBeijingTimestamp(DateTime.toDateUtc(DateTime.nowUnsafe()));

  const apkHistory = files
    .filter((file) => ANDROID_APK_PATTERN.test(file.name) && file.name !== android?.fileName)
    .sort((a, b) => {
      const va = ANDROID_APK_PATTERN.exec(a.name)?.[1] ?? "0.0.0";
      const vb = ANDROID_APK_PATTERN.exec(b.name)?.[1] ?? "0.0.0";
      return compareSemverVersions(vb, va);
    })
    .slice(0, MAX_VERSIONS_PER_PLATFORM - 1);

  const macLatestFile = macVersion ? `T3-Code-${macVersion}-arm64.dmg` : null;
  const macHistory = files
    .filter((file) => MAC_DMG_PATTERN.test(file.name) && file.name !== macLatestFile)
    .sort((a, b) => {
      const va = MAC_DMG_PATTERN.exec(a.name)?.[1] ?? "0.0.0";
      const vb = MAC_DMG_PATTERN.exec(b.name)?.[1] ?? "0.0.0";
      return compareSemverVersions(vb, va);
    })
    .slice(0, MAX_VERSIONS_PER_PLATFORM - 1);

  const winLatestFile = winVersion ? `T3-Code-${winVersion}-x64.exe` : null;
  const winHistory = files
    .filter((file) => WIN_EXE_PATTERN.test(file.name) && file.name !== winLatestFile)
    .sort((a, b) => {
      const va = WIN_EXE_PATTERN.exec(a.name)?.[1] ?? "0.0.0";
      const vb = WIN_EXE_PATTERN.exec(b.name)?.[1] ?? "0.0.0";
      return compareSemverVersions(vb, va);
    })
    .slice(0, MAX_VERSIONS_PER_PLATFORM - 1);

  const macNotes = parseSelfHostedReleaseNoteItems(
    extractReleaseNotesFromUpdateYaml(macYaml) ??
      (options.targets.includes("mac") ? options.releaseNotes : ""),
  );
  const winNotes = parseSelfHostedReleaseNoteItems(
    extractReleaseNotesFromUpdateYaml(winYaml) ??
      (options.targets.includes("win") ? options.releaseNotes : ""),
  );

  const html = renderSelfHostedIndexHtml({
    relayUrl: options.relayUrl,
    shortSha,
    updatedAt,
    maxVersionsPerPlatform: MAX_VERSIONS_PER_PLATFORM,
    android,
    macVersion,
    macNotes,
    winVersion,
    winNotes,
    apkHistory,
    macHistory,
    winHistory,
  });

  const tempRemote = `${options.remoteDir}/.index.html.tmp`;
  const finalRemote = `${options.remoteDir}/index.html`;
  runCapture(
    "ssh",
    [options.sshHost, `cat > '${tempRemote}' && mv -f '${tempRemote}' '${finalRemote}'`],
    html,
  );
  console.log(`==> Updated ${options.sshHost}:${finalRemote}`);
}

async function waitForLocalPrivateFeed(version: string): Promise<void> {
  const initialText = await fetchTextOrNull(PRIVATE_FEED_URL, 3_000);
  if (initialText === null) return;

  const initialVersion = extractFeedVersion(initialText);
  if (initialVersion === version) {
    console.log(`==> Local private update feed already serves ${version}`);
    return;
  }

  console.log(
    `==> Waiting for local private update feed (${PRIVATE_FEED_URL}) to re-sign ${version}...`,
  );
  for (let attempt = 0; attempt < 36; attempt += 1) {
    await NodeTimersPromises.setTimeout(5_000);
    const current = extractFeedVersion(await fetchTextOrNull(PRIVATE_FEED_URL, 5_000));
    if (current === version) {
      console.log(`==> Local private update feed is ready: ${version}`);
      return;
    }
  }
  console.warn(
    `Warning: timed out waiting for ${PRIVATE_FEED_URL} to reach ${version}. Check ~/Library/Application Support/T3-Mac-Private/logs/feed.log.`,
  );
}

async function verifyPublicFeeds(options: ParsedOptions, version: string): Promise<void> {
  for (const target of options.targets) {
    const manifest = target === "mac" ? "nightly-mac.yml" : "nightly.yml";
    const url = `${options.relayUrl}/releases/${manifest}`;
    const yamlText = await fetchTextOrNull(url);
    const publishedVersion = extractFeedVersion(yamlText);
    if (publishedVersion !== version) {
      throw new Error(
        `Public feed verification failed for ${url}: got '${publishedVersion ?? "unreachable"}', expected '${version}'.`,
      );
    }
    const publishedNotes = parseSelfHostedReleaseNoteItems(
      extractReleaseNotesFromUpdateYaml(yamlText),
    );
    if (publishedNotes.length === 0) {
      throw new Error(`Public feed verification failed for ${url}: missing releaseNotes.`);
    }
    console.log(
      `==> Verified ${url} -> ${publishedVersion} (${publishedNotes.length} release note item(s))`,
    );
  }
}

async function main(): Promise<void> {
  const options = parseCliOptions();
  const version = await resolveReleaseVersion(options);

  console.log("Self-hosted desktop release plan:");
  console.log(`  version:      ${version}`);
  console.log(`  targets:      ${options.targets.join(", ")}`);
  console.log(`  outputDir:    ${options.outputDir}`);
  console.log(`  relayUrl:     ${options.relayUrl}`);
  console.log(`  remote:       ${options.sshHost}:${options.remoteDir}`);
  console.log(`  skipBuild:    ${options.skipBuild}`);
  console.log("  releaseNotes:");
  for (const item of parseSelfHostedReleaseNoteItems(options.releaseNotes)) {
    console.log(`    - ${item}`);
  }

  if (options.dryRun) {
    for (const target of options.targets) {
      const expected = expectedFilesForTarget(target, version);
      console.log(`  [${target}] files: ${[...expected.binaries, expected.manifest].join(", ")}`);
    }
    return;
  }

  if (!options.skipBuild) {
    buildTargets(options, version);
  }
  uploadArtifacts(options, version);
  await updateRemoteIndexHtml(options);
  await verifyPublicFeeds(options, version);
  if (options.waitPrivate && options.targets.includes("mac")) {
    await waitForLocalPrivateFeed(version);
  }
  console.log(`\nDone! Published self-hosted desktop ${version} to ${options.relayUrl}/releases/`);
}

await main();
