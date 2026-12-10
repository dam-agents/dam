import { Close } from "@carbon/icons-react";
import type { TabState } from "agent-runtime-api";
import type { KeyboardEvent, Ref } from "react";

import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { Tooltip } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

import { tabLabel } from "../lib/tabs.js";

interface Props {
  tab: TabState;
  active: boolean;
  focusable: boolean;
  triggerRef: Ref<HTMLButtonElement>;
  onSelect: () => void;
  onClose: () => void;
  onKeyDown: (event: KeyboardEvent) => void;
}

export function BrowserTab({
  tab,
  active,
  focusable,
  triggerRef,
  onSelect,
  onClose,
  onKeyDown,
}: Props) {
  const label = tabLabel(tab);
  return (
    <div
      data-tab-id={tab.id}
      data-active={active || undefined}
      className={cn(
        "group relative flex h-8 max-w-44 min-w-16 flex-none items-center rounded-md text-sm transition-[background-color,color] duration-200 ease-out motion-reduce:transition-none",
        active
          ? "bg-muted text-foreground"
          : "text-muted-foreground hover:bg-muted hover:text-foreground",
      )}
    >
      <Tooltip
        content={
          <span className="flex flex-col">
            <span className="font-medium">{label}</span>
            {label !== tab.url && tab.url && (
              <span className="break-all text-muted-foreground">{tab.url}</span>
            )}
          </span>
        }
      >
        <button
          ref={triggerRef}
          type="button"
          role="tab"
          aria-selected={active}
          tabIndex={focusable ? 0 : -1}
          onClick={onSelect}
          onAuxClick={(e) => e.button === 1 && onClose()}
          onKeyDown={onKeyDown}
          className="flex min-w-0 flex-1 items-center justify-center gap-1.5 self-stretch rounded-md px-3 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        >
          {tab.loading && <Spinner size={12} label="Loading" />}
          <span className="truncate">{label}</span>
        </button>
      </Tooltip>
      <span className="pointer-events-none absolute inset-y-0 right-0 flex items-center rounded-r-md bg-gradient-to-l from-muted from-70% to-transparent pr-1 pl-4 opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100 has-focus-visible:opacity-100">
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label={`Close tab ${label}`}
          tooltip="Close tab"
          tabIndex={-1}
          onClick={onClose}
          className="pointer-events-auto h-6 w-6 text-muted-foreground hover:text-foreground"
        >
          <Close size={16} />
        </Button>
      </span>
    </div>
  );
}
