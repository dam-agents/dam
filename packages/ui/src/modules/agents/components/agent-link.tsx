import type { KeyboardEvent, ReactNode } from "react";

import { externalLinkProps } from "@/lib/external-link";

import { useOutsideContent } from "../contexts/outside-content-context.js";
import { useOpenAgentLink } from "../hooks/use-open-agent-link.js";

/* UNIT_BOUNDARY_DESCRIPTION: a link an Agent wrote. In held content it carries no address of its own, so no way the browser follows a link, a middle click, the context menu or a drag, gets past the question the opener asks. */
export function AgentLink({
  href,
  children,
  className,
  title,
}: {
  href: string | undefined;
  children: ReactNode;
  className?: string;
  title?: string;
}) {
  const outside = useOutsideContent();
  const open = useOpenAgentLink();
  if (outside === "allowed" || !href)
    return (
      <a href={href} className={className} title={title} {...externalLinkProps}>
        {children}
      </a>
    );
  return (
    <a
      role="link"
      tabIndex={0}
      className={className ?? "cursor-pointer"}
      title={title}
      onClick={() => open(href)}
      onKeyDown={(event: KeyboardEvent) => {
        if (event.key === "Enter") open(href);
      }}
    >
      {children}
    </a>
  );
}
