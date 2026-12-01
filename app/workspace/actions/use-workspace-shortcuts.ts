import { useEffect, useRef } from "react";
import { handleWorkspaceKeyDown, type UseWorkspaceShortcutsOptions } from "./workspace-keyboard";

export { handleWorkspaceKeyDown, type UseWorkspaceShortcutsOptions } from "./workspace-keyboard";

export function useWorkspaceShortcuts(options: UseWorkspaceShortcutsOptions) {
  const optionsRef = useRef(options);
  optionsRef.current = options;

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const current = optionsRef.current;
      handleWorkspaceKeyDown(event, {
        focusMode: current.focusMode,
        autoReadingMode: current.autoReadingMode,
        autoReadingAvailable: current.autoReadingAvailable,
        hasModalOpen: current.hasModalOpen,
        hasSearchHighlight: current.hasSearchHighlight,
        outlineOpen: current.outlineOpen,
        isCardEditing: current.isCardEditing,
        hasSelection: current.hasSelection,
        handlers: {
          toggleSidebar: current.toggleSidebar,
          toggleAutoReadingMode: current.toggleAutoReadingMode,
          toggleFocusMode: current.toggleFocusMode,
          toggleTypewriterMode: current.toggleTypewriterMode,
          exitFocusMode: current.exitFocusMode,
          exitAutoReadingMode: current.exitAutoReadingMode,
          openCommandMenu: current.openCommandMenu,
          openReplace: current.openReplace,
          toggleViewLayout: current.toggleViewLayout,
          onExitCardEditing: current.onExitCardEditing,
          clearSelection: current.clearSelection,
          closeOutline: current.closeOutline,
          clearSearchHighlight: current.clearSearchHighlight,
          returnFocusToList: current.returnFocusToList,
        },
      });
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);
}
