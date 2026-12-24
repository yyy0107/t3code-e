import { expect, it } from "vite-plus/test";

import "~/index.css";

import {
  readAutoTranslationSettings,
  resetAutoTranslationSettings,
  writeAutoTranslationSettings,
} from "~/translation/translationSettings";
import { render } from "../../../test/render";
import { ComposerTranslationToggle } from "./ComposerTranslationToggle";

function useResetAutoTranslationSettings() {
  resetAutoTranslationSettings();
  return {
    [Symbol.dispose]() {
      resetAutoTranslationSettings();
    },
  };
}

it("toggles auto-translation on and off on demand and stays synced with settings", async () => {
  using _reset = useResetAutoTranslationSettings();
  await using screen = await render(<ComposerTranslationToggle />);
  const button = screen.getByRole("button", {
    name: "Turn on auto-translation (Chinese ↔ English)",
  });

  await expect.element(button).toHaveAttribute("aria-pressed", "false");
  expect(readAutoTranslationSettings().enabled).toBe(false);

  await button.click();

  const pressedButton = screen.getByRole("button", {
    name: "Turn off auto-translation (Chinese ↔ English)",
  });
  await expect.element(pressedButton).toHaveAttribute("aria-pressed", "true");
  expect(readAutoTranslationSettings().enabled).toBe(true);

  await pressedButton.click();

  await expect
    .element(screen.getByRole("button", { name: "Turn on auto-translation (Chinese ↔ English)" }))
    .toHaveAttribute("aria-pressed", "false");
  expect(readAutoTranslationSettings().enabled).toBe(false);

  writeAutoTranslationSettings((current) => ({ ...current, enabled: true }));
  await expect
    .element(screen.getByRole("button", { name: "Turn off auto-translation (Chinese ↔ English)" }))
    .toHaveAttribute("aria-pressed", "true");
});
