import { COMPANY_POLICY_MAX_CHARS } from "api-server-api";
import { useState } from "react";

import { FormField } from "@/components/form-field";
import { Button } from "@/components/ui/button";
import { SectionHeader } from "@/components/ui/list-section";
import { Textarea } from "@/components/ui/textarea";

import { useInstallCapabilities } from "../../features/api/queries.js";
import { useSentryOffered } from "../../sentry/hooks/use-sentry-offered.js";
import { useSaveCompanyPolicy } from "../api/mutations.js";
import { useCompanyPolicy } from "../api/queries.js";
import { CompanyPolicyRules } from "./company-policy-rules.js";

const PLACEHOLDER =
  "Developers and testers may read issues, comment on them and label them. Only testers may close issues.";

export function hintOf(name: string): string {
  return `Rules for every agent, in plain language: who may do what. ${name} splits them into rules decided by the realm roles of the person each agent acts for, on every agent with ${name} on.`;
}

export function savedLine(policy: {
  version: number;
  updatedAt: string | null;
  updatedByEmail: string | null;
}): string | null {
  if (policy.version === 0 || policy.updatedAt === null) return null;
  const when = new Date(policy.updatedAt).toLocaleString();
  return policy.updatedByEmail
    ? `Version ${String(policy.version)}, saved ${when} by ${policy.updatedByEmail}.`
    : `Version ${String(policy.version)}, saved ${when}.`;
}

// UNIT_BOUNDARY_DESCRIPTION: the Operator's card for the company security policy, shown on an install with Sentry to an Operator who has the `sentry` feature on; where it does not show, the policy is not read. The feature decides only whether the card is offered: the saved policy's rules apply whatever it says. The text saves whole on Save; the line under it names the version and who saved it, and the rules split from it are listed below, so an Operator can check the policy was understood. A new version applies without restarting any agent or gateway.
export function CompanyPolicySection() {
  const sentry = useInstallCapabilities().data?.sentry;
  const offered = useSentryOffered();
  const shown = !!sentry && offered;
  const { data: policy, isError } = useCompanyPolicy(shown);
  const save = useSaveCompanyPolicy();
  const [draft, setDraft] = useState<string | null>(null);
  if (!sentry || !shown) return null;

  const saved = policy?.text ?? "";
  const value = draft ?? saved;
  const changed = draft !== null && draft.trim() !== saved;
  const line = policy ? savedLine(policy) : null;

  const submit = () => {
    if (draft === null || !changed || save.isPending) return;
    const sent = draft;
    save.mutate(
      { text: sent.trim() },
      {
        onSuccess: () =>
          setDraft((current) => (current === sent ? null : current)),
      },
    );
  };

  return (
    <section className="mb-8" data-testid="company-policy">
      <SectionHeader label="Company security policy" />
      <FormField
        label={`Decided by ${sentry.name}`}
        hint={hintOf(sentry.name)}
        error={isError ? "Couldn't load the policy." : undefined}
      >
        <Textarea
          rows={6}
          value={value}
          maxLength={COMPANY_POLICY_MAX_CHARS}
          placeholder={PLACEHOLDER}
          disabled={policy === undefined}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) submit();
          }}
        />
      </FormField>
      {line && <p className="mt-2 text-xs text-muted-foreground">{line}</p>}
      {changed && (
        <div className="mt-2 flex gap-2">
          <Button size="sm" disabled={save.isPending} onClick={submit}>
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
      {policy && <CompanyPolicyRules policy={policy} />}
    </section>
  );
}
