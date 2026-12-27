// oxlint-disable effecttsgo/node-builtin-import -- standalone release helper used by Node release scripts.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

export interface AndroidReleaseManifest {
  readonly versionCode: number;
  readonly versionName: string;
  readonly fileName: string;
  readonly apkUrl: string;
  readonly sizeBytes: number;
  readonly updatedAt: string;
  readonly releaseNotes?: string | ReadonlyArray<string> | undefined;
}

export interface RemoteFileEntry {
  readonly name: string;
  readonly sizeBytes: number;
}

export function normalizeSelfHostedReleaseNotes(raw: string): string {
  const normalized = raw
    .replaceAll("\r\n", "\n")
    .replaceAll("\r", "\n")
    .split("\n")
    .map((line) => line.trimEnd())
    .join("\n")
    .trim();
  return normalized;
}

export function parseSelfHostedReleaseNoteItems(raw: unknown): ReadonlyArray<string> {
  if (typeof raw === "string") {
    return normalizeSelfHostedReleaseNotes(raw)
      .split("\n")
      .map((line) =>
        line
          .trim()
          .replace(/^[-*•]\s+/u, "")
          .replace(/^\d+[.)]\s+/u, "")
          .replace(/\s+/gu, " "),
      )
      .filter((line) => line.length > 0 && !/^#{1,6}\s+/u.test(line));
  }
  if (Array.isArray(raw)) {
    return raw
      .filter((item): item is string => typeof item === "string")
      .map((item) =>
        item
          .trim()
          .replace(/^[-*•]\s+/u, "")
          .replace(/^\d+[.)]\s+/u, "")
          .replace(/\s+/gu, " "),
      )
      .filter((line) => line.length > 0);
  }
  return [];
}

/**
 * Formats release notes as a clean markdown bullet list suitable for both `electron-updater` YAML
 * (`nightly-mac.yml` / `nightly.yml`) and `android-nightly.json`.
 */
export function formatSelfHostedReleaseNotesMarkdown(raw: string): string {
  const normalized = normalizeSelfHostedReleaseNotes(raw);
  if (normalized.length === 0) return "";
  const lines = normalized
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  return lines
    .map((line) => (/^([-*•]\s+|\d+[.)]\s+|#{1,6}\s+)/u.test(line) ? line : `- ${line}`))
    .join("\n");
}

export function preprocessNotesArgv(
  argv: ReadonlyArray<string>,
  knownFlags: ReadonlySet<string>,
): ReadonlyArray<string> {
  const result: string[] = [];
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]!;
    if (arg === "--notes" && index + 1 < argv.length) {
      const next = argv[index + 1]!;
      const nextFlagName = next.split("=")[0] ?? next;
      if (!knownFlags.has(nextFlagName)) {
        result.push(`--notes=${next}`);
        index += 1;
        continue;
      }
    }
    result.push(arg);
  }
  return result;
}

export function resolveRequiredReleaseNotes(input: {
  readonly notes?: string | undefined;
  readonly notesFile?: string | undefined;
  readonly cwd?: string | undefined;
}): string {
  let raw = "";
  if (input.notesFile?.trim()) {
    const resolvedPath = NodePath.resolve(input.cwd ?? process.cwd(), input.notesFile.trim());
    raw = NodeFS.readFileSync(resolvedPath, "utf8");
  } else if (input.notes) {
    // Allow CLI callers passing literal "\n" escapes inside a quoted single-line argument.
    raw = input.notes.includes("\n") ? input.notes : input.notes.replaceAll("\\n", "\n");
  }
  const formatted = formatSelfHostedReleaseNotesMarkdown(raw);
  if (parseSelfHostedReleaseNoteItems(formatted).length === 0) {
    throw new Error(
      'Release notes are required for every self-hosted update. Pass --notes "- 变更1\\n- 变更2" or --notes-file <path>.',
    );
  }
  return formatted;
}

/**
 * Replaces or appends a top-level `releaseNotes` YAML block scalar in an electron-builder update
 * manifest (`nightly-mac.yml` / `nightly.yml`) so `electron-updater` delivers notes to Desktop.
 */
export function injectReleaseNotesIntoUpdateYaml(yamlText: string, releaseNotes: string): string {
  const formatted = formatSelfHostedReleaseNotesMarkdown(releaseNotes);
  if (parseSelfHostedReleaseNoteItems(formatted).length === 0) {
    throw new Error("Cannot inject empty releaseNotes into update manifest YAML.");
  }

  const lines = yamlText.replaceAll("\r\n", "\n").split("\n");
  const stripped: string[] = [];
  let skippingReleaseNotes = false;
  for (const line of lines) {
    if (skippingReleaseNotes) {
      // Top-level key ends the previous releaseNotes block.
      if (/^[A-Za-z0-9_-]+\s*:/u.test(line)) {
        skippingReleaseNotes = false;
      } else {
        continue;
      }
    }
    if (/^releaseNotes\s*:/u.test(line)) {
      skippingReleaseNotes = true;
      continue;
    }
    stripped.push(line);
  }

  while (stripped.length > 0 && stripped[stripped.length - 1]?.trim() === "") {
    stripped.pop();
  }

  const indentedNotes = formatted
    .split("\n")
    .map((line) => `  ${line}`)
    .join("\n");
  return `${stripped.join("\n")}\nreleaseNotes: |-\n${indentedNotes}\n`;
}

/** Extracts top-level `releaseNotes` from an electron-builder update manifest YAML. */
export function extractReleaseNotesFromUpdateYaml(yamlText: string | null): string | null {
  if (!yamlText) return null;
  const lines = yamlText.replaceAll("\r\n", "\n").split("\n");
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? "";
    const match = /^releaseNotes\s*:\s*(.*)$/u.exec(line);
    if (!match) continue;
    const remainder = (match[1] ?? "").trim();
    if (/^[|>][-+]?\d*$/u.test(remainder)) {
      const blockLines: string[] = [];
      let indent: number | null = null;
      for (let next = index + 1; next < lines.length; next += 1) {
        const candidate = lines[next] ?? "";
        if (candidate.trim().length === 0) {
          blockLines.push("");
          continue;
        }
        const leadingSpaces = /^(\s*)/u.exec(candidate)?.[1]?.length ?? 0;
        if (leadingSpaces === 0) break;
        if (indent === null) indent = leadingSpaces;
        blockLines.push(candidate.slice(Math.min(indent, leadingSpaces)));
      }
      const joined = normalizeSelfHostedReleaseNotes(blockLines.join("\n"));
      return joined.length > 0 ? joined : null;
    }
    const unquoted = remainder.replace(/^['"]|['"]$/gu, "").trim();
    return unquoted.length > 0 ? unquoted : null;
  }
  return null;
}

export function parseAndroidManifest(jsonText: string | null): AndroidReleaseManifest | null {
  if (!jsonText) return null;
  try {
    const parsed: unknown = JSON.parse(jsonText);
    if (!parsed || typeof parsed !== "object") return null;
    const record = parsed as Record<string, unknown>;
    if (
      typeof record.versionCode !== "number" ||
      typeof record.versionName !== "string" ||
      typeof record.fileName !== "string" ||
      typeof record.apkUrl !== "string" ||
      typeof record.sizeBytes !== "number" ||
      typeof record.updatedAt !== "string"
    ) {
      return null;
    }
    const releaseNotes =
      typeof record.releaseNotes === "string" || Array.isArray(record.releaseNotes)
        ? (record.releaseNotes as string | ReadonlyArray<string>)
        : undefined;
    return {
      versionCode: record.versionCode,
      versionName: record.versionName,
      fileName: record.fileName,
      apkUrl: record.apkUrl,
      sizeBytes: record.sizeBytes,
      updatedAt: record.updatedAt,
      ...(releaseNotes !== undefined ? { releaseNotes } : {}),
    };
  } catch {
    return null;
  }
}

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function formatMegabytes(sizeBytes: number): string {
  return `${(sizeBytes / (1024 * 1024)).toFixed(1)} MB`;
}

function renderNotesHtml(items: ReadonlyArray<string>): string {
  if (items.length === 0) return "";
  const listItems = items.map((item) => `<li>${escapeHtml(item)}</li>`).join("");
  return `<ul class="notes">${listItems}</ul>`;
}

function buildHistoryList(
  label: string,
  entries: ReadonlyArray<RemoteFileEntry>,
  maxVersionsPerPlatform: number,
): string {
  if (entries.length === 0) return "";
  const items = entries
    .map(
      (entry) =>
        `<li><a href="./${escapeHtml(entry.name)}" download>${escapeHtml(entry.name)}</a> <span>(${formatMegabytes(entry.sizeBytes)})</span></li>`,
    )
    .join("");
  return `  <div class="hist"><strong>${escapeHtml(label)}（最多保留 ${maxVersionsPerPlatform} 个）：</strong><ul>${items}</ul></div>`;
}

export function renderSelfHostedIndexHtml(input: {
  readonly relayUrl: string;
  readonly shortSha: string;
  readonly updatedAt: string;
  readonly maxVersionsPerPlatform: number;
  readonly android: AndroidReleaseManifest | null;
  readonly macVersion: string | null;
  readonly macNotes: ReadonlyArray<string>;
  readonly winVersion: string | null;
  readonly winNotes: ReadonlyArray<string>;
  readonly apkHistory: ReadonlyArray<RemoteFileEntry>;
  readonly macHistory: ReadonlyArray<RemoteFileEntry>;
  readonly winHistory: ReadonlyArray<RemoteFileEntry>;
}): string {
  const desktopVersionLabel = input.macVersion ?? input.winVersion ?? "unknown";
  const androidLabel = input.android
    ? `${input.android.versionName} (${input.android.versionCode})`
    : "unknown";
  const androidNotes = parseSelfHostedReleaseNoteItems(input.android?.releaseNotes);
  const macLatestFile = input.macVersion ? `T3-Code-${input.macVersion}-arm64.dmg` : null;
  const winLatestFile = input.winVersion ? `T3-Code-${input.winVersion}-x64.exe` : null;

  const cards: string[] = [];
  if (input.android) {
    cards.push(`  <a class="card" href="./t3code-nitro-nightly-latest-arm64-release.apk" download>
    <div class="title">Android Nitro (arm64-v8a) APK <span class="badge">Nitro ${escapeHtml(input.android.versionName)}</span></div>
    <div class="sub">${escapeHtml(input.android.fileName)} · Nitro 原生客户端</div>
    ${renderNotesHtml(androidNotes)}
  </a>`);
  }
  if (input.macVersion && macLatestFile) {
    cards.push(`  <a class="card" href="./${escapeHtml(macLatestFile)}" download>
    <div class="title">macOS Apple Silicon (M 系列) DMG <span class="badge">${escapeHtml(input.macVersion)}</span></div>
    <div class="sub">${escapeHtml(macLatestFile)}</div>
    ${renderNotesHtml(input.macNotes)}
  </a>`);
  }
  if (input.winVersion && winLatestFile) {
    cards.push(`  <a class="card" href="./${escapeHtml(winLatestFile)}" download>
    <div class="title">Windows x64 安装包 (NSIS) <span class="badge">${escapeHtml(input.winVersion)}</span></div>
    <div class="sub">${escapeHtml(winLatestFile)}</div>
    ${renderNotesHtml(input.winNotes)}
  </a>`);
  }

  const histories = [
    buildHistoryList("Android Nitro 历史版本", input.apkHistory, input.maxVersionsPerPlatform),
    buildHistoryList("macOS arm64 历史版本", input.macHistory, input.maxVersionsPerPlatform),
    buildHistoryList("Windows x64 历史版本", input.winHistory, input.maxVersionsPerPlatform),
  ].filter((section) => section.length > 0);

  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>T3 Code 自建版 Nightly 下载</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; max-width: 720px; margin: 36px auto; padding: 0 20px; background: #0b0d12; color: #f3f4f6; }
    h1 { font-size: 24px; margin-bottom: 6px; }
    .meta { color: #9ca3af; font-size: 13px; margin-bottom: 24px; }
    .card { display: block; padding: 16px 20px; margin: 12px 0; border-radius: 14px; background: #161b26; border: 1px solid #262f42; color: #fff; text-decoration: none; }
    .card:hover { border-color: #6366f1; background: #1c2231; }
    .title { font-weight: 600; font-size: 16px; }
    .sub { color: #9ca3af; font-size: 13px; margin-top: 4px; }
    .notes { margin: 10px 0 0 18px; padding: 0; color: #d1d5db; font-size: 13px; line-height: 1.55; }
    .notes li { margin: 2px 0; }
    .badge { display: inline-block; padding: 2px 8px; border-radius: 999px; background: #312e81; color: #c7d2fe; font-size: 12px; margin-left: 8px; }
    .hist { margin: 14px 0; font-size: 13px; color: #9ca3af; }
    .hist ul { margin: 6px 0 0 18px; padding: 0; }
    .hist a { color: #93c5fd; text-decoration: none; }
  </style>
</head>
<body>
  <h1>T3 Code Nightly 自建版</h1>
  <div class="meta">Android：${escapeHtml(androidLabel)} · 桌面端：${escapeHtml(desktopVersionLabel)} · 提交：${escapeHtml(input.shortSha)} · 认证服务：${escapeHtml(input.relayUrl)} · 更新时间：${escapeHtml(input.updatedAt)} · 每类最多保留 ${input.maxVersionsPerPlatform} 个版本</div>

${cards.join("\n\n")}

${histories.join("\n")}
</body>
</html>
`;
}
