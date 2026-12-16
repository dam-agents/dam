import { SectionLabel } from "@/components/ui/section-label";
import { cn } from "@/lib/utils";

import type { AgentView } from "../../../../types.js";
import { useAgentRows } from "../../hooks/use-agent-rows.js";
import { AgentPickerCard } from "./agent-picker-card.js";
import type { PickerSection } from "./picker-sections.js";

interface Props {
  sections: readonly PickerSection[];
  selectedId: string | null;
  scheduleCounts: ReadonlyMap<string, number>;
  unavailable?: (agent: AgentView) => string | null;
  onSelect: (agent: AgentView) => void;
}

export function PickerSectionList({
  sections,
  selectedId,
  scheduleCounts,
  unavailable = () => null,
  onSelect,
}: Props) {
  const { rowProps } = useAgentRows();
  return (
    <>
      {sections.map((section, index) => (
        <section
          key={section.label}
          className={cn(index === 0 ? "mt-6" : "mt-5")}
        >
          <SectionLabel spaced className="mb-2 text-xs">
            {section.label}
          </SectionLabel>
          {section.unavailable && (
            <p
              className="-mt-1 mb-2 text-xs text-muted-foreground"
              data-testid="agent-picker-section-unavailable"
            >
              {section.unavailable}
            </p>
          )}
          <div className="flex flex-col gap-2">
            {section.agents.map((agent) => {
              const { display, usage } = rowProps(agent);
              const why = section.unavailable ? null : unavailable(agent);
              return (
                <div key={agent.id}>
                  <AgentPickerCard
                    agent={agent}
                    display={display}
                    usage={usage}
                    selected={agent.id === selectedId}
                    activeSchedules={scheduleCounts.get(agent.id) ?? 0}
                    unavailable={section.unavailable ?? why}
                    onSelect={() => onSelect(agent)}
                  />
                  {why && (
                    <p
                      className="mt-1 px-1 text-xs text-muted-foreground"
                      data-testid="agent-picker-unavailable"
                    >
                      {why}
                    </p>
                  )}
                </div>
              );
            })}
          </div>
        </section>
      ))}
    </>
  );
}
