import { Switch } from "@/components/ui/switch";
import { ToggleRow } from "@/components/ui/toggle-row";

import type { AgentView } from "../../../types.js";
import { holds } from "../../agents/lib/agent-permissions.js";
import { useInstallCapabilities } from "../../features/api/queries.js";
import { useSetSentry } from "../api/mutations.js";

/**
 * UNIT_BOUNDARY_DESCRIPTION: the Agent's Sentry switch in its General settings, shown only on an install that has Sentry, under the name the install gives it. On, Sentry fills in the Agent's tool rules from its description, and again whenever the description changes; the owner sees them in each Connection's tool access, marked as from the description, and a rule the owner sets stays theirs. Only who may set the Agent's tool access may turn it: the owner.
 */
export function SentryCard({ agent }: { agent: AgentView }) {
  const sentry = useInstallCapabilities().data?.sentry;
  const setSentry = useSetSentry();
  if (!sentry) return null;

  const editable = holds(agent.access, "credentials:manage");
  const on =
    (setSentry.isPending ? setSentry.variables.sentry : undefined) ??
    agent.sentry;

  return (
    <section
      data-testid="sentry"
      className="mb-8 flex flex-col gap-3 rounded-md border border-border bg-background px-3 py-2.5"
    >
      <ToggleRow
        className="w-full gap-3"
        title={sentry.name}
        description={
          sentry.description ?? (
            <>
              Fill in this agent&apos;s tool rules from its description, and
              again whenever the description changes. You see them in each
              Connection&apos;s tool access, marked &ldquo;from the
              description&rdquo;, and a rule you change stays yours.
            </>
          )
        }
        control={
          <Switch
            className="mt-0.5"
            checked={on}
            disabled={!editable || setSentry.isPending}
            onCheckedChange={(next) =>
              setSentry.mutate({ id: agent.id, sentry: next })
            }
            label={sentry.name}
          />
        }
      />
    </section>
  );
}
