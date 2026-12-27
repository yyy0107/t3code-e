// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-console, effecttsgo/global-fetch -- standalone release CLI orchestrating Android APK upload, manifest publishing, and HTTP verification.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";
import { compareSemverVersions } from "@t3tools/shared/semver";
import * as DateTime from "effect/DateTime";

import {
  extractReleaseNotesFromUpdateYaml,
  parseAndroidManifest,
  parseSelfHostedReleaseNoteItems,
  preprocessNotesArgv,
  renderSelfHostedIndexHtml,
  resolveRequiredReleaseNotes,
  type AndroidReleaseManifest,
  type RemoteFileEntry,
} from "./lib/self-hosted-release-notes.ts";
import { nextSelfHostedNightlyRelease } from "./lib/self-hosted-version.ts";

const REPO_ROOT = NodePath.resolve(import.meta.dirname, "..");
const DEFAULT_APK_PATH = NodePath.join(
  REPO_ROOT,
  "apps/mobile-nitro/android/app/build/outputs/apk/release/app-release.apk",
);
const DEFAULT_RELAY_URL = (process.env.T3CODE_RELAY_URL ?? "http://47.100.0.130").replace(
  /\/+$/,
  "",
);
const DEFAULT_SSH_HOST = "ali";
const DEFAULT_REMOTE_DIR = "/var/www/t3-releases";
const MAX_VERSIONS_PER_PLATFORM = 3;
const FEED_VERSION_PATTERN = /^\s*version\s*:\s*['"]?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)['"]?\s*$/m;
const SEMVER_PATTERN = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const MAC_DMG_PATTERN = /^T3-Code-(\d+\.\d+\.\d+-nightly\.\d{8}\.\d+)-arm64\.dmg$/;
const WIN_EXE_PATTERN = /^T3-Code-(\d+\.\d+\.\d+-nightly\.\d{8}\.\d+)-x64\.exe$/;
const ANDROID_APK_PATTERN =
  /^t3code-nitro-nightly-(\d+\.\d+\.\d+-nightly\.\d{8}\.\d+)-([0-9a-f]+)-arm64-release\.apk$/;

interface ParsedOptions {
  readonly apkPath: string;
  readonly explicitVersion: string | undefined;
  readonly explicitVersionCode: number | undefined;
  readonly relayUrl: string;
  readonly sshHost: string;
  readonly remoteDir: string;
  readonly releaseNotes: string;
  readonly dryRun: boolean;
}

function parseCliOptions(): ParsedOptions {
  const optionDefs = {
    apk: { type: "string" },
    version: { type: "string" },
    "version-code": { type: "string" },
    "relay-url": { type: "string" },
    "ssh-host": { type: "string" },
    "remote-dir": { type: "string" },
    notes: { type: "string" },
    "notes-file": { type: "string" },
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
  let explicitVersionCode: number | undefined;
  if (values["version-code"] !== undefined) {
    const parsedCode = Number(values["version-code"]);
    if (!Number.isInteger(parsedCode) || parsedCode <= 0) {
      throw new Error(`Invalid --version-code '${values["version-code"]}'.`);
    }
    explicitVersionCode = parsedCode;
  }
  const releaseNotes = resolveRequiredReleaseNotes({
    notes: values.notes,
    notesFile: values["notes-file"],
    cwd: process.cwd(),
  });
  return {
    apkPath: NodePath.resolve(values.apk ?? DEFAULT_APK_PATH),
    explicitVersion,
    explicitVersionCode,
    relayUrl: (values["relay-url"] ?? DEFAULT_RELAY_URL).replace(/\/+$/, ""),
    sshHost: values["ssh-host"] ?? DEFAULT_SSH_HOST,
    remoteDir: (values["remote-dir"] ?? DEFAULT_REMOTE_DIR).replace(/\/+$/, ""),
    releaseNotes,
    dryRun: values["dry-run"],
  };
}

function runInherit(program: string, args: ReadonlyArray<string>): void {
  const result = NodeChildProcess.spawnSync(program, args, {
    cwd: REPO_ROOT,
    stdio: "inherit",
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

async function resolveAndroidReleaseVersion(options: ParsedOptions): Promise<{
  readonly versionName: string;
  readonly versionCode: number;
}> {
  if (options.explicitVersion !== undefined && options.explicitVersionCode !== undefined) {
    return {
      versionName: options.explicitVersion,
      versionCode: options.explicitVersionCode,
    };
  }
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
  const existingAndroid = parseAndroidManifest(androidJson);
  const candidates = [
    extractFeedVersion(macYaml),
    extractFeedVersion(winYaml),
    existingAndroid?.versionName ?? null,
  ].filter((version): version is string => version !== null && SEMVER_PATTERN.test(version));
  candidates.sort((a, b) => compareSemverVersions(b, a));

  const computed = nextSelfHostedNightlyRelease({
    desktopPackageVersion: desktopPkg.version,
    currentVersionName: candidates[0],
    currentVersionCode: existingAndroid?.versionCode,
  });
  return {
    versionName: options.explicitVersion ?? computed.versionName,
    versionCode: options.explicitVersionCode ?? computed.versionCode,
  };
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

function pruneRemoteAndroidApks(
  options: ParsedOptions,
  activeFileName: string,
): ReadonlyArray<RemoteFileEntry> {
  const files = listRemoteFiles(options.sshHost, options.remoteDir);
  const apkFiles = files
    .filter((file) => ANDROID_APK_PATTERN.test(file.name))
    .sort((a, b) => {
      const va = ANDROID_APK_PATTERN.exec(a.name)?.[1] ?? "0.0.0";
      const vb = ANDROID_APK_PATTERN.exec(b.name)?.[1] ?? "0.0.0";
      return compareSemverVersions(vb, va);
    });
  const keep = new Set(apkFiles.slice(0, MAX_VERSIONS_PER_PLATFORM).map((file) => file.name));
  keep.add(activeFileName);
  const deletable = apkFiles.map((file) => file.name).filter((name) => !keep.has(name));
  if (deletable.length > 0) {
    console.log(`==> Pruning ${deletable.length} stale Android APK(s) on ${options.sshHost}...`);
    const quoted = deletable.map((name) => `'${options.remoteDir}/${name}'`).join(" ");
    runInherit("ssh", [options.sshHost, `rm -f ${quoted}`]);
    return listRemoteFiles(options.sshHost, options.remoteDir);
  }
  return files;
}

async function updateRemoteIndexHtml(
  options: ParsedOptions,
  android: AndroidReleaseManifest,
  shortSha: string,
): Promise<void> {
  const [macYaml, winYaml] = await Promise.all([
    fetchTextOrNull(`${options.relayUrl}/releases/nightly-mac.yml`),
    fetchTextOrNull(`${options.relayUrl}/releases/nightly.yml`),
  ]);
  const macVersion = extractFeedVersion(macYaml);
  const winVersion = extractFeedVersion(winYaml);
  const files = pruneRemoteAndroidApks(options, android.fileName);
  const updatedAt = formatBeijingTimestamp(DateTime.toDateUtc(DateTime.nowUnsafe()));

  const apkHistory = files
    .filter((file) => ANDROID_APK_PATTERN.test(file.name) && file.name !== android.fileName)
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

  const html = renderSelfHostedIndexHtml({
    relayUrl: options.relayUrl,
    shortSha,
    updatedAt,
    maxVersionsPerPlatform: MAX_VERSIONS_PER_PLATFORM,
    android,
    macVersion,
    macNotes: parseSelfHostedReleaseNoteItems(extractReleaseNotesFromUpdateYaml(macYaml)),
    winVersion,
    winNotes: parseSelfHostedReleaseNoteItems(extractReleaseNotesFromUpdateYaml(winYaml)),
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

async function verifyPublishedAndroidRelease(
  options: ParsedOptions,
  expected: AndroidReleaseManifest,
): Promise<void> {
  const latestApkUrl = `${options.relayUrl}/releases/t3code-nitro-nightly-latest-arm64-release.apk`;
  const headResponse = await fetch(latestApkUrl, {
    method: "HEAD",
    signal: AbortSignal.timeout(15_000),
    headers: { "Cache-Control": "no-cache" },
  });
  if (!headResponse.ok) {
    throw new Error(`HEAD ${latestApkUrl} failed with status ${headResponse.status}.`);
  }
  const manifestUrl = `${options.relayUrl}/releases/android-nightly.json`;
  const published = parseAndroidManifest(await fetchTextOrNull(manifestUrl));
  if (
    !published ||
    published.versionName !== expected.versionName ||
    published.versionCode !== expected.versionCode
  ) {
    throw new Error(
      `Public Android manifest verification failed for ${manifestUrl}: got '${published ? `${published.versionName} (${published.versionCode})` : "unreachable"}', expected '${expected.versionName} (${expected.versionCode})'.`,
    );
  }
  const publishedNotes = parseSelfHostedReleaseNoteItems(published.releaseNotes);
  if (publishedNotes.length === 0) {
    throw new Error(
      `Public Android manifest verification failed for ${manifestUrl}: missing releaseNotes.`,
    );
  }
  console.log(
    `==> Verified ${manifestUrl} -> ${published.versionName} (${published.versionCode}, ${publishedNotes.length} release note item(s))`,
  );
}

async function main(): Promise<void> {
  const options = parseCliOptions();
  const { versionName, versionCode } = await resolveAndroidReleaseVersion(options);
  const shortSha = runCapture("git", ["rev-parse", "--short=11", "HEAD"]).trim();
  const fileName = `t3code-nitro-nightly-${versionName}-${shortSha}-arm64-release.apk`;
  const versionedUrl = `${options.relayUrl}/releases/${fileName}`;
  const latestUrl = `${options.relayUrl}/releases/t3code-nitro-nightly-latest-arm64-release.apk`;

  console.log("Self-hosted Android release plan:");
  console.log(`  versionName:  ${versionName}`);
  console.log(`  versionCode:  ${versionCode}`);
  console.log(`  apkPath:      ${options.apkPath}`);
  console.log(`  fileName:     ${fileName}`);
  console.log(`  relayUrl:     ${options.relayUrl}`);
  console.log(`  remote:       ${options.sshHost}:${options.remoteDir}`);
  console.log("  releaseNotes:");
  for (const item of parseSelfHostedReleaseNoteItems(options.releaseNotes)) {
    console.log(`    - ${item}`);
  }

  if (options.dryRun) {
    return;
  }

  if (!NodeFS.existsSync(options.apkPath)) {
    throw new Error(`Missing built APK at ${options.apkPath}. Build it with Gradle first.`);
  }
  const sizeBytes = NodeFS.statSync(options.apkPath).size;
  const updatedAt = DateTime.formatIso(DateTime.nowUnsafe());
  const manifest: AndroidReleaseManifest = {
    versionCode,
    versionName,
    fileName,
    apkUrl: latestUrl,
    sizeBytes,
    updatedAt,
    releaseNotes: options.releaseNotes,
  };

  const remoteApkPath = `${options.remoteDir}/${fileName}`;
  console.log(`\n==> Uploading ${fileName} (${sizeBytes} bytes) to ${options.sshHost}...`);
  runInherit("scp", [options.apkPath, `${options.sshHost}:${remoteApkPath}`]);
  runInherit("ssh", [
    options.sshHost,
    `ln -sfn '${fileName}' '${options.remoteDir}/t3code-nitro-nightly-latest-arm64-release.apk' && ln -sfn '${fileName}' '${options.remoteDir}/t3code-nightly-latest-arm64-release.apk'`,
  ]);

  const tempManifest = `${options.remoteDir}/.android-nightly.json.tmp`;
  const finalManifest = `${options.remoteDir}/android-nightly.json`;
  runCapture(
    "ssh",
    [options.sshHost, `cat > '${tempManifest}' && mv -f '${tempManifest}' '${finalManifest}'`],
    `${JSON.stringify(manifest, null, 2)}\n`,
  );
  console.log(`==> Updated ${options.sshHost}:${finalManifest}`);

  await updateRemoteIndexHtml(options, manifest, shortSha);
  await verifyPublishedAndroidRelease(options, manifest);

  console.log(`\nDone! Published self-hosted Android ${versionName} (${versionCode})`);
  console.log(`  Direct: ${versionedUrl}`);
  console.log(`  Latest: ${latestUrl}`);
  console.log(`  Page:   ${options.relayUrl}/releases/`);
}

await main();
