import type { ReactNode } from "react";

import { useOutsideContent } from "../contexts/outside-content-context.js";
import { loadsBySelf } from "../lib/outside-content.js";
import { AgentLink } from "./agent-link.js";

const KIND_LABEL = { image: "Image", video: "Video", audio: "Audio" } as const;

/* UNIT_BOUNDARY_DESCRIPTION: an image or a media file an Agent named by its address. The browser fetches such an address as soon as it shows, and the address can carry data, so in held content an outside address is shown as a link the person may follow, never loaded. */
export function AgentMedia({
  kind,
  address,
  label,
  children,
}: {
  kind: keyof typeof KIND_LABEL;
  address: string;
  label?: string;
  children: ReactNode;
}) {
  const outside = useOutsideContent();
  if (loadsBySelf(outside, address, window.location.origin)) return children;
  return (
    <span className="not-prose inline-flex max-w-full items-baseline gap-1.5 text-sm">
      <span className="shrink-0 text-muted-foreground">
        {KIND_LABEL[kind]}:
      </span>
      <AgentLink
        href={address}
        className="cursor-pointer truncate text-foreground underline underline-offset-2"
      >
        {label?.trim() || address}
      </AgentLink>
    </span>
  );
}
