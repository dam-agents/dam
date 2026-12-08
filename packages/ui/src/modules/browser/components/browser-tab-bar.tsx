import { Add, ChevronDown } from "@carbon/icons-react";
import type { TabState } from "agent-runtime-api";
import {
  type KeyboardEvent,
  useCallback,
  useEffect,
  useRef,
  type WheelEvent,
} from "react";

import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Tooltip } from "@/components/ui/tooltip";

import { tabLabel } from "../lib/tabs.js";
import { BrowserTab } from "./browser-tab.js";

interface Props {
  tabs: TabState[];
  activeTab: string | null;
  onSelect: (id: string) => void;
  onClose: (id: string) => void;
  onNewTab: () => void;
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: the browser panel's tab bar, the top row of its
 * header from the first tab on: the tabs of the agent's one browser, the one
 * on screen marked, each selected and closed by its target id, with the
 * new-tab button right after the last one. A tab is as wide as its title, up
 * to a readable width; tabs that do not fit scroll, keeping the active one in
 * view, and the list button at the bar's end reaches every tab once there are
 * two. Arrow keys, Home and End move
 * between tabs from the focused tab, as in any tab list; Delete closes the
 * focused tab and moves focus to its neighbour, and a middle click closes one
 * too.
 */
export function BrowserTabBar({
  tabs,
  activeTab,
  onSelect,
  onClose,
  onNewTab,
}: Props) {
  const triggers = useRef(new Map<string, HTMLButtonElement>());
  const tablistRef = useRef<HTMLDivElement>(null);
  const tabStop = tabs.some((t) => t.id === activeTab)
    ? activeTab
    : tabs[0]?.id;

  const revealActive = useCallback(() => {
    if (!activeTab) return;
    triggers.current
      .get(activeTab)
      ?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [activeTab]);

  useEffect(revealActive, [revealActive, tabs.length]);

  useEffect(() => {
    const list = tablistRef.current;
    if (!list) return;
    const ro = new ResizeObserver(revealActive);
    ro.observe(list);
    return () => ro.disconnect();
  }, [revealActive]);

  function handleKeyDown(event: KeyboardEvent, focused: string) {
    const at = tabs.findIndex((t) => t.id === focused);
    if (event.key === "Delete") {
      event.preventDefault();
      const neighbour = tabs[at + 1] ?? tabs[at - 1];
      onClose(focused);
      if (neighbour) triggers.current.get(neighbour.id)?.focus();
      return;
    }
    const step: Record<string, number | undefined> = {
      ArrowLeft: at - 1,
      ArrowRight: at + 1,
      Home: 0,
      End: tabs.length - 1,
    };
    const to = step[event.key];
    if (to === undefined) return;
    event.preventDefault();
    const next = tabs[(to + tabs.length) % tabs.length];
    if (!next) return;
    onSelect(next.id);
    triggers.current.get(next.id)?.focus();
  }

  function handleWheel(event: WheelEvent<HTMLDivElement>) {
    if (Math.abs(event.deltaY) > Math.abs(event.deltaX))
      event.currentTarget.scrollLeft += event.deltaY;
  }

  return (
    <div
      data-testid="browser-tabs"
      className="flex min-w-0 flex-1 items-center gap-1"
    >
      <div
        ref={tablistRef}
        role="tablist"
        aria-label="Tabs in the agent's browser"
        onWheel={handleWheel}
        className="flex min-w-0 items-center gap-1 overflow-x-auto [scrollbar-width:none]"
      >
        {tabs.map((tab) => (
          <BrowserTab
            key={tab.id}
            tab={tab}
            active={tab.id === activeTab}
            focusable={tab.id === tabStop}
            triggerRef={(node) => {
              if (node) triggers.current.set(tab.id, node);
              else triggers.current.delete(tab.id);
            }}
            onSelect={() => onSelect(tab.id)}
            onClose={() => onClose(tab.id)}
            onKeyDown={(event) => handleKeyDown(event, tab.id)}
          />
        ))}
      </div>
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label="New tab"
        tooltip="New tab"
        onClick={onNewTab}
        className="shrink-0 text-muted-foreground"
      >
        <Add size={16} />
      </Button>
      <div className="flex-1" />
      {tabs.length > 1 && (
        <DropdownMenu>
          <Tooltip content="All tabs">
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="icon-xs" aria-label="All tabs">
                <ChevronDown size={16} />
              </Button>
            </DropdownMenuTrigger>
          </Tooltip>
          <DropdownMenuContent className="max-w-80">
            <DropdownMenuRadioGroup value={activeTab ?? ""}>
              {tabs.map((tab) => (
                <DropdownMenuRadioItem
                  key={tab.id}
                  value={tab.id}
                  onSelect={() => onSelect(tab.id)}
                  aria-current={tab.id === activeTab || undefined}
                >
                  <span className="truncate">{tabLabel(tab)}</span>
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </div>
  );
}
