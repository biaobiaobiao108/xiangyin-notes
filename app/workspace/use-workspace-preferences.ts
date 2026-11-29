import { useWorkspaceUISlice } from "./workspace-ui-store";

export type ViewLayout = "three-column" | "cards";

export function useWorkspacePreferences() {
  const { sidebarCollapsed, focusMode, typewriterMode, viewLayout } = useWorkspaceUISlice(
    (state) => ({
      sidebarCollapsed: state.sidebarCollapsed,
      focusMode: state.focusMode,
      typewriterMode: state.typewriterMode,
      viewLayout: state.viewLayout,
    }),
  );
  const {
    setSidebarCollapsed,
    toggleSidebar,
    toggleFocusMode,
    exitFocusMode,
    toggleTypewriterMode,
    setViewLayout,
  } = useWorkspaceUISlice((state) => ({
    setSidebarCollapsed: state.setSidebarCollapsed,
    toggleSidebar: state.toggleSidebar,
    toggleFocusMode: state.toggleFocusMode,
    exitFocusMode: state.exitFocusMode,
    toggleTypewriterMode: state.toggleTypewriterMode,
    setViewLayout: state.setViewLayout,
  }));

  return {
    sidebarCollapsed,
    setSidebarCollapsed,
    toggleSidebar,
    focusMode,
    toggleFocusMode,
    exitFocusMode,
    typewriterMode,
    toggleTypewriterMode,
    viewLayout,
    setViewLayout,
  };
}
