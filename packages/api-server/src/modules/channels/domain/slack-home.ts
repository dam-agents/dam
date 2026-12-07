import { escapeLinkLabel, type ChannelBlock } from "./channel-blocks.js";

/**
 * UNIT_BOUNDARY_DESCRIPTION: The Home tab is the app's own page in Slack, drawn
 * for one person at a time: nothing there is a conversation, so nothing in it
 * opens one. It shows two states — a person this workspace has no link for yet,
 * who is offered the same sign-in the DM offers, and a linked person, whose
 * agents and web-app pages it lists.
 */

/* UNIT_BOUNDARY_DESCRIPTION: how many agents the page names before it stops and
 * points at the list instead, and how much text one section may hold: Slack
 * refuses the whole page over its limit, and a long name and an absolute URL
 * each eat into it. */
const AGENTS_SHOWN = 20;
const SECTION_CHARS = 2_800;

export type SlackHomeArgs = {
  brandName: string;
  /* UNIT_BOUNDARY_DESCRIPTION: the web app's agent list, for the tail the page
   * cuts off. */
  agentsUrl: string;
  settingsUrl: string;
  connectionsUrl: string;
} & (
  | {
      linked: null;
      getStartedUrl: string;
    }
  | {
      linked: {
        agents: { name: string; url: string }[];
      };
    }
);

function heading(brandName: string): ChannelBlock {
  return { type: "header", text: { type: "plain_text", text: brandName } };
}

function section(text: string): ChannelBlock {
  return { type: "section", text: { type: "mrkdwn", text } };
}

/* UNIT_BOUNDARY_DESCRIPTION: one agent's line cut to what a section can hold. A
 * name may be long enough to overflow a section on its own, and Slack refuses the
 * whole page over its limit, so the label is cut and its link stays whole. */
function boundRow(line: string): string {
  if (line.length <= SECTION_CHARS - 1) return line;
  const bar = line.indexOf("|");
  const head = bar >= 0 ? line.slice(0, bar + 1) : line.slice(0, 1);
  const room = SECTION_CHARS - head.length - 2;
  const label = line.slice(bar + 1, bar + 1 + Math.max(room, 1));
  return `${head}${label}…>`;
}

/* UNIT_BOUNDARY_DESCRIPTION: the agent lines, split across as many sections as
 * Slack's limit needs, so a person with twenty long names still gets a page
 * instead of a refusal. Everything that is not a line — the list's tail — stays
 * in one section of its own. */
function agentSections(
  agents: { name: string; url: string }[],
  agentsUrl: string,
): ChannelBlock[] {
  const shown = agents.slice(0, AGENTS_SHOWN);
  const lines = shown.map(
    (agent) => `• <${agent.url}|${escapeLinkLabel(agent.name)}>`,
  );
  const rest = agents.length - shown.length;
  if (rest > 0)
    lines.push(`…and ${rest} more in <${agentsUrl}|your agent list>.`);
  const sections: ChannelBlock[] = [];
  let current = "*Your agents*";
  for (const line of lines) {
    const bounded = boundRow(line);
    if (current !== "" && `${current}\n${bounded}`.length > SECTION_CHARS) {
      sections.push(section(current));
      current = bounded;
    } else current = `${current}\n${bounded}`;
  }
  if (current) sections.push(section(current));
  return sections;
}

const TIPS = [
  "Ask your assistant anything in your direct message with the app: it answers there and sends your results there.",
  "Change an agent, connect a channel or grant a connection in the web app, through the links below.",
  "Never send a password, token or key here. Connections and API keys are entered and made in the web app only.",
];

export function slackHomeView(args: SlackHomeArgs): ChannelBlock {
  const { brandName, agentsUrl, settingsUrl, connectionsUrl, linked } = args;

  if (!linked) {
    return {
      type: "home",
      blocks: [
        heading(brandName),
        section(
          `Welcome to ${escapeLinkLabel(brandName)}. Get started to sign in: ` +
            "your assistant then joins your direct message with the app, and " +
            "you can ask it anything there.",
        ),
        {
          type: "actions",
          elements: [
            {
              type: "button",
              action_id: "platform-link",
              text: { type: "plain_text", text: "Get started" },
              url: args.getStartedUrl,
              style: "primary",
            },
          ],
        },
      ],
    };
  }

  const agents = linked.agents;
  return {
    type: "home",
    blocks: [
      heading(brandName),
      ...(agents.length === 0
        ? [
            section(
              `You have no agents yet. <${agentsUrl}|Your agent list> in the web app is where one starts.`,
            ),
          ]
        : agentSections(agents, agentsUrl)),
      section(`*Getting started*\n${TIPS.map((tip) => `• ${tip}`).join("\n")}`),
      section(
        `*Web app* <${settingsUrl}|Settings> · <${connectionsUrl}|Connections>`,
      ),
    ],
  };
}
