import type { ApprovalView } from "api-server-api";

import { ArgumentsBlock } from "./arguments-block.js";

function formatBytes(bytes: number): string {
  return bytes < 1024 ? `${bytes} B` : `${(bytes / 1024).toFixed(1)} KiB`;
}

// UNIT_BOUNDARY_DESCRIPTION: what a held request of a Restricted Agent carries, for its owner to read before answering: every header the agent sent and the whole body. Nothing is shown for an approval that carries no content, which every other egress approval is, and an answered one, whose content the server no longer keeps.
export function EgressRequestContent({
  approval,
  className,
}: {
  approval: ApprovalView;
  className?: string;
}) {
  const content =
    approval.payload.kind === "ext_authz"
      ? approval.payload.content
      : undefined;
  if (!content) return null;
  const { headers, body, bodyBytes } = content;
  return (
    <div
      data-testid="egress-request-content"
      className={["flex flex-col gap-2", className].filter(Boolean).join(" ")}
    >
      <div>
        <p className="mb-1 text-xs font-medium text-muted-foreground">
          Headers
        </p>
        <ArgumentsBlock
          text={
            headers.length === 0
              ? "(none)"
              : headers.map(([name, value]) => `${name}: ${value}`).join("\n")
          }
        />
      </div>
      <div>
        <p className="mb-1 text-xs font-medium text-muted-foreground">
          {body === null ? "Body" : `Body · ${formatBytes(bodyBytes)}`}
        </p>
        <ArgumentsBlock
          text={
            body === null
              ? "(empty)"
              : "text" in body
                ? body.text
                : `Not text. As base64:\n${body.base64}`
          }
        />
      </div>
      <p className="text-xs text-muted-foreground">
        This is everything the request sends. Your answer covers this request
        only.
      </p>
    </div>
  );
}
