import { Switch } from "@/components/ui/switch";
import { ToggleRow } from "@/components/ui/toggle-row";

import type { AgentView } from "../../../types.js";
import { holds } from "../../agents/lib/agent-permissions.js";
import { useInstallCapabilities } from "../../features/api/queries.js";
import { useSetSentry } from "../api/mutations.js";
import { useSentryOffered } from "../hooks/use-sentry-offered.js";

/**
 * UNIT_BOUNDARY_DESCRIPTION: the Agent's Sentry switch in its General settings, under the name the install gives it. It shows on an install that has Sentry, to a person who has the `sentry` feature on, and on an Agent that already has Sentry on to everyone who sees its settings, so its owner can always turn it off. The feature decides only whether the switch is offered, never whether the rules apply. On, the rules of the company security policy and of the Agent's own policy decide the Agent's tool calls, and the owner sees them, read-only, in each Connection's tool access, beside the owner's own rules. Only who may set the Agent's tool access may turn it: the owner.
 */
export function SentryCard({ agent }: { agent: AgentView }) {
  const sentry = useInstallCapabilities().data?.sentry;
  const offered = useSentryOffered();
  const setSentry = useSetSentry();
  if (!sentry || !(offered || agent.sentry)) return null;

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
              Put this agent&apos;s tool calls under the company security policy
              and this agent&apos;s own policy. You see their rules, read-only,
              in each Connection&apos;s tool access, beside your own.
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
