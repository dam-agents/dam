import { AGENT_POLICY_MAX_CHARS, type AgentPolicy } from "api-server-api";
import { useState } from "react";

import { FormField } from "@/components/form-field";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";

import type { AgentView } from "../../../types.js";
import { holds } from "../../agents/lib/agent-permissions.js";
import { rulesState } from "../../company-policy/components/company-policy-rules.js";
import { savedLine } from "../../company-policy/components/company-policy-section.js";
import { useInstallCapabilities } from "../../features/api/queries.js";
import { useSentryOffered } from "../../sentry/hooks/use-sentry-offered.js";
import { useSaveAgentPolicy } from "../api/mutations.js";
import { useAgentPolicy } from "../api/queries.js";

const PLACEHOLDER =
  "Only testers close an issue from this agent. Developers may label issues.";

export function agentPolicyHint(name: string): string {
  return `Rules for this agent alone, in plain language: who may do what with it. ${name} splits them into rules decided by the realm roles of the person the agent acts for, beside the company security policy, which they can make stricter but never looser.`;
}

function operationName(
  operation: AgentPolicy["rules"][number]["operations"][number],
): string {
  return operation.operation === null
    ? operation.tool
    : `${operation.tool}.${operation.operation}`;
}

/* UNIT_BOUNDARY_DESCRIPTION: what one rule of an Agent's policy does, in words: whether it grants or restricts, the operations it covers ("every operation of this agent" when it names none) and the roles it names, such as "Restricts issue_write.close to the role tester." or "Grants issue_write.label to the role developer or tester.". */
export function agentRuleLine(rule: AgentPolicy["rules"][number]): string {
  const operations =
    rule.operations.length === 0
      ? "every operation of this agent"
      : rule.operations.map(operationName).join(", ");
  const verb = rule.kind === "grant" ? "Grants" : "Restricts";
  return `${verb} ${operations} to the role ${rule.roles.join(" or ")}.`;
}

function AgentPolicyRules({ policy }: { policy: AgentPolicy }) {
  const state = rulesState(policy);
  if (state === "none") return null;
  return (
    <div className="mt-3" data-testid="agent-policy-rules">
      {state === "splitting" && (
        <p
          className="text-xs text-muted-foreground"
          data-testid="agent-policy-splitting"
        >
          {policy.rulesVersion === null
            ? `Version ${String(policy.version)} is being split into rules; until then no rule of this policy applies.`
            : `Version ${String(policy.version)} is being split into rules; until then the rules of version ${String(policy.rulesVersion)} apply.`}
        </p>
      )}
      {policy.rules.length === 0 ? (
        state === "current" && (
          <p className="text-xs text-muted-foreground">
            The policy holds no rule about who may do what.
          </p>
        )
      ) : (
        <ul className="mt-1 space-y-2">
          {policy.rules.map((rule, i) => (
            <li
              key={`${String(i)}-${rule.text}`}
              className="rounded-md border px-3 py-2 text-sm"
              data-testid={`agent-policy-rule-${String(i)}`}
            >
              <p>{rule.text}</p>
              <p className="mt-1 text-xs text-muted-foreground">
                {agentRuleLine(rule)}
              </p>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

// UNIT_BOUNDARY_DESCRIPTION: the Agent's own policy in its General settings, under its description. It shows on an install with Sentry, to a person who has the `sentry` feature on, and on an Agent that already has Sentry on whatever that feature says; where it does not show, its policy is not read. Its owner, who alone may turn the Sentry switch, writes it in plain language and saves it whole; each save is a new version, which Sentry splits into rules for this Agent alone, listed under the text with what each grants or restricts. Anyone else who sees the Agent, such as an editor, sees the text and its rules read-only, and nothing where no policy was saved.
export function AgentPolicySection({ agent }: { agent: AgentView }) {
  const sentry = useInstallCapabilities().data?.sentry;
  const offered = useSentryOffered();
  const shown = !!sentry && (offered || agent.sentry);
  const { data: policy, isError } = useAgentPolicy(agent.id, shown);
  const save = useSaveAgentPolicy(agent.id);
  const [draft, setDraft] = useState<string | null>(null);
  if (!sentry || !shown) return null;

  const editable = holds(agent.access, "credentials:manage");
  const saved = policy?.text ?? "";
  const line = policy ? savedLine(policy) : null;

  if (!editable)
    return saved ? (
      <section className="mb-8" data-testid="agent-policy">
        <FormField label="Agent policy">
          <p
            className="text-sm whitespace-pre-line"
            data-testid="agent-policy-readonly"
          >
            {saved}
          </p>
        </FormField>
        {line && <p className="mt-2 text-xs text-muted-foreground">{line}</p>}
        <p className="mt-1 text-xs text-muted-foreground">
          Only the agent&apos;s owner changes its policy.
        </p>
        {policy && <AgentPolicyRules policy={policy} />}
      </section>
    ) : null;

  const value = draft ?? saved;
  const changed = draft !== null && draft.trim() !== saved;
  const submit = () => {
    if (draft === null || !changed || save.isPending) return;
    const sent = draft;
    save.mutate(
      { agentId: agent.id, text: sent.trim() },
      {
        onSuccess: () =>
          setDraft((current) => (current === sent ? null : current)),
      },
    );
  };

  return (
    <section className="mb-8" data-testid="agent-policy">
      <FormField
        label="Agent policy"
        hint={agentPolicyHint(sentry.name)}
        error={isError ? "Couldn't load the policy." : undefined}
      >
        <Textarea
          rows={3}
          value={value}
          maxLength={AGENT_POLICY_MAX_CHARS}
          placeholder={PLACEHOLDER}
          disabled={policy === undefined}
          data-testid="agent-policy-text"
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) submit();
          }}
        />
      </FormField>
      {line && (
        <p
          className="mt-2 text-xs text-muted-foreground"
          data-testid="agent-policy-saved"
        >
          {line}
        </p>
      )}
      {changed && (
        <div className="mt-2 flex gap-2">
          <Button
            size="sm"
            disabled={save.isPending}
            onClick={submit}
            data-testid="agent-policy-save"
          >
            Save
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={save.isPending}
            onClick={() => setDraft(null)}
          >
            Cancel
          </Button>
        </div>
      )}
      {policy && <AgentPolicyRules policy={policy} />}
    </section>
  );
}
