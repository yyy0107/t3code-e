import {
  ACP_REGISTRY_SEARCH_QUERY_MAX_LENGTH,
  type AcpRegistryPrepareResult,
  type AcpRegistrySearchAgent,
} from "@t3tools/contracts/acpRegistry";
import { AuthProvidersManageScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  type ProviderInstanceConfig,
  ProviderDriverKind,
} from "@t3tools/contracts/providerInstance";
import { readEnvironmentScope, useEnvironmentScope } from "../../state/session";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  acpRegistrySearchInput,
  isConfiguredAcpRegistryAgent,
  isFirstClassAcpAgent,
} from "@t3tools/client-runtime/acp-agents";
import {
  acpPresetOptions,
  filterAcpPresets,
  type AcpPreset,
} from "@t3tools/client-runtime/new-provider";
import { ChevronDownIcon, ChevronRightIcon, ExternalLinkIcon, SearchIcon } from "lucide-react";
import { type M, msg, T, useGT, useMessages, Var, plural, part } from "gt-react";
import { type FormEvent, type Ref, useState } from "react";

import { useDeadlinePassed } from "../../hooks/useDeadline";
import { cn } from "../../lib/utils";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { Alert, AlertAction, AlertDescription } from "../ui/alert";
import { Button } from "../ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { Input } from "../ui/input";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../ui/input-group";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { Spinner } from "../ui/spinner";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

function errorMessage(error: unknown, m: M): string {
  return error instanceof Error && error.message.trim()
    ? error.message
    : m(msg("The agent could not be downloaded. Try again."));
}

const ACP_REGISTRY_SEARCH_DEBOUNCE_MS = 300;

function applyAcpRegistryPrepareResult(
  agent: AcpRegistrySearchAgent,
  prepared: AcpRegistryPrepareResult,
): AcpRegistrySearchAgent {
  return {
    ...agent,
    id: prepared.agentId,
    version: prepared.version,
    distribution: prepared.distribution,
  };
}

/**
 * Registry search and agent preparation. Owned by the dialog, which needs the
 * loading and preparing state for its layout and navigation, and rendered by
 * AcpRegistrySearchStep. Pass `enabled: false` while the step is hidden so the
 * search is not kept subscribed.
 */
export function useAcpRegistrySearch(environmentId: EnvironmentId, enabled: boolean) {
  const [input, setInput] = useState<{
    readonly text: string;
    readonly submitted: string;
    readonly typedAt: number | null;
  }>({ text: "", submitted: "", typedAt: null });
  const typingSettled = useDeadlinePassed(
    input.typedAt === null ? null : input.typedAt + ACP_REGISTRY_SEARCH_DEBOUNCE_MS,
  );
  const submittedQuery = typingSettled ? input.text.trim() : input.submitted;
  const [preparingId, setPreparingId] = useState<string | null>(null);
  const [prepareError, setPrepareError] = useState<{
    readonly agentId: string;
    readonly message: string;
  } | null>(null);
  const m = useMessages();
  const search = useEnvironmentQuery(
    enabled
      ? serverEnvironment.searchAcpRegistry({
          environmentId,
          input: acpRegistrySearchInput(submittedQuery),
        })
      : null,
    m,
  );
  const prepareAgent = useAtomCommand(serverEnvironment.prepareAcpRegistryAgent, {
    reportFailure: false,
  });

  return {
    query: input.text,
    search,
    preparingId,
    prepareError,
    type: (text: string) => {
      setPrepareError(null);
      setInput({
        text: text.slice(0, ACP_REGISTRY_SEARCH_QUERY_MAX_LENGTH),
        submitted: submittedQuery,
        typedAt: Date.now(),
      });
    },
    submit: () => {
      const trimmed = input.text.trim();
      setPrepareError(null);
      setInput({ text: trimmed, submitted: trimmed, typedAt: null });
      if (trimmed === submittedQuery) search.refresh();
    },
    searchFor: (term: string) => {
      const trimmed = term.trim().slice(0, ACP_REGISTRY_SEARCH_QUERY_MAX_LENGTH);
      setPrepareError(null);
      setInput({ text: trimmed, submitted: trimmed, typedAt: null });
    },
    prepare: async (
      agent: AcpRegistrySearchAgent,
      onPrepared: (agent: AcpRegistrySearchAgent) => void,
    ) => {
      if (!readEnvironmentScope(environmentId, AuthProvidersManageScope)) return;
      setPrepareError(null);
      setPreparingId(agent.id);
      const result = await prepareAgent({ environmentId, input: { agentId: agent.id } });
      setPreparingId(null);
      if (result._tag === "Success") {
        onPrepared(applyAcpRegistryPrepareResult(agent, result.value));
        return;
      }
      if (!isAtomCommandInterrupted(result)) {
        setPrepareError({
          agentId: agent.id,
          message: errorMessage(squashAtomCommandFailure(result), m),
        });
      }
    },
  };
}

export type AcpRegistrySearch = ReturnType<typeof useAcpRegistrySearch>;

interface AcpRegistrySearchStepProps {
  readonly environmentId: EnvironmentId;
  readonly registry: AcpRegistrySearch;
  readonly providerInstances: Readonly<Record<string, ProviderInstanceConfig>>;
  readonly onPrepared: (agent: AcpRegistrySearchAgent) => void;
  readonly onManualConfiguration: () => void;
  readonly onLocalConfiguration: () => void;
  readonly onLocalPreset?: (preset: Extract<AcpPreset, { readonly kind: "local" }>) => void;
  readonly searchInputRef?: Ref<HTMLInputElement>;
}

export function AcpRegistrySearchStep({
  environmentId,
  registry,
  providerInstances,
  onPrepared,
  onManualConfiguration,
  onLocalConfiguration,
  onLocalPreset,
  searchInputRef,
}: AcpRegistrySearchStepProps) {
  const gt = useGT();
  const m = useMessages();
  const canManageProviders = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  const { query, search, preparingId, prepareError } = registry;
  const [presetsOpen, setPresetsOpen] = useState(false);
  const [presetQuery, setPresetQuery] = useState("");
  const visiblePresets = filterAcpPresets(presetQuery, acpPresetOptions);

  const handleSearch = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    registry.submit();
  };

  const handlePrepare = (agent: AcpRegistrySearchAgent) => {
    void registry.prepare(agent, onPrepared);
  };

  const results = search.data?.agents.filter((agent) => !isFirstClassAcpAgent(agent)) ?? null;
  const isInitialSearch = search.isPending && results === null;
  const isRefreshing = search.isPending && results !== null;
  const resultCount = results?.length ?? 0;

  return (
    <section className="grid gap-3" aria-labelledby="acp-registry-search-heading">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="text-sm font-medium text-foreground" id="acp-registry-search-heading">
            <T>More agents</T>
          </h3>
          <p className="mt-0.5 text-xs text-muted-foreground">
            <T>Agents from the ACP Registry, an open list of coding agents.</T>
          </p>
        </div>
        <Menu>
          <MenuTrigger
            render={<Button size="sm" variant="outline" disabled={preparingId !== null} />}
          >
            <T>Set up manually</T>
            <ChevronDownIcon aria-hidden />
          </MenuTrigger>
          <MenuPopup align="end">
            <MenuItem onClick={() => onLocalConfiguration()}>
              <T>Run a local command</T>
            </MenuItem>
            <MenuItem onClick={onManualConfiguration}>
              <T>Enter a registry ID</T>
            </MenuItem>
          </MenuPopup>
        </Menu>
      </div>

      {onLocalPreset ? (
        <Collapsible open={presetsOpen} onOpenChange={setPresetsOpen}>
          <CollapsibleTrigger
            render={
              <Button size="sm" variant="ghost" className="w-fit" disabled={preparingId !== null} />
            }
          >
            <ChevronRightIcon
              aria-hidden
              className={cn("transition-transform", presetsOpen && "rotate-90")}
            />
            <T>ACP quick add</T>
          </CollapsibleTrigger>
          <CollapsiblePanel animate={false}>
            <div className="mt-2 grid gap-2 rounded-xl border border-border/60 bg-card/40 p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs text-muted-foreground">
                  <T>Local command examples</T>
                </p>
                <Input
                  aria-label={gt`Filter ACP quick add`}
                  size="sm"
                  className="w-full sm:w-48"
                  placeholder={gt`Filter presets…`}
                  value={presetQuery}
                  onChange={(event) => setPresetQuery(event.target.value)}
                />
              </div>
              <div className="divide-y divide-border/50">
                {visiblePresets.map((option) => {
                  const preset = option.preset;
                  if (!preset) return null;
                  return (
                    <div
                      key={option.key}
                      className="flex min-w-0 items-center justify-between gap-3 py-2 first:pt-0 last:pb-0"
                    >
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-medium text-foreground">
                          {m(option.label)}
                        </p>
                        {option.note ? (
                          <p
                            dir={preset.kind === "local" ? "ltr" : "auto"}
                            className={cn(
                              "mt-0.5 truncate text-xs text-muted-foreground",
                              preset.kind === "local" && "font-mono",
                            )}
                          >
                            {m(option.note)}
                          </p>
                        ) : null}
                      </div>
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={!canManageProviders || preparingId !== null}
                        onClick={() => {
                          if (preset.kind === "local") {
                            onLocalPreset(preset);
                          } else {
                            registry.searchFor(preset.agentId);
                            setPresetsOpen(false);
                          }
                        }}
                      >
                        {preset.kind === "local"
                          ? gt({ context: "verb, picks an agent" })`Choose`
                          : gt`Search`}
                      </Button>
                    </div>
                  );
                })}
              </div>
            </div>
          </CollapsiblePanel>
        </Collapsible>
      ) : null}

      <form onSubmit={handleSearch}>
        <InputGroup>
          <InputGroupAddon>
            <SearchIcon />
          </InputGroupAddon>
          {/* Native search inputs clear on Escape even during IME composition. */}
          <InputGroupInput
            ref={searchInputRef}
            aria-label={gt`Search ACP Registry`}
            maxLength={ACP_REGISTRY_SEARCH_QUERY_MAX_LENGTH}
            disabled={preparingId !== null}
            enterKeyHint="search"
            onChange={(event) => registry.type(event.currentTarget.value)}
            onKeyDown={(event) => {
              if (event.key !== "Escape" || event.defaultPrevented) return;
              if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
              const composing = event.nativeEvent.isComposing || event.keyCode === 229;
              if (!composing && !query && !event.repeat) return;
              event.stopPropagation();
              if (composing) return;
              event.preventDefault();
              if (query) registry.type("");
            }}
            placeholder={gt`Search agents…`}
            role="searchbox"
            size="sm"
            type="text"
            value={query}
          />
        </InputGroup>
      </form>

      <div className="sr-only" role="status">
        {isInitialSearch
          ? gt`Searching the ACP Registry.`
          : isRefreshing
            ? gt`Refreshing ACP Registry results.`
            : results
              ? gt`${plural(
                  { count: resultCount },
                  {
                    one: part`${{ count: resultCount }} compatible agent found.`,
                    other: part`${{ count: resultCount }} compatible agents found.`,
                  },
                )}`
              : ""}
      </div>

      {search.error ? (
        <Alert variant="error" role="status" aria-live="polite">
          <AlertDescription>{search.error}</AlertDescription>
          <AlertAction>
            <Button
              size="xs"
              variant="outline"
              disabled={search.isPending}
              onClick={search.refresh}
            >
              <T>Try again</T>
            </Button>
          </AlertAction>
        </Alert>
      ) : null}

      {isInitialSearch ? (
        <div className="flex min-h-28 items-center justify-center gap-2 text-sm text-muted-foreground">
          <Spinner aria-hidden size="sm" />
          <T>Loading agents…</T>
        </div>
      ) : null}

      {results ? (
        results.length === 0 ? (
          <div className="flex min-h-28 flex-col items-center justify-center rounded-2xl border border-dashed px-4 text-center">
            <p className="text-sm font-medium">
              <T>No compatible agents found</T>
            </p>
            <p className="mt-1 text-xs text-muted-foreground">
              <T>Try a broader search.</T>
            </p>
          </div>
        ) : (
          <div>
            {results.map((agent) => (
              <AcpRegistryAgentRow
                agent={agent}
                alreadyAdded={isConfiguredAcpRegistryAgent(providerInstances, agent.id)}
                canAdd={canManageProviders && preparingId === null}
                error={prepareError?.agentId === agent.id ? prepareError.message : null}
                isPreparing={preparingId === agent.id}
                key={agent.id}
                onChoose={handlePrepare}
              />
            ))}
          </div>
        )
      ) : null}
    </section>
  );
}

function AcpRegistryAgentRow({
  agent,
  alreadyAdded,
  canAdd,
  error,
  isPreparing,
  onChoose,
}: {
  readonly agent: AcpRegistrySearchAgent;
  readonly alreadyAdded: boolean;
  readonly canAdd: boolean;
  readonly error: string | null;
  readonly isPreparing: boolean;
  readonly onChoose: (agent: AcpRegistrySearchAgent) => void;
}) {
  const gt = useGT();
  const progressLabel = agent.distribution === "binary" ? gt`Downloading…` : gt`Preparing…`;
  const aboutUrl = agent.website || agent.repository;
  return (
    <article className="min-w-0 py-2.5">
      <div className="flex min-w-0 items-center justify-between gap-3">
        <div className="grid min-w-0 flex-1 grid-cols-[auto_minmax(0,1fr)] items-center gap-x-3">
          <ProviderInstanceIcon
            driverKind={ProviderDriverKind.make("acpRegistry")}
            displayName={agent.name}
            acpRegistryAgentId={agent.id}
            acpRegistryIconUrl={agent.icon ?? undefined}
            iconClassName="size-6 rounded-md text-muted-foreground"
          />
          <h4 dir="auto" className="min-w-0 truncate text-sm font-medium text-foreground">
            {agent.name}
          </h4>
          {agent.description ? (
            <p dir="auto" className="col-start-2 mt-0.5 truncate text-xs text-muted-foreground">
              {agent.description}
            </p>
          ) : null}
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {aboutUrl ? (
            <SharedTooltipTrigger
              render={
                <Button
                  size="icon-sm"
                  variant="ghost-muted"
                  aria-label={gt`About ${{ name: agent.name }}`}
                  render={<a href={aboutUrl} target="_blank" rel="noreferrer" />}
                >
                  <ExternalLinkIcon />
                </Button>
              }
              label={
                <T>
                  About <Var>{agent.name}</Var>
                </T>
              }
            />
          ) : null}
          {alreadyAdded ? (
            <span className="px-2 text-xs text-muted-foreground">
              {gt({ context: "provider is already set up" })`Added`}
            </span>
          ) : (
            <Button
              aria-label={
                isPreparing
                  ? agent.distribution === "binary"
                    ? gt`Downloading ${{ name: agent.name }}`
                    : gt`Preparing ${{ name: agent.name }}`
                  : gt`Choose ${{ name: agent.name }}`
              }
              disabled={!canAdd}
              onClick={() => onChoose(agent)}
              size="sm"
              variant="outline"
            >
              {isPreparing ? (
                <>
                  <Spinner aria-hidden />
                  {progressLabel}
                </>
              ) : (
                gt({ context: "verb, picks an agent" })`Choose`
              )}
            </Button>
          )}
        </div>
      </div>
      {error ? (
        <p role="alert" className="mt-1 ps-9 text-xs text-destructive">
          {error}
        </p>
      ) : null}
    </article>
  );
}
