import type { AgentAccess } from "api-server-api";
import { type ReactNode, useState } from "react";
import { match, P } from "ts-pattern";

import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui/callout";
import { SectionLabel } from "@/components/ui/section-label";

import { getUser } from "../../../auth.js";
import { getBrand } from "../../../brand.js";
import type { AgentView } from "../../../types.js";
import { useSetAgentEditors } from "../../agents/api/mutations.js";
import { ConnectionNamesTooltip } from "../../agents/components/connection-names-tooltip.js";
import { OwnerOnlyNotice } from "../../agents/components/owner-only-notice.js";
import { useActingConnectionNames } from "../../agents/hooks/use-acting-connection-names.js";
import { useHoldsDamConnection } from "../../agents/hooks/use-holds-dam-connection.js";
import {
  LADDER_CAPTION,
  LADDER_HEADING,
  type LadderRow,
  type LadderRowKey,
  peopleLadder,
} from "../../agents/lib/people-ladder.js";
import { ViewerListEditor } from "../../artifacts/components/viewer-list-editor.js";
import { sameViewers } from "../../artifacts/lib/viewer-allowlist.js";
import { useAgentManagement } from "../hooks/use-agent-management.js";
import {
  ActsAsYouEditorsNotice,
  RemovedEditorsNote,
} from "./owner-editors-notes.js";

type EditorAccess = Extract<AgentAccess, { role: "editor" }>;

const signedInEmail = () => getUser()?.profile.email?.trim().toLowerCase();

/**
 * UNIT_BOUNDARY_DESCRIPTION: Who can do what with an agent, as one ladder
 * from most to least: its owner, its Agent Editors, the agent itself, and
 * anyone who can put text in front of it. The owner changes the Editor List
 * in its row and reads what an editor can do beside it before saving. An
 * editor reads the same ladder, and can take only themselves off the list.
 */
export function PeopleSection({ agent }: { agent: AgentView }) {
  return match(agent.access)
    .with({ role: "owner" }, ({ editors }) => (
      <OwnerPeople key={agent.id} agent={agent} editors={editors} />
    ))
    .with({ role: "editor" }, (access) => (
      <EditorPeople agent={agent} access={access} />
    ))
    .with({ role: P.union("agent", "parentAgent") }, () => null)
    .exhaustive();
}

/* UNIT_BOUNDARY_DESCRIPTION: the owner's ladder. While the agent acts as them on the platform, the Editors row says why it has no Agent Editors and offers no way to add one; an editor still listed, which only a write from before could leave, can be taken off. */
function OwnerPeople({
  agent,
  editors,
}: {
  agent: AgentView;
  editors: string[];
}) {
  const ownEmail = signedInEmail();
  const dam = useHoldsDamConnection(agent);
  const actsAsYou = dam === "held";
  const rows = peopleLadder(
    {
      viewer: "owner",
      dam,
      actingConnections: useActingConnectionNames(agent.id) ?? [],
    },
    getBrand().name,
  );
  return (
    <Ladder
      rows={rows}
      people={{
        you: (
          <p className="text-sm text-foreground">
            {ownEmail ? `you (${ownEmail})` : "you"}
          </p>
        ),
        editors: (
          <>
            {actsAsYou && <ActsAsYouEditorsNotice />}
            {(!actsAsYou || editors.length > 0) && (
              <EditorListForm
                agentId={agent.id}
                saved={editors}
                adding={!actsAsYou}
              />
            )}
            <RemovedEditorsNote agentId={agent.id} />
          </>
        ),
      }}
    />
  );
}

/* UNIT_BOUNDARY_DESCRIPTION: the ladder's rows in order, each with its label, the people it names when it names some, and what they can do; a row that warns is set apart as a warning. */
function Ladder({
  rows,
  people,
  notice,
}: {
  rows: readonly LadderRow[];
  people: Partial<Record<LadderRowKey, ReactNode>>;
  notice?: ReactNode;
}) {
  return (
    <section className="mb-8 flex flex-col gap-4" data-testid="agent-people">
      {notice}
      <div className="flex flex-col gap-1">
        <SectionLabel>{LADDER_HEADING}</SectionLabel>
        <p className="text-xs text-muted-foreground">{LADDER_CAPTION}</p>
      </div>
      <ol className="flex flex-col gap-4">
        {rows.map((row) => (
          <li
            key={row.key}
            className="flex flex-col gap-2"
            data-testid={`people-row-${row.key}`}
          >
            <SectionLabel>{row.label}</SectionLabel>
            {people[row.key]}
            <ConnectionNamesTooltip connections={row.connections}>
              {row.tone === "warning" ? (
                <Callout
                  tone="warning"
                  size="sm"
                  role="note"
                  className="text-xs"
                  tabIndex={row.connections?.more ? 0 : undefined}
                >
                  {row.text}
                </Callout>
              ) : (
                <p
                  className="text-xs text-muted-foreground"
                  tabIndex={row.connections?.more ? 0 : undefined}
                >
                  {row.text}
                </p>
              )}
            </ConnectionNamesTooltip>
          </li>
        ))}
      </ol>
    </section>
  );
}

// UNIT_BOUNDARY_DESCRIPTION: the Editor List as saved, the owner's edits to it, and their Save. An email typed but not yet added keeps Save off, so the owner never saves a list without the person they meant to add. Without `adding`, the owner can only take people off.
function EditorListForm({
  agentId,
  saved,
  adding,
}: {
  agentId: string;
  saved: string[];
  adding: boolean;
}) {
  const save = useSetAgentEditors();
  const [edited, setEdited] = useState<string[] | null>(null);
  const [draft, setDraft] = useState("");
  const emails = edited ?? saved;
  const dirty = edited !== null && !sameViewers(edited, saved);

  return (
    <>
      <ViewerListEditor
        viewers={emails}
        onChange={setEdited}
        disabled={save.isPending}
        draft={draft}
        onDraftChange={setDraft}
        inputLabel="Editor email address"
        adding={adding}
        {...(emails.length === 0 && {
          caption:
            "Only you can change this agent. Add people to let them help.",
        })}
      />
      {dirty && (
        <div className="flex gap-2">
          <Button
            size="sm"
            disabled={save.isPending || draft.trim().length > 0}
            onClick={() =>
              save.mutate(
                { id: agentId, editors: emails },
                { onSuccess: () => setEdited(null) },
              )
            }
          >
            Save
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={save.isPending}
            onClick={() => setEdited(null)}
          >
            Cancel
          </Button>
        </div>
      )}
    </>
  );
}

function EditorPeople({
  agent,
  access,
}: {
  agent: AgentView;
  access: EditorAccess;
}) {
  const ownEmail = signedInEmail();
  const management = useAgentManagement();
  const rows = peopleLadder({ viewer: "editor" }, getBrand().name);

  return (
    <Ladder
      rows={rows}
      notice={
        <OwnerOnlyNotice
          title="Only the owner adds and removes editors."
          testId="people-owner-only"
        >
          You can leave this agent yourself.
        </OwnerOnlyNotice>
      }
      people={{
        you: (
          <p className="text-sm text-foreground">
            {access.ownerEmail ?? "A former user"}
          </p>
        ),
        editors: (
          <ul className="-ml-1 pr-1" data-testid="agent-editor-list">
            {access.editors.map((email) => (
              <li
                key={email}
                className="flex h-9 items-center justify-between gap-2 rounded-md pl-1"
              >
                <span className="truncate text-sm text-foreground">
                  {email === ownEmail ? `you (${email})` : email}
                </span>
                {email === ownEmail && (
                  <Button
                    size="sm"
                    variant="ghost"
                    tone="danger"
                    disabled={management.leaving}
                    onClick={() => void management.leave(agent)}
                  >
                    Leave
                  </Button>
                )}
              </li>
            ))}
          </ul>
        ),
      }}
    />
  );
}
