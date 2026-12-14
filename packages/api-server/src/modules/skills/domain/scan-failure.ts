import type { SourcePathReason } from "agent-runtime-api";
import type { ScanFailure, ScanFailureCode } from "api-server-api";

const COPY: Record<ScanFailureCode, Omit<ScanFailure, "code">> = {
  needs_github_connection: {
    title: "Can't load skills from this source",
    detail:
      "The repository may be private or the URL may not be valid. " +
      "Add a GitHub connection or check the URL, then re-scan.",
  },
  needs_sandbox: {
    title: "This source needs a sandbox to scan it",
    detail:
      "The repository isn't public, so reading it requires a running sandbox's GitHub connection.",
  },
  repo_unreachable: {
    title: "Can't load skills from this source",
    detail:
      "Your GitHub connection may not have access to this repository, or the URL may not be valid. " +
      "Grant your GitHub connection access to it or check the URL, then re-scan.",
  },
  agent_unreachable: {
    title: "Couldn't reach this sandbox",
    detail:
      "The sandbox couldn't be reached to scan this source. Try re-scanning in a moment.",
  },
  source_path_not_found: {
    title: "This source's path isn't in the repository",
    detail:
      "Remove the source and add it again with the correct path, or with none.",
  },
  source_path_empty: {
    title: "No skills under this source's path",
    detail:
      "Skills are found one level below the path. " +
      "Remove the source and add it again with the correct path, or with none.",
  },
  source_too_large: {
    title: "This source is too large to scan",
    detail:
      "The whole repository archive is read to scan a source, and this one is past a limit: 50 MB downloaded, 200 MB unpacked, 20,000 entries, more read across nested skills than the unpacked limit, or far more expanded than downloaded. Use a smaller repository.",
  },
  source_has_links: {
    title: "This source has a linked file",
    detail:
      "A skill's SKILL.md, or another file in the repository archive, is a link to another file, and a scan reads no links. " +
      "Replace the link with a regular file, then re-scan.",
  },
  other: {
    title: "Can't load skills from this source",
    detail:
      "Something went wrong reading this repository. Try re-scanning in a moment.",
  },
};

export function scanFailure(
  code: ScanFailureCode,
  override?: Partial<Omit<ScanFailure, "code">>,
): ScanFailure {
  return { code, ...COPY[code], ...override };
}

export function sourcePathFailure(
  reason: SourcePathReason,
  ctx: { path: string; version?: string },
): ScanFailure {
  const code =
    reason === "path-missing" ? "source_path_not_found" : "source_path_empty";
  const at = ctx.version ? ` at commit ${ctx.version.slice(0, 7)}` : "";
  const where = `the repository${at}`;
  const verdict =
    reason === "path-missing"
      ? `The path ${JSON.stringify(ctx.path)} isn't a directory in ${where}.`
      : `The path ${JSON.stringify(ctx.path)} is a directory in ${where}, but holds no skill.`;
  return scanFailure(code, { detail: `${verdict} ${COPY[code].detail}` });
}

export function scanFailureMessage(failure: ScanFailure): string {
  const title = /[.!?]$/.test(failure.title)
    ? failure.title
    : `${failure.title}.`;
  return `${title} ${failure.detail}`;
}
