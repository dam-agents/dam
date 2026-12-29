import { Renew } from "@carbon/icons-react";
import type { ConnectionView, GrantToolAccess } from "api-server-api";
import { useState } from "react";

import {
  DialogActions,
  DialogBody,
  DialogHeader,
  Modal,
} from "@/components/modal";
import { Callout } from "@/components/ui/callout";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { RowActionsMenu } from "@/components/ui/row-actions-menu";

import {
  useRefreshConnectionTools,
  useSetGrantToolAccess,
} from "../api/mutations.js";
import {
  presetAccess,
  presetOf,
  sameAccess,
  writesAsk,
} from "../lib/grant-tool-access.js";
import { mutationMessage } from "../lib/mutation-message.js";
import { type AccessChoice, ToolAccessChoice } from "./tool-access-choice.js";
import { ToolListStatus } from "./tool-list-status.js";
import { ToolRuleList } from "./tool-rule-list.js";

export interface GrantAgent {
  id: string;
  name: string;
  /* UNIT_BOUNDARY_DESCRIPTION: the Agent is a Restricted Agent, whose tools that post or change always ask. */
  restricted?: boolean;
  /* UNIT_BOUNDARY_DESCRIPTION: the Agent is a sub-agent, which holds every Connection but the platform's own as its parent holds it: what such a grant reaches and its tool access are its parent's, and are changed on the parent. */
  subAgent?: boolean;
}

interface Props {
  agent: GrantAgent;
  connection: ConnectionView;
  access: GrantToolAccess;
  /* UNIT_BOUNDARY_DESCRIPTION: whether the subtitle names the Agent, for a place that lists many Agents, where the page around the dialog does not say which one it is for. */
  namesAgent?: boolean;
  onClose: () => void;
}

// UNIT_BOUNDARY_DESCRIPTION: the dialog where the owner sets what one Agent may do with the tools of one MCP connection, with one choice: a preset that resets every tool, or Custom, which gives single tools their own rule. It opens on Custom when the access matches no preset. Under Custom a tool the server adds later keeps following the preset the list started from. Save changes this Agent's grant only, never another Agent's.
export function GrantToolAccessDialog({
  agent,
  connection,
  access,
  namesAgent = false,
  onClose,
}: Props) {
  const [custom, setCustom] = useState(false);
  const [draft, setDraft] = useState(access);
  const restricted = agent.restricted === true;
  const save = useSetGrantToolAccess();
  const refresh = useRefreshConnectionTools();
  const toolAccess = refresh.data ?? connection.toolAccess;
  const tools = toolAccess?.tools ?? null;
  const shown = restricted ? writesAsk(draft, tools) : draft;
  const choice: AccessChoice = custom
    ? "custom"
    : (presetOf(shown, tools) ?? "custom");
  const saveError = mutationMessage(
    save.error,
    "Couldn't change the tool access. Please try again.",
  );
  const refreshError = mutationMessage(
    refresh.error,
    "the request failed. Please try again.",
  );

  const choose = (next: AccessChoice) => {
    setCustom(next === "custom");
    if (next !== "custom") setDraft(presetAccess(next));
  };

  const editTools = (next: GrantToolAccess) => {
    setCustom(true);
    setDraft(next);
  };

  const submit = async () => {
    try {
      await save.mutateAsync({
        agentId: agent.id,
        connectionId: connection.id,
        access: shown,
      });
      onClose();
    } catch {}
  };

  return (
    <Modal onClose={save.isPending ? undefined : onClose} size="md">
      <DialogHeader
        title={connection.name}
        subtitle={namesAgent ? `Tool access for ${agent.name}` : "Tool access"}
        actions={
          <RowActionsMenu label="More actions" testId="tool-access-menu">
            <DropdownMenuItem
              onSelect={() => refresh.mutate({ id: connection.id })}
              disabled={refresh.isPending}
              data-testid="tool-access-refresh"
            >
              <Renew size={16} aria-hidden />
              Refresh tool list
            </DropdownMenuItem>
          </RowActionsMenu>
        }
        onClose={onClose}
        closeDisabled={save.isPending}
        closeTestId="grant-tool-access-close"
      />
      <DialogBody className="flex flex-col gap-3">
        <ToolListStatus
          refreshing={refresh.isPending}
          problem={refreshError ?? toolAccess?.listError ?? undefined}
        />
        <ToolAccessChoice
          value={choice}
          onChange={choose}
          {...(restricted
            ? {
                allowUnavailable: `${agent.name} is restricted, so a tool that posts or changes something always asks you first.`,
              }
            : {})}
        >
          <ToolRuleList
            connectionId={connection.id}
            access={shown}
            saved={access}
            tools={tools}
            restricted={restricted}
            onChange={editTools}
          />
        </ToolAccessChoice>
        {saveError && (
          <Callout tone="danger" size="sm">
            {saveError}
          </Callout>
        )}
      </DialogBody>
      <DialogActions
        onCancel={onClose}
        cancelDisabled={save.isPending}
        label="Save"
        pendingLabel="Saving…"
        pending={save.isPending}
        disabled={sameAccess(shown, access)}
        onSubmit={() => void submit()}
        testId="grant-tool-access-submit"
      />
    </Modal>
  );
}
