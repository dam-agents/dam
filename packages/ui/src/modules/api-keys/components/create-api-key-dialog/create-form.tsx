import { AGENT_KEY_SCOPES, KEY_SCOPES, type Scope } from "api-server-api";
import { useState } from "react";

import { FormField } from "@/components/form-field";
import { Callout } from "@/components/ui/callout";
import { Input } from "@/components/ui/input";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { SectionLabel } from "@/components/ui/section-label";

import {
  DialogActions,
  DialogBody,
  DialogHeader,
} from "../../../../components/modal.js";
import { useAgentsList } from "../../../agents/api/queries.js";
import { useCreateApiKey } from "../../api/mutations.js";
import { impliedBy } from "../../lib/scope-rows.js";
import { ScopeGrid } from "./scope-grid.js";

type Reach = "owner" | "agent";

interface Props {
  onCreated: (plaintext: string) => void;
  onCancel: () => void;
}

const toggled = (set: ReadonlySet<Scope>, scope: Scope): Set<Scope> => {
  const next = new Set(set);
  if (next.has(scope)) next.delete(scope);
  else next.add(scope);
  return next;
};

/* UNIT_BOUNDARY_DESCRIPTION: what the key is sent holding: the ticked scopes, without a read a ticked manage already includes, and on an Agent key only the scopes an Agent key may hold. */
const held = (set: ReadonlySet<Scope>, allowed: readonly Scope[]): Scope[] =>
  allowed.filter((s) => set.has(s) && !impliedBy(set, s));

export function CreateApiKeyForm({ onCreated, onCancel }: Props) {
  const agents = useAgentsList();
  const [name, setName] = useState("");
  const [reach, setReach] = useState<Reach>("owner");
  const [agentId, setAgentId] = useState<string | null>(null);
  const [itself, setItself] = useState<Set<Scope>>(new Set());
  const [subAgents, setSubAgents] = useState<Set<Scope>>(new Set());
  const createApiKey = useCreateApiKey();

  const allowed = reach === "agent" ? AGENT_KEY_SCOPES : KEY_SCOPES;
  const scopes = held(itself, allowed);
  const subAgentScopes = reach === "agent" ? held(subAgents, allowed) : [];
  const holdsSomething = scopes.length + subAgentScopes.length > 0;

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!name.trim() || !holdsSomething) return;
    if (reach === "agent" && agentId === null) return;
    const result = await createApiKey.mutateAsync({
      name: name.trim(),
      scopes,
      ...(reach === "agent" && agentId !== null
        ? { agentId, subAgentScopes }
        : {}),
    });
    onCreated(result.plaintext);
  }

  const submitDisabled =
    !name.trim() ||
    !holdsSomething ||
    (reach === "agent" && agentId === null) ||
    createApiKey.isPending;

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
          <SectionLabel className="mb-1 block">Reaches</SectionLabel>
          <RadioGroup
            aria-label="Reaches"
            value={reach}
            onValueChange={(value) =>
              setReach(value === "agent" ? "agent" : "owner")
            }
          >
            <RadioGroupItem
              value="owner"
              label="All my agents and my account"
              description="It holds the scopes you pick on every agent you own, now and later, and on your account."
              className="rounded-lg p-2 enabled:cursor-pointer enabled:hover:bg-muted/40"
            />
            <RadioGroupItem
              value="agent"
              label="One agent"
              description="It holds the scopes you pick on that agent, and on its sub-agents what you pick for them. It never reaches your account or your other agents, and it can give an agent only what its own agent holds."
              className="rounded-lg p-2 enabled:cursor-pointer enabled:hover:bg-muted/40"
            />
          </RadioGroup>

          {reach === "agent" && (
            <div className="mt-2 ml-6">
              {agents.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                  You have no agents yet — create one first, or choose “All my
                  agents and my account”.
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
          <SectionLabel className="mb-1 block">Scopes</SectionLabel>
          <p className="text-sm text-muted-foreground mb-2">
            Pick the narrowest scopes that do the job. Managing a thing includes
            reading it.
          </p>
          <Callout>
            <ScopeGrid
              scopes={allowed}
              columns={
                reach === "agent"
                  ? [
                      {
                        key: "itself",
                        label: "This agent",
                        held: itself,
                        onToggle: (s) => setItself(toggled(itself, s)),
                      },
                      {
                        key: "sub-agents",
                        label: "Its sub-agents",
                        held: subAgents,
                        onToggle: (s) => setSubAgents(toggled(subAgents, s)),
                      },
                    ]
                  : [
                      {
                        key: "owner",
                        label: "Holds",
                        held: itself,
                        onToggle: (s) => setItself(toggled(itself, s)),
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
