import type { ConnectionView } from "api-server-api";

import { cn } from "@/lib/utils";

import { getBrand } from "../../../brand.js";
import {
  type ConnectionDetail,
  connectionDetail,
} from "../lib/connection-detail.js";
import {
  damActsAsItself,
  damActsAsYou,
  isDamConnection,
} from "../lib/dam-connection.js";

export function ConnectionRowDetail({
  connection,
  grantAccess,
  actsAsItself,
}: {
  connection: ConnectionView;
  grantAccess?: string;
  actsAsItself?: boolean;
}) {
  const detail = connectionDetail(connection);
  const held = isDamConnection(connection) ? actsAsItself : undefined;
  const account =
    held === undefined
      ? detail.account
      : held
        ? damActsAsItself(getBrand().name)
        : damActsAsYou(getBrand().name);
  const reach: ConnectionDetail["reach"] = grantAccess
    ? { text: grantAccess }
    : detail.reach;
  if (!account && !reach) return null;
  const dam = held === false;
  return (
    <p
      className={cn(
        "mt-0.5 break-words text-xs",
        dam ? "font-medium text-warning-fg" : "text-muted-foreground",
      )}
      title={[account, reach?.title ?? reach?.text].filter(Boolean).join(" · ")}
      data-testid={`catalog-connection-account-${connection.id}`}
    >
      {account}
      {account && reach && " · "}
      {reach && (
        <span data-testid={`connection-scope-${connection.id}`}>
          {reach.text}
        </span>
      )}
    </p>
  );
}
