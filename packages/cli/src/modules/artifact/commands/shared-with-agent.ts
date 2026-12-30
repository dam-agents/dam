import type { SharedArtifact } from "api-server-api";
import { printable } from "../../shared/printable.js";
import { trpcCall } from "../../shared/trpc/classify.js";
import { exitOnServiceError } from "../../shared/trpc/print.js";
import type { TrpcClient } from "../../shared/trpc/trpc-client.js";

/**
 * UNIT_BOUNDARY_DESCRIPTION: the artifact an id names when another agent's
 * owner shared it with the Agent the CLI runs in, else null, and the command
 * goes on with the Agent's own artifacts. It is asked first and only in an
 * agent's sandbox: asking for it as an own artifact would be refused and
 * recorded as a refusal, and a person has no artifacts shared with an agent.
 */
export async function sharedWithThisAgent(
  trpc: TrpcClient,
  host: string,
  id: string,
): Promise<SharedArtifact | null> {
  if (!process.env.PLATFORM_AGENT_ID?.trim()) return null;
  const found = await trpcCall(() => trpc.sharedArtifacts.get.query({ id }));
  exitOnServiceError(found, host);
  return found.value;
}

/* UNIT_BOUNDARY_DESCRIPTION: whom a shared artifact comes from: the agent that made it and the person that agent belongs to, as far as each is known. */
export function sharedBy(artifact: SharedArtifact): string {
  const from = [artifact.agentName, artifact.ownerName].filter(
    (name) => name !== null,
  );
  return from.length === 0 ? "someone" : printable(from.join(", "));
}

export function describeShared(artifact: SharedArtifact): string {
  return `${[
    `${artifact.icon ? `${artifact.icon} ` : ""}${printable(artifact.title)}`,
    ...(artifact.description
      ? [`description: ${printable(artifact.description)}`]
      : []),
    `id: ${artifact.id}`,
    `shared with you by: ${sharedBy(artifact)}`,
    `you may: ${artifact.canEdit ? "read it and publish new versions" : "read it"}`,
    `kind: ${artifact.kind}${artifact.interactive ? " (interactive)" : ""}`,
    `file: ${printable(artifact.fileName)} (${String(artifact.sizeBytes)} bytes)`,
    `version: ${String(artifact.version)}`,
    `oldest version you can read: ${String(artifact.fromVersion)}`,
  ].join("\n")}\n`;
}
