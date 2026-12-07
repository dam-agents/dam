import { ArrowLeft } from "@carbon/icons-react";
import {
  type CSSProperties,
  type ReactNode,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";

import { Button } from "@/components/ui/button";
import { useIsDesktop } from "@/hooks/use-is-desktop";
import { layerAbove } from "@/lib/layer-above";
import { cn } from "@/lib/utils";

import { ResizeHandle } from "../../../components/resize-handle.js";
import {
  readPersistedNumber,
  writePersistedNumber,
} from "../../../lib/persisted-prefs.js";
import { useStore } from "../../../store.js";
import { DockedArtifactPanel } from "../../artifacts/components/docked-artifact-panel.js";
import { holdBackEntry } from "../../platform/lib/back-entry.js";
import { useAppSidePanelTabs } from "../hooks/use-app-side-panel-tabs.js";
import { useOpenSidePanel } from "../hooks/use-open-side-panel.js";
import { PANEL_MIN_W } from "../lib/classic-chat-layout.js";
import { hiddenSidePanelTabs, maximizableView } from "../lib/side-panel.js";
import { appSidePanelTabs, SidePanelTabButtons } from "./side-panel-bar.js";
import { SidePanelEdgeTab } from "./side-panel-edge-tab.js";

const FILE_PANEL_WIDTH_KEY = "platform-file-w";
const MAIN_MIN_W = 360;

const clampDockWidth = (saved: number, max: number | null) => {
  const wanted = Math.max(saved, PANEL_MIN_W);
  return max === null ? wanted : Math.min(wanted, Math.max(PANEL_MIN_W, max));
};

const dismissLayerAbove = () =>
  (document.activeElement ?? document).dispatchEvent(
    new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
  );

export function AppSidePanelButtons({
  withArtifacts = false,
  onDesktop = false,
}: {
  withArtifacts?: boolean;
  onDesktop?: boolean;
}) {
  const tabs = useAppSidePanelTabs();
  const openSidePanel = useOpenSidePanel();
  const desktop = useIsDesktop();
  if (desktop && !onDesktop) return null;
  return (
    <SidePanelTabButtons
      tabs={appSidePanelTabs(
        hiddenSidePanelTabs({
          agent: false,
          artifacts: false,
          canOpenBrowser: false,
          changes: false,
          processesEnabled: false,
        }),
        withArtifacts,
      )}
      active={null}
      onSelect={openSidePanel}
      {...tabs}
    />
  );
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: The docked-artifact host on every page outside an
 * Agent's chat. Pages take the full window while nothing is docked, and an
 * artifact opened from the Artifacts page docks on the right with resize,
 * maximize and a full-screen phone view. The page stays inside the same column
 * element whether the dock is open or closed, so opening or closing an artifact
 * never remounts the page.
 */
export function AppSidePanelHost({ children }: { children: ReactNode }) {
  const openArtifactId = useStore((s) =>
    s.dock?.kind === "artifact" ? s.dock.id : null,
  );
  const artifactDirty = useStore((s) => s.openArtifactDirty);
  const sidePanelTab = useStore((s) => s.sidePanelTab);
  const setSidePanelTab = useStore((s) => s.setSidePanelTab);
  const sidePanelMaximized = useStore((s) => s.sidePanelMaximized);
  const setSidePanelMaximized = useStore((s) => s.setSidePanelMaximized);
  const setMobileScreen = useStore((s) => s.setMobileScreen);
  const view = useStore((s) => s.view);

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
  const mobileBackRef = useRef<HTMLButtonElement>(null);
  const desktop = useIsDesktop();

  const dockedShown =
    view === "artifacts" &&
    openArtifactId !== null &&
    sidePanelTab === "artifacts";
  const dockedKept = openArtifactId !== null && (dockedShown || artifactDirty);

  const maximizable = maximizableView(
    dockedShown ? "artifacts" : null,
    dockedShown,
    null,
    openArtifactId,
  );
  const maximized = maximizable !== null && sidePanelMaximized === maximizable;
  const columnsDoNotFit =
    columnsW !== null && columnsW < MAIN_MIN_W + PANEL_MIN_W;
  const panelFills = maximized || (dockedShown && columnsDoNotFit);
  const panelMaxW = columnsW === null ? null : columnsW - MAIN_MIN_W;
  const panelW = rightW === null ? null : clampDockWidth(rightW, panelMaxW);

  const closeMobilePanel = useCallback(() => {
    setSidePanelTab(null);
    setMobileScreen("chat");
  }, [setSidePanelTab, setMobileScreen]);
  const mobileOverlay = dockedShown && !desktop;
  useEffect(() => {
    if (!mobileOverlay) return;
    const before = document.activeElement as HTMLElement | null;
    mobileBackRef.current?.focus();
    // UNIT_BOUNDARY_DESCRIPTION: over the page the panel is the only thing to reach, so Tab stays inside it; the element that opened it gets the keyboard back when it closes.
    const onTab = (e: KeyboardEvent) => {
      if (e.key !== "Tab" || e.defaultPrevented || layerAbove()) return;
      const root = panelRef.current;
      if (!root) return;
      const items = [
        ...root.querySelectorAll<HTMLElement>(
          'button:not([disabled]), [href], input:not([disabled]), select, textarea, [tabindex]:not([tabindex="-1"])',
        ),
      ].filter((el) => el.offsetParent !== null);
      const first = items[0];
      const last = items[items.length - 1];
      if (!first || !last) return;
      if (!root.contains(document.activeElement)) {
        e.preventDefault();
        first.focus();
      } else if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || layerAbove()) return;
      closeMobilePanel();
    };
    document.addEventListener("keydown", onTab);
    document.addEventListener("keydown", onKeyDown);
    const releaseBackEntry = holdBackEntry(() => {
      if (layerAbove()) {
        dismissLayerAbove();
        return false;
      }
      closeMobilePanel();
      return true;
    });
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("keydown", onTab);
      releaseBackEntry();
      before?.focus();
    };
  }, [mobileOverlay, closeMobilePanel]);

  return (
    <div ref={setColumnsEl} className="flex flex-1 min-h-0 min-w-0">
      <div
        className={cn(
          "relative z-content flex flex-1 flex-col min-w-0",
          dockedShown && "hidden md:flex",
          panelFills && "md:!hidden",
        )}
      >
        {children}
      </div>

      {dockedShown && !panelFills && (
        <div className="hidden md:flex">
          <ResizeHandle
            side="right"
            label="Resize side panel"
            value={panelW ?? undefined}
            onResize={(d) => {
              const max = Math.max(
                PANEL_MIN_W,
                panelMaxW ?? window.innerWidth - 500,
              );
              const base = clampDockWidth(
                rightWRef.current ?? panelRef.current?.offsetWidth ?? 0,
                max,
              );
              const v = clampDockWidth(base + d, max);
              rightWRef.current = v;
              writePersistedNumber(FILE_PANEL_WIDTH_KEY, v);
              setRightW(v);
            }}
          />
        </div>
      )}

      {dockedKept && (
        <div
          ref={panelRef}
          data-testid="side-panel"
          style={
            {
              "--file-min-w": `${PANEL_MIN_W}px`,
              ...(panelMaxW !== null && {
                "--file-max-w": `${Math.max(PANEL_MIN_W, panelMaxW)}px`,
              }),
              ...(panelW !== null && { "--file-w": `${panelW}px` }),
            } as CSSProperties
          }
          className={cn(
            "relative z-content flex bg-chrome",
            "max-md:fixed max-md:inset-0 max-md:z-overlay",
            !dockedShown && "hidden",
            panelFills
              ? "md:flex-1 md:min-w-0"
              : panelW === null
                ? cn(
                    "md:flex-1 md:basis-0 md:min-w-[var(--file-min-w)]",
                    panelMaxW !== null && "md:max-w-[var(--file-max-w)]",
                  )
                : "md:shrink-0 md:w-[var(--file-w)] md:min-w-[var(--file-min-w)]",
            "md:border-l md:border-border",
          )}
        >
          <div className="flex flex-1 min-h-0 min-w-0 flex-col overflow-hidden">
            <div className="flex h-[52px] shrink-0 items-center gap-2 border-b border-border px-3 md:hidden">
              <Button
                ref={mobileBackRef}
                variant="ghost"
                size="icon-sm"
                aria-label="Close side panel"
                tooltip="Close side panel"
                onClick={closeMobilePanel}
              >
                <ArrowLeft size={16} />
              </Button>
              <span className="truncate text-sm font-bold text-foreground">
                Artifacts
              </span>
            </div>
            <div className="flex flex-1 min-h-0 flex-col">
              <DockedArtifactPanel key={openArtifactId} agentId={null} />
            </div>
          </div>
          {dockedShown && maximizable && (maximized || !columnsDoNotFit) && (
            <SidePanelEdgeTab
              maximized={maximized}
              onToggle={() =>
                setSidePanelMaximized(maximized ? null : maximizable)
              }
            />
          )}
        </div>
      )}
    </div>
  );
}
