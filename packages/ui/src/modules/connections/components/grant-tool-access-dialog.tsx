import type {
  ConnectionView,
  GrantToolAccess,
  GrantToolAnswer,
  GrantToolOrigin,
} from "api-server-api";
import { useState } from "react";

import {
  DialogActions,
  DialogBody,
  DialogHeader,
  Modal,
} from "@/components/modal";
import { Callout } from "@/components/ui/callout";

import { useAgentPolicyRulesForConnection } from "../../agent-policy/api/agent-rules.js";
import { useCompanyRulesForAgent } from "../../company-policy/api/agent-rules.js";
import {
  CompanyRuleNotes,
  type ShownCompanyRule,
} from "../../company-policy/components/company-rule-note.js";
import {
  useRefreshConnectionTools,
  useResetToolAnswer,
  useSetGrantToolAccess,
} from "../api/mutations.js";
import {
  answerRuleKey,
  keepsSavedRule,
  sameAccess,
  TOOL_GROUP_TITLE,
} from "../lib/grant-tool-access.js";
import { mutationMessage } from "../lib/mutation-message.js";
import { AgentDescription } from "./agent-description.js";
import { ToolListStatus } from "./tool-list-status.js";
import {
  type RuleChoice,
  type ToolAnswers,
  type ToolOrigins,
  ToolRuleGroup,
} from "./tool-rule-group.js";

export interface GrantAgent {
  id: string;
  name: string;
  description?: string;
}

interface Props {
  agent: GrantAgent;
  connection: ConnectionView;
  access: GrantToolAccess;
  answers?: readonly GrantToolAnswer[];
  origins?: readonly GrantToolOrigin[];
  onClose: () => void;
}

const NO_ANSWERS: readonly GrantToolAnswer[] = [];
const NO_ORIGINS: readonly GrantToolOrigin[] = [];

// UNIT_BOUNDARY_DESCRIPTION: the dialog where the owner sets what one Agent may do with the tools of one MCP connection: a rule for the tools that read and one for the tools that post or change, each the default for its tools without their own rule, and a tool that differs from its group as an exception. Each rule is Allow, Ask always, Ask once or Block; a rule a person set says who changed it and when, and may reset to the description's rule, and Default on a tool or an operation removes its own rule (see the group); Save sends, beside the access, the rules reset to the description, and the rules the person picked by hand that keep their saved mode, since a rule the save changes is the person's anyway; an Ask once rule shows its remembered answer, who gave it and when, with Ask again, which forgets the answer at once, apart from Save. A tool the server adds later follows the second group. At the top, the Agent's description, read-only, for reference, and the rules of the whole Agent of its own policy ("Agent policy · only testers · “…”") above the company security policy's; a tool or an operation a rule of either policy covers, where it matters, shows a lock with the rules in its tooltip, the Agent's policy's first, beside the Agent's own rule, which stays the owner's to change. Save changes this Agent's grant only, never another Agent's, and forgets the answer of every rule whose mode it changes. Save also sends the access the dialog started from, and the server refuses it where the rules changed since, as when the Agent's description was written again; the dialog then says so, and once the rules as they are now arrive, it shows them, the person's picks dropped, to review and save again.
export function GrantToolAccessDialog({
  agent,
  connection,
  access,
  answers = NO_ANSWERS,
  origins = NO_ORIGINS,
  onClose,
}: Props) {
  const [draft, setDraft] = useState(access);
  const [startedFrom, setStartedFrom] = useState(access);
  const [failed, setFailed] = useState(false);
  const [choices, setChoices] = useState<ReadonlyMap<string, RuleChoice>>(
    new Map(),
  );
  if (failed && !sameAccess(access, startedFrom)) {
    setFailed(false);
    setStartedFrom(access);
    setDraft(access);
    setChoices(new Map());
  }
  const [cleared, setCleared] = useState<ReadonlySet<string>>(new Set());
  const change = (next: GrantToolAccess, choice: RuleChoice) => {
    setDraft(next);
    setChoices((was) => new Map(was).set(answerRuleKey(choice.scope), choice));
  };
  const scopesOf = (kind: RuleChoice["kind"]) =>
    [...choices.values()]
      .filter((choice) => choice.kind === kind)
      .map((choice) => choice.scope);
  const chosen = scopesOf("chosen").filter((scope) =>
    keepsSavedRule(access, draft, scope),
  );
  const resetToDescription = scopesOf("reset");
  const save = useSetGrantToolAccess();
  const reset = useResetToolAnswer();
  const remembered: ToolAnswers = {
    answers: answers.filter(
      (answer) => !cleared.has(answerRuleKey(answer.rule)),
    ),
    saved: access,
    pending: reset.isPending,
    onAskAgain: (rule) =>
      reset.mutate(
        { agentId: agent.id, connectionId: connection.id, rule },
        {
          onSuccess: () =>
            setCleared((was) => new Set([...was, answerRuleKey(rule)])),
        },
      ),
  };
  const shownOrigins: ToolOrigins = {
    origins,
    saved: access,
    resets: new Set(resetToDescription.map(answerRuleKey)),
  };
  const resetError = mutationMessage(
    reset.error,
    "Couldn't forget the answer. Please try again.",
  );
  const companyRules = useCompanyRulesForAgent(agent.id, connection.id).data;
  const agentRules = useAgentPolicyRulesForConnection(
    agent.id,
    connection.id,
  ).data;
  const ofAgent = <T extends ShownCompanyRule>(rules: readonly T[] = []) =>
    rules.map((rule) => ({ ...rule, policy: "agent" as const }));
  const agentWide: readonly ShownCompanyRule[] = [
    ...ofAgent(agentRules?.agentWide),
    ...(companyRules?.agentWide ?? []),
  ];
  const toolRules = [
    ...ofAgent(agentRules?.tools),
    ...(companyRules?.tools ?? []),
  ];
  const refresh = useRefreshConnectionTools();
  const toolAccess = refresh.data ?? connection.toolAccess;
  const tools = toolAccess?.tools ?? null;
  const operations = toolAccess?.operations ?? {};
  const saveError = mutationMessage(
    save.error,
    "Couldn't change the tool access. Please try again.",
  );
  const refreshError = mutationMessage(
    refresh.error,
    "the request failed. Please try again.",
  );

  const submit = async () => {
    try {
      await save.mutateAsync({
        agentId: agent.id,
        connectionId: connection.id,
        access: draft,
        ...(chosen.length > 0 ? { chosen } : {}),
        ...(resetToDescription.length > 0 ? { resetToDescription } : {}),
        startedFrom,
      });
      onClose();
    } catch {
      setFailed(true);
    }
  };

  return (
    <Modal onClose={save.isPending ? undefined : onClose} size="md">
      <DialogHeader
        title="Tool access"
        subtitle={`${connection.name} · for ${agent.name}`}
        onClose={onClose}
        closeDisabled={save.isPending}
        closeTestId="grant-tool-access-close"
      />
      <DialogBody className="flex flex-col gap-3">
        {agent.description?.trim() && (
          <AgentDescription description={agent.description.trim()} />
        )}
        {agentWide.length > 0 && (
          <div
            className="flex flex-col gap-1 rounded-lg border border-border px-3 py-2.5"
            data-testid="grant-tool-access-company"
          >
            <p className="mb-1 text-sm font-semibold text-foreground">
              Every tool of this agent
            </p>
            <CompanyRuleNotes
              rules={ofAgent(agentRules?.agentWide)}
              testId="grant-tool-access-agent-policy-rules"
            />
            <CompanyRuleNotes
              rules={companyRules?.agentWide ?? []}
              testId="grant-tool-access-company-rules"
            />
          </div>
        )}
        <ToolRuleGroup
          group="read"
          access={draft}
          tools={tools}
          operations={operations}
          onChange={change}
          remembered={remembered}
          company={toolRules}
          agentWide={agentWide}
          origins={shownOrigins}
        />
        <ToolRuleGroup
          group="write"
          access={draft}
          tools={tools}
          operations={operations}
          onChange={change}
          remembered={remembered}
          company={toolRules}
          agentWide={agentWide}
          origins={shownOrigins}
          defaultOpen
        />
        <p className="text-sm text-muted-foreground">
          {`A tool the server adds later follows “${TOOL_GROUP_TITLE.write}”. Ask once asks the first time and remembers the answer until someone chooses Ask again.`}
        </p>
        <ToolListStatus
          toolAccess={toolAccess}
          refreshing={refresh.isPending}
          refreshError={refreshError}
          onRefresh={() => refresh.mutate({ id: connection.id })}
        />
        {saveError && (
          <Callout tone="danger" size="sm">
            {saveError}
          </Callout>
        )}
        {resetError && (
          <Callout tone="danger" size="sm">
            {resetError}
          </Callout>
        )}
      </DialogBody>
      <DialogActions
        onCancel={onClose}
        cancelDisabled={save.isPending}
        label="Save"
        pendingLabel="Saving…"
        pending={save.isPending}
        disabled={
          sameAccess(draft, access) &&
          chosen.length === 0 &&
          resetToDescription.length === 0
        }
        onSubmit={() => void submit()}
        testId="grant-tool-access-submit"
      />
    </Modal>
  );
}
