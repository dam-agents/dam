import type { AgentView } from "../../../types.js";
import { useOperableState } from "../../agents/hooks/use-operable-state.js";
import { isOwnAgent } from "../../agents/lib/agent-editors.js";
import { holds } from "../../agents/lib/agent-permissions.js";
import { SkillsSurface } from "./skills/skills-surface.js";

export function SandboxSkillsSection({ agent }: { agent: AgentView }) {
  const { operable, comingUp } = useOperableState(agent.id);

  return (
    <section className="mb-8">
      <SkillsSurface
        agentId={agent.id}
        agentState={agent.state}
        readOnly={!operable}
        comingUp={comingUp}
        managesLibrary={isOwnAgent(agent)}
        canPublish={holds(agent.access, "skillPublish:manage")}
      />
    </section>
  );
}
