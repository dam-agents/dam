const GITHUB_USER_TOKEN_TEMPLATE_IDS = new Set(["github", "github-enterprise"]);

export function supportsGitHubUserTokenScope(templateId: string): boolean {
  return GITHUB_USER_TOKEN_TEMPLATE_IDS.has(templateId);
}

export function gitHubUserTokenApiBase(host: string | undefined): string {
  return host && host !== "github.com"
    ? `https://api.${host}`
    : "https://api.github.com";
}

export function earliestExpiry(
  a: number | undefined,
  b: number | undefined,
): number | undefined {
  if (a === undefined) return b;
  if (b === undefined) return a;
  return Math.min(a, b);
}
