import { useCallback } from "react";

import { useStore } from "../../../store.js";

export function useFileTree(selectedAgent: string | null) {
  const openFilePath = useStore((s) =>
    s.dock?.kind === "file" ? s.dock.path : null,
  );
  const setDock = useStore((s) => s.setDock);
  const setDockEdit = useStore((s) => s.setDockEdit);
  const setApprovalsOpen = useStore((s) => s.setApprovalsOpen);
  const setAgentSection = useStore((s) => s.setAgentSection);
  const setMobileScreen = useStore((s) => s.setMobileScreen);
  const confirmDiscard = useStore((s) => s.confirmDockDiscard);

  const revealFiles = useCallback(() => {
    setApprovalsOpen(false);
    if (selectedAgent) setAgentSection(selectedAgent, "files", true);
    setMobileScreen("files");
  }, [selectedAgent, setApprovalsOpen, setAgentSection, setMobileScreen]);

  const openFileHandler = useCallback(
    async (path: string, opts?: { edit?: boolean }) => {
      if (!selectedAgent) return;
      if (openFilePath === path) {
        if (opts?.edit) setDockEdit(true);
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
      setDockEdit,
      revealFiles,
    ],
  );

  return { openFileHandler };
}
