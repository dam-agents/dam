export type SidePanelTab =
  | "files"
  | "changes"
  | "artifacts"
  | "browser"
  | "processes"
  | "delegation"
  | "approvals";

export type DockedItems = {
  file: boolean;
  artifact: boolean;
  processOutput: boolean;
  changes: boolean;
  processes: boolean;
  browser: boolean;
  delegation: boolean;
};

export type SidePanelAvailability = {
  agent: boolean;
  artifacts: boolean;
  canOpenBrowser: boolean;
  changes: boolean;
  processesEnabled: boolean;
};

export function hiddenSidePanelTabs(
  available: SidePanelAvailability,
): ReadonlySet<SidePanelTab> {
  const shown: Record<SidePanelTab, boolean> = {
    artifacts: available.artifacts,
    files: available.agent,
    changes: available.agent && available.changes,
    delegation: available.agent,
    browser: available.agent && available.canOpenBrowser,
    processes: available.agent && available.processesEnabled,
    approvals: true,
  };
  return new Set(
    (Object.keys(shown) as SidePanelTab[]).filter((tab) => !shown[tab]),
  );
}

export function dockedItemTab(docked: DockedItems): SidePanelTab | null {
  if (docked.browser) return "browser";
  if (docked.delegation) return "delegation";
  if (docked.file) return "files";
  if (docked.artifact) return "artifacts";
  if (docked.changes) return "changes";
  if (docked.processes || docked.processOutput) return "processes";
  return null;
}

export function maximizableView(
  activeTab: SidePanelTab | null,
  dockedShown: boolean,
  openFilePath: string | null,
  openArtifactId: string | null,
): string | null {
  if (activeTab === "browser") return "browser";
  if (activeTab === "files" && dockedShown && openFilePath)
    return `file:${openFilePath}`;
  if (activeTab === "artifacts" && dockedShown && openArtifactId)
    return `artifact:${openArtifactId}`;
  return null;
}
