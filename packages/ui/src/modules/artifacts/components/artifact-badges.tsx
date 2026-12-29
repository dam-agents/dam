import { Calendar, Flash } from "@carbon/icons-react";
import type { ArtifactKind, LibraryArtifact } from "api-server-api";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { HintTooltip, Tooltip } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

import { useAudience, useShareHint } from "../hooks/use-audience.js";
import { deletionState, deletionTooltip } from "../lib/format.js";
import { VISIBILITY_OPTIONS } from "./share-visibility-choice.js";

const KIND_PRESENTATION: Record<
  ArtifactKind,
  { label: string; variant: "accent" | "info" | "success" | "muted" }
> = {
  html: { label: "HTML", variant: "accent" },
  jsx: { label: "JSX", variant: "accent" },
  markdown: { label: "MD", variant: "info" },
  code: { label: "CODE", variant: "success" },
  text: { label: "TXT", variant: "muted" },
  binary: { label: "FILE", variant: "muted" },
};

export function ArtifactKindBadge({ kind }: { kind: ArtifactKind }) {
  const { label, variant } = KIND_PRESENTATION[kind];
  return (
    <Badge
      size="sm"
      variant={variant}
      className="min-w-[46px] justify-center tracking-wider"
    >
      {label}
    </Badge>
  );
}

export function ArtifactVisibilityButton({
  artifact,
  onShare,
}: {
  artifact: LibraryArtifact;
  onShare: () => void;
}) {
  const option = VISIBILITY_OPTIONS[artifact.visibility];
  const audience = useAudience(artifact);
  const label = `${option.label} — ${audience[artifact.visibility].toLowerCase()}`;
  const hint = useShareHint(artifact);
  const { Icon } = option;
  return (
    <Button
      variant="ghost"
      size="icon-sm"
      className="shrink-0"
      aria-haspopup="dialog"
      aria-label={label}
      tooltip={hint}
      onClick={onShare}
    >
      <Icon size={16} />
    </Button>
  );
}

export function ArtifactDeletionChip({
  expiresAt,
  className,
}: {
  expiresAt: string | null;
  className?: string;
}) {
  const deletion = deletionState(expiresAt);
  if (deletion.state === "never") return null;
  const hint = deletionTooltip(expiresAt);
  return (
    <HintTooltip
      label={hint}
      content={hint}
      className={cn(
        "shrink-0 gap-1 whitespace-nowrap",
        deletion.state === "expired" && "text-danger",
        deletion.state === "active" && deletion.soon && "text-warning",
        className,
      )}
    >
      <Calendar size={12} />
      {deletion.label}
    </HintTooltip>
  );
}

export function ArtifactInteractiveBadge() {
  return (
    <Tooltip content="This page can ask its agent to do something, so it can never be public. People you share it with can use its buttons too.">
      <span className="inline-flex">
        <Badge
          variant="accent"
          size="sm"
          className="h-4 gap-1 py-0 leading-none"
        >
          <Flash size={10} />
          Interactive
        </Badge>
      </span>
    </Tooltip>
  );
}

export function ArtifactIcon({
  icon,
  className,
}: {
  icon: string | null;
  className?: string;
}) {
  if (!icon) return null;
  return (
    <span
      aria-hidden
      className={cn("inline-block shrink-0 text-sm leading-none", className)}
    >
      {icon}
    </span>
  );
}
