const T3_CONTEXT_REF_RE = /!?\[[^\]]*\]\(t3-context:\/\/[^)]+\)/g;
const T3_CONTEXT_PLACEHOLDER_RE = /\[\[T3_REF_(\d+)\]\]/g;
const RAW_URL_RE = /(?:https?:\/\/|file:\/\/\/|t3-thread:\/\/)[^\s<>()[\]]+/gi;
const OPENING_FENCE_RE = /^((?:[ \t]*>[ \t]?)*)([ \t]*)(`{3,}|~{3,})(.*)$/;
const HORIZONTAL_RULE_RE =
  /^(?:[ \t]*>[ \t]?)*[ \t]*(?:(?:\*[ \t]*){3,}|(?:-[ \t]*){3,}|(?:_[ \t]*){3,})[ \t]*$/;
const TABLE_LINE_RE = /^(?:[ \t]*>[ \t]?)*[ \t]*\|/;
const TABLE_SEPARATOR_RE =
  /^(?:[ \t]*>[ \t]?)*[ \t]*\|?(?:[ \t]*:?-{2,}:?[ \t]*\|)+[ \t]*:?-{2,}:?[ \t]*\|?[ \t]*$/;
const HEADING_LINE_RE = /^(?:[ \t]*>[ \t]?)*[ \t]*#{1,6}[ \t]+/;
const HAN_CHAR_RE = /\p{Script=Han}/u;
const ENGLISH_WORD_RE = /[A-Za-z]{2,}/;
const NON_PROSE_LINK_LABEL_RE =
  /^(?:[^\s]*[./\\:#][^\s]*|[A-Za-z0-9]+_[A-Za-z0-9_]+|[a-z]+[A-Z][A-Za-z0-9]*|v?\d+(?:\.\d+)*)$/;

export type TranslationDirection = "zh-to-en" | "en-to-zh";

export interface ProtectedTokenMap {
  readonly prefix: string;
  readonly contextRefs: ReadonlyArray<string>;
  readonly codeSpans: ReadonlyArray<string>;
  readonly links: ReadonlyArray<string>;
  readonly urls: ReadonlyArray<string>;
}

export interface MarkdownDocumentSegment {
  readonly kind: "verbatim" | "translatable";
  readonly text: string;
}

export interface PreparedTranslationChunk {
  readonly kind: "verbatim" | "translatable";
  readonly text: string;
  readonly leadingWhitespace?: string;
  readonly trailingWhitespace?: string;
  readonly blockTokens?: ReadonlyArray<string>;
  readonly subSegments?: ReadonlyArray<MarkdownDocumentSegment>;
}

export interface PreparedTranslationDocument {
  readonly tokens: ProtectedTokenMap;
  readonly segments: ReadonlyArray<MarkdownDocumentSegment>;
  readonly chunks: ReadonlyArray<PreparedTranslationChunk>;
  readonly translatableChunkCount: number;
}

export const DEFAULT_ASSISTANT_CHUNK_TARGET_CHARS = 1_400;
export const DEFAULT_ASSISTANT_CHUNK_MAX_CHARS = 1_800;

function chooseSafePrefix(source: string): string {
  if (!source.includes("[[T3P_")) return "T3P";
  let suffix = 1;
  while (source.includes(`[[T3P${suffix}_`)) {
    suffix += 1;
  }
  return `T3P${suffix}`;
}

function makePlaceholder(prefix: string, kind: "C" | "L" | "U" | "B", index: number): string {
  return `[[${prefix}_${kind}${index}]]`;
}

function stripPlaceholders(text: string, prefix: string): string {
  const escaped = prefix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const placeholderRe = new RegExp(`\\[\\[(?:T3_REF_\\d+|${escaped}_[CLUB]\\d+)\\]\\]`, "g");
  return text.replace(placeholderRe, " ");
}

function splitLinesPreservingNewlines(text: string): Array<string> {
  const lines: Array<string> = [];
  let start = 0;
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === "\n") {
      lines.push(text.slice(start, i + 1));
      start = i + 1;
    }
  }
  if (start < text.length) {
    lines.push(text.slice(start));
  }
  return lines;
}

function isClosingFenceLine(
  lineWithoutEol: string,
  blockquotePrefix: string,
  fenceChar: string,
  fenceLength: number,
): boolean {
  if (blockquotePrefix.length > 0) {
    const trimmedExpected = blockquotePrefix.replace(/[ \t]+$/g, "");
    const normalizedLine = lineWithoutEol.trimStart();
    if (!normalizedLine.startsWith(trimmedExpected.trimStart())) {
      return false;
    }
    const afterQuote = lineWithoutEol.slice(
      lineWithoutEol.indexOf(trimmedExpected.trimStart()) + trimmedExpected.trimStart().length,
    );
    const trimmed = afterQuote.trim();
    if (trimmed.length < fenceLength) return false;
    for (let i = 0; i < trimmed.length; i += 1) {
      if (trimmed[i] !== fenceChar) return false;
    }
    return true;
  }

  const trimmed = lineWithoutEol.trim();
  if (trimmed.length < fenceLength) return false;
  for (let i = 0; i < trimmed.length; i += 1) {
    if (trimmed[i] !== fenceChar) return false;
  }
  return true;
}

interface RawBlock {
  readonly kind: "fenced-code" | "text";
  readonly text: string;
}

/** Splits Markdown into byte-exact fenced code blocks and surrounding text runs. */
export function splitFencedCodeBlocks(source: string): Array<RawBlock> {
  if (source.length === 0) return [];
  const lines = splitLinesPreservingNewlines(source);
  const blocks: Array<RawBlock> = [];
  let textBuffer = "";

  const flushText = () => {
    if (textBuffer.length > 0) {
      blocks.push({ kind: "text", text: textBuffer });
      textBuffer = "";
    }
  };

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!;
    const lineNoEol = line.replace(/\r?\n$/, "");
    const match = OPENING_FENCE_RE.exec(lineNoEol);
    if (match) {
      const blockquotePrefix = match[1] ?? "";
      const fenceRun = match[3]!;
      const infoString = match[4] ?? "";
      const fenceChar = fenceRun[0]!;
      // CommonMark: backtick fence info strings cannot contain backticks (that is inline code).
      if (fenceChar === "`" && infoString.includes("`")) {
        textBuffer += line;
        continue;
      }

      flushText();
      let fenceBlock = line;
      let j = i + 1;
      for (; j < lines.length; j += 1) {
        const candidate = lines[j]!;
        fenceBlock += candidate;
        const candidateNoEol = candidate.replace(/\r?\n$/, "");
        if (isClosingFenceLine(candidateNoEol, blockquotePrefix, fenceChar, fenceRun.length)) {
          break;
        }
      }
      blocks.push({ kind: "fenced-code", text: fenceBlock });
      i = j;
      continue;
    }

    textBuffer += line;
  }

  flushText();
  return blocks;
}

/** Replaces CommonMark inline code spans (matching exact backtick run length) with placeholders. */
function protectInlineCodeSpans(text: string, prefix: string, codeSpans: Array<string>): string {
  if (!text.includes("`")) return text;

  let output = "";
  let i = 0;
  while (i < text.length) {
    if (text[i] !== "`") {
      output += text[i]!;
      i += 1;
      continue;
    }

    let openEnd = i;
    while (openEnd < text.length && text[openEnd] === "`") {
      openEnd += 1;
    }
    const tickCount = openEnd - i;

    let closeStart = -1;
    let cursor = openEnd;
    while (cursor < text.length) {
      // Never cross a paragraph break when scanning for a closing inline code span.
      if (
        text[cursor] === "\n" &&
        (text[cursor + 1] === "\n" || (text[cursor + 1] === "\r" && text[cursor + 2] === "\n"))
      ) {
        break;
      }
      if (text[cursor] === "`") {
        let runEnd = cursor;
        while (runEnd < text.length && text[runEnd] === "`") {
          runEnd += 1;
        }
        if (runEnd - cursor === tickCount) {
          closeStart = cursor;
          break;
        }
        cursor = runEnd;
        continue;
      }
      cursor += 1;
    }

    if (closeStart === -1) {
      output += text.slice(i, openEnd);
      i = openEnd;
      continue;
    }

    const fullSpan = text.slice(i, closeStart + tickCount);
    const index = codeSpans.length;
    codeSpans.push(fullSpan);
    output += makePlaceholder(prefix, "C", index);
    i = closeStart + tickCount;
  }

  return output;
}

function isLinkLabelTranslatable(
  label: string,
  direction: TranslationDirection,
  prefix: string,
): boolean {
  const withoutPlaceholders = stripPlaceholders(label, prefix).trim();
  if (withoutPlaceholders.length === 0) return false;
  if (direction === "zh-to-en") {
    return HAN_CHAR_RE.test(withoutPlaceholders);
  }
  // Keep filename/path/identifier link labels verbatim so file citations never bloat payloads.
  if (NON_PROSE_LINK_LABEL_RE.test(withoutPlaceholders)) {
    return false;
  }
  return ENGLISH_WORD_RE.test(withoutPlaceholders);
}

/** Protects Markdown links/images; collapses non-prose links entirely and keeps prose labels with URL placeholders. */
function protectMarkdownLinks(
  text: string,
  direction: TranslationDirection,
  prefix: string,
  links: Array<string>,
  urls: Array<string>,
): string {
  if (!text.includes("](")) return text;

  let output = "";
  let i = 0;
  while (i < text.length) {
    const isImage = text[i] === "!" && text[i + 1] === "[";
    const bracketStart = isImage ? i + 1 : text[i] === "[" ? i : -1;
    if (bracketStart === -1) {
      output += text[i]!;
      i += 1;
      continue;
    }

    // Find matching closing bracket on the same paragraph without nesting issues.
    let bracketDepth = 0;
    let bracketEnd = -1;
    for (let cursor = bracketStart; cursor < text.length; cursor += 1) {
      const ch = text[cursor]!;
      if (ch === "\n" && text[cursor + 1] === "\n") break;
      if (ch === "\\" && cursor + 1 < text.length) {
        cursor += 1;
        continue;
      }
      if (ch === "[") {
        bracketDepth += 1;
      } else if (ch === "]") {
        bracketDepth -= 1;
        if (bracketDepth === 0) {
          bracketEnd = cursor;
          break;
        }
      }
    }

    if (bracketEnd === -1 || text[bracketEnd + 1] !== "(") {
      output += text[i]!;
      i += 1;
      continue;
    }

    // Find matching closing parenthesis supporting balanced parens inside destinations.
    let parenDepth = 0;
    let parenEnd = -1;
    for (let cursor = bracketEnd + 1; cursor < text.length; cursor += 1) {
      const ch = text[cursor]!;
      if (ch === "\n") break;
      if (ch === "\\" && cursor + 1 < text.length) {
        cursor += 1;
        continue;
      }
      if (ch === "(") {
        parenDepth += 1;
      } else if (ch === ")") {
        parenDepth -= 1;
        if (parenDepth === 0) {
          parenEnd = cursor;
          break;
        }
      }
    }

    if (parenEnd === -1) {
      output += text[i]!;
      i += 1;
      continue;
    }

    const fullMatch = text.slice(i, parenEnd + 1);
    const label = text.slice(bracketStart + 1, bracketEnd);
    const destination = text.slice(bracketEnd + 2, parenEnd);

    if (destination.trim().length === 0) {
      output += fullMatch;
      i = parenEnd + 1;
      continue;
    }

    if (!isLinkLabelTranslatable(label, direction, prefix)) {
      const index = links.length;
      links.push(fullMatch);
      output += makePlaceholder(prefix, "L", index);
    } else {
      const urlIndex = urls.length;
      urls.push(destination);
      output += `${isImage ? "!" : ""}[${label}](${makePlaceholder(prefix, "U", urlIndex)})`;
    }

    i = parenEnd + 1;
  }

  return output;
}

function protectRawUrls(text: string, prefix: string, urls: Array<string>): string {
  return text.replace(RAW_URL_RE, (match) => {
    let trimmed = match;
    let trailing = "";
    while (trimmed.length > 0 && /[.,;:!?]$/.test(trimmed)) {
      trailing = trimmed.slice(-1) + trailing;
      trimmed = trimmed.slice(0, -1);
    }
    if (trimmed.length === 0) return match;
    const index = urls.length;
    urls.push(trimmed);
    return `${makePlaceholder(prefix, "U", index)}${trailing}`;
  });
}

function protectInlineTokensInText(
  text: string,
  direction: TranslationDirection,
  prefix: string,
  contextRefs: Array<string>,
  codeSpans: Array<string>,
  links: Array<string>,
  urls: Array<string>,
): string {
  let result = text.replace(T3_CONTEXT_REF_RE, (match) => {
    const index = contextRefs.length;
    contextRefs.push(match);
    return `[[T3_REF_${index}]]`;
  });
  result = protectInlineCodeSpans(result, prefix, codeSpans);
  result = protectMarkdownLinks(result, direction, prefix, links, urls);
  result = protectRawUrls(result, prefix, urls);
  return result;
}

function hasTranslatableProse(
  protectedLine: string,
  direction: TranslationDirection,
  prefix: string,
): boolean {
  const withoutEol = protectedLine.replace(/\r?\n$/, "");
  if (withoutEol.trim().length === 0) return false;
  if (HORIZONTAL_RULE_RE.test(withoutEol) || TABLE_SEPARATOR_RE.test(withoutEol)) {
    return false;
  }
  const stripped = stripPlaceholders(withoutEol, prefix);
  if (direction === "zh-to-en") {
    return HAN_CHAR_RE.test(stripped);
  }
  return ENGLISH_WORD_RE.test(stripped);
}

export function restoreProtectedTokens(text: string, tokens: ProtectedTokenMap): string {
  const escaped = tokens.prefix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const urlRe = new RegExp(`\\[\\[\\s*${escaped}_U(\\d+)\\s*\\]\\]`, "g");
  const linkRe = new RegExp(`\\[\\[\\s*${escaped}_L(\\d+)\\s*\\]\\]`, "g");
  const codeRe = new RegExp(`\\[\\[\\s*${escaped}_C(\\d+)\\s*\\]\\]`, "g");

  // Restore in reverse protection order (URLs -> links -> inline code -> t3-context refs)
  // so nested placeholders (e.g., an inline code span inside a collapsed link label) expand losslessly.
  let restored = text;
  if (tokens.urls.length > 0) {
    restored = restored.replace(urlRe, (match, rawIndex: string) => {
      const index = Number(rawIndex);
      return index >= 0 && index < tokens.urls.length ? tokens.urls[index]! : match;
    });
  }
  if (tokens.links.length > 0) {
    restored = restored.replace(linkRe, (match, rawIndex: string) => {
      const index = Number(rawIndex);
      return index >= 0 && index < tokens.links.length ? tokens.links[index]! : match;
    });
  }
  if (tokens.codeSpans.length > 0) {
    restored = restored.replace(codeRe, (match, rawIndex: string) => {
      const index = Number(rawIndex);
      return index >= 0 && index < tokens.codeSpans.length ? tokens.codeSpans[index]! : match;
    });
  }
  if (tokens.contextRefs.length > 0) {
    restored = restored.replace(T3_CONTEXT_PLACEHOLDER_RE, (match, rawIndex: string) => {
      const index = Number(rawIndex);
      return index >= 0 && index < tokens.contextRefs.length ? tokens.contextRefs[index]! : match;
    });
  }
  return restored;
}

export function restoreBlockPlaceholders(
  translatedText: string,
  prefix: string,
  blockTokens: ReadonlyArray<string>,
): { readonly ok: true; readonly text: string } | { readonly ok: false } {
  if (blockTokens.length === 0) {
    return { ok: true, text: translatedText };
  }
  const escaped = prefix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const blockRe = new RegExp(`\\[\\[\\s*${escaped}_B(\\d+)\\s*\\]\\]`, "g");
  const seen = new Set<number>();
  const replaced = translatedText.replace(blockRe, (match, rawIndex: string) => {
    const index = Number(rawIndex);
    if (index >= 0 && index < blockTokens.length) {
      seen.add(index);
      return blockTokens[index]!;
    }
    return match;
  });
  if (seen.size !== blockTokens.length) {
    return { ok: false };
  }
  return { ok: true, text: replaced };
}

function rebaseLocalPlaceholders(
  text: string,
  prefix: string,
  contextRefOffset: number,
  codeSpanOffset: number,
  linkOffset: number,
  urlOffset: number,
): string {
  let result = text;
  if (contextRefOffset > 0) {
    result = result.replace(
      T3_CONTEXT_PLACEHOLDER_RE,
      (_match, rawIndex: string) => `[[T3_REF_${Number(rawIndex) + contextRefOffset}]]`,
    );
  }
  if (codeSpanOffset > 0 || linkOffset > 0 || urlOffset > 0) {
    const escaped = prefix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const localRe = new RegExp(`\\[\\[${escaped}_([CLU])(\\d+)\\]\\]`, "g");
    result = result.replace(localRe, (_match, kind: string, rawIndex: string) => {
      const offset = kind === "C" ? codeSpanOffset : kind === "L" ? linkOffset : urlOffset;
      return `[[${prefix}_${kind}${Number(rawIndex) + offset}]]`;
    });
  }
  return result;
}

function buildTextSegments(
  rawText: string,
  direction: TranslationDirection,
  prefix: string,
  contextRefs: Array<string>,
  codeSpans: Array<string>,
  links: Array<string>,
  urls: Array<string>,
): Array<MarkdownDocumentSegment> {
  const lines = splitLinesPreservingNewlines(rawText);
  const segments: Array<MarkdownDocumentSegment> = [];

  const pushSegment = (kind: "verbatim" | "translatable", text: string) => {
    if (text.length === 0) return;
    const previous = segments[segments.length - 1];
    if (previous && previous.kind === kind) {
      segments[segments.length - 1] = { kind, text: previous.text + text };
    } else {
      segments.push({ kind, text });
    }
  };

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!;
    // Keep Markdown tables grouped as a unit so header + divider + rows stay aligned.
    if (TABLE_LINE_RE.test(line)) {
      let tableRaw = line;
      let j = i + 1;
      while (j < lines.length && TABLE_LINE_RE.test(lines[j]!)) {
        tableRaw += lines[j]!;
        j += 1;
      }
      const tableContextRefs: Array<string> = [];
      const tableCodeSpans: Array<string> = [];
      const tableLinks: Array<string> = [];
      const tableUrls: Array<string> = [];
      const baseContextRefOffset = contextRefs.length;
      const baseCodeSpanOffset = codeSpans.length;
      const baseLinkOffset = links.length;
      const baseUrlOffset = urls.length;
      const protectedTable = protectInlineTokensInText(
        tableRaw,
        direction,
        prefix,
        tableContextRefs,
        tableCodeSpans,
        tableLinks,
        tableUrls,
      );
      const tableHasProse = splitLinesPreservingNewlines(protectedTable).some((tableLine) =>
        hasTranslatableProse(tableLine, direction, prefix),
      );
      if (tableHasProse) {
        const rebasedLinks =
          baseContextRefOffset > 0 || baseCodeSpanOffset > 0
            ? tableLinks.map((entry) =>
                rebaseLocalPlaceholders(
                  entry,
                  prefix,
                  baseContextRefOffset,
                  baseCodeSpanOffset,
                  0,
                  0,
                ),
              )
            : tableLinks;
        const rebased = rebaseLocalPlaceholders(
          protectedTable,
          prefix,
          baseContextRefOffset,
          baseCodeSpanOffset,
          baseLinkOffset,
          baseUrlOffset,
        );
        contextRefs.push(...tableContextRefs);
        codeSpans.push(...tableCodeSpans);
        links.push(...rebasedLinks);
        urls.push(...tableUrls);
        pushSegment("translatable", rebased);
      } else {
        pushSegment("verbatim", tableRaw);
      }
      i = j - 1;
      continue;
    }

    const lineContextRefs: Array<string> = [];
    const lineCodeSpans: Array<string> = [];
    const lineLinks: Array<string> = [];
    const lineUrls: Array<string> = [];
    const baseContextRefOffset = contextRefs.length;
    const baseCodeSpanOffset = codeSpans.length;
    const baseLinkOffset = links.length;
    const baseUrlOffset = urls.length;
    const protectedLine = protectInlineTokensInText(
      line,
      direction,
      prefix,
      lineContextRefs,
      lineCodeSpans,
      lineLinks,
      lineUrls,
    );
    if (hasTranslatableProse(protectedLine, direction, prefix)) {
      const rebasedLinks =
        baseContextRefOffset > 0 || baseCodeSpanOffset > 0
          ? lineLinks.map((entry) =>
              rebaseLocalPlaceholders(
                entry,
                prefix,
                baseContextRefOffset,
                baseCodeSpanOffset,
                0,
                0,
              ),
            )
          : lineLinks;
      const rebased = rebaseLocalPlaceholders(
        protectedLine,
        prefix,
        baseContextRefOffset,
        baseCodeSpanOffset,
        baseLinkOffset,
        baseUrlOffset,
      );
      contextRefs.push(...lineContextRefs);
      codeSpans.push(...lineCodeSpans);
      links.push(...rebasedLinks);
      urls.push(...lineUrls);
      pushSegment("translatable", rebased);
    } else {
      // Keep original unmutated line verbatim so pure file lists, blank lines, and rules skip the LLM.
      pushSegment("verbatim", line);
    }
  }

  return segments;
}

function splitLargeTranslatableSegment(segmentText: string, maxChars: number): Array<string> {
  if (segmentText.length <= maxChars) return [segmentText];

  const lines = splitLinesPreservingNewlines(segmentText);
  const parts: Array<string> = [];
  let current = "";

  const flush = () => {
    if (current.length > 0) {
      parts.push(current);
      current = "";
    }
  };

  for (const line of lines) {
    const startsHeading = HEADING_LINE_RE.test(line);
    if (
      current.length > 0 &&
      ((startsHeading && current.length >= Math.floor(maxChars * 0.45)) ||
        current.length + line.length > maxChars)
    ) {
      flush();
    }
    current += line;
  }
  flush();
  return parts;
}

function packSegmentsIntoChunks(
  segments: ReadonlyArray<MarkdownDocumentSegment>,
  prefix: string,
  targetChars: number,
  maxChars: number,
): Array<PreparedTranslationChunk> {
  // Split any oversized single translatable segment on line/heading boundaries first.
  const normalized: Array<MarkdownDocumentSegment> = [];
  for (const seg of segments) {
    if (seg.kind === "verbatim" || seg.text.length <= maxChars) {
      normalized.push(seg);
      continue;
    }
    for (const part of splitLargeTranslatableSegment(seg.text, maxChars)) {
      normalized.push({ kind: "translatable", text: part });
    }
  }

  const chunks: Array<PreparedTranslationChunk> = [];
  let pending: Array<MarkdownDocumentSegment> = [];
  let pendingPayloadChars = 0;

  const flushPending = () => {
    if (pending.length === 0) return;

    // Trim leading/trailing verbatim segments so outer whitespace, blank lines, and code blocks
    // stay strictly outside the LLM payload.
    let start = 0;
    while (start < pending.length && pending[start]!.kind === "verbatim") {
      chunks.push({ kind: "verbatim", text: pending[start]!.text });
      start += 1;
    }
    let end = pending.length - 1;
    const trailingVerbatim: Array<MarkdownDocumentSegment> = [];
    while (end >= start && pending[end]!.kind === "verbatim") {
      trailingVerbatim.unshift(pending[end]!);
      end -= 1;
    }

    const core = pending.slice(start, end + 1);
    if (core.length > 0) {
      const blockTokens: Array<string> = [];
      let payload = "";
      for (const item of core) {
        if (item.kind === "translatable") {
          payload += item.text;
        } else {
          // Preserve pure-whitespace separators directly so the model sees natural paragraph breaks,
          // and collapse non-whitespace verbatim blocks (code blocks, file lists, rules) into a tiny marker.
          if (item.text.trim().length === 0) {
            payload += item.text;
          } else {
            const leadingNewlines = /^\r?\n+/.exec(item.text)?.[0] ?? "";
            const trailingNewlines = /\r?\n+$/.exec(item.text)?.[0] ?? "";
            const inner = item.text.slice(
              leadingNewlines.length,
              item.text.length - trailingNewlines.length,
            );
            const blockIndex = blockTokens.length;
            blockTokens.push(inner);
            payload += `${leadingNewlines}${makePlaceholder(prefix, "B", blockIndex)}${trailingNewlines}`;
          }
        }
      }
      const leadingWhitespace = /^\s*/.exec(payload)?.[0] ?? "";
      const trailingWhitespace = /\s*$/.exec(payload.slice(leadingWhitespace.length))?.[0] ?? "";
      const trimmedPayload = payload.slice(
        leadingWhitespace.length,
        payload.length - trailingWhitespace.length,
      );
      chunks.push({
        kind: "translatable",
        text: trimmedPayload,
        ...(leadingWhitespace.length > 0 ? { leadingWhitespace } : {}),
        ...(trailingWhitespace.length > 0 ? { trailingWhitespace } : {}),
        ...(blockTokens.length > 0 ? { blockTokens, subSegments: core } : {}),
      });
    }

    for (const trailing of trailingVerbatim) {
      chunks.push({ kind: "verbatim", text: trailing.text });
    }

    pending = [];
    pendingPayloadChars = 0;
  };

  for (const seg of normalized) {
    if (seg.kind === "verbatim") {
      if (pending.length === 0) {
        chunks.push({ kind: "verbatim", text: seg.text });
        continue;
      }
      // Split before fenced code blocks when the current chunk already has substantial prose,
      // so chunks can translate in parallel with fenced code strictly outside the LLM payload.
      const isFenced = OPENING_FENCE_RE.test(seg.text.trimStart().split(/\r?\n/, 1)[0] ?? "");
      if (isFenced && pendingPayloadChars >= Math.floor(targetChars * 0.5)) {
        flushPending();
        chunks.push({ kind: "verbatim", text: seg.text });
        continue;
      }
      pending.push(seg);
      pendingPayloadChars += seg.text.trim().length === 0 ? seg.text.length : 12;
      continue;
    }

    const startsHeading = HEADING_LINE_RE.test(seg.text);
    const wouldExceedTarget =
      pendingPayloadChars > 0 &&
      (pendingPayloadChars + seg.text.length > maxChars ||
        (pendingPayloadChars >= targetChars &&
          pendingPayloadChars + seg.text.length > targetChars) ||
        (startsHeading && pendingPayloadChars >= Math.floor(targetChars * 0.55)));
    if (wouldExceedTarget) {
      flushPending();
    }

    pending.push(seg);
    pendingPayloadChars += seg.text.length;
  }

  flushPending();
  return chunks;
}

/** Extracts code/links/URLs verbatim and optionally splits prose into bounded ordered chunks. */
export function prepareMarkdownForTranslation(
  source: string,
  options: {
    readonly direction: TranslationDirection;
    readonly enableChunking: boolean;
    readonly targetChunkChars?: number;
    readonly maxChunkChars?: number;
  },
): PreparedTranslationDocument {
  const prefix = chooseSafePrefix(source);
  const contextRefs: Array<string> = [];
  const codeSpans: Array<string> = [];
  const links: Array<string> = [];
  const urls: Array<string> = [];

  const rawBlocks = splitFencedCodeBlocks(source);
  const segments: Array<MarkdownDocumentSegment> = [];
  for (const block of rawBlocks) {
    if (block.kind === "fenced-code") {
      segments.push({ kind: "verbatim", text: block.text });
      continue;
    }
    const textSegments = buildTextSegments(
      block.text,
      options.direction,
      prefix,
      contextRefs,
      codeSpans,
      links,
      urls,
    );
    for (const seg of textSegments) {
      const previous = segments[segments.length - 1];
      if (previous && previous.kind === seg.kind) {
        segments[segments.length - 1] = { kind: seg.kind, text: previous.text + seg.text };
      } else {
        segments.push(seg);
      }
    }
  }

  const targetChars = options.enableChunking
    ? (options.targetChunkChars ?? DEFAULT_ASSISTANT_CHUNK_TARGET_CHARS)
    : Number.POSITIVE_INFINITY;
  const maxChars = options.enableChunking
    ? (options.maxChunkChars ?? DEFAULT_ASSISTANT_CHUNK_MAX_CHARS)
    : Number.POSITIVE_INFINITY;

  const chunks = packSegmentsIntoChunks(segments, prefix, targetChars, maxChars);
  const translatableChunkCount = chunks.filter((chunk) => chunk.kind === "translatable").length;

  return {
    tokens: { prefix, contextRefs, codeSpans, links, urls },
    segments,
    chunks,
    translatableChunkCount,
  };
}
