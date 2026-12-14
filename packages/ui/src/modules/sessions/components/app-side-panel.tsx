import { type ReactNode, useCallback, useEffect, useRef } from "react";

import { useIsDesktop } from "@/hooks/use-is-desktop";
import { layerAbove } from "@/lib/layer-above";
import { cn } from "@/lib/utils";

import { useStore } from "../../../store.js";
import { DockedArtifactPanel } from "../../artifacts/components/docked-artifact-panel.js";
import { holdBackEntry } from "../../platform/lib/back-entry.js";
import { maximizableView } from "../lib/dock.js";
import { ResizableDockSlot, useDockPanelWidth } from "./resizable-dock-slot.js";

const MAIN_MIN_W = 360;

const dismissLayerAbove = () =>
  (document.activeElement ?? document).dispatchEvent(
    new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
  );

/**
 * UNIT_BOUNDARY_DESCRIPTION: The docked-artifact host on every page outside an
 * Agent's chat. Pages take the full window while nothing is docked, and an
 * artifact opened from the Artifacts page docks on the right with resize,
 * maximize and a full-screen phone view. The page stays inside the same column
 * element whether the dock is open or closed, so opening or closing an artifact
 * never remounts the page.
 */
export function AppSidePanelHost({ children }: { children: ReactNode }) {
  const dock = useStore((s) => s.dock);
  const openArtifactId = dock?.kind === "artifact" ? dock.id : null;
  const artifactDirty = useStore((s) => s.dockDirty);
  const artifactPanelOpen = useStore((s) => s.artifactPanelOpen);
  const setArtifactPanelOpen = useStore((s) => s.setArtifactPanelOpen);
  const setMobileScreen = useStore((s) => s.setMobileScreen);
  const view = useStore((s) => s.view);

  const mobileBackRef = useRef<HTMLButtonElement>(null);
  const desktop = useIsDesktop();

  const dockedShown =
    view === "artifacts" && openArtifactId !== null && artifactPanelOpen;
  const dockedKept = openArtifactId !== null && (dockedShown || artifactDirty);

  const maximizable = dockedShown ? maximizableView(dock) : null;
  const dockLayout = useDockPanelWidth({
    open: dockedShown,
    minMainW: MAIN_MIN_W,
    clampMinWidth: true,
    maximizable,
  });

  const closeMobilePanel = useCallback(() => {
    setArtifactPanelOpen(false);
    setMobileScreen("chat");
  }, [setArtifactPanelOpen, setMobileScreen]);
  const closeMobilePanelRef = useRef(closeMobilePanel);
  closeMobilePanelRef.current = closeMobilePanel;
  const mobileOverlay = dockedShown && !desktop;
  const panelRef = dockLayout.panelRef;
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
      closeMobilePanelRef.current();
    };
    document.addEventListener("keydown", onTab);
    document.addEventListener("keydown", onKeyDown);
    const releaseBackEntry = holdBackEntry(() => {
      if (layerAbove()) {
        dismissLayerAbove();
        return false;
      }
      closeMobilePanelRef.current();
      return true;
    });
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("keydown", onTab);
      releaseBackEntry();
      before?.focus();
    };
  }, [mobileOverlay, panelRef]);

  return (
    <div ref={dockLayout.columnsRef} className="flex flex-1 min-h-0 min-w-0">
      <div
        className={cn(
          "relative z-content flex flex-1 flex-col min-w-0",
          dockedShown && "hidden md:flex",
          dockLayout.panelFills && "md:!hidden",
        )}
      >
        {children}
      </div>

      <ResizableDockSlot
        layout={dockLayout}
        open={dockedShown}
        mounted={dockedKept}
        maximizable={maximizable}
        testId="side-panel"
        className="bg-chrome"
        mobileTitle="Artifacts"
        mobileBackLabel="Close side panel"
        mobileBackTooltip="Close side panel"
        mobileBackRef={mobileBackRef}
        onMobileClose={closeMobilePanel}
      >
        <DockedArtifactPanel key={openArtifactId} agentId={null} />
      </ResizableDockSlot>
    </div>
  );
}
