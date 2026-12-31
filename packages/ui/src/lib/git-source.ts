export function repoSlug(gitUrl: string): string {
  return gitUrl
    .replace(/^https?:\/\//, "")
    .replace(/\/$/, "")
    .replace(/\.git$/, "");
}

export function orgRepo(gitUrl: string): string {
  return repoSlug(gitUrl).replace(/^[^/]+\//, "");
}

function isKnownGitHost(gitUrl: string): boolean {
  return /(github|gitlab|bitbucket)/i.test(gitUrl);
}

const COMMIT = /^[0-9a-f]{7,64}$/i;
const PATH_SEGMENT = /^(?!\.{1,2}$)[\w.@+ -]+$/;

/* UNIT_BOUNDARY_DESCRIPTION: a version or a path of a skill can come from an Agent, and a link built from it must stay inside the repository it names. So a version is a commit and a path has no segment that climbs out or carries a query; anything else gives no link. */
export function gitBlobUrl(
  gitUrl: string,
  ref: string,
  filePath: string,
): string | null {
  if (!isKnownGitHost(gitUrl) || !COMMIT.test(ref)) return null;
  const segments = filePath.split("/");
  if (!segments.every((segment) => PATH_SEGMENT.test(segment))) return null;
  return `https://${repoSlug(gitUrl)}/blob/${ref}/${segments.map(encodeURIComponent).join("/")}`;
}

export function gitCompareUrl(
  gitUrl: string,
  from: string,
  to: string,
): string | null {
  if (!isKnownGitHost(gitUrl) || !COMMIT.test(from) || !COMMIT.test(to))
    return null;
  return `https://${repoSlug(gitUrl)}/compare/${from}...${to}`;
}
