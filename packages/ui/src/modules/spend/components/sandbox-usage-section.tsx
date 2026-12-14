import { useState } from "react";

import { DEFAULT_PERIOD, type SpendPeriod } from "../lib/spend-period.js";
import { AgentSpendLimitCard } from "./agent-spend-limit-card.js";
import { MeasuredUsage } from "./measured-usage.js";

export function SandboxUsageSection({ agentId }: { agentId: string }) {
  const [period, setPeriod] = useState<SpendPeriod>(DEFAULT_PERIOD);

  return (
    <section className="mb-8">
      <AgentSpendLimitCard agentId={agentId} />
      <MeasuredUsage
        agentId={agentId}
        period={period}
        onPeriodChange={setPeriod}
      />
    </section>
  );
}
