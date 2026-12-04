import { useState } from "react";

import { Collapse } from "@/components/ui/collapse";
import { DisclosureToggle } from "@/components/ui/disclosure";

import { useStore } from "../../../store.js";
import type { AgentView } from "../../../types.js";
import type { useAgentRows } from "../hooks/use-agent-rows.js";
import { AgentRow } from "./agent-row.js";

interface Props {
  agents: AgentView[];
  temporaryCountByDriver: ReadonlyMap<string, number>;
  rowProps: ReturnType<typeof useAgentRows>["rowProps"];
  workingByAgent?: ReadonlyMap<string, boolean>;
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: Home's list of the person's Agents. A disabled
 * Agent is out of the way, under a Disabled heading after the others that
 * folds them away, but still opens and still has its actions, Enable among
 * them.
 */

export function SandboxList({
  agents,
  temporaryCountByDriver,
  rowProps,
  workingByAgent,
}: Props) {
  const selectAgent = useStore((s) => s.selectAgent);
  const [disabledOpen, setDisabledOpen] = useState(true);
  const enabled = agents.filter((agent) => !agent.disabled);
  const disabled = agents.filter((agent) => agent.disabled);
  const row = (agent: AgentView) => (
    <AgentRow
      key={agent.id}
      {...rowProps(agent)}
      working={workingByAgent?.get(agent.id)}
      temporaryCount={temporaryCountByDriver.get(agent.id)}
      onSelect={() => selectAgent(agent.id)}
    />
  );

  return (
    <div className="flex flex-col gap-3">
      {enabled.map(row)}
      {disabled.length > 0 && (
        <section
          aria-label="Disabled agents"
          data-testid="disabled-agents"
          className="mt-5 flex flex-col"
        >
          <DisclosureToggle
            open={disabledOpen}
            onToggle={() => setDisabledOpen((open) => !open)}
            testId="disabled-agents-toggle"
            chevronClassName="text-muted-foreground"
            className="mb-3 self-start rounded-sm text-sm text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            Disabled
            <span className="text-muted-foreground">{disabled.length}</span>
          </DisclosureToggle>
          <Collapse open={disabledOpen}>
            <div className="flex flex-col gap-3">{disabled.map(row)}</div>
          </Collapse>
        </section>
      )}
    </div>
  );
}
