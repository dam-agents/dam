import { ChevronDown } from "@carbon/icons-react";
import { Fragment } from "react";

import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

import type { AgentFilterGroup } from "../lib/agent-filter.js";

const ALL_AGENTS = "";

export function AgentFilterMenu({
  groups,
  value,
  onChange,
}: {
  groups: readonly AgentFilterGroup[];
  value: string | null;
  onChange: (agentId: string | null) => void;
}) {
  const chosen = groups
    .flatMap((group) => group.agents)
    .find((agent) => agent.id === value);
  const label = chosen?.name ?? "All agents";
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="outline"
          size="sm"
          className="max-w-48 shrink-0"
          aria-label={`Filter by agent: ${label}`}
        >
          <span className="truncate">{label}</span>
          <ChevronDown size={14} />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="max-h-80 overflow-y-auto">
        <DropdownMenuRadioGroup
          value={chosen?.id ?? ALL_AGENTS}
          onValueChange={(id) => onChange(id === ALL_AGENTS ? null : id)}
        >
          <DropdownMenuRadioItem value={ALL_AGENTS}>
            All agents
          </DropdownMenuRadioItem>
          {groups.map((group) => (
            <Fragment key={group.label}>
              <DropdownMenuSeparator />
              <DropdownMenuLabel>{group.label}</DropdownMenuLabel>
              {group.agents.map((agent) => (
                <DropdownMenuRadioItem key={agent.id} value={agent.id}>
                  <span className="truncate">{agent.name}</span>
                </DropdownMenuRadioItem>
              ))}
            </Fragment>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
