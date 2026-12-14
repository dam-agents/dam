import { Add, DataEnrichmentAdd, Locked } from "@carbon/icons-react";
import { useRef, useState } from "react";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { FOCUS_RING } from "@/components/ui/focus-ring";
import { Tooltip } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

import { useStore } from "../../../store.js";
import { MenuItemText } from "../../processes/components/menu-item-text.js";
import { useRecordEntryPoint } from "../../usage/api/mutations.js";
import { useCreateDefaultAgent } from "../hooks/use-create-default-agent.js";
import { useRestrictedAgents } from "../hooks/use-restricted-agents.js";
import { RESTRICTED_AGENT_INSIDE } from "../lib/restricted-agent-copy.js";
import { CreateRestrictedAgentDialog } from "./create-restricted-agent-dialog.js";

/**
 * UNIT_BOUNDARY_DESCRIPTION: The + of the sidebar's Agents section. It opens a
 * menu with the ways to start, a general agent or a starter kit, so no agent is
 * created before the user picks one. With Restricted Agents offered, a third
 * way creates a general agent as a Restricted Agent, after the person confirms
 * what that means.
 */
export function CreateAgentMenu({ onChoose }: { onChoose?: () => void }) {
  const defaultAgent = useCreateDefaultAgent();
  const recordEntryPoint = useRecordEntryPoint();
  const setKitBrowserOpen = useStore((s) => s.setKitBrowserOpen);
  const kitBrowserAfterMenu = useRef(false);
  const restrictedOffered = useRestrictedAgents();
  const confirmAfterMenu = useRef(false);
  const [confirming, setConfirming] = useState(false);
  return (
    <>
      <DropdownMenu>
        <Tooltip content="Create agent" side="right">
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              aria-label="Create agent"
              data-testid="sidebar-create-agent"
              className={cn(
                "flex size-6 items-center justify-center rounded-md border border-border bg-background text-muted-foreground transition-colors hover:bg-muted hover:text-foreground",
                FOCUS_RING,
              )}
            >
              <Add size={14} />
            </button>
          </DropdownMenuTrigger>
        </Tooltip>
        <DropdownMenuContent
          side="right"
          align="start"
          className="min-w-56"
          onCloseAutoFocus={() => {
            // UNIT_BOUNDARY_DESCRIPTION: The kit browser and the Restricted Agent confirmation open only when the closed menu hands focus back to the +, so each returns focus there on close. The menu item it was picked from is gone by then.
            if (confirmAfterMenu.current) {
              confirmAfterMenu.current = false;
              setConfirming(true);
              return;
            }
            if (!kitBrowserAfterMenu.current) return;
            kitBrowserAfterMenu.current = false;
            setKitBrowserOpen(true);
          }}
        >
          <DropdownMenuItem
            disabled={!defaultAgent.ready}
            onSelect={() => {
              recordEntryPoint.mutate({ choice: "sandbox" });
              void defaultAgent.create();
              onChoose?.();
            }}
            data-testid="sidebar-create-blank-agent"
            className="h-auto items-start py-2"
          >
            <Add size={16} className="mt-0.5 shrink-0" aria-hidden />
            <MenuItemText
              label="General agent"
              caption="Start empty and set it up later"
            />
          </DropdownMenuItem>
          <DropdownMenuItem
            onSelect={() => {
              recordEntryPoint.mutate({ choice: "starter-kit" });
              kitBrowserAfterMenu.current = true;
              onChoose?.();
            }}
            data-testid="sidebar-create-from-kit"
            className="h-auto items-start py-2"
          >
            <DataEnrichmentAdd
              size={16}
              className="mt-0.5 shrink-0"
              aria-hidden
            />
            <MenuItemText
              label="From a starter kit"
              caption="Pick one built for a job"
            />
          </DropdownMenuItem>
          {restrictedOffered && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                disabled={!defaultAgent.ready}
                onSelect={() => {
                  confirmAfterMenu.current = true;
                }}
                data-testid="sidebar-create-restricted-agent"
                className="h-auto items-start py-2"
              >
                <Locked size={16} className="mt-0.5 shrink-0" aria-hidden />
                <MenuItemText
                  label="Restricted agent"
                  caption={`Keeps its data ${RESTRICTED_AGENT_INSIDE}`}
                />
              </DropdownMenuItem>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      <CreateRestrictedAgentDialog
        open={confirming}
        onOpenChange={setConfirming}
        onConfirm={() => {
          recordEntryPoint.mutate({ choice: "sandbox", restricted: true });
          void defaultAgent.create({ restricted: true });
          onChoose?.();
        }}
      />
    </>
  );
}
