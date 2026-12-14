import { useCallback } from "react";

import { useStore } from "../../../store.js";

export function useToggleProcessOutput() {
  const openKey = useStore((s) =>
    s.dock?.kind === "process-output" ? s.dock.key : null,
  );
  const fromDockedList = useStore((s) => s.dock?.kind === "processes");
  const setDock = useStore((s) => s.setDock);
  const confirmDiscard = useStore((s) => s.confirmDockDiscard);

  return useCallback(
    async (key: string | null) => {
      if (key !== null && key !== openKey && !(await confirmDiscard())) return;
      setDock(
        key === null || key === openKey
          ? null
          : { kind: "process-output", key, fromDockedList },
      );
    },
    [openKey, fromDockedList, confirmDiscard, setDock],
  );
}
