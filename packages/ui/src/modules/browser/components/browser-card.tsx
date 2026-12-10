import { Restart, TrashCan } from "@carbon/icons-react";

import {
  DropdownMenuItem,
  DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu";
import { RowActionsMenu } from "@/components/ui/row-actions-menu";
import { cn } from "@/lib/utils";

import { useStore } from "../../../store.js";
import {
  type BrowserAvailability,
  useAutoOpenBrowser,
  useBrowserAvailable,
  useOpenBrowser,
} from "../hooks/use-auto-open-browser.js";
import { useBrowserActions } from "../hooks/use-browser-actions.js";
import { type BrowserLink, browserLinkLabel } from "../lib/browser-link.js";

const UNAVAILABLE: Partial<Record<BrowserAvailability, string>> = {
  "not-offered": "The browser isn't offered on this agent.",
  disabled: "The agent is disabled.",
};

/**
 * UNIT_BOUNDARY_DESCRIPTION: the Browser Card, a page the agent opened in its
 * browser as the chat shows it: the page's address as the title and "Browser"
 * under it, the whole card opening the browser panel on that page. Hovered or
 * focused it turns gray and offers the browser's restart and data clearing; it
 * is drawn selected while the panel shows its address. Where the browser
 * cannot open, it is muted and says why. It sits inside a paragraph, so it is
 * built from spans, with its menu beside its button rather than in it.
 */
export function BrowserCard({ link }: { link: BrowserLink }) {
  const openBrowser = useOpenBrowser();
  const { agentId, availability } = useBrowserAvailable();
  useAutoOpenBrowser(link);
  const selected = useStore(
    (s) =>
      s.dock?.kind === "browser" &&
      s.dock.agentId === agentId &&
      s.browserActiveUrl !== null &&
      sameAddress(s.browserActiveUrl, link.url),
  );

  const reason = UNAVAILABLE[availability];
  if (reason || !agentId)
    return (
      <span className="not-prose my-2 flex w-full flex-col rounded-lg border border-border bg-muted/50 px-3 py-2.5 text-left">
        <span className="text-sm font-medium text-muted-foreground">
          Browser
        </span>
        <span className="text-xs text-muted-foreground">
          {reason ?? UNAVAILABLE["not-offered"]}
        </span>
      </span>
    );

  return (
    <span
      data-testid="browser-card"
      data-selected={selected || undefined}
      className={cn(
        "not-prose group relative my-2 flex w-full items-center rounded-lg border bg-card transition-colors hover:bg-muted focus-within:bg-muted",
        selected ? "border-foreground" : "border-border",
      )}
    >
      <button
        type="button"
        disabled={availability !== "offered"}
        onClick={() => void openBrowser(agentId, link.url)}
        className="flex min-w-0 flex-1 flex-col items-start rounded-lg px-3 py-2.5 text-left focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
      >
        <span className="w-full truncate text-sm font-medium text-foreground">
          {browserLinkLabel(link.url)}
        </span>
        <span className="text-xs text-muted-foreground">Browser</span>
      </button>
      {availability === "offered" && <CardActions agentId={agentId} />}
    </span>
  );
}

function CardActions({ agentId }: { agentId: string }) {
  const { restart, clearData } = useBrowserActions(agentId);
  return (
    <RowActionsMenu
      label="Browser actions"
      className="mr-2 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 data-[state=open]:opacity-100"
    >
      <DropdownMenuItem onSelect={() => void restart()}>
        <Restart size={16} /> Restart browser
      </DropdownMenuItem>
      <DropdownMenuSeparator />
      <DropdownMenuItem tone="danger" onSelect={() => void clearData()}>
        <TrashCan size={16} /> Clear browser data
      </DropdownMenuItem>
    </RowActionsMenu>
  );
}

function sameAddress(a: string, b: string): boolean {
  try {
    return new URL(a).href === new URL(b).href;
  } catch {
    return false;
  }
}
