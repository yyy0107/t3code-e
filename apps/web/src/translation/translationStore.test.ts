import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { MAX_PERSISTED_TRANSLATION_ENTRIES, useTranslationStore } from "./translationStore";

describe("translationStore", () => {
  beforeEach(() => {
    useTranslationStore.getState().clearAllTranslations();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("tracks assistant translation lifecycle from start to finish and clear", () => {
    const store = useTranslationStore.getState();

    store.startAssistantTranslation("msg-1", "Hello world");
    const started = useTranslationStore.getState().assistantById["msg-1"];
    expect(started).toMatchObject({
      sourceText: "Hello world",
      translatedText: "",
      status: "translating",
    });

    // Duplicate start with the same sourceText while translating is a no-op.
    store.startAssistantTranslation("msg-1", "Hello world");
    expect(useTranslationStore.getState().assistantById["msg-1"]).toBe(started);

    store.finishAssistantTranslation("msg-1", "Hello world", "你好世界");
    expect(useTranslationStore.getState().assistantById["msg-1"]).toMatchObject({
      sourceText: "Hello world",
      translatedText: "你好世界",
      status: "done",
    });

    store.toggleMessageAlternateView("msg-1");
    expect(useTranslationStore.getState().showAlternateById["msg-1"]).toBe(true);

    store.clearAssistantTranslation("msg-1");
    expect(useTranslationStore.getState().assistantById["msg-1"]).toBeUndefined();
    expect(useTranslationStore.getState().showAlternateById["msg-1"]).toBeUndefined();
  });

  it("tracks assistant translation failure", () => {
    const store = useTranslationStore.getState();

    store.startAssistantTranslation("msg-err", "Failed prompt");
    store.failAssistantTranslation("msg-err", "Failed prompt", "Rate limit exceeded");

    expect(useTranslationStore.getState().assistantById["msg-err"]).toMatchObject({
      sourceText: "Failed prompt",
      translatedText: "",
      status: "error",
      error: "Rate limit exceeded",
    });
  });

  it("ignores stale finish and fail completions when sourceText has changed", () => {
    const store = useTranslationStore.getState();

    store.startAssistantTranslation("msg-stale", "First draft");
    store.startAssistantTranslation("msg-stale", "Second draft");

    store.finishAssistantTranslation("msg-stale", "First draft", "旧译文");
    expect(useTranslationStore.getState().assistantById["msg-stale"]).toMatchObject({
      sourceText: "Second draft",
      translatedText: "",
      status: "translating",
    });

    store.failAssistantTranslation("msg-stale", "First draft", "Old error");
    expect(useTranslationStore.getState().assistantById["msg-stale"]).toMatchObject({
      sourceText: "Second draft",
      translatedText: "",
      status: "translating",
    });

    store.finishAssistantTranslation("msg-stale", "Second draft", "第二稿");
    expect(useTranslationStore.getState().assistantById["msg-stale"]).toMatchObject({
      sourceText: "Second draft",
      translatedText: "第二稿",
      status: "done",
    });
  });

  it("records, toggles alternate view for, and removes user translations", () => {
    const store = useTranslationStore.getState();

    store.recordUserTranslation("user-1", "帮我修复登录问题", "Help me fix the login issue");
    expect(useTranslationStore.getState().userById["user-1"]).toMatchObject({
      originalText: "帮我修复登录问题",
      translatedText: "Help me fix the login issue",
    });

    store.toggleMessageAlternateView("user-1");
    expect(useTranslationStore.getState().showAlternateById["user-1"]).toBe(true);

    store.toggleMessageAlternateView("user-1");
    expect(useTranslationStore.getState().showAlternateById["user-1"]).toBeUndefined();

    store.toggleMessageAlternateView("user-1");
    store.removeUserTranslation("user-1");
    expect(useTranslationStore.getState().userById["user-1"]).toBeUndefined();
    expect(useTranslationStore.getState().showAlternateById["user-1"]).toBeUndefined();
  });

  it("evicts oldest assistant entries beyond MAX_PERSISTED_TRANSLATION_ENTRIES", () => {
    let now = 1_000;
    vi.spyOn(Date, "now").mockImplementation(() => {
      now += 10;
      return now;
    });

    const store = useTranslationStore.getState();
    const total = MAX_PERSISTED_TRANSLATION_ENTRIES + 5;
    for (let i = 0; i < total; i += 1) {
      store.finishAssistantTranslation(`a-${i}`, `Source ${i}`, `译文 ${i}`);
    }

    const assistantById = useTranslationStore.getState().assistantById;
    expect(Object.keys(assistantById)).toHaveLength(MAX_PERSISTED_TRANSLATION_ENTRIES);
    for (let i = 0; i < 5; i += 1) {
      expect(assistantById[`a-${i}`]).toBeUndefined();
    }
    expect(assistantById["a-5"]).toMatchObject({ translatedText: "译文 5", status: "done" });
    expect(assistantById[`a-${total - 1}`]).toMatchObject({
      translatedText: `译文 ${total - 1}`,
      status: "done",
    });
  });

  it("evicts oldest user entries beyond MAX_PERSISTED_TRANSLATION_ENTRIES", () => {
    let now = 5_000;
    vi.spyOn(Date, "now").mockImplementation(() => {
      now += 10;
      return now;
    });

    const store = useTranslationStore.getState();
    const total = MAX_PERSISTED_TRANSLATION_ENTRIES + 4;
    for (let i = 0; i < total; i += 1) {
      store.recordUserTranslation(`u-${i}`, `原文 ${i}`, `Translated ${i}`);
    }

    const userById = useTranslationStore.getState().userById;
    expect(Object.keys(userById)).toHaveLength(MAX_PERSISTED_TRANSLATION_ENTRIES);
    for (let i = 0; i < 4; i += 1) {
      expect(userById[`u-${i}`]).toBeUndefined();
    }
    expect(userById["u-4"]).toMatchObject({ translatedText: "Translated 4" });
    expect(userById[`u-${total - 1}`]).toMatchObject({
      translatedText: `Translated ${total - 1}`,
    });
  });

  it("persists only completed assistant translations and clears all state on clearAllTranslations", async () => {
    const store = useTranslationStore.getState();
    store.finishAssistantTranslation("done-1", "Done text", "已完成");
    store.startAssistantTranslation("pending-1", "Pending text");
    store.failAssistantTranslation("err-1", "Error text", "Network error");
    store.recordUserTranslation("user-1", "中文", "Chinese");
    store.toggleMessageAlternateView("done-1");

    const { storage, name } = useTranslationStore.persist.getOptions();
    const persisted = await storage?.getItem(name!);
    const persistedJson = JSON.stringify(persisted);
    expect(persistedJson).toContain("done-1");
    expect(persistedJson).toContain("user-1");
    expect(persistedJson).not.toContain("pending-1");
    expect(persistedJson).not.toContain("err-1");

    store.clearAllTranslations();
    expect(useTranslationStore.getState().assistantById).toEqual({});
    expect(useTranslationStore.getState().userById).toEqual({});
    expect(useTranslationStore.getState().showAlternateById).toEqual({});
  });
});
