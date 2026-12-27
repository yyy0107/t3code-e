import { RegistryContext, useAtomValue } from "@effect/atom-react";
import {
  contentSearchOptions,
  contentSearchRuns,
  contentSearchSummary,
  contentSearchTruncated,
  createFilesSearch,
  idleContentSearch,
  searchFileContentsLabel,
  searchFileNamesLabel,
  type FilesSearch,
} from "@t3tools/client-runtime/project-content-search";
import type { ProjectContentMatch } from "@t3tools/contracts/project";
import { useGT, useMessages } from "gt-react";
import { ArrowLeftIcon, RefreshCwIcon } from "lucide-react";
import { use, useRef, type RefObject } from "react";

import { Button } from "~/components/ui/button";
import { InputGroup, InputGroupInput } from "~/components/ui/input-group";
import { Toggle } from "~/components/ui/toggle";
import type { FileTabMode } from "~/rightPanelStore";
import { environmentPresentations } from "~/state/presentation";
import { projectEnvironment } from "~/state/projects";
import { serverEnvironment } from "~/state/server";
import { environmentSession } from "~/state/session";

export const fileSearch = createFilesSearch({
  projectEnvironment,
  environmentSession,
  serverEnvironment,
  environmentPresentations,
});

export function FilesContentSearch(props: {
  search: FilesSearch;
  visible: boolean;
  inputRef: RefObject<HTMLInputElement | null>;
  workspace: string;
  onClose: () => void;
  onOpen: (path: string, line: number, mode: FileTabMode) => void;
}) {
  const m = useMessages();
  const gt = useGT();
  const registry = use(RegistryContext);
  const { search } = props;
  const draft = useAtomValue(search.draft);
  const view = useAtomValue(props.visible ? search.results : idleContentSearch);
  const cursor = useAtomValue(search.cursor);
  const list = useRef<HTMLDivElement>(null);
  const change = (update: Partial<typeof draft>) => {
    search.change(registry, update);
  };
  const open = (match: ProjectContentMatch, mode: FileTabMode) => {
    if (props.visible && search.select(registry, match))
      props.onOpen(match.path, match.lineNumber, mode);
  };
  const summary = contentSearchSummary(view, m);
  return (
    <div
      className="flex min-h-0 flex-1 flex-col"
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing || event.keyCode === 229) return;
        if (event.key === "Escape") {
          event.stopPropagation();
          event.preventDefault();
          props.onClose();
        }
      }}
    >
      <div className="flex min-h-10 items-center gap-1 border-b border-border/60 px-2">
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label={m(searchFileNamesLabel)}
          onClick={props.onClose}
        >
          <ArrowLeftIcon />
        </Button>
        <InputGroup variant="ghost" className="h-7 min-w-0 flex-1">
          <InputGroupInput
            ref={props.inputRef}
            type="text"
            role="searchbox"
            dir="ltr"
            size="sm"
            aria-label={m(searchFileContentsLabel)}
            placeholder={m(searchFileContentsLabel)}
            value={draft.query}
            spellCheck={false}
            autoFocus={props.visible}
            onCompositionStart={() => change({ composing: true })}
            onCompositionEnd={(event) =>
              change({ composing: false, query: event.currentTarget.value })
            }
            onChange={(event) => change({ query: event.target.value })}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing || event.keyCode === 229 || draft.composing) return;
              if (event.key === "Enter") {
                event.stopPropagation();
                event.preventDefault();
                const row = search.move(registry, 0);
                if (row) open(row.match, "kept");
              } else if (
                (event.key === "ArrowDown" || event.key === "ArrowUp") &&
                view.rows.length
              ) {
                event.preventDefault();
                const next = search.move(registry, event.key === "ArrowDown" ? 1 : -1);
                if (next)
                  list.current
                    ?.querySelector('[data-result-index="' + next.resultIndex + '"]')
                    ?.scrollIntoView({ block: "nearest" });
              }
            }}
          />
        </InputGroup>
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label={gt`Refresh files`}
          disabled={!view.query}
          onClick={() => {
            if (view.query) registry.refresh(view.query);
          }}
        >
          <RefreshCwIcon />
        </Button>
      </div>
      <div className="flex items-center gap-1 px-2 py-1">
        <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground" dir="ltr">
          {props.workspace}
        </span>
        {contentSearchOptions.map(({ key, label, symbol }) => (
          <Toggle
            key={key}
            size="segmented"
            variant="segmented"
            aria-label={m(label)}
            pressed={draft[key]}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => change({ [key]: !draft[key] })}
          >
            <span className="font-mono">{symbol}</span>
          </Toggle>
        ))}
      </div>
      <div role="status" className="px-3 py-1 text-xs text-muted-foreground">
        {view.status === "regex" ? (
          <Button size="xs" variant="outline" onClick={() => change({ useRegex: false })}>
            {summary}
          </Button>
        ) : (
          summary
        )}
        {view.truncated && <div>{m(contentSearchTruncated)}</div>}
      </div>
      {view.rows.length > 0 && (
        <div
          className="min-h-0 flex-1 overflow-y-auto pb-2 text-xs"
          ref={(element) => {
            list.current = element;
            if (element) element.scrollTop = registry.get(search.scroll);
          }}
          onScroll={(event) => registry.set(search.scroll, event.currentTarget.scrollTop)}
        >
          {view.groups.map((group) => (
            <div key={group.path}>
              <div className="sticky top-0 flex gap-2 bg-background px-3 py-1.5" dir="ltr">
                <span className="truncate font-medium">{group.name}</span>
                <span className="truncate text-muted-foreground">{group.directory}</span>
              </div>
              {group.matches.map(({ match, resultIndex }) => (
                <button
                  type="button"
                  key={resultIndex}
                  dir="ltr"
                  className="flex w-full gap-2 px-3 py-1 text-left font-mono hover:bg-accent aria-current:bg-accent"
                  aria-label={gt`${{ path: match.path }}, line ${{ line: match.lineNumber }}, ${{ text: match.lineContent }}`}
                  data-result-index={resultIndex}
                  aria-current={(cursor ?? view.rows[0]?.resultIndex) === resultIndex}
                  onClick={(event) => open(match, event.detail === 1 ? "preview" : "kept")}
                >
                  <span className="text-muted-foreground">{match.lineNumber}</span>
                  <span className="truncate whitespace-pre">
                    {contentSearchRuns(match).map((run) =>
                      run.matched ? (
                        <mark key={run.start} className="bg-warning/30 text-inherit">
                          {run.text}
                        </mark>
                      ) : (
                        run.text
                      ),
                    )}
                  </span>
                </button>
              ))}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
