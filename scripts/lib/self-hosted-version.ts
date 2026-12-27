import * as DateTime from "effect/DateTime";

const CORE_VERSION_PATTERN = /^(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$/;
const NIGHTLY_SUFFIX_PATTERN = /-nightly\.(\d{8})\.(\d+)$/;

/**
 * Mirrors upstream `.github/scripts/release-version.cjs`: nightly builds preview the next patch
 * version after `apps/desktop/package.json` (which records the latest shipped stable release).
 */
export function nextNightlyCoreVersion(desktopPackageVersion: string): string {
  const match = CORE_VERSION_PATTERN.exec(desktopPackageVersion.trim());
  if (!match) {
    throw new Error(`Invalid desktop package version '${desktopPackageVersion}'.`);
  }
  return `${match[1]}.${match[2]}.${Number(match[3]) + 1}`;
}

export interface NextSelfHostedNightlyInput {
  readonly desktopPackageVersion: string;
  readonly currentVersionName?: string | undefined;
  readonly currentVersionCode?: number | undefined;
  readonly now?: DateTime.Utc | undefined;
}

export interface NextSelfHostedNightlyRelease {
  readonly coreVersion: string;
  readonly versionName: string;
  readonly versionCode: number;
}

export function nextSelfHostedNightlyRelease(
  input: NextSelfHostedNightlyInput,
): NextSelfHostedNightlyRelease {
  const coreVersion = nextNightlyCoreVersion(input.desktopPackageVersion);
  const now = input.now ?? DateTime.nowUnsafe();
  const day = DateTime.formatIsoDateUtc(now).replaceAll("-", "");

  const prevNightly = input.currentVersionName
    ? NIGHTLY_SUFFIX_PATTERN.exec(input.currentVersionName.trim())
    : null;
  const prevSeq = prevNightly ? Number(prevNightly[2]) : 0;
  const nextSeq = Number.isFinite(prevSeq) && prevSeq > 0 ? prevSeq + 1 : 1;

  const dayStartCode = Number(`${day}01`);
  const prevCode =
    typeof input.currentVersionCode === "number" && Number.isFinite(input.currentVersionCode)
      ? Math.trunc(input.currentVersionCode)
      : 0;
  const versionCode = Math.max(dayStartCode, prevCode + 1);

  return {
    coreVersion,
    versionName: `${coreVersion}-nightly.${day}.${nextSeq}`,
    versionCode,
  };
}
