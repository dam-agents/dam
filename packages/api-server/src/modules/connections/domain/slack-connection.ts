import type { Connection } from "api-server-api";

export const SLACK_TEMPLATE_ID = "slack";

const SLACK_DOMAIN = "slack.com";

function isSlackHost(host: string): boolean {
  const name = host.toLowerCase().split(":")[0]!;
  return name === SLACK_DOMAIN || name.endsWith(`.${SLACK_DOMAIN}`);
}

function urlHost(url: string): string | null {
  try {
    return new URL(url).hostname;
  } catch {
    return null;
  }
}

/* UNIT_BOUNDARY_DESCRIPTION: whether a Connection reaches Slack: the Slack Account, or any Connection that sends a credential to, signs a request for, or names an MCP server on slack.com or a host under it, such as a header-only bot token. */
export function isSlackConnection(connection: Connection): boolean {
  if (connection.templateId === SLACK_TEMPLATE_ID) return true;
  return connection.contributions.some((contribution) => {
    if (
      contribution.kind === "egress-inject" ||
      contribution.kind === "egress-sign"
    )
      return isSlackHost(contribution.host);
    if (contribution.kind === "mcp-entry") {
      const host = urlHost(contribution.url);
      return host !== null && isSlackHost(host);
    }
    return false;
  });
}
