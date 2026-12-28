import { useState } from "react";

import { Button } from "@/components/ui/button";
import { SectionLabel } from "@/components/ui/section-label";

import { useStore } from "../../../store.js";
import { useAgent } from "../../agents/api/queries.js";
import { RESTRICTED_APP_SHARING } from "../../agents/lib/restricted-agent-copy.js";
import { ViewerListEditor } from "../../artifacts/components/viewer-list-editor.js";
import { sameViewers } from "../../artifacts/lib/viewer-allowlist.js";
import type { SectionHeaderSlot } from "../../sandboxes/components/sandbox-home-header.js";
import { useSetAgentEnvironmentMembers } from "../api/mutations.js";
import { useAgentEnvironmentMembers } from "../api/queries.js";
import {
  AgentMembersEditor,
  type ListedAgent,
  useAgentEdits,
} from "./agent-members-editor.js";

const NO_AGENTS: ListedAgent[] = [];

/**
 * UNIT_BOUNDARY_DESCRIPTION: The Environments section of an agent's settings: the
 * agent's Environment Members, who open every Environment it creates, read at
 * each request, and a link to the Artifacts list, where its owner finds,
 * shares, extends and deletes each Environment. An editor has no Artifacts
 * list of the owner's, so the section tells them who holds the Environments
 * instead of sending them to an empty list. The agent sets none of it.
 */
export function AgentEnvironmentsSection({
  agentId,
  header,
}: {
  agentId: string;
  header: SectionHeaderSlot;
}) {
  const setView = useStore((s) => s.setView);
  const owner = useAgent(agentId)?.access.role !== "editor";
  return (
    <>
      {header()}
      <AgentEnvironmentMembers key={agentId} agentId={agentId} />
      {owner ? (
        <p
          className="text-sm text-muted-foreground"
          data-testid="environments-in-artifacts"
        >
          The agent&apos;s Apps are in{" "}
          <button
            type="button"
            className="text-accent hover:underline"
            onClick={() => setView("artifacts")}
          >
            Artifacts
          </button>
          , where you open, share, extend and delete each one.
        </p>
      ) : (
        <p
          className="text-sm text-muted-foreground"
          data-testid="environments-with-owner"
        >
          The agent&apos;s owner opens, shares, extends and deletes each of its
          Apps in their Artifacts list. You open every one as a member of this
          list does.
        </p>
      )}
    </>
  );
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: The agent's Environment Members: people, by the
 * email they sign in with, and Agents of any owner, by their id. The owner and the agent's editors always may open its
 * Environments; the owner adds a person to one Environment in its Share
 * dialog. The list is edited only once it loaded, so a Save never replaces a
 * list the page could not read, and its edits belong to one agent: moving to
 * another agent starts the editor afresh.
 */
function AgentEnvironmentMembers({ agentId }: { agentId: string }) {
  const saved = useAgentEnvironmentMembers(agentId);
  const save = useSetAgentEnvironmentMembers();
  const [edited, setEdited] = useState<string[] | null>(null);
  const [draft, setDraft] = useState("");
  const [agentDraft, setAgentDraft] = useState("");
  const agentEdits = useAgentEdits(saved.data?.agents ?? NO_AGENTS);
  const restricted = useAgent(agentId)?.restricted === true;

  if (restricted)
    return (
      <div
        className="mb-6 flex flex-col gap-2"
        data-testid="environment-access"
      >
        <SectionLabel>Who sees its Apps</SectionLabel>
        <p className="text-sm text-muted-foreground">
          {RESTRICTED_APP_SHARING}
        </p>
      </div>
    );

  return (
    <div className="mb-6 flex flex-col gap-2" data-testid="environment-access">
      <SectionLabel>App members</SectionLabel>
      <p className="text-sm text-muted-foreground">
        They open every App this agent creates, signed in with this email, as
        you and the agent&apos;s editors do. Only people change this list; the
        agent cannot.
      </p>
      {saved.data === undefined ? (
        <p className="text-sm text-muted-foreground">
          {saved.isError ? "Couldn't load the list." : "Loading…"}
        </p>
      ) : (
        <MembersForm
          savedEmails={saved.data.emails}
          edited={edited}
          setEdited={setEdited}
          agentEdits={agentEdits}
          draft={draft}
          setDraft={setDraft}
          agentDraft={agentDraft}
          setAgentDraft={setAgentDraft}
          saving={save.isPending}
          agentsAllowed={!restricted}
          onSave={(emails, agentIds) =>
            save.mutate(
              { owningAgentId: agentId, emails, agentIds },
              {
                onSuccess: () => {
                  setEdited(null);
                  agentEdits.reset();
                },
              },
            )
          }
        />
      )}
    </div>
  );
}

// UNIT_BOUNDARY_DESCRIPTION: the loaded list, its edits and their Save. The shared editor says how full the list is, and the empty list says who may open them without it. A Restricted Agent's list names people only, so its Agents part is not shown. Save waits while an email or an agent id is typed but not added, as the Share dialog's does, so nothing typed is dropped unseen.
function MembersForm({
  savedEmails,
  edited,
  setEdited,
  agentEdits,
  draft,
  setDraft,
  agentDraft,
  setAgentDraft,
  saving,
  agentsAllowed,
  onSave,
}: {
  savedEmails: string[];
  edited: string[] | null;
  setEdited: (emails: string[] | null) => void;
  agentEdits: ReturnType<typeof useAgentEdits>;
  draft: string;
  setDraft: (draft: string) => void;
  agentDraft: string;
  setAgentDraft: (draft: string) => void;
  saving: boolean;
  agentsAllowed: boolean;
  onSave: (emails: string[], agentIds: string[]) => void;
}) {
  const emails = edited ?? savedEmails;
  const agents = agentEdits.agents;
  const pendingDraft = draft.trim().length > 0 || agentDraft.trim().length > 0;
  const dirty =
    (edited !== null && !sameViewers(edited, savedEmails)) || agentEdits.dirty;

  return (
    <>
      <ViewerListEditor
        viewers={emails}
        onChange={setEdited}
        disabled={saving}
        draft={draft}
        onDraftChange={setDraft}
        inputLabel="Member email address"
        {...(emails.length === 0 && {
          caption:
            "Only you and the agent's editors can open this agent's Apps.",
        })}
      />
      {agentsAllowed ? (
        <>
          <p className="mt-2 text-sm font-medium text-foreground">Agents</p>
          <p className="text-xs text-muted-foreground">
            An agent named here opens every App this agent creates, from its own
            sandbox, as itself — another user&apos;s too. This agent always
            opens its own.
          </p>
          <AgentMembersEditor
            agents={agents}
            onAdd={agentEdits.onAdd}
            onRemove={agentEdits.onRemove}
            disabled={saving}
            draft={agentDraft}
            onDraftChange={setAgentDraft}
          />
        </>
      ) : (
        <p
          className="mt-2 text-xs text-muted-foreground"
          data-testid="restricted-app-members-note"
        >
          This agent is restricted, so no other agent opens its Apps: only the
          people you name here do.
        </p>
      )}
      {dirty && (
        <div className="flex gap-2">
          <Button
            size="sm"
            disabled={saving || pendingDraft}
            onClick={() =>
              onSave(
                emails,
                agents.map((a) => a.agentId),
              )
            }
          >
            Save
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={saving}
            onClick={() => {
              setEdited(null);
              agentEdits.reset();
              setDraft("");
              setAgentDraft("");
            }}
          >
            Cancel
          </Button>
        </div>
      )}
      {dirty && pendingDraft && (
        <p role="status" className="text-xs text-muted-foreground">
          Add what you typed to its list or clear it before saving.
        </p>
      )}
    </>
  );
}
