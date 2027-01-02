import type { ThreadStatusFilter } from "@t3tools/client-runtime/state/thread-list";
import { create } from "zustand";

export const useSidebarAttention = create(() => ({
  active: false,
  statusFilter: "all" as ThreadStatusFilter,
  reveal: null as (() => void) | null,
}));

export function setSidebarStatusFilter(statusFilter: ThreadStatusFilter) {
  useSidebarAttention.setState({ statusFilter, active: statusFilter === "attention" });
  if (statusFilter !== "all") useSidebarAttention.getState().reveal?.();
}

export function setSidebarAttention(active: boolean) {
  setSidebarStatusFilter(active ? "attention" : "all");
}
