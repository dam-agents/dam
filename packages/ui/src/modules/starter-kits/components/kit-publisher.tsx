import { CertificateCheck, Launch } from "@carbon/icons-react";
import type { StarterKitPublisher } from "api-server-api";
import { match } from "ts-pattern";

import { getBrand } from "../../../brand.js";

/**
 * UNIT_BOUNDARY_DESCRIPTION: The byline in the kit page's header that tells a
 * kit the platform team publishes from a kit a user published. The team's kit
 * names the install's brand beside a mark; a user's kit names that user and
 * links the user's page when the catalog entry gives one.
 */
export function KitPublisher({
  publisher,
}: {
  publisher: StarterKitPublisher;
}) {
  return (
    <p
      className="flex min-w-0 items-center gap-1 text-xs text-muted-foreground"
      data-testid="kit-publisher"
    >
      {match(publisher)
        .with({ kind: "team" }, () => (
          <>
            <CertificateCheck size={12} aria-hidden className="shrink-0" />
            By {getBrand().name}
          </>
        ))
        .with({ kind: "user" }, (user) => (
          <UserByline name={user.name} href={user.url} />
        ))
        .exhaustive()}
    </p>
  );
}

function UserByline({ name, href }: { name: string; href?: string }) {
  return (
    <span className="truncate">
      By{" "}
      {href ? (
        <a
          href={href}
          target="_blank"
          rel="noreferrer"
          className="inline-flex items-center gap-0.5 text-foreground underline underline-offset-2"
        >
          {name}
          <Launch size={12} aria-hidden />
        </a>
      ) : (
        name
      )}
    </span>
  );
}
