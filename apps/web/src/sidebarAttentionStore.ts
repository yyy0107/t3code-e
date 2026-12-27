import { create } from "zustand";

export const useSidebarAttention = create(() => ({
  active: false,
  reveal: null as (() => void) | null,
}));

export function setSidebarAttention(active: boolean) {
  useSidebarAttention.setState({ active });
  useSidebarAttention.getState().reveal?.();
}
