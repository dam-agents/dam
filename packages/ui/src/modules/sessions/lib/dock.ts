export type Dock =
  | { kind: "file"; path: string }
  | { kind: "artifact"; id: string }
  | { kind: "browser"; agentId: string }
  | { kind: "changes"; agentId: string }
  | { kind: "processes"; agentId: string }
  /** UNIT_BOUNDARY_DESCRIPTION: `fromDockedList` marks an output opened from the docked Processes list, which its Back returns to on a phone as well. */
  | { kind: "process-output"; key: string; fromDockedList?: boolean }
  | { kind: "delegation"; driverAgentId: string; id: string };

/** UNIT_BOUNDARY_DESCRIPTION: the item a dock holds, one string per item, so two docks of the same thing compare equal. */
export function dockKey(dock: Dock | null): string | null {
  if (dock === null) return null;
  switch (dock.kind) {
    case "file":
      return `file:${dock.path}`;
    case "artifact":
      return `artifact:${dock.id}`;
    case "browser":
      return `browser:${dock.agentId}`;
    case "changes":
      return `changes:${dock.agentId}`;
    case "processes":
      return `processes:${dock.agentId}`;
    case "process-output":
      return `process-output:${dock.key}`;
    case "delegation":
      return `delegation:${dock.driverAgentId}:${dock.id}`;
  }
}

/** UNIT_BOUNDARY_DESCRIPTION: only the browser, an open file, and an open artifact maximize, and each file or artifact carries its own maximize key. */
export function maximizableView(dock: Dock | null): string | null {
  if (dock === null) return null;
  if (dock.kind === "browser") return "browser";
  if (dock.kind === "file") return `file:${dock.path}`;
  if (dock.kind === "artifact") return `artifact:${dock.id}`;
  return null;
}
