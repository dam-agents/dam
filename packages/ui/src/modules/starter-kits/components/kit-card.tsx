import { Launch } from "@carbon/icons-react";
import type {
  ConnectionTemplateView,
  StarterKitPublisher,
  StarterKitView,
} from "api-server-api";

import { ownerInitials } from "../../agents/lib/owner-initials.js";
import { ConnectionIcon } from "../../connections/components/connection-icon.js";
import { requiredConnectionTags } from "../lib/catalog-cards.js";

type KitAuthor = Extract<StarterKitPublisher, { kind: "user" }>;

/**
 * UNIT_BOUNDARY_DESCRIPTION: One catalog card: the kit's name, its short
 * description and one tag per connection the kit cannot run without; a kit a
 * user published also names that user. The name is the card's one control and
 * its hit area covers the card, so the author's link can sit on the card
 * without nesting one control in another.
 */
export function KitCard({
  kit,
  templates,
  templateById,
  onOpen,
}: {
  kit: StarterKitView;
  templates: readonly ConnectionTemplateView[];
  templateById: ReadonlyMap<string, ConnectionTemplateView>;
  onOpen: () => void;
}) {
  const tags = requiredConnectionTags(kit, templates, templateById);
  const author = kit.publisher?.kind === "user" ? kit.publisher : undefined;
  return (
    <div className="relative flex min-h-[168px] flex-col gap-2 rounded-lg border border-border bg-card p-4 transition-colors hover:bg-muted/40">
      <h4 className="text-base font-semibold leading-[1.4] text-foreground">
        <button
          type="button"
          onClick={onOpen}
          data-testid={`starter-kit-card-${kit.id}`}
          className="text-left after:absolute after:inset-0 after:rounded-lg focus-visible:outline-hidden focus-visible:after:outline-2 focus-visible:after:outline-offset-2 focus-visible:after:outline-accent"
        >
          {kit.name}
        </button>
      </h4>
      <p className="line-clamp-2 text-sm leading-[1.4] text-muted-foreground">
        {kit.tagline ?? kit.description}
      </p>
      {(author || tags.length > 0) && (
        <div className="mt-auto flex flex-col gap-2">
          {author && <KitCardAuthor author={author} />}
          {tags.length > 0 && (
            <ul
              aria-label="Required connections"
              className="flex flex-wrap gap-1.5"
            >
              {tags.map((tag) => (
                <li
                  key={tag.key}
                  className="flex items-center gap-1.5 rounded-full border border-border bg-card py-[3px] pl-2 pr-2.5 text-xs text-foreground"
                >
                  {tag.iconSlug && (
                    <ConnectionIcon iconSlug={tag.iconSlug} alt="" size={14} />
                  )}
                  {tag.label}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}

function KitCardAuthor({ author }: { author: KitAuthor }) {
  return (
    <p className="flex min-w-0 items-center gap-1.5 text-xs text-foreground">
      <span
        aria-hidden="true"
        className="flex size-4 shrink-0 items-center justify-center rounded-full bg-callout-border text-[7px] font-semibold"
      >
        {ownerInitials(author.name)}
      </span>
      {author.url ? (
        <a
          href={author.url}
          target="_blank"
          rel="noreferrer"
          className="group/author relative z-content inline-flex min-w-0 items-center gap-0.5 underline-offset-2 hover:underline focus-visible:underline"
        >
          <span className="truncate">{author.name}</span>
          <Launch
            size={12}
            aria-hidden
            className="shrink-0 opacity-0 group-hover/author:opacity-100 group-focus-visible/author:opacity-100"
          />
        </a>
      ) : (
        <span className="truncate">{author.name}</span>
      )}
    </p>
  );
}
