/* UNIT_BOUNDARY_DESCRIPTION: what a Restricted Agent promises, in the words every surface that names one shows: the create menu, the confirmation, the starter kit choice and the mark on the Agent. */
export const RESTRICTED_AGENT_INSIDE = "inside your organization";

export const RESTRICTED_AGENT_POINTS = [
  "Runs internal models only",
  "Reaches sites outside your organization only with your approval",
  "Holds only the connections your organization allows for restricted agents",
  "Asks you before it writes through a tool, such as sending mail",
  "Talks with people only in your own Slack DM, and posts anywhere else only with your approval",
  "Anything it starts, such as a sub-agent, an App or a schedule, is restricted too",
] as const;

/* UNIT_BOUNDARY_DESCRIPTION: what a Restricted Agent may do in a messenger, in the words every surface that connects one shows, so the person learns what is possible before they choose, never from a refusal. Its owner talks to it only in their own Slack DM with the app; it is connected to no other conversation, and posts anywhere else only what its owner approved. */
export function restrictedSlackSummary(agentName: string) {
  return {
    title: `${agentName} talks only with you`,
    talk: "Talk to it in your own Slack DM with the app.",
    post: "Ask it, there or in the web app, to post in a channel the app is in: each post waits for your approval before it is sent. Posting needs no connected DM.",
    others:
      "Any other agent connected to that DM can read what it writes there, and may be less restricted. Keep it the only agent in the DM if that matters.",
    never:
      "It joins no channel or group DM, so nobody else can talk to it or let it read along.",
  };
}

export const RESTRICTED_ARTIFACT_NOT_PUBLIC =
  "This agent is restricted, so its artifacts can't be public. Share it with the people who need it: they sign in to open it.";

export const RESTRICTED_SLACK_ELSEWHERE =
  "Restricted agents talk only with you: in the web app, the CLI or your own Slack DM with the app. To have one post here, ask it in any of those: you approve each post.";

export const RESTRICTED_TELEGRAM =
  "Restricted agents don't use Telegram: nothing there waits for your approval before it is sent.";

export const RESTRICTED_WHISPERS =
  "Off for restricted agents: a whisper would let someone else talk to it.";

export const RESTRICTED_CONNECTIONS_NOTE =
  "Restricted agent is offered only the connections your organization allows, and asks you before any tool sends or changes something.";

/* UNIT_BOUNDARY_DESCRIPTION: where a Restricted Agent's App is seen and by whom, in the words every surface that lists, opens or would share one shows. Its pages run in the Agent's own browser, so the people who see them are the ones who share the Agent itself. */
export const RESTRICTED_APP_OPENS = "Opens in the agent's browser panel";

export const RESTRICTED_APP_AUDIENCE = "In the agent's browser";

export const RESTRICTED_APP_SHARING =
  "This agent is restricted, so its Apps open only in its browser panel, for you and the agent's editors. To let someone else see them, add that person as an editor of the agent.";
