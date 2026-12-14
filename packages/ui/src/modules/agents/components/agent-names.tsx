import { Fragment } from "react";

import { Button } from "@/components/ui/button";

import { useStore } from "../../../store.js";
import type { SandboxSection } from "../../platform/lib/routes.js";

/** UNIT_BOUNDARY_DESCRIPTION: Agents named in a sentence as "a", "a and b" or "a, b and c". With a section, each name is a link to that settings page of its Agent; without one, as inside a dialog that must be answered first, each is plain text. */
export function AgentNames({
  agents,
  section,
}: {
  agents: readonly { id: string; name: string }[];
  section?: SandboxSection;
}) {
  const openAgentSettings = useStore((s) => s.openAgentSettings);
  return agents.map((agent, i) => (
    <Fragment key={agent.id}>
      {i > 0 && (i === agents.length - 1 ? " and " : ", ")}
      {section ? (
        <Button
          variant="link"
          size="inline"
          onClick={() => openAgentSettings(agent.id, section)}
        >
          {agent.name}
        </Button>
      ) : (
        agent.name
      )}
    </Fragment>
  ));
}
