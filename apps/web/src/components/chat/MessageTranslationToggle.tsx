import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { T, useGT, Var } from "gt-react";
import { LanguagesIcon, RotateCcwIcon } from "lucide-react";
import { requestAssistantMessageTranslation } from "~/translation/translationClient";
import { useAutoTranslationSettings } from "~/translation/translationSettings";
import { useTranslationStore } from "~/translation/translationStore";
import { Button, InlineButton } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Spinner } from "../ui/spinner";

export function isShowingAssistantTranslation(
  autoTranslateEnabled: boolean,
  hasDoneTranslation: boolean,
  showAlternate: boolean,
): boolean {
  if (!hasDoneTranslation) return false;
  return autoTranslateEnabled ? !showAlternate : showAlternate;
}

export function AssistantTranslationAction({
  messageId,
  messageText,
  environmentId,
  canTranslate,
}: {
  messageId: string;
  messageText: string;
  environmentId: EnvironmentId;
  canTranslate: boolean;
}) {
  const gt = useGT();
  const [translationSettings] = useAutoTranslationSettings();
  const entry = useTranslationStore((state) => state.assistantById[messageId]);
  const showAlternate = useTranslationStore((state) => state.showAlternateById[messageId] ?? false);
  const matchingEntry = entry && entry.sourceText === messageText ? entry : undefined;

  if (matchingEntry?.status === "translating") {
    return (
      <SharedTooltipTrigger
        render={
          <span
            className="inline-flex h-6 items-center px-1.5 text-muted-foreground"
            role="status"
            aria-label={gt`Translating reply`}
          />
        }
        label={<T>Translating reply…</T>}
      >
        <Spinner size="xs" aria-hidden />
      </SharedTooltipTrigger>
    );
  }

  if (matchingEntry?.status === "done") {
    const showingTranslated = isShowingAssistantTranslation(
      translationSettings.enabled,
      true,
      showAlternate,
    );
    return (
      <SharedTooltipTrigger
        render={
          <Button
            type="button"
            size="xs"
            variant={showingTranslated ? "ghost" : "ghost-muted"}
            onClick={() => useTranslationStore.getState().toggleMessageAlternateView(messageId)}
            aria-label={
              showingTranslated ? gt`Show original English` : gt`Show Chinese translation`
            }
          />
        }
        label={showingTranslated ? <T>Show original English</T> : <T>Show Chinese translation</T>}
      >
        <LanguagesIcon className="size-3" />
      </SharedTooltipTrigger>
    );
  }

  if (matchingEntry?.status === "error") {
    if (!canTranslate) return null;
    const errorMessage = matchingEntry.error ?? gt`Unknown error`;
    return (
      <SharedTooltipTrigger
        render={
          <Button
            type="button"
            size="xs"
            variant="ghost-muted"
            onClick={() => {
              void requestAssistantMessageTranslation({
                messageId,
                text: messageText,
                environmentId,
                force: true,
              });
            }}
            aria-label={gt`Retry translation`}
          />
        }
        label={
          <T>
            Translation failed: <Var>{errorMessage}</Var>. Click to retry.
          </T>
        }
      >
        <RotateCcwIcon className="size-3" />
      </SharedTooltipTrigger>
    );
  }

  return null;
}

export function AssistantTranslationStatusNotice({
  messageId,
  messageText,
  environmentId,
  canTranslate,
}: {
  messageId: string;
  messageText: string;
  environmentId: EnvironmentId;
  canTranslate: boolean;
}) {
  const gt = useGT();
  const entry = useTranslationStore((state) => state.assistantById[messageId]);
  const matchingEntry = entry && entry.sourceText === messageText ? entry : undefined;

  if (matchingEntry?.status === "translating") {
    return (
      <div className="mt-1.5 flex items-center gap-1.5 text-xs text-muted-foreground/80">
        <Spinner size="xs" aria-hidden />
        <span>
          <T>Translating reply…</T>
        </span>
      </div>
    );
  }

  if (matchingEntry?.status === "error") {
    const errorMessage = matchingEntry.error ?? gt`Unknown error`;
    return (
      <div className="mt-1.5 flex items-center gap-2 text-xs text-muted-foreground/80">
        <span>
          <T>
            Translation failed: <Var>{errorMessage}</Var>
          </T>
        </span>
        {canTranslate ? (
          <InlineButton
            tone="muted"
            onClick={() => {
              void requestAssistantMessageTranslation({
                messageId,
                text: messageText,
                environmentId,
                force: true,
              });
            }}
          >
            <T>Retry</T>
          </InlineButton>
        ) : null}
      </div>
    );
  }

  return null;
}

export function UserTranslationAction({ messageId }: { messageId: string }) {
  const gt = useGT();
  const entry = useTranslationStore((state) => state.userById[messageId]);
  const showAlternate = useTranslationStore((state) => state.showAlternateById[messageId] ?? false);

  if (!entry) return null;

  return (
    <SharedTooltipTrigger
      render={
        <Button
          type="button"
          size="xs"
          variant={showAlternate ? "ghost" : "ghost-muted"}
          onClick={() => useTranslationStore.getState().toggleMessageAlternateView(messageId)}
          aria-label={showAlternate ? gt`Show original Chinese` : gt`Show sent English`}
        />
      }
      label={showAlternate ? <T>Show original Chinese</T> : <T>Show sent English</T>}
    >
      <LanguagesIcon className="size-3" />
    </SharedTooltipTrigger>
  );
}
