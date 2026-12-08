import type { Permission } from "api-server-api";
import { useState } from "react";

import { FormField } from "@/components/form-field";
import { Callout } from "@/components/ui/callout";
import { Input } from "@/components/ui/input";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { SectionLabel } from "@/components/ui/section-label";
import { useToggleSet } from "@/hooks/use-toggle-set";

import {
  DialogActions,
  DialogBody,
  DialogHeader,
} from "../../../../components/modal.js";
import { useAgentsList } from "../../../agents/api/queries.js";
import { useCreateApiKey } from "../../api/mutations.js";
import { KEY_OFFERS } from "../../lib/key-offers.js";
import { sentFrom, tickedIn } from "../../lib/permission-rows.js";
import { PermissionGrid } from "./permission-grid.js";

type ActsAs = "me" | "agent";

interface Props {
  onCreated: (plaintext: string) => void;
  onCancel: () => void;
}

export function CreateApiKeyForm({ onCreated, onCancel }: Props) {
  const agents = useAgentsList();
  const [name, setName] = useState("");
  const [actsAs, setActsAs] = useState<ActsAs>("me");
  const [agentId, setAgentId] = useState<string | null>(null);
  const itself = useToggleSet<Permission>(() => ["agents:read"]);
  const subAgents = useToggleSet<Permission>();
  const createApiKey = useCreateApiKey();

  const forAgent = actsAs === "agent";
  const itselfTicked = tickedIn(
    itself.selected,
    forAgent ? KEY_OFFERS.itself : KEY_OFFERS.user,
  );
  const subAgentsTicked = tickedIn(
    subAgents.selected,
    forAgent ? KEY_OFFERS.subAgents : [],
  );
  const scopes = sentFrom(itselfTicked);
  const subAgentScopes = sentFrom(subAgentsTicked);

  const submitDisabled =
    !name.trim() ||
    scopes.length === 0 ||
    (forAgent && agentId === null) ||
    createApiKey.isPending;

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (submitDisabled) return;
    const result = await createApiKey.mutateAsync({
      name: name.trim(),
      scopes,
      ...(forAgent && agentId !== null ? { agentId, subAgentScopes } : {}),
    });
    onCreated(result.plaintext);
  }

  return (
    <form onSubmit={handleSubmit} className="contents">
      <DialogHeader
        title="New API key"
        onClose={onCancel}
        closeDisabled={createApiKey.isPending}
      />
      <DialogBody>
        <div className="mb-4">
          <FormField label="Name">
            <Input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. CI release pipeline"
              autoFocus
              maxLength={100}
            />
          </FormField>
        </div>

        <div className="mb-4">
          <SectionLabel className="mb-1 block">Acts as</SectionLabel>
          <RadioGroup
            aria-label="Acts as"
            value={actsAs}
            onValueChange={(value) =>
              setActsAs(value === "agent" ? "agent" : "me")
            }
          >
            <RadioGroupItem
              value="me"
              label="Me"
              description="It acts as you, on your account and every agent you own, with the permissions you pick. It never does what only you, signed in, may do."
              className="rounded-lg p-2 enabled:cursor-pointer enabled:hover:bg-muted/40"
            />
            <RadioGroupItem
              value="agent"
              label="One of my agents"
              description="It acts as that agent, with the permissions you pick on it and on its sub-agents. It never reaches your account or your other agents."
              className="rounded-lg p-2 enabled:cursor-pointer enabled:hover:bg-muted/40"
            />
          </RadioGroup>

          {forAgent && (
            <div className="mt-2 ml-6">
              {agents.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                  You have no agents yet. Create one first, or choose “Me”.
                </p>
              ) : (
                <RadioGroup
                  aria-label="Agent"
                  value={agentId ?? ""}
                  onValueChange={setAgentId}
                >
                  {agents.map((agent) => (
                    <RadioGroupItem
                      key={agent.id}
                      value={agent.id}
                      label={agent.name}
                      className="rounded-lg p-1.5 enabled:cursor-pointer enabled:hover:bg-muted/40"
                    />
                  ))}
                </RadioGroup>
              )}
            </div>
          )}
        </div>

        <div className="mb-4">
          <SectionLabel className="mb-1 block">Permissions</SectionLabel>
          <p className="text-sm text-muted-foreground mb-2">
            Pick the fewest permissions that do the job. Managing a thing
            includes reading it.
          </p>
          <Callout>
            <PermissionGrid
              columns={
                forAgent
                  ? [
                      {
                        key: "itself",
                        label: "This agent",
                        offered: KEY_OFFERS.itself,
                        held: itselfTicked,
                        onToggle: itself.toggle,
                      },
                      {
                        key: "sub-agents",
                        label: "Its sub-agents",
                        offered: KEY_OFFERS.subAgents,
                        held: subAgentsTicked,
                        onToggle: subAgents.toggle,
                      },
                    ]
                  : [
                      {
                        key: "me",
                        label: "Holds",
                        offered: KEY_OFFERS.user,
                        held: itselfTicked,
                        onToggle: itself.toggle,
                      },
                    ]
              }
            />
          </Callout>
        </div>
      </DialogBody>
      <DialogActions
        onCancel={onCancel}
        label="Create"
        pendingLabel="Creating…"
        pending={createApiKey.isPending}
        cancelDisabled={createApiKey.isPending}
        disabled={submitDisabled}
      />
    </form>
  );
}
