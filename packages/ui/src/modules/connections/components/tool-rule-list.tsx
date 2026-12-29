import type { GrantToolAccess, ToolRule } from "api-server-api";

import { type ListedTools, toolsOfGroup } from "../lib/grant-tool-access.js";
import { ToolRuleGroup } from "./tool-rule-group.js";

const RESTRICTED_WRITE_RULES: readonly ToolRule[] = ["ask", "block"];

interface Props {
  connectionId: string;
  access: GrantToolAccess;
  saved: GrantToolAccess;
  tools: ListedTools;
  restricted: boolean;
  onChange: (next: GrantToolAccess) => void;
}

// UNIT_BOUNDARY_DESCRIPTION: the tools of an MCP connection under Custom in the tool access dialog, the ones that read first. A tool the tool list does not name keeps its row while the dialog is open, also after its rule is set back to the one of its group, so the row does not vanish under the pointer.
export function ToolRuleList({
  connectionId,
  access,
  saved,
  tools,
  restricted,
  onChange,
}: Props) {
  const named = {
    ...access,
    overrides: { ...saved.overrides, ...access.overrides },
  };
  const reads = toolsOfGroup(named, tools, "read");
  const writes = toolsOfGroup(named, tools, "write");
  if (reads.length + writes.length === 0) {
    return (
      <p
        className="text-sm text-muted-foreground"
        data-testid="tool-access-no-tools"
      >
        {tools === null
          ? "The tool list has not been read yet. Refresh it from the menu at the top."
          : "The server lists no tools."}
      </p>
    );
  }
  return (
    <div className="flex flex-col gap-4">
      <ToolRuleGroup
        connectionId={connectionId}
        group="read"
        groupTools={reads}
        access={access}
        tools={tools}
        onChange={onChange}
      />
      <ToolRuleGroup
        connectionId={connectionId}
        group="write"
        groupTools={writes}
        access={access}
        tools={tools}
        onChange={onChange}
        {...(restricted ? { rules: RESTRICTED_WRITE_RULES } : {})}
      />
    </div>
  );
}
