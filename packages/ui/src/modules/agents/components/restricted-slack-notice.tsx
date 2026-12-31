import { Locked } from "@carbon/icons-react";

import { Callout } from "@/components/ui/callout";

import { getBrand } from "../../../brand.js";
import { restrictedSlackSummary } from "../lib/restricted-agent-copy.js";
import { withCommandChips } from "./bind/command-chip.js";

/**
 * UNIT_BOUNDARY_DESCRIPTION: what a Restricted Agent can do in Slack, said where its Slack conversations are connected, before the person picks anything: where they talk to it, that elsewhere it only posts and they approve each post, and why nobody else reaches it. `howToTalk` adds how to open that DM, for a surface that cannot connect one itself.
 */
export function RestrictedSlackNotice({
  agentName,
  howToTalk = false,
  className,
}: {
  agentName: string;
  howToTalk?: boolean;
  className?: string;
}) {
  const brand = getBrand();
  const copy = restrictedSlackSummary(agentName);
  return (
    <Callout
      tone="info"
      size="sm"
      className={className}
      data-testid="restricted-slack-notice"
    >
      <p className="flex items-center gap-1.5 text-sm font-medium text-foreground">
        <Locked size={14} aria-hidden />
        {copy.title}
      </p>
      <ul className="mt-1.5 flex list-disc flex-col gap-1 pl-5 text-sm text-muted-foreground">
        <li>
          {copy.talk}
          {howToTalk &&
            withCommandChips(
              ` Open that DM in Slack and run \`/${brand.short} bind\`.`,
            )}
        </li>
        <li>{copy.post}</li>
        <li>{copy.others}</li>
        <li>{copy.never}</li>
      </ul>
    </Callout>
  );
}
