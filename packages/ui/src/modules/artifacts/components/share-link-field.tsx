import { Checkmark, Copy, Warning } from "@carbon/icons-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useCopy } from "@/hooks/use-copy";

import { toastCopyOutcome } from "../lib/share-link.js";

const SHOWN = {
  idle: { label: "Copy link", Icon: Copy },
  copied: { label: "Copied", Icon: Checkmark },
  failed: { label: "Couldn't copy", Icon: Warning },
} as const;

/**
 * UNIT_BOUNDARY_DESCRIPTION: The share link in the Share dialog, with a labelled
 * Copy link button. The button is the dialog's primary action while there is
 * nothing to save; with unsaved changes it steps back, so that Save leads and
 * nobody sends a link before the access they chose is in place.
 */
export function ShareLinkField({
  url,
  primary,
}: {
  url: string;
  primary: boolean;
}) {
  const { copy, state } = useCopy();
  const { label, Icon } = SHOWN[state];
  return (
    <div className="flex min-w-0 items-center gap-2">
      <Input
        readOnly
        aria-label="Share link"
        value={url}
        size="sm"
        variant="monospace"
        onFocus={(e) => e.currentTarget.select()}
      />
      <Button
        type="button"
        variant={primary ? "default" : "outline"}
        size="sm"
        className="min-w-28 shrink-0"
        onClick={() => void copy(url).then(toastCopyOutcome)}
      >
        <Icon size={14} />
        {label}
      </Button>
    </div>
  );
}
