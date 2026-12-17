import { expect } from "@playwright/test";
import { createBdd } from "playwright-bdd";

import { test } from "../fixtures.js";
import type { Persona } from "../people.js";
import type { World } from "../world.js";

const { Given, When, Then } = createBdd(test);

const inScript = (text: string) =>
  JSON.stringify(text).replaceAll("<", "\\u003c");

/** UNIT_BOUNDARY_DESCRIPTION: the smallest chat a page draws with its conversation "main": each message as one line under its speaker, each step as a line with its title and status, the turn's state, a Send and a Stop, and the reason when chat is not available. It reads no page data, as a page whose only call at load is its conversation's open. */
function chatPage(world: World, title: string): string {
  return `<h1>${world.unique(title)}</h1>
<ol id="chat"></ol>
<p id="state"></p>
<p id="unavailable"></p>
<form id="say"><input name="text" aria-label="Message"><button type="submit">Send</button></form>
<button id="stop" type="button">Stop</button>
<script>
const chat = platform.conversation(${inScript("main")});
const list = document.getElementById("chat");
const lines = new Map();
const line = (key) => {
  let li = lines.get(key);
  if (!li) { li = document.createElement("li"); lines.set(key, li); list.append(li); }
  return li;
};
const message = (m) => { line("m:" + m.id).textContent = (m.role === "user" ? "Owner: " : "Agent: ") + m.text; };
const step = (s) => { line("s:" + s.id).textContent = "Step: " + s.title + " (" + s.status + ")"; };
const state = (s) => { document.getElementById("state").textContent = "State: " + s; };
chat.on("message", message);
chat.on("step", step);
chat.on("state", state);
chat.open().then((view) => {
  view.messages.forEach(message);
  view.steps.forEach(step);
  state(view.state);
}, (err) => { document.getElementById("unavailable").textContent = "Chat is not available: " + err.reason; });
document.getElementById("say").addEventListener("submit", (event) => {
  event.preventDefault();
  const text = event.target.elements.text.value;
  event.target.reset();
  chat.send(text).catch((err) => { document.getElementById("unavailable").textContent = "Not sent: " + err.reason; });
});
document.getElementById("stop").addEventListener("click", () => { chat.stop(); });
</script>`;
}

Given(
  "{string} has published a chat page {string}",
  async ({ setup, world }, agent: string, title: string) =>
    setup.chatPage(agent, title, chatPage(world, title)),
);

Given(
  "{word} has named {word} a viewer of {string}",
  async ({ setup }, _owner: Persona, viewer: Persona, title: string) =>
    setup.share(title, viewer),
);

Given(
  "{word} has made {string} public",
  async ({ setup }, _owner: Persona, title: string) =>
    setup.share(title, "public"),
);

Given(
  "{string} answers {string} after a step {string} that read {string}",
  async (
    { setup, world },
    agent: string,
    answer: string,
    stepTitle: string,
    read: string,
  ) =>
    setup.reply(agent, [
      {
        update: {
          sessionUpdate: "tool_call",
          toolCallId: "read-1",
          title: world.unique(stepTitle),
          kind: "read",
          status: "in_progress",
          rawInput: { path: world.unique(read) },
        },
      },
      {
        delayMs: 500,
        update: {
          sessionUpdate: "tool_call_update",
          toolCallId: "read-1",
          status: "completed",
          content: [
            {
              type: "content",
              content: { type: "text", text: world.unique(read) },
            },
          ],
          rawOutput: { text: world.unique(read) },
        },
      },
      {
        update: {
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: world.unique(answer) },
        },
      },
    ]),
);

Given(
  "{word} has sent {string} from {string} and read the answer {string}",
  async (
    { setup, world },
    _persona: Persona,
    text: string,
    title: string,
    answer: string,
  ) => {
    const reply = await setup.pageMessage(title, world.unique(text));
    expect(reply).toContain(world.unique(answer));
  },
);

When(
  "{word} opens the share link of {string}",
  async ({ driver, person }, persona: Persona, title: string) =>
    driver.artifacts.openShareLink(await person(persona), title, true),
);

When(
  "{word} opens the share link of {string} without signing in",
  async ({ driver, person }, persona: Persona, title: string) =>
    driver.artifacts.openShareLink(await person(persona), title, false),
);

When(
  "{word} sends {string} from {string}",
  async ({ driver, person }, persona: Persona, text: string, title: string) => {
    const someone = await person(persona);
    await driver.artifacts.open(someone, title);
    await driver.artifacts.sendFromPage(someone, title, text);
  },
);

When(
  "{word} sends {string} from {string} beside her chat with {string}",
  async (
    { driver, person },
    persona: Persona,
    text: string,
    title: string,
    agent: string,
  ) => {
    const someone = await person(persona);
    await driver.artifacts.openBesideChat(someone, title, agent);
    await driver.artifacts.sendFromPage(someone, title, text);
  },
);

When(
  "{word} sends from {string} a message whose reply needs her approval",
  async ({ driver, person }, persona: Persona, title: string) => {
    const someone = await person(persona);
    await driver.artifacts.open(someone, title);
    await driver.artifacts.sendFromPage(someone, title, "__ASK__ Bash", true);
  },
);

Then(
  "{word} reads {string} in the chat of {string}",
  async (
    { driver, person, world },
    persona: Persona,
    text: string,
    title: string,
  ) =>
    driver.artifacts.expectChatReads(await person(persona), title, [
      `Agent: ${world.unique(text)}`,
    ]),
);

Then(
  "{word} reads her {string} and the answer {string} in the chat of {string}",
  async (
    { driver, person, world },
    persona: Persona,
    said: string,
    answer: string,
    title: string,
  ) =>
    driver.artifacts.expectChatReads(await person(persona), title, [
      `Owner: ${world.unique(said)}`,
      `Agent: ${world.unique(answer)}`,
    ]),
);

Then(
  "{word} reads the step {string} done and the answer {string} in the chat of {string}",
  async (
    { driver, person, world },
    persona: Persona,
    stepTitle: string,
    answer: string,
    title: string,
  ) =>
    driver.artifacts.expectChatReads(await person(persona), title, [
      `Step: ${world.unique(stepTitle)} (done)`,
      `Agent: ${world.unique(answer)}`,
    ]),
);

Then(
  "the chat of {string} never shows {string}",
  async ({ driver, person, world }, title: string, text: string) =>
    driver.artifacts.expectChatWithout(
      await person(world.artifact(title).owner),
      title,
      world.unique(text),
    ),
);

Then(
  "the chat beside {string} does not show {string}",
  async ({ driver, person, world }, title: string, text: string) =>
    driver.artifacts.expectChatBesideWithout(
      await person(world.artifact(title).owner),
      world.unique(text),
    ),
);

Then(
  "{word} is told on {string} that the reply waits for her approval",
  async ({ driver, person }, persona: Persona, title: string) =>
    driver.artifacts.expectChatReads(await person(persona), title, [
      "State: waiting-approval",
    ]),
);

Then(
  "{word} is told beside {string} that the agent waits for her approval, with a way to its session",
  async ({ driver, person }, persona: Persona, title: string) =>
    driver.artifacts.expectApprovalNotice(await person(persona), title),
);

Then(
  "{word} is told at once that chat on {string} needs a sealed page",
  async ({ driver, person }, persona: Persona, title: string) =>
    driver.artifacts.expectChatUnavailable(
      await person(persona),
      title,
      "not-sealed",
    ),
);

Then(
  "{word} is told at once that chat on {string} is turned off for her",
  async ({ driver, person }, persona: Persona, title: string) =>
    driver.artifacts.expectChatUnavailable(
      await person(persona),
      title,
      "feature-off",
    ),
);

Then(
  "{word} is told on {string} at once that chat is not available on a share link",
  async ({ driver, person }, persona: Persona, title: string) =>
    driver.artifacts.expectChatUnavailable(
      await person(persona),
      title,
      "share-link",
    ),
);

Then(
  "{word} is told on {string} at once that chat is not available in a snapshot",
  async ({ driver, person }, persona: Persona, title: string) =>
    driver.artifacts.expectChatUnavailable(
      await person(persona),
      title,
      "snapshot",
    ),
);
