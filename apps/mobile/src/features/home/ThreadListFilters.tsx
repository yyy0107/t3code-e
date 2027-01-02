import {
  THREAD_STATUS_FILTERS,
  threadStatusFilter,
  type ThreadStatusFilter,
  type ThreadStatusFilterCounts,
} from "@t3tools/client-runtime/state/thread-list";
import { useGT, useMessages } from "gt-react-native";
import { Pressable, ScrollView } from "react-native";
import { SymbolView, type AppSymbolName } from "../../components/ui/AppSymbol";
import { Chip } from "../../components/ui/Chip";
import { ListFilterMenu } from "../layout/workspace/ListFilterMenu";
import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  HomeListFilterMenuEnvironment,
  HomeListFilterMenuProject,
} from "./home-list-filter-menu";

const STATUS_FILTER_ICONS: Readonly<
  Record<Exclude<ThreadStatusFilter, "all">, Extract<AppSymbolName, string>>
> = {
  attention: "bell.badge",
  working: "circle.dashed",
  completed: "checkmark.circle",
  draft: "square.and.pencil",
  snoozed: "alarm",
};

export function ThreadStatusFilterMenu(props: {
  readonly statusFilter: ThreadStatusFilter;
  readonly statusCounts?: ThreadStatusFilterCounts;
  readonly onStatusFilterChange: (filter: ThreadStatusFilter) => void;
}) {
  const m = useMessages();
  const active = props.statusFilter !== "all";
  const count = props.statusFilter === "all" ? undefined : props.statusCounts?.[props.statusFilter];
  return (
    <ListFilterMenu
      label={m(threadStatusFilter.optionLabel(props.statusFilter, count))}
      selectionIcon={
        props.statusFilter === "all" ? undefined : STATUS_FILTER_ICONS[props.statusFilter]
      }
      accessibilityLabel={m(threadStatusFilter.filterByStatus)}
      active={active}
      actions={THREAD_STATUS_FILTERS.map((filter) => ({
        id: filter,
        title: m(
          threadStatusFilter.optionLabel(
            filter,
            filter === "all" ? undefined : props.statusCounts?.[filter],
          ),
        ),
        ...(filter === "all" ? {} : { image: STATUS_FILTER_ICONS[filter] }),
        state: props.statusFilter === filter ? ("on" as const) : ("off" as const),
      }))}
      onSelect={(id) => {
        if ((THREAD_STATUS_FILTERS as readonly string[]).includes(id)) {
          props.onStatusFilterChange(id as ThreadStatusFilter);
        }
      }}
    />
  );
}

export function ThreadListFilters(props: {
  readonly environments: ReadonlyArray<HomeListFilterMenuEnvironment>;
  readonly projects: ReadonlyArray<HomeListFilterMenuProject>;
  readonly selectedEnvironmentId: EnvironmentId | null;
  readonly selectedProjectKey: string | null;
  readonly onEnvironmentChange: (environmentId: EnvironmentId | null) => void;
  readonly onProjectChange: (projectKey: string | null) => void;
  readonly statusFilter?: ThreadStatusFilter;
  readonly statusCounts?: ThreadStatusFilterCounts;
  readonly onStatusFilterChange?: (filter: ThreadStatusFilter) => void;
  readonly selectionActive?: boolean;
  readonly onToggleSelectionMode?: () => void;
  /** List padding the scroller bleeds through so pills start where row content does. */
  readonly gutter: number;
}) {
  const gt = useGT();
  const { themeAppearance } = useAppearancePreferences();
  const statusFilter = props.statusFilter ?? "all";
  const hasStatusFilter = statusFilter !== "all";
  const selectedEnvironment = props.environments.find(
    (environment) => environment.environmentId === props.selectedEnvironmentId,
  );
  const selectedProject = props.projects.find(
    (project) => project.key === props.selectedProjectKey,
  );
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      style={{ marginHorizontal: -props.gutter, overflow: "visible" }}
      contentContainerStyle={{ paddingHorizontal: 20, paddingTop: 2, paddingBottom: 10, gap: 8 }}
    >
      {props.onStatusFilterChange ? (
        <ThreadStatusFilterMenu
          statusFilter={statusFilter}
          statusCounts={props.statusCounts}
          onStatusFilterChange={props.onStatusFilterChange}
        />
      ) : null}
      <ListFilterMenu
        label={selectedEnvironment?.label ?? gt`All environments`}
        selectionIcon={selectedEnvironment?.icon}
        accessibilityLabel={gt`Filter threads by environment`}
        active={selectedEnvironment !== undefined}
        actions={[
          {
            id: "all",
            title: gt`All environments`,
            state: props.selectedEnvironmentId === null ? "on" : "off",
          },
          ...props.environments.map((environment) => ({
            id: JSON.stringify(environment.environmentId),
            title: environment.label,
            image: environment.icon,
            state:
              environment.environmentId === props.selectedEnvironmentId
                ? ("on" as const)
                : ("off" as const),
          })),
        ]}
        onSelect={(id) => {
          if (id === "all") props.onEnvironmentChange(null);
          else {
            const environment = props.environments.find(
              (candidate) => JSON.stringify(candidate.environmentId) === id,
            );
            if (environment) props.onEnvironmentChange(environment.environmentId);
          }
        }}
      />
      <ListFilterMenu
        label={selectedProject?.label ?? gt`All projects`}
        accessibilityLabel={gt`Filter threads by project`}
        active={selectedProject !== undefined}
        actions={[
          {
            id: "all",
            title: gt`All projects`,
            state: props.selectedProjectKey === null ? "on" : "off",
          },
          ...props.projects.map((project) => ({
            id: JSON.stringify(project.key),
            title: project.label,
            ...(project.offline ? { subtitle: gt({ context: "connection status" })`Offline` } : {}),
            state: project.key === props.selectedProjectKey ? ("on" as const) : ("off" as const),
          })),
        ]}
        onSelect={(id) => {
          if (id === "all") props.onProjectChange(null);
          else {
            const project = props.projects.find(
              (candidate) => JSON.stringify(candidate.key) === id,
            );
            if (project) props.onProjectChange(project.key);
          }
        }}
      />
      {props.selectedEnvironmentId !== null ||
      props.selectedProjectKey !== null ||
      hasStatusFilter ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={gt`Reset thread filters`}
          className="h-8 w-8 items-center justify-center"
          onPress={() => {
            props.onEnvironmentChange(null);
            props.onProjectChange(null);
            if (hasStatusFilter) props.onStatusFilterChange?.("all");
          }}
        >
          <SymbolView name="xmark.circle.fill" size={18} tintColorClassName="accent-icon-muted" />
        </Pressable>
      ) : null}
      {props.onToggleSelectionMode ? (
        <Chip
          label={gt({ context: "verb, enters multi-select mode for threads" })`Select`}
          accessibilityLabel={props.selectionActive ? gt`Cancel selection` : gt`Select threads`}
          icon="checkmark.circle"
          selected={props.selectionActive}
          glass
          colorScheme={themeAppearance}
          onPress={props.onToggleSelectionMode}
        />
      ) : null}
    </ScrollView>
  );
}
