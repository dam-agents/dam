import { ArrowLeft } from "@carbon/icons-react";
import {
  type CSSProperties,
  type ReactNode,
  type RefObject,
  useEffect,
  useRef,
  useState,
} from "react";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

import { ResizeHandle } from "../../../components/resize-handle.js";
import {
  readPersistedNumber,
  writePersistedNumber,
} from "../../../lib/persisted-prefs.js";
import { useStore } from "../../../store.js";
import { classicColumns, PANEL_MIN_W } from "../lib/classic-chat-layout.js";
import { SidePanelEdgeTab } from "./side-panel-edge-tab.js";

const FILE_PANEL_WIDTH_KEY = "platform-file-w";

function clampDockWidth(saved: number, max: number | null): number {
  const wanted = Math.max(saved, PANEL_MIN_W);
  return max === null ? wanted : Math.min(wanted, Math.max(PANEL_MIN_W, max));
}

export interface DockPanelLayout {
  columnsRef: (el: HTMLDivElement | null) => void;
  panelRef: RefObject<HTMLDivElement | null>;
  maximized: boolean;
  columnsDoNotFit: boolean;
  panelFills: boolean;
  panelMaxW: number | null;
  panelW: number | null;
  clampMinWidth: boolean;
  onResize: (delta: number) => void;
  onToggleMaximize: () => void;
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: Tracks the host row's width, persists the
 * user-chosen docked panel width, and computes whether the dock fills the row
 * or shares it beside the main column. Shared by the chat layout and the
 * non-chat artifact host so both resize and maximize consistently.
 */
export function useDockPanelWidth({
  open,
  minMainW,
  leftW = 0,
  clampMinWidth = false,
  maximizable,
}: {
  open: boolean;
  minMainW: number;
  leftW?: number;
  clampMinWidth?: boolean;
  maximizable: string | null;
}): DockPanelLayout {
  const sidePanelMaximized = useStore((s) => s.sidePanelMaximized);
  const setSidePanelMaximized = useStore((s) => s.setSidePanelMaximized);

  const [rightW, setRightW] = useState<number | null>(() =>
    readPersistedNumber(FILE_PANEL_WIDTH_KEY, null),
  );
  const rightWRef = useRef(rightW);
  const [columnsEl, setColumnsEl] = useState<HTMLDivElement | null>(null);
  const [columnsW, setColumnsW] = useState<number | null>(null);
  useEffect(() => {
    if (!columnsEl) return;
    const ro = new ResizeObserver(([entry]) =>
      setColumnsW(entry.contentRect.width),
    );
    ro.observe(columnsEl);
    return () => ro.disconnect();
  }, [columnsEl]);
  const panelRef = useRef<HTMLDivElement>(null);

  const maximized = maximizable !== null && sidePanelMaximized === maximizable;
  const { columnsDoNotFit, panelFills, panelMaxW, panelW } = classicColumns({
    columnsW,
    leftW,
    minMainW,
    clampMinWidth,
    savedPanelW: rightW,
    panelOpen: open,
    panelMaximized: maximized,
  });

  const onResize = (delta: number) => {
    const rawMax = panelMaxW ?? window.innerWidth - 500;
    const max = clampMinWidth ? Math.max(PANEL_MIN_W, rawMax) : rawMax;
    const current = rightWRef.current ?? panelRef.current?.offsetWidth ?? 0;
    const base = clampMinWidth
      ? clampDockWidth(current, max)
      : Math.min(current, max);
    const v = clampMinWidth
      ? clampDockWidth(base + delta, max)
      : Math.max(PANEL_MIN_W, Math.min(max, base + delta));
    rightWRef.current = v;
    writePersistedNumber(FILE_PANEL_WIDTH_KEY, v);
    setRightW(v);
  };

  const onToggleMaximize = () => {
    if (maximizable !== null)
      setSidePanelMaximized(maximized ? null : maximizable);
  };

  return {
    columnsRef: setColumnsEl,
    panelRef,
    maximized,
    columnsDoNotFit,
    panelFills,
    panelMaxW,
    panelW,
    clampMinWidth,
    onResize,
    onToggleMaximize,
  };
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: Renders the resize handle, resizable dock panel,
 * mobile full-screen overlay header, and maximize edge tab for a docked item.
 */
export function ResizableDockSlot({
  layout,
  open,
  mounted,
  hiddenOnPhone = false,
  maximizable,
  testId,
  className,
  mobileTitle,
  mobileBackLabel,
  mobileBackTooltip,
  mobileBackRef,
  onMobileClose,
  children,
}: {
  layout: DockPanelLayout;
  open: boolean;
  mounted: boolean;
  hiddenOnPhone?: boolean;
  maximizable: string | null;
  testId: string;
  className?: string;
  mobileTitle: ReactNode;
  mobileBackLabel: string;
  mobileBackTooltip?: string;
  mobileBackRef?: RefObject<HTMLButtonElement | null>;
  onMobileClose: () => void;
  children: ReactNode;
}) {
  const {
    panelRef,
    maximized,
    columnsDoNotFit,
    panelFills,
    panelMaxW,
    panelW,
    clampMinWidth,
    onResize,
    onToggleMaximize,
  } = layout;

  const panelStyle: CSSProperties | undefined = clampMinWidth
    ? ({
        "--file-min-w": `${PANEL_MIN_W}px`,
        ...(panelMaxW !== null && {
          "--file-max-w": `${Math.max(PANEL_MIN_W, panelMaxW)}px`,
        }),
        ...(panelW !== null && { "--file-w": `${panelW}px` }),
      } as CSSProperties)
    : panelW !== null
      ? ({ "--file-w": `${panelW}px` } as CSSProperties)
      : undefined;

  const widthClass = panelFills
    ? "md:flex-1 md:min-w-0"
    : clampMinWidth
      ? panelW === null
        ? cn(
            "md:flex-1 md:basis-0 md:min-w-[var(--file-min-w)]",
            panelMaxW !== null && "md:max-w-[var(--file-max-w)]",
          )
        : "md:shrink-0 md:w-[var(--file-w)] md:min-w-[var(--file-min-w)]"
      : panelW !== null
        ? "md:shrink-0 md:w-[var(--file-w)]"
        : "md:flex-1 md:basis-0 md:min-w-0";

  return (
    <>
      {open && !panelFills && (
        <div className="hidden md:flex">
          <ResizeHandle
            side="right"
            label="Resize side panel"
            value={clampMinWidth ? (panelW ?? undefined) : undefined}
            onResize={onResize}
          />
        </div>
      )}
      {mounted && (
        <div
          ref={panelRef}
          data-testid={testId}
          style={panelStyle}
          className={cn(
            "relative z-content flex max-md:fixed max-md:inset-0 max-md:z-overlay",
            !open && "hidden",
            open && hiddenOnPhone && "max-md:hidden",
            widthClass,
            "md:border-l md:border-border",
            className,
          )}
        >
          <div
            className={cn(
              "flex flex-1 min-h-0 min-w-0 flex-col",
              clampMinWidth && "overflow-hidden",
            )}
          >
            <div className="flex h-[52px] shrink-0 items-center gap-2 border-b border-border px-3 md:hidden">
              <Button
                ref={mobileBackRef}
                variant="ghost"
                size="icon-sm"
                aria-label={mobileBackLabel}
                tooltip={mobileBackTooltip}
                onClick={onMobileClose}
              >
                <ArrowLeft size={16} />
              </Button>
              <span className="truncate text-sm font-bold text-foreground">
                {mobileTitle}
              </span>
            </div>
            <div
              className={cn("flex flex-1 min-h-0 flex-col", !open && "hidden")}
            >
              {children}
            </div>
          </div>
          {open && maximizable && (maximized || !columnsDoNotFit) && (
            <SidePanelEdgeTab
              maximized={maximized}
              onToggle={onToggleMaximize}
            />
          )}
        </div>
      )}
    </>
  );
}
