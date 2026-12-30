/**
 * UNIT_BOUNDARY_DESCRIPTION: Keeps two writers of one artifact from
 * replacing each other's work without knowing it. Every publish is a whole
 * new version, so a writer that never saw the newest one would drop what it
 * changed. An Agent therefore names the version it started from when the
 * newest one was written by someone else, and is refused when a newer one
 * exists. An Agent that wrote the newest version itself may publish without
 * naming one, so a report only one Agent writes needs nothing new. A version
 * stored without its Agent's id was written by the artifact's own Agent.
 */
export interface NewestVersion {
  version: number;
  author: string | null;
  authorAgentId: string | null;
}

export type BaseRefusal = "unnamed" | "outdated";

export function writerOf(
  newest: NewestVersion,
  artifactAgentId: string | null,
): string | null {
  if (newest.author !== "agent") return null;
  return newest.authorAgentId ?? artifactAgentId;
}

export function refusedBase(input: {
  newest: NewestVersion;
  artifactAgentId: string | null;
  writerAgentId: string;
  base: number | undefined;
}): BaseRefusal | null {
  const { newest, base } = input;
  if (base !== undefined) return base === newest.version ? null : "outdated";
  return writerOf(newest, input.artifactAgentId) === input.writerAgentId
    ? null
    : "unnamed";
}

export function baseRefusalMessage(
  artifactId: string,
  newest: NewestVersion,
  writerName: string,
): string {
  const v = String(newest.version);
  return `Version ${v} of this artifact was published by ${writerName}, and this change does not start from it. Download it with \`dam artifact download ${artifactId}\`, make your change to that file, and publish it with \`dam artifact update ${artifactId} <file> --base-version ${v}\`.`;
}
