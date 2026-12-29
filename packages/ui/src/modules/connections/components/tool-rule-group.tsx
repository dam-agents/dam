import type { GrantToolAccess, ToolRule } from "api-server-api";
import { useId } from "react";

import { SectionLabel } from "@/components/ui/section-label";

import {
  argumentRulesOf,
  type GroupTool,
  type ListedTools,
  TOOL_GROUP_TITLE,
  type ToolGroup,
  toolRuleOf,
  withArgumentRules,
  withToolRule,
} from "../lib/grant-tool-access.js";
import { ToolRuleRow } from "./tool-rule-row.js";

interface Props {
  connectionId: string;
  group: ToolGroup;
  groupTools: readonly GroupTool[];
  access: GrantToolAccess;
  tools: ListedTools;
  onChange: (next: GrantToolAccess) => void;
  /* UNIT_BOUNDARY_DESCRIPTION: the rules offered to the tools of this group; all three when absent. */
  rules?: readonly ToolRule[];
}

// UNIT_BOUNDARY_DESCRIPTION: one group of an MCP connection's tools under Custom in the tool access dialog: the tools that read, or the ones that post or change, each with its own rule and its rules for some calls. A group with no tools shows nothing.
export function ToolRuleGroup({
  connectionId,
  group,
  groupTools,
  access,
  tools,
  onChange,
  rules,
}: Props) {
  const titleId = useId();
  if (groupTools.length === 0) return null;
  return (
    <section aria-labelledby={titleId} data-testid={`tool-group-${group}`}>
      <h3 id={titleId}>
        <SectionLabel>{TOOL_GROUP_TITLE[group]}</SectionLabel>
      </h3>
      <ul className="mt-1 divide-y divide-border-hairline">
        {groupTools.map(({ name, listed }) => (
          <ToolRuleRow
            key={name}
            connectionId={connectionId}
            name={name}
            listed={listed}
            rule={toolRuleOf(access, name, tools)}
            onChange={(rule) =>
              onChange(withToolRule(access, name, rule, tools))
            }
            argumentRules={argumentRulesOf(access, name)}
            onArgumentRules={(next) =>
              onChange(withArgumentRules(access, name, next))
            }
            {...(rules ? { rules } : {})}
          />
        ))}
      </ul>
    </section>
  );
}
