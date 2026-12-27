import type {
  ExecutionEnvironmentPlatformArch,
  ExecutionEnvironmentPlatformOs,
} from "@t3tools/contracts/environment";
import {
  cliReleaseChannelOf,
  desktopUpdateChannelOf,
  updateFeedFileName,
  type CliReleaseChannel,
} from "@t3tools/shared/cliRelease";
import { compareSemverVersions } from "@t3tools/shared/semver";
import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";

export interface SelfHostedEnvironmentPlatform {
  readonly os?: ExecutionEnvironmentPlatformOs | undefined;
  readonly arch?: ExecutionEnvironmentPlatformArch | undefined;
}

const FEED_VERSION_PATTERN = /^\s*version\s*:\s*['"]?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)['"]?\s*$/m;
const SEMVER_PATTERN = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const APP_VERSION_WITH_CODE_PATTERN = /^(.*?)\s*\((\d+)\)\s*$/u;

export interface ParsedAndroidAppVersion {
  readonly versionName: string | null;
  readonly versionCode: number;
}

export interface SelfHostedAndroidRelease {
  readonly versionCode: number;
  readonly versionName: string;
  readonly apkUrl: string;
  readonly fileName?: string | undefined;
  readonly sizeBytes?: number | undefined;
  readonly updatedAt?: string | undefined;
  readonly releaseNotes: ReadonlyArray<string>;
}

const RELEASE_NOTE_IGNORED_HEADINGS = new Set(["what's changed", "whats changed", "changelog"]);

/**
 * Normalizes self-hosted release notes (markdown bullet list or string array) into displayable
 * plain-text items, preserving author order.
 */
export function parseSelfHostedReleaseNotes(raw: unknown): ReadonlyArray<string> {
  const rawLines =
    typeof raw === "string"
      ? raw.replaceAll("\r\n", "\n").replaceAll("\r", "\n").split("\n")
      : Array.isArray(raw)
        ? raw.filter((item): item is string => typeof item === "string")
        : [];
  const items: string[] = [];
  for (const rawLine of rawLines) {
    const trimmed = rawLine.trim();
    if (trimmed.length === 0 || /^#{1,6}\s+/u.test(trimmed)) continue;
    const cleaned = trimmed
      .replace(/^[-*•]\s+/u, "")
      .replace(/^\d+[.)]\s+/u, "")
      .replace(/\s+/gu, " ")
      .trim();
    if (cleaned.length === 0) continue;
    if (RELEASE_NOTE_IGNORED_HEADINGS.has(cleaned.toLowerCase())) continue;
    items.push(cleaned);
  }
  return items;
}

export function keySelfHostedReleaseNotes(
  items: ReadonlyArray<string>,
): ReadonlyArray<{ readonly item: string; readonly key: string }> {
  const occurrences = new Map<string, number>();
  return items.map((item) => {
    const occurrence = occurrences.get(item) ?? 0;
    occurrences.set(item, occurrence + 1);
    return { item, key: `${occurrence}:${item}` };
  });
}

export function formatSelfHostedReleaseNotesText(releaseNotes: ReadonlyArray<string>): string {
  return releaseNotes
    .map((item) => item.trim())
    .filter((item) => item.length > 0)
    .map((item) => `• ${item}`)
    .join("\n");
}

export function parseSelfHostedAndroidReleaseManifest(
  raw: unknown,
): SelfHostedAndroidRelease | null {
  if (typeof raw !== "object" || raw === null) return null;
  const record = raw as Record<string, unknown>;
  if (
    typeof record.versionCode !== "number" ||
    !Number.isFinite(record.versionCode) ||
    typeof record.versionName !== "string" ||
    record.versionName.trim().length === 0 ||
    typeof record.apkUrl !== "string" ||
    record.apkUrl.trim().length === 0
  ) {
    return null;
  }
  return {
    versionCode: record.versionCode,
    versionName: record.versionName.trim(),
    apkUrl: record.apkUrl.trim(),
    ...(typeof record.fileName === "string" && record.fileName.trim().length > 0
      ? { fileName: record.fileName.trim() }
      : {}),
    ...(typeof record.sizeBytes === "number" && Number.isFinite(record.sizeBytes)
      ? { sizeBytes: record.sizeBytes }
      : {}),
    ...(typeof record.updatedAt === "string" && record.updatedAt.trim().length > 0
      ? { updatedAt: record.updatedAt.trim() }
      : {}),
    releaseNotes: parseSelfHostedReleaseNotes(record.releaseNotes),
  };
}

/** Parses Android `t3Platform().appVersion()` strings like `"0.1.19-nightly.20261227.23902 (2026122713)"`. */
export function parseAndroidAppVersion(raw: string): ParsedAndroidAppVersion {
  const trimmed = raw.trim();
  const match = APP_VERSION_WITH_CODE_PATTERN.exec(trimmed);
  if (match) {
    const candidateName = match[1]?.trim() ?? "";
    return {
      versionName: candidateName.length > 0 ? candidateName : null,
      versionCode: Number(match[2]),
    };
  }
  return {
    versionName: trimmed.length > 0 ? trimmed : null,
    versionCode: 0,
  };
}

/**
 * Determines whether a self-hosted Android APK release is an installable update over `local`.
 * Android PackageInstaller rejects `remote.versionCode < local.versionCode`, but allows both
 * strictly higher `versionCode` and same-`versionCode` upgrades when `versionName` advances.
 */
export function isNewerSelfHostedAndroidRelease(
  local: {
    readonly versionName?: string | null | undefined;
    readonly versionCode: number;
  },
  remote: {
    readonly versionName: string;
    readonly versionCode: number;
  },
): boolean {
  if (local.versionCode <= 0) {
    const localName = local.versionName?.trim() ?? "";
    const remoteName = remote.versionName.trim();
    if (SEMVER_PATTERN.test(localName) && SEMVER_PATTERN.test(remoteName)) {
      return compareSemverVersions(remoteName, localName) > 0;
    }
    return true;
  }
  if (remote.versionCode > local.versionCode) return true;
  if (remote.versionCode < local.versionCode) return false;
  const localName = local.versionName?.trim() ?? "";
  const remoteName = remote.versionName.trim();
  if (SEMVER_PATTERN.test(localName) && SEMVER_PATTERN.test(remoteName)) {
    return compareSemverVersions(remoteName, localName) > 0;
  }
  return false;
}

export class SelfHostedReleaseLookupError extends Schema.TaggedError<SelfHostedReleaseLookupError>()(
  "SelfHostedReleaseLookupError",
  {
    reason: Schema.String,
    status: Schema.optional(Schema.Number),
    authRequired: Schema.optional(Schema.Boolean),
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return this.reason;
  }
}

export function selfHostedReleaseFeedFiles(
  channel: "latest" | "nightly",
  platform?: SelfHostedEnvironmentPlatform,
): ReadonlyArray<string> {
  if (platform?.os === "darwin") {
    return [updateFeedFileName(channel, "darwin", platform.arch === "x64" ? "x64" : "arm64")];
  }
  if (platform?.os === "windows") {
    return [updateFeedFileName(channel, "win32", platform.arch === "arm64" ? "arm64" : "x64")];
  }
  if (platform?.os === "linux") {
    const primary = updateFeedFileName(
      channel,
      "linux",
      platform.arch === "arm64" ? "arm64" : "x64",
    );
    const fallback = updateFeedFileName(
      channel,
      "linux",
      platform.arch === "arm64" ? "x64" : "arm64",
    );
    return primary === fallback ? [primary] : [primary, fallback];
  }
  return [
    `${channel}-mac.yml`,
    `${channel}.yml`,
    `${channel}-linux.yml`,
    `${channel}-linux-arm64.yml`,
  ];
}

export function parseSelfHostedFeedVersion(
  yamlText: string,
  expectedChannel: CliReleaseChannel,
): string | null {
  const version = FEED_VERSION_PATTERN.exec(yamlText)?.[1]?.trim();
  if (!version) return null;
  if (cliReleaseChannelOf(version) !== expectedChannel) return null;
  return version;
}

function normalizeReleaseFeedBaseUrl(relayOrFeedUrl: string): string | null {
  const trimmed = relayOrFeedUrl.trim().replace(/\/+$/u, "");
  if (trimmed.length === 0) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    const cleanPath = parsed.pathname.replace(/\/+$/u, "");
    parsed.pathname = cleanPath.endsWith("/releases") ? cleanPath : `${cleanPath}/releases`;
    parsed.search = "";
    parsed.hash = "";
    return parsed.toString().replace(/\/+$/u, "");
  } catch {
    return null;
  }
}

export async function fetchSelfHostedReleaseVersion(input: {
  readonly relayUrl: string;
  readonly channel: "latest" | "nightly";
  readonly platform?: SelfHostedEnvironmentPlatform | undefined;
  readonly accessToken?: string | null | undefined;
  readonly signal?: AbortSignal | undefined;
  readonly fetchImpl?: typeof fetch | undefined;
}): Promise<string | null> {
  const feedBaseUrl = normalizeReleaseFeedBaseUrl(input.relayUrl);
  if (feedBaseUrl === null) {
    throw new SelfHostedReleaseLookupError({
      reason: "Self-hosted relay URL is not configured.",
    });
  }
  const expectedChannel: CliReleaseChannel = input.channel === "nightly" ? "nightly" : "stable";
  const candidates = selfHostedReleaseFeedFiles(input.channel, input.platform);
  const token = input.accessToken?.trim() ?? "";
  const headers: Record<string, string> = {
    Accept: "text/yaml, text/plain, */*",
    "Cache-Control": "no-store",
  };
  if (token.length > 0) {
    headers.Authorization = `Bearer ${token}`;
  }

  const fetchFn = input.fetchImpl ?? fetch;
  let bestVersion: string | null = null;
  let sawUnauthorized = false;
  let lastErrorStatus: number | undefined;
  let lastNetworkError: unknown;

  for (const fileName of candidates) {
    const cacheBust = DateTime.toEpochMillis(DateTime.nowUnsafe());
    const url = `${feedBaseUrl}/${encodeURIComponent(fileName)}?t=${cacheBust}`;
    let response: Response;
    try {
      response = await fetchFn(url, {
        cache: "no-store",
        headers,
        ...(input.signal === undefined ? {} : { signal: input.signal }),
      });
    } catch (cause) {
      if (input.signal?.aborted) throw cause;
      lastNetworkError = cause;
      continue;
    }

    if (response.status === 401 || response.status === 403) {
      sawUnauthorized = true;
      lastErrorStatus = response.status;
      continue;
    }
    if (response.status === 404) {
      continue;
    }
    if (!response.ok) {
      lastErrorStatus = response.status;
      continue;
    }

    const body = await response.text();
    const version = parseSelfHostedFeedVersion(body, expectedChannel);
    if (version !== null) {
      if (bestVersion === null || compareSemverVersions(version, bestVersion) > 0) {
        bestVersion = version;
      }
      // When the exact platform is known, the first matching feed is authoritative.
      if (input.platform?.os && input.platform.os !== "unknown") {
        return bestVersion;
      }
    }
  }

  if (bestVersion !== null) {
    return bestVersion;
  }
  if (sawUnauthorized) {
    throw new SelfHostedReleaseLookupError({
      reason: "Sign in to your self-hosted relay to check for updates.",
      ...(lastErrorStatus === undefined ? {} : { status: lastErrorStatus }),
      authRequired: true,
    });
  }
  if (lastErrorStatus !== undefined) {
    throw new SelfHostedReleaseLookupError({
      reason: `Could not check self-hosted releases (${lastErrorStatus}). Try again.`,
      status: lastErrorStatus,
    });
  }
  if (lastNetworkError !== undefined) {
    throw new SelfHostedReleaseLookupError({
      reason: "Could not reach the self-hosted release server. Try again.",
      cause: lastNetworkError,
    });
  }
  return null;
}

export async function findSelfHostedEnvironmentUpdate(input: {
  readonly relayUrl: string;
  readonly currentVersion: string;
  readonly platform?: SelfHostedEnvironmentPlatform | undefined;
  readonly accessToken?: string | null | undefined;
  readonly signal?: AbortSignal | undefined;
  readonly fetchImpl?: typeof fetch | undefined;
}): Promise<string | null> {
  const channel = desktopUpdateChannelOf(input.currentVersion);
  const latest = await fetchSelfHostedReleaseVersion({
    relayUrl: input.relayUrl,
    channel,
    platform: input.platform,
    accessToken: input.accessToken,
    signal: input.signal,
    fetchImpl: input.fetchImpl,
  });
  if (latest === null) {
    const channelLabel = channel === "nightly" ? "nightly" : "stable";
    throw new SelfHostedReleaseLookupError({
      reason: `No self-hosted ${channelLabel} release was found on the relay.`,
    });
  }
  return compareSemverVersions(latest, input.currentVersion) > 0 ? latest : null;
}
