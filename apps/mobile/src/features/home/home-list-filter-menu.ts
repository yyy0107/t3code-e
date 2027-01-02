import { orderPinnedEnvironmentsFirst } from "@t3tools/client-runtime/state/presentation";
import {
  threadStatusFilter,
  type ThreadStatusFilter,
  type ThreadStatusFilterCounts,
} from "@t3tools/client-runtime/state/thread-list";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { EnvironmentMachineKind } from "@t3tools/contracts/environment";
import * as Arr from "effect/Array";
import * as Order from "effect/Order";

import { mSource, msg } from "gt-react-native";

import { ENVIRONMENT_MACHINE_SYMBOLS } from "../../components/EnvironmentMachineSymbol";
import type { AppBarMenuItem } from "../../components/ui/AppBar.types";
import type { MessageResolver } from "../../i18n/messages";
import type { WorkspaceEnvironment } from "../../state/workspaceModel";

export interface HomeListFilterMenuEnvironment {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly icon: (typeof ENVIRONMENT_MACHINE_SYMBOLS)[EnvironmentMachineKind];
}

export function homeListFilterEnvironments(
  environments: ReadonlyArray<WorkspaceEnvironment>,
  machineByEnvironmentId: ReadonlyMap<EnvironmentId, EnvironmentMachineKind>,
) {
  return orderPinnedEnvironmentsFirst(
    Arr.sort(
      environments
        .filter((environment) => environment.isEnabled)
        .map((environment) => ({
          environmentId: environment.environmentId,
          label: environment.environmentLabel,
          icon: ENVIRONMENT_MACHINE_SYMBOLS[
            machineByEnvironmentId.get(environment.environmentId) ?? "server"
          ],
          connectionState: environment.connectionState,
          isPinned: environment.isPinned,
        })),
      Order.mapInput(Order.String, (environment: { readonly label: string }) => environment.label),
    ),
    (environment) => environment.isPinned,
  );
}

export interface HomeListFilterMenuProject {
  readonly key: string;
  readonly label: string;
  readonly offline?: boolean | undefined;
}

export function buildHomeListFilterMenuItems(
  props: {
    readonly environments: ReadonlyArray<HomeListFilterMenuEnvironment>;
    readonly projects: ReadonlyArray<HomeListFilterMenuProject>;
    readonly selectedEnvironmentId: EnvironmentId | null;
    readonly selectedProjectKey: string | null;
    readonly onEnvironmentChange: (environmentId: EnvironmentId | null) => void;
    readonly onProjectChange: (projectKey: string | null) => void;
    readonly statusFilter?: ThreadStatusFilter;
    readonly statusCounts?: ThreadStatusFilterCounts;
    readonly onStatusFilterChange?: (filter: ThreadStatusFilter) => void;
    readonly onSelectThreads?: () => void;
  },
  resolve: MessageResolver = mSource,
): AppBarMenuItem[] {
  const statusFilter = props.statusFilter ?? "all";
  const statusCounts = props.statusCounts;
  const items: AppBarMenuItem[] = [
    ...(props.onStatusFilterChange
      ? [
          {
            id: "status",
            title: resolve(threadStatusFilter.heading),
            items: [
              {
                id: "status:all",
                title: resolve(threadStatusFilter.all),
                selected: statusFilter === "all",
                onPress: () => props.onStatusFilterChange!("all"),
              },
              {
                id: "status:attention",
                title: resolve(
                  threadStatusFilter.optionLabel("attention", statusCounts?.attention),
                ),
                icon: "bell.badge",
                selected: statusFilter === "attention",
                onPress: () => props.onStatusFilterChange!("attention"),
              },
              {
                id: "status:working",
                title: resolve(threadStatusFilter.optionLabel("working", statusCounts?.working)),
                icon: "circle.dashed",
                selected: statusFilter === "working",
                onPress: () => props.onStatusFilterChange!("working"),
              },
              {
                id: "status:completed",
                title: resolve(
                  threadStatusFilter.optionLabel("completed", statusCounts?.completed),
                ),
                icon: "checkmark.circle",
                selected: statusFilter === "completed",
                onPress: () => props.onStatusFilterChange!("completed"),
              },
              {
                id: "status:draft",
                title: resolve(threadStatusFilter.optionLabel("draft", statusCounts?.draft)),
                icon: "square.and.pencil",
                selected: statusFilter === "draft",
                onPress: () => props.onStatusFilterChange!("draft"),
              },
              {
                id: "status:snoozed",
                title: resolve(threadStatusFilter.optionLabel("snoozed", statusCounts?.snoozed)),
                icon: "alarm",
                selected: statusFilter === "snoozed",
                onPress: () => props.onStatusFilterChange!("snoozed"),
              },
            ],
          },
        ]
      : []),
    ...(props.onSelectThreads
      ? [
          {
            id: "select-threads",
            title: resolve(msg("Select threads")),
            icon: "checkmark.circle",
            onPress: props.onSelectThreads,
          },
        ]
      : []),
    {
      id: "environment",
      title: resolve(msg({ context: "filter menu heading" })`Environment`),
      items: [
        {
          id: "all-environments",
          title: resolve(msg("All environments")),
          selected: props.selectedEnvironmentId === null,
          onPress: () => props.onEnvironmentChange(null),
        },
        ...props.environments.map((environment) => ({
          id: `environment:${environment.environmentId}`,
          title: environment.label,
          icon: environment.icon,
          selected: props.selectedEnvironmentId === environment.environmentId,
          onPress: () => props.onEnvironmentChange(environment.environmentId),
        })),
      ],
    },
  ];

  if (props.projects.length > 0) {
    items.push({
      id: "project",
      title: resolve(msg({ context: "filter menu heading" })`Project`),
      items: [
        {
          id: "project:all",
          title: resolve(msg("All projects")),
          selected: props.selectedProjectKey === null,
          onPress: () => props.onProjectChange(null),
        },
        ...props.projects.map((project) => ({
          id: `project:${project.key}`,
          title: project.label,
          ...(project.offline
            ? { subtitle: resolve(msg({ context: "connection status" })`Offline`) }
            : {}),
          selected: props.selectedProjectKey === project.key,
          onPress: () => props.onProjectChange(project.key),
        })),
      ],
    });
  }

  return items;
}
