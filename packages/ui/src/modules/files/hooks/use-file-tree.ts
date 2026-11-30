import { useCallback } from "react";

import { useDockDraftGuard } from "../../../hooks/use-dock-draft-guard.js";
import { useStore } from "../../../store.js";

export function useFileTree(selectedAgent: string | null) {
  const openFilePath = useStore((s) =>
    s.dock?.kind === "file" ? s.dock.path : null,
  );
  const setDock = useStore((s) => s.setDock);
  const setOpenFileEdit = useStore((s) => s.setOpenFileEdit);
  const setSidePanelTab = useStore((s) => s.setSidePanelTab);
  const setAgentSection = useStore((s) => s.setAgentSection);
  const setMobileScreen = useStore((s) => s.setMobileScreen);
  const confirmDiscard = useDockDraftGuard();

  const revealFiles = useCallback(() => {
    setSidePanelTab("files");
    if (selectedAgent) setAgentSection(selectedAgent, "files", true);
    setMobileScreen("files");
  }, [selectedAgent, setSidePanelTab, setAgentSection, setMobileScreen]);

  const openFileHandler = useCallback(
    async (path: string, opts?: { edit?: boolean }) => {
      if (!selectedAgent) return;
      if (openFilePath === path) {
        if (opts?.edit) setOpenFileEdit(true);
        revealFiles();
        return;
      }
      if (!(await confirmDiscard())) return;
      setDock({ kind: "file", path }, opts);
      revealFiles();
    },
    [
      selectedAgent,
      openFilePath,
      confirmDiscard,
      setDock,
      setOpenFileEdit,
      revealFiles,
    ],
  );

  return { openFileHandler };
}
