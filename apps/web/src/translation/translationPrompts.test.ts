import { ATTACHMENT_ONLY_BOOTSTRAP_PROMPT } from "@t3tools/shared/composerContextReferences";
import { describe, expect, it } from "vite-plus/test";

import {
  prepareMarkdownForTranslation,
  restoreBlockPlaceholders,
  restoreProtectedTokens,
  splitFencedCodeBlocks,
} from "./translationMarkdown";
import {
  EPHEMERAL_TRANSLATION_THREAD_TITLE,
  buildAgentSessionTranslationPrompt,
  buildAssistantTranslationInstructions,
  buildOutgoingTranslationInstructions,
  protectSpecialTokens,
  restoreSpecialTokens,
  shouldTranslateAssistantToChinese,
  shouldTranslateOutgoingToEnglish,
  splitLeadingDirective,
  stripPreservedSegmentsForDetection,
} from "./translationPrompts";

describe("translationPrompts", () => {
  describe("shouldTranslateOutgoingToEnglish", () => {
    it("returns true for Chinese user prompts", () => {
      expect(shouldTranslateOutgoingToEnglish("请帮我排查这个接口超时的原因")).toBe(true);
      expect(shouldTranslateOutgoingToEnglish("修复 LoginForm 组件的状态同步问题")).toBe(true);
    });

    it("returns false for pure English or empty prompts", () => {
      expect(shouldTranslateOutgoingToEnglish("Fix the login timeout issue")).toBe(false);
      expect(shouldTranslateOutgoingToEnglish("   \n\t  ")).toBe(false);
    });

    it("returns false for pure code blocks containing only Chinese comments", () => {
      const codeOnly = [
        "```ts",
        "// 这只是代码里的中文注释",
        "export function add(a: number, b: number) {",
        "  return a + b;",
        "}",
        "```",
      ].join("\n");
      expect(shouldTranslateOutgoingToEnglish(codeOnly)).toBe(false);
    });

    it("returns false for attachment-only bootstrap prompts", () => {
      expect(shouldTranslateOutgoingToEnglish(ATTACHMENT_ONLY_BOOTSTRAP_PROMPT)).toBe(false);
      expect(
        shouldTranslateOutgoingToEnglish(`Ultrathink:\n${ATTACHMENT_ONLY_BOOTSTRAP_PROMPT}`),
      ).toBe(false);
    });

    it("handles slash commands based on whether the remaining body has Chinese prose", () => {
      expect(shouldTranslateOutgoingToEnglish("/compact")).toBe(false);
      expect(shouldTranslateOutgoingToEnglish("/plan 帮我修复登录bug")).toBe(true);
    });
  });

  describe("shouldTranslateAssistantToChinese", () => {
    it("returns true for English explanations", () => {
      expect(
        shouldTranslateAssistantToChinese(
          "I updated the authentication middleware so expired sessions return a 401 status.",
        ),
      ).toBe(true);
    });

    it("returns true for English explanations that include fenced code blocks", () => {
      const reply = [
        "Here is the updated helper function that avoids mutating the input array:",
        "",
        "```ts",
        "export function uniqueIds(ids: readonly string[]) {",
        "  return [...new Set(ids)];",
        "}",
        "```",
        "",
        "You can call it directly before dispatching the request.",
      ].join("\n");
      expect(shouldTranslateAssistantToChinese(reply)).toBe(true);
    });

    it("returns false for mostly Chinese replies with English identifiers and file paths", () => {
      const reply =
        "我已经修复了 `apps/web/src/components/ChatView.tsx` 里的 `useEffect` 依赖问题，现在 TypeScript 类型检查和本地测试都已经通过。";
      expect(shouldTranslateAssistantToChinese(reply)).toBe(false);
    });

    it("returns false for code-only replies", () => {
      const reply = [
        "```tsx",
        "export function StatusBadge({ ready }: { ready: boolean }) {",
        "  return <span>{ready ? 'Ready' : 'Pending'}</span>;",
        "}",
        "```",
      ].join("\n");
      expect(shouldTranslateAssistantToChinese(reply)).toBe(false);
    });
  });

  describe("splitLeadingDirective", () => {
    it("preserves /plan prefix", () => {
      expect(splitLeadingDirective("/plan 帮我修复登录bug")).toEqual({
        prefix: "/plan ",
        body: "帮我修复登录bug",
      });
    });

    it("preserves Ultrathink prefix", () => {
      expect(splitLeadingDirective("Ultrathink:\n请分析一下性能瓶颈")).toEqual({
        prefix: "Ultrathink:\n",
        body: "请分析一下性能瓶颈",
      });
    });

    it("preserves combined Ultrathink and slash directive prefixes", () => {
      expect(splitLeadingDirective("Ultrathink:\n/plan 重构状态管理")).toEqual({
        prefix: "Ultrathink:\n/plan ",
        body: "重构状态管理",
      });
    });

    it("returns an empty prefix when no leading directive is present", () => {
      expect(splitLeadingDirective("检查这个 PR 的改动")).toEqual({
        prefix: "",
        body: "检查这个 PR 的改动",
      });
    });
  });

  describe("stripPreservedSegmentsForDetection", () => {
    it("strips code, context references, URLs, and model tokens while preserving prose", () => {
      const input =
        "Check `useEffect` in [app.ts](t3-context://v1/file/file-2) https://example.com/docs model:gpt-5\n```ts\nconst x = 1;\n```\n说明文本";
      const stripped = stripPreservedSegmentsForDetection(input);
      expect(stripped).toContain("Check");
      expect(stripped).toContain("说明文本");
      expect(stripped).not.toContain("useEffect");
      expect(stripped).not.toContain("t3-context://");
      expect(stripped).not.toContain("https://example.com");
      expect(stripped).not.toContain("model:gpt-5");
      expect(stripped).not.toContain("const x = 1;");
    });
  });

  describe("protectSpecialTokens and restoreSpecialTokens", () => {
    it("round-trips image and file t3-context references losslessly", () => {
      const imageRef = "![screenshot](t3-context://v1/image/img-1)";
      const fileRef = "[app.ts](t3-context://v1/file/file-2)";
      const source = `请结合 ${imageRef} 检查 ${fileRef} 的渲染逻辑`;

      const protectedResult = protectSpecialTokens(source);
      expect(protectedResult.tokens).toEqual([imageRef, fileRef]);
      expect(protectedResult.text).toBe("请结合 [[T3_REF_0]] 检查 [[T3_REF_1]] 的渲染逻辑");
      expect(protectedResult.text).not.toContain("t3-context://");

      const translatedWithPlaceholders =
        "Please inspect the rendering logic in [[T3_REF_1]] based on [[T3_REF_0]]";
      expect(restoreSpecialTokens(translatedWithPlaceholders, protectedResult.tokens)).toBe(
        `Please inspect the rendering logic in ${fileRef} based on ${imageRef}`,
      );
    });

    it("leaves text untouched when there are no special tokens", () => {
      const source = "普通文本内容";
      const protectedResult = protectSpecialTokens(source);
      expect(protectedResult).toEqual({ text: source, tokens: [] });
      expect(restoreSpecialTokens(source, protectedResult.tokens)).toBe(source);
    });
  });

  describe("translation prompt instructions", () => {
    it("includes <transcript> override only in t3-post-process mode", () => {
      const outgoingDirect = buildOutgoingTranslationInstructions("direct");
      const outgoingT3 = buildOutgoingTranslationInstructions("t3-post-process");
      const assistantDirect = buildAssistantTranslationInstructions("direct");
      const assistantT3 = buildAssistantTranslationInstructions("t3-post-process");

      expect(outgoingDirect).not.toContain("<transcript>");
      expect(assistantDirect).not.toContain("<transcript>");

      expect(outgoingT3).toContain("<transcript>");
      expect(outgoingT3).toContain("<composer_before>");
      expect(assistantT3).toContain("<transcript>");
      expect(assistantT3).toContain("<composer_after>");
    });

    it("requires preserving code blocks and [[T3_REF_N]] placeholders in both modes", () => {
      for (const mode of ["direct", "t3-post-process"] as const) {
        const outgoing = buildOutgoingTranslationInstructions(mode);
        const assistant = buildAssistantTranslationInstructions(mode);

        expect(outgoing).toContain("fenced code blocks");
        expect(outgoing).toContain("[[T3_REF_N]]");
        expect(assistant).toContain("fenced code blocks");
        expect(assistant).toContain("[[T3_REF_N]]");
      }
    });

    it("wraps agent-session translation prompts with strict no-tool constraints", () => {
      const prompt = buildAgentSessionTranslationPrompt(
        buildOutgoingTranslationInstructions("direct"),
        "请修复登录问题",
      );
      expect(EPHEMERAL_TRANSLATION_THREAD_TITLE).toBe("__t3_auto_translate__");
      expect(prompt).toContain("Do NOT invoke any tools");
      expect(prompt).toContain("<source_text>\n请修复登录问题\n</source_text>");
    });

    it("instructs JSON-only transcription output in t3-post-process mode without conflicting plain-text directives", () => {
      const assistantT3 = buildAssistantTranslationInstructions("t3-post-process");
      const assistantT3Retry = buildAssistantTranslationInstructions("t3-post-process", {
        reinforceJsonOutput: true,
      });

      expect(assistantT3).toContain('{"transcription": "<translated text>"}');
      expect(assistantT3).not.toContain("Output ONLY the translated Simplified Chinese Markdown.");
      expect(assistantT3Retry).toContain("CRITICAL OUTPUT FORMAT:");
    });
  });

  describe("translationMarkdown", () => {
    it("extracts backtick, tilde, nested, and indented fenced code blocks verbatim", () => {
      const md = [
        "Intro prose.",
        "",
        "````md",
        "```ts",
        "const nested = `hello`;",
        "```",
        "````",
        "",
        "- List item:",
        "  ~~~bash",
        "  echo 'kept verbatim'",
        "  ~~~",
        "",
        "Outro prose.",
      ].join("\n");

      const blocks = splitFencedCodeBlocks(md);
      const codeBlocks = blocks.filter((b) => b.kind === "fenced-code");
      expect(codeBlocks).toHaveLength(2);
      expect(codeBlocks[0]!.text).toContain("const nested = `hello`;");
      expect(codeBlocks[1]!.text).toContain("echo 'kept verbatim'");
      expect(blocks.map((b) => b.text).join("")).toBe(md);
    });

    it("protects inline code spans, file links, URLs, skips pure file-list lines, and restores losslessly", () => {
      const md = [
        "### Branch & Repository State",
        "",
        "- **Current branch**: `feat/auto-translate-frontend` (with ``nested `ticks` inside``)",
        "- **Changed files**:",
        "  - [translationClient.ts](file:///Volumes/sn580/projects/t3code-e/apps/web/src/translation/translationClient.ts), [translationStore.ts](file:///Volumes/sn580/projects/t3code-e/apps/web/src/translation/translationStore.ts)",
        "- See [the release notes](https://example.com/releases/v1) and https://example.com/status.",
        "",
        "```ts",
        "export const doNotTranslate = 'English words inside code stay untouched';",
        "```",
      ].join("\n");

      const prepared = prepareMarkdownForTranslation(md, {
        direction: "en-to-zh",
        enableChunking: false,
      });

      const sentPayload = prepared.chunks
        .filter((chunk) => chunk.kind === "translatable")
        .map((chunk) => chunk.text)
        .join("\n");

      // Zero code bytes, zero file:/// URLs, zero https:// URLs, and pure file-list line skipped.
      expect(sentPayload).not.toContain("doNotTranslate");
      expect(sentPayload).not.toContain("feat/auto-translate-frontend");
      expect(sentPayload).not.toContain("nested `ticks` inside");
      expect(sentPayload).not.toContain("file:///Volumes/sn580");
      expect(sentPayload).not.toContain("https://example.com");
      expect(sentPayload).toContain("the release notes");
      expect(sentPayload.length).toBeLessThan(md.length * 0.55);

      // Identity round-trip restores every byte exactly.
      const reassembled = prepared.chunks
        .map((chunk) => {
          if (chunk.kind === "verbatim") return chunk.text;
          const restoredBlocks = restoreBlockPlaceholders(
            chunk.text,
            prepared.tokens.prefix,
            chunk.blockTokens ?? [],
          );
          expect(restoredBlocks.ok).toBe(true);
          return `${chunk.leadingWhitespace ?? ""}${restoredBlocks.ok ? restoredBlocks.text : chunk.text}${chunk.trailingWhitespace ?? ""}`;
        })
        .join("");

      expect(restoreProtectedTokens(reassembled, prepared.tokens)).toBe(md);
    });
  });
});
