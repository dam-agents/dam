import { useId, useState } from "react";

import { Button } from "@/components/ui/button";

const SHORT = 240;

// UNIT_BOUNDARY_DESCRIPTION: the Agent's description at the top of its tool access dialog, read-only, for reference while the owner sets its rules: a region titled "This agent's description", cut to its first lines with "Show more" when it is long.
export function AgentDescription({ description }: { description: string }) {
  const titleId = useId();
  const long = description.length > SHORT;
  const [open, setOpen] = useState(false);
  return (
    <section
      aria-labelledby={titleId}
      className="rounded-lg border border-border px-3 py-2.5"
      data-testid="grant-tool-access-description"
    >
      <h3 id={titleId} className="mb-1 text-sm font-semibold text-foreground">
        This agent's description
      </h3>
      <p
        className="whitespace-pre-line break-words text-xs text-muted-foreground"
        data-testid="grant-tool-access-description-text"
      >
        {long && !open
          ? `${description.slice(0, SHORT).trimEnd()}…`
          : description}
      </p>
      {long && (
        <Button
          variant="link"
          size="inline"
          tone="muted"
          className="mt-1 text-xs"
          aria-expanded={open}
          onClick={() => setOpen((was) => !was)}
          data-testid="grant-tool-access-description-toggle"
        >
          {open ? "Show less" : "Show more"}
        </Button>
      )}
    </section>
  );
}
