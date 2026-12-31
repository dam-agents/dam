import { Launch } from "@carbon/icons-react";
import { useCallback } from "react";

import { useStore } from "../../../store.js";
import {
  type ContentScope,
  useContentScope,
} from "../contexts/outside-content-context.js";
import { useOwnAppLink } from "../contexts/own-app-link-context.js";
import { asksBeforeOpening } from "../lib/outside-content.js";

function openInNewTab(address: string) {
  window.open(address, "_blank", "noopener,noreferrer");
}

function LeavingMessage({ address }: { address: string }) {
  const url = URL.canParse(address) ? new URL(address) : null;
  return (
    <span className="flex flex-col gap-2">
      <span>
        The agent wrote this link.{" "}
        {url?.host ? (
          <>
            It goes outside your organization, to{" "}
            <strong className="font-semibold text-foreground">
              {url.host}
            </strong>
            .
          </>
        ) : (
          "It goes outside your organization."
        )}{" "}
        An address can carry data, so read all of it before you open it.
      </span>
      <code className="max-h-48 overflow-auto rounded border border-border bg-muted px-2 py-1.5 font-mono text-2xs break-all whitespace-pre-wrap text-foreground select-all">
        {address}
      </code>
    </span>
  );
}

/* UNIT_BOUNDARY_DESCRIPTION: opens a link that an Agent wrote, from a reply, a chat form or a file preview. In held content a link that leaves the organization opens only after the person saw its whole address and agreed, so a click is their decision; the address is shown as the browser will request it, with nothing cut off. A link to one of a Restricted Agent's own Apps leaves nothing: it opens in that Agent's browser panel, with no question. The scope is the one the link is shown in, or the one given, for a link shown outside the Agent's content. */
export function useOpenAgentLink(
  scope?: ContentScope,
): (address: string) => void {
  const around = useContentScope();
  const { outside, insideHosts } = scope ?? around;
  const showConfirm = useStore((s) => s.showConfirm);
  const openOwnApp = useOwnAppLink();
  return useCallback(
    (address: string) => {
      const origin = window.location.origin;
      const full = URL.canParse(address, window.location.href)
        ? new URL(address, window.location.href).href
        : address;
      if (openOwnApp(full)) return;
      if (!asksBeforeOpening(outside, full, origin, insideHosts)) {
        openInNewTab(full);
        return;
      }
      void showConfirm(<LeavingMessage address={full} />, "Open this link?", {
        kind: "default",
        icon: Launch,
        confirmLabel: "Open link",
      }).then((ok) => {
        if (ok) openInNewTab(full);
      });
    },
    [outside, insideHosts, showConfirm, openOwnApp],
  );
}
