import { escapeLinkLabel, type ChannelBlock } from "./channel-blocks.js";

/**
 * UNIT_BOUNDARY_DESCRIPTION: The Home tab is the app's own page in Slack, drawn
 * for one person at a time: nothing there is a conversation, so nothing in it
 * opens one. It shows three states — a person this workspace has no link for
 * yet, who is offered the same sign-in the DM offers; a linked person, whose
 * agents and web-app pages it lists; and a page that could not be built, which
 * claims nothing and offers no way in.
 */

/* UNIT_BOUNDARY_DESCRIPTION: the one control the Home tab acts on. The page is
 * the only place it exists, so this id is what tells its click apart from a
 * message's button. */
export const HOME_DISCONNECT_ACTION = "platform-home-disconnect";

/* UNIT_BOUNDARY_DESCRIPTION: the same control on the page of a person whose link
 * is gone and whose DM a press of theirs already closed. It is a different id
 * because it promises a cleanup of bindings and never an unlink: a sign-in that
 * lands between the page and the click must not turn it into one. */
export const HOME_CLEANUP_ACTION = "platform-home-cleanup";

/* UNIT_BOUNDARY_DESCRIPTION: how many agents the page names before it stops and
 * points at the list instead, how much text one section may hold, and how much
 * a header holds: Slack refuses the whole page over any of these, and a long
 * name and an absolute URL each eat into the section's room. */
const AGENTS_SHOWN = 20;
const SECTION_CHARS = 2_800;
const HEADER_CHARS = 150;
const HEADER_FALLBACK = "Home";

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
      /* UNIT_BOUNDARY_DESCRIPTION: a person who closed this DM and never signed in
       * again still gets the control when a binding came back: their own press is
       * what lets them repeat it, and the welcome keeps the way back beside it. */
      canDisconnect?: boolean;
    }
  | {
      linked: {
        agents: { name: string; url: string }[];
        /* UNIT_BOUNDARY_DESCRIPTION: whether any Agent reaches the person's DM in
         * this workspace, which is the only thing Disconnect can close; without
         * it the control would close nothing. */
        canDisconnect?: boolean;
      };
    }
);

/* UNIT_BOUNDARY_DESCRIPTION: the install's brand as Slack may carry it. The
 * brand is configurable, and Slack refuses a header over 150 characters or an
 * empty one, so the name is cut by code points — never inside an emoji — and a
 * blank name gets a word of its own rather than an empty header. */
function boundedBrand(brandName: string): string {
  const cut = Array.from(brandName.trim()).slice(0, HEADER_CHARS).join("");
  return cut === "" ? HEADER_FALLBACK : cut;
}

function heading(brandName: string): ChannelBlock {
  return {
    type: "header",
    text: { type: "plain_text", text: boundedBrand(brandName) },
  };
}

function section(text: string): ChannelBlock {
  return { type: "section", text: { type: "mrkdwn", text } };
}

/* UNIT_BOUNDARY_DESCRIPTION: one agent's line cut to what a section can hold. A
 * name may be long enough to overflow a section on its own, and Slack refuses the
 * whole page over its limit, so the label is cut at a code-point boundary and its
 * link stays whole. An escape the cut ran into is dropped, so the label never
 * ends in half an entity. */
function boundRow(line: string): string {
  if (line.length <= SECTION_CHARS - 1) return line;
  const bar = line.indexOf("|");
  const head = bar >= 0 ? line.slice(0, bar + 1) : line.slice(0, 1);
  const room = SECTION_CHARS - head.length - 2;
  const label = Array.from(line.slice(bar + 1))
    .slice(0, Math.max(room, 1))
    .join("")
    .replace(/&[a-z#0-9]*$/i, "");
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
  "Once your assistant is connected, ask it anything in your direct message with the app: it answers there and sends your results there.",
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
          `Welcome to ${escapeLinkLabel(boundedBrand(brandName))}. Get started to sign in: ` +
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
        ...(args.canDisconnect === true
          ? [disconnectBlock(brandName, HOME_CLEANUP_ACTION)]
          : []),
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
      ...(linked.canDisconnect === true
        ? [disconnectBlock(brandName, HOME_DISCONNECT_ACTION)]
        : []),
    ],
  };
}

/* UNIT_BOUNDARY_DESCRIPTION: the one control that changes anything here. Slack
 * allows 300 characters for its confirmation and refuses the whole page over it,
 * so the text is fixed and short: no brand, no agent name, nothing that grows. */
function disconnectBlock(_brandName: string, actionId: string): ChannelBlock {
  return {
    type: "actions",
    elements: [
      {
        type: "button",
        action_id: actionId,
        text: { type: "plain_text", text: "Disconnect" },
        style: "danger",
        confirm: {
          title: { type: "plain_text", text: "Disconnect this DM?" },
          text: {
            type: "mrkdwn",
            text:
              "Your agents stop answering your direct message and your Slack account is unlinked here. " +
              "Agents in channels keep working. Press Get started in the DM to connect again.",
          },
          confirm: { type: "plain_text", text: "Disconnect" },
          deny: { type: "plain_text", text: "Keep it" },
        },
      },
    ],
  };
}

/* UNIT_BOUNDARY_DESCRIPTION: what the page falls back to when it could not be
 * built — an identity read, the agent list or the sign-in link failed. Slack keeps
 * the last page it drew, so leaving it alone would keep showing a list this read
 * no longer authorized; this one names no agent, links nothing and asks for no
 * sign-in. */
export function slackHomeUnavailableView(args: {
  brandName: string;
}): ChannelBlock {
  return {
    type: "home",
    blocks: [
      heading(args.brandName),
      section(
        "This page couldn't load, so nothing is shown here. " +
          "Open the Home tab again.",
      ),
    ],
  };
}
