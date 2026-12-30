import type { LibraryArtifact } from "api-server-api";

import { Callout } from "@/components/ui/callout";
import { Select } from "@/components/ui/select";
import { timeAgo } from "@/lib/format-time";

import { AgentMembersEditor } from "../../environments/components/agent-members-editor.js";
import type { AgentAccess, SharedAgent } from "../hooks/use-agent-access.js";

function statusOf(agent: SharedAgent | undefined): string {
  if (agent?.actsAsOwner)
    return "Acts as its owner, so this share does nothing until it acts as itself";
  if (agent?.lastReadAt === undefined) return "Added, not saved yet";
  if (agent.lastReadAt === null) return "Not read yet";
  return `Last read ${timeAgo(agent.lastReadAt)}`;
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: The Agents an artifact is shared with, in its
 * Share dialog, each with what it may do: read it, or also publish new
 * versions. An interactive page is only ever read, because its code runs with
 * its owner's access.
 */
export function AgentAccessEditor({
  artifact,
  access,
  disabled,
  draft,
  onDraftChange,
}: {
  artifact: Pick<LibraryArtifact, "agentId" | "interactive">;
  access: AgentAccess;
  disabled: boolean;
  draft: string;
  onDraftChange: (draft: string) => void;
}) {
  const { agents, setAgent, removeAgent } = access;
  const find = (agentId: string) => agents.find((a) => a.agentId === agentId);

  return (
    <div className="flex flex-col gap-2">
      <p className="text-sm font-medium text-foreground">Agents</p>
      <p className="text-xs text-muted-foreground">
        An agent you add finds this in its artifact list. People who use that
        agent can see what it reads.
      </p>
      <AgentMembersEditor
        agents={agents}
        onAdd={(agent) =>
          setAgent({
            agentId: agent.agentId,
            name: agent.name,
            ownerName: agent.ownerName,
            canEdit: false,
          })
        }
        onRemove={removeAgent}
        disabled={disabled}
        draft={draft}
        onDraftChange={onDraftChange}
        excludeAgentId={artifact.agentId}
        unknownMessage="That id names no agent an artifact can be shared with"
        emptyMessage="No agents. Add one of yours by name, or any other by the id on its page."
        statusOf={(agent) => statusOf(find(agent.agentId))}
        {...(artifact.interactive
          ? {}
          : {
              renderAccess: (agent) => {
                const shared = find(agent.agentId);
                return (
                  shared && (
                    <div className="ml-auto w-28 shrink-0">
                      <Select
                        size="xs"
                        aria-label={`What ${agent.name} may do`}
                        value={shared.canEdit ? "edit" : "view"}
                        disabled={disabled}
                        onChange={(e) =>
                          setAgent({
                            ...shared,
                            canEdit: e.target.value === "edit",
                          })
                        }
                      >
                        <option value="view">Can view</option>
                        <option value="edit">Can edit</option>
                      </Select>
                    </div>
                  )
                );
              },
            })}
      />
      {artifact.interactive && agents.length > 0 && (
        <p className="text-xs text-muted-foreground">
          These agents read the page and its data and send requests to its
          agent&apos;s server, but no prompts.
        </p>
      )}
      {agents.some((a) => a.canEdit) && (
        <Callout tone="warning" size="sm" role="note" className="text-xs">
          An agent that can edit publishes new versions, and everyone who can
          open this sees them at once. Earlier versions stay in the history.
        </Callout>
      )}
    </div>
  );
}
