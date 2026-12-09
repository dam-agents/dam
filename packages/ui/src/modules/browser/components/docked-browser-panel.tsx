import {
  ArrowLeft,
  ArrowRight,
  Close,
  ErrorFilled,
  Renew,
  Restart,
  TrashCan,
} from "@carbon/icons-react";
import { type FormEvent, useEffect, useRef, useState } from "react";

import { DockedPanelHeader } from "@/components/docked-panel-header";
import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui/callout";
import {
  DropdownMenuItem,
  DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { RowActionsMenu } from "@/components/ui/row-actions-menu";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";

import {
  readPersistedFlag,
  writePersistedFlag,
} from "../../../lib/persisted-prefs.js";
import { useStore } from "../../../store.js";
import { SidePanelCloseButton } from "../../sessions/components/side-panel-close-button.js";
import { useBrowserControl } from "../hooks/use-browser-control.js";
import { addressUrl } from "../lib/address.js";
import { browserLinkLabel } from "../lib/browser-link.js";
import { CLEAR_DATA_CONFIRM } from "../lib/clear-data.js";
import {
  frameDistance,
  frameSignature,
  NEW_FRAME_DISTANCE,
} from "../lib/frame-signature.js";
import { BrowserTabBar } from "./browser-tab-bar.js";
import { StreamView } from "./stream-view.js";

const SIGN_IN_NOTICE_KEY = "platform.browserPanel.signInNoticeSeen";
const SLOW_START_MS = 20_000;
const SWITCH_SETTLE_MS = 500;
const SWITCH_SAME_LOOK_MS = 3_000;
const SWITCH_GIVE_UP_MS = 10_000;
const SWITCH_CHECK_MS = 100;

interface Props {
  agentId: string;
  agentName: string;
}

export function DockedBrowserPanel({ agentId, agentName }: Props) {
  const showConfirm = useStore((s) => s.showConfirm);
  const closeBrowser = useStore((s) => s.setOpenBrowser);
  const openAgentSettings = useStore((s) => s.openAgentSettings);
  const openRequestId = useStore((s) => s.browserOpenRequest?.id);
  const takeOpenRequest = useStore((s) => s.takeBrowserOpenRequest);
  const screenRef = useRef<HTMLIFrameElement>(null);
  const addressRef = useRef<HTMLInputElement>(null);
  const stream = useBrowserControl(agentId);
  const [address, setAddress] = useState("");
  const [editing, setEditing] = useState(false);
  const [noticeSeen, setNoticeSeen] = useState(() =>
    readPersistedFlag(SIGN_IN_NOTICE_KEY, false),
  );

  const browserStarting =
    stream.connection === "live" && stream.browser.state === "starting";
  const starting = stream.connection === "connecting" || browserStarting;
  const [slowStart, setSlowStart] = useState(false);
  const [restarts, setRestarts] = useState(0);
  useEffect(() => {
    setSlowStart(false);
    if (!browserStarting) return;
    const timer = setTimeout(() => setSlowStart(true), SLOW_START_MS);
    return () => clearTimeout(timer);
  }, [browserStarting, restarts]);
  // UNIT_BOUNDARY_DESCRIPTION: a restart pressed while the browser is starting leaves its state as it is, so the slow-start notice is hidden and its wait starts again here.
  function restartBrowser() {
    setRestarts((n) => n + 1);
    stream.restartBrowser();
  }

  /* UNIT_BOUNDARY_DESCRIPTION: after the tab in front changes, the video keeps showing the tab before until the runtime has switched and the stream caught up, which on a busy machine takes seconds. So the screen is covered at once and uncovered once the runtime confirms the switch and the picture clearly differs from the one at the switch; when it cannot tell — no picture to read — half a second after the confirmation, when the two tabs look alike after three seconds, and after ten seconds in any case. */
  const [switching, setSwitching] = useState(false);
  const shownTab = useRef(stream.activeTab);
  const frameBefore = useRef<Uint8ClampedArray | null>(null);
  useEffect(() => {
    const before = shownTab.current;
    shownTab.current = stream.activeTab;
    if (!before || !stream.activeTab || before === stream.activeTab) return;
    frameBefore.current = frameSignature(screenRef.current);
    setSwitching(true);
  }, [stream.activeTab]);
  const switched = useRef(false);
  switched.current = stream.confirmedTab === stream.activeTab;
  useEffect(() => {
    if (!switching) return;
    const startedAt = Date.now();
    let confirmedAt: number | null = null;
    const timer = setInterval(() => {
      const now = Date.now();
      if (now - startedAt >= SWITCH_GIVE_UP_MS) return setSwitching(false);
      if (!switched.current) return;
      confirmedAt ??= now;
      const before = frameBefore.current;
      const current = frameSignature(screenRef.current);
      const waited = now - confirmedAt;
      const done =
        !before || !current
          ? waited >= SWITCH_SETTLE_MS
          : frameDistance(before, current) >= NEW_FRAME_DISTANCE ||
            waited >= SWITCH_SAME_LOOK_MS;
      if (done) setSwitching(false);
    }, SWITCH_CHECK_MS);
    return () => clearInterval(timer);
  }, [switching, stream.activeTab]);

  const shownUrl = stream.page.url === "about:blank" ? "" : stream.page.url;
  const setActiveUrl = useStore((s) => s.setBrowserActiveUrl);
  useEffect(() => {
    setActiveUrl(shownUrl || null);
    return () => setActiveUrl(null);
  }, [shownUrl, setActiveUrl]);
  useEffect(() => {
    if (!editing) setAddress(shownUrl);
  }, [shownUrl, editing]);
  useEffect(() => {
    if (editing) addressRef.current?.select();
  }, [editing]);
  const showsHost = !editing && shownUrl !== "";

  const { show } = stream;
  useEffect(() => {
    const request = takeOpenRequest();
    if (request) show(request.url, request.reload);
  }, [openRequestId, takeOpenRequest, show]);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const url = addressUrl(address);
    if (!url) return;
    stream.navigate(url);
    setEditing(false);
    screenRef.current?.focus();
  };

  const openTab = () => {
    stream.newTab();
    setAddress("");
    addressRef.current?.focus();
  };

  const clearData = async () => {
    const ok = await showConfirm(
      CLEAR_DATA_CONFIRM.message,
      CLEAR_DATA_CONFIRM.title,
      CLEAR_DATA_CONFIRM.options,
    );
    if (ok) stream.clearData();
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      <DockedPanelHeader className="gap-1 px-2">
        <BrowserTabBar
          tabs={stream.tabs ?? []}
          activeTab={stream.activeTab}
          onSelect={stream.selectTab}
          onClose={stream.closeTab}
          onNewTab={openTab}
        />
        <RowActionsMenu label="Browser actions" horizontal>
          <DropdownMenuItem onSelect={restartBrowser}>
            <Restart size={16} /> Restart browser
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem tone="danger" onSelect={() => void clearData()}>
            <TrashCan size={16} /> Clear browser data
          </DropdownMenuItem>
        </RowActionsMenu>
        <SidePanelCloseButton onClose={() => closeBrowser(null)} />
      </DockedPanelHeader>

      <div className="relative flex h-11 shrink-0 items-center gap-1 border-b border-border px-2">
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="Back"
          tooltip="Back"
          disabled={!stream.page.canGoBack}
          onClick={stream.back}
        >
          <ArrowLeft size={16} />
        </Button>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="Forward"
          tooltip="Forward"
          disabled={!stream.page.canGoForward}
          onClick={stream.forward}
        >
          <ArrowRight size={16} />
        </Button>
        <form onSubmit={submit} className="relative min-w-0 flex-1">
          <Input
            ref={addressRef}
            value={showsHost ? browserLinkLabel(shownUrl) : address}
            onChange={(e) => setAddress(e.target.value)}
            onFocus={() => setEditing(true)}
            onBlur={() => setEditing(false)}
            onKeyDown={(e) => {
              if (e.key !== "Escape") return;
              setAddress(shownUrl);
              e.currentTarget.blur();
            }}
            placeholder="Search or enter address"
            title={
              [stream.page.title, shownUrl].filter(Boolean).join("\n") ||
              undefined
            }
            type="text"
            name="browser-address"
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="off"
            spellCheck={false}
            data-1p-ignore
            data-lpignore="true"
            data-form-type="other"
            aria-label="Address in the agent's browser"
            className={cn(
              "h-8 pr-8 text-xs",
              showsHost ? "truncate" : "font-mono",
            )}
          />
          <Button
            variant="ghost"
            size="icon-xs"
            type="button"
            className="absolute top-1/2 right-1 -translate-y-1/2"
            aria-label={stream.page.loading ? "Stop loading" : "Reload"}
            tooltip={stream.page.loading ? "Stop loading" : "Reload"}
            onClick={stream.page.loading ? stream.stop : stream.reload}
          >
            {stream.page.loading ? <Close size={14} /> : <Renew size={14} />}
          </Button>
        </form>
        {stream.page.loading && (
          <span
            aria-hidden
            className="absolute inset-x-0 -bottom-px h-0.5 animate-pulse bg-accent"
          />
        )}
      </div>

      {!noticeSeen && (
        <Callout
          tone="info"
          size="sm"
          className="flex items-start gap-3 rounded-none border-x-0 border-t-0 text-xs"
        >
          <span className="flex-1">
            Sign-ins made here are stored in this agent, and the agent can use
            them. Clear them any time from the{" "}
            <button
              type="button"
              className="underline underline-offset-2 hover:text-foreground"
              onClick={() => openAgentSettings(agentId, "browser")}
            >
              Agent Settings
            </button>
          </span>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              writePersistedFlag(SIGN_IN_NOTICE_KEY, true);
              setNoticeSeen(true);
            }}
          >
            Got it
          </Button>
        </Callout>
      )}

      {stream.error && (
        <p className="px-4 pt-2 text-xs text-danger">{stream.error}</p>
      )}

      <div className="relative min-h-0 flex-1 overflow-hidden overscroll-none bg-muted/30">
        <StreamView
          ref={screenRef}
          agentId={agentId}
          agentName={agentName}
          reconnects={stream.connects}
        />
        {switching && !starting && (
          <div
            data-testid="browser-switching"
            className="absolute inset-0 flex items-center justify-center bg-background"
          >
            <Spinner size={18} label="Switching tabs" />
          </div>
        )}
        {starting && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-background/80 px-6 text-center text-sm text-muted-foreground">
            <span className="flex items-center gap-3">
              <Spinner size={18} />
              Starting the agent's browser…
            </span>
            {browserStarting && slowStart && (
              <>
                <p>
                  The agent's machine is busy, so its browser is slow to start.
                </p>
                <Button variant="outline" onClick={restartBrowser}>
                  Restart browser
                </Button>
              </>
            )}
          </div>
        )}
        {stream.connection === "live" && stream.browser.state === "failed" && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-background/80 px-6 text-center">
            <Spinner size={18} />
            <p className="text-sm text-muted-foreground">
              {stream.browser.message ?? "The agent's browser did not start."}{" "}
              Retrying…
            </p>
            <Button variant="outline" onClick={restartBrowser}>
              Restart browser
            </Button>
          </div>
        )}
        {stream.connection === "unavailable" && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-background/80 px-6 text-center">
            <ErrorFilled size={24} className="text-danger" />
            <p className="text-sm text-muted-foreground">
              This agent's image has no browser display to show.
            </p>
          </div>
        )}
        {stream.connection === "disconnected" && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-background/80 px-6 text-center">
            <Spinner size={18} />
            <p className="text-sm text-muted-foreground">
              The connection to the agent's browser closed. Reconnecting…
            </p>
            <Button variant="outline" onClick={stream.reconnect}>
              Reconnect
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}
