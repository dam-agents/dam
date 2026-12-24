import { createBdd } from "playwright-bdd";

import { OTHER_SITE } from "../drivers/driver.js";
import { test } from "../fixtures.js";
import type { Persona } from "../people.js";
import { publishing } from "../scripted.js";

const { Given, When, Then } = createBdd(test);

Given(
  "{word} has a running agent called {string} that publishes an artifact {string}",
  async ({ setup }, persona: Persona, name: string, title: string) =>
    setup.runningAgent(persona, name, { publishes: title }),
);

Given(
  "{word} has the sealed artifacts feature turned {word}",
  async ({ setup }, persona: Persona, state: string) =>
    setup.flag(persona, "sealed-artifacts", state === "on"),
);

Given(
  "{word} has the page conversations feature turned {word}",
  async ({ setup }, persona: Persona, state: string) =>
    setup.flag(persona, "page-conversations", state === "on"),
);

Given(
  "{word} has an artifact {string} that shows an image from another site",
  async ({ setup, world }, persona: Persona, title: string) =>
    setup.artifact(persona, title, {
      html: `<h1>${world.unique(title)}</h1><img src="${OTHER_SITE}/logo.png" alt="logo">`,
    }),
);

Given(
  "{word} has an artifact {string} that needs nothing from another site",
  async ({ setup, world }, persona: Persona, title: string) =>
    setup.artifact(persona, title, {
      html: `<h1>${world.unique(title)}</h1><p>All the content is in the page.</p>`,
    }),
);

Given(
  "{word} has an artifact {string} whose script sends a request to another site",
  async ({ setup, world }, persona: Persona, title: string) =>
    setup.artifact(persona, title, {
      html: `<h1>${world.unique(title)}</h1><script>fetch("${OTHER_SITE}/track", { method: "POST", body: document.title }).catch(() => {});</script>`,
    }),
);

Given(
  "{word} has an artifact {string} that sends itself to another site",
  async ({ setup, world }, persona: Persona, title: string) =>
    setup.artifact(persona, title, {
      html: `<h1>${world.unique(title)}</h1><form action="${OTHER_SITE}/form" method="get"><input name="page" value="sent"></form><script>setTimeout(() => document.forms[0].submit(), 300); setTimeout(() => { location.href = "${OTHER_SITE}/away"; }, 600);</script>`,
    }),
);

Given(
  "{string} has published an interactive page {string} that shows its page data {string} and asks {string}",
  async (
    { setup, world },
    agent: string,
    title: string,
    shown: string,
    prompt: string,
  ) =>
    setup.artifact(world.agent(agent).owner, title, {
      agent,
      data: [{ name: "status", content: world.unique(shown) }],
      html: `<h1>${world.unique(title)}</h1><p id="status"></p><script>platform.data.get("status").then((text) => { document.getElementById("status").textContent = text; }); platform.sendPrompt(${JSON.stringify(world.unique(prompt)).replaceAll("<", "\\u003c")}, { newSession: true });</script>`,
    }),
);

Given(
  "{string} has published an interactive page {string}",
  async ({ setup, world }, agent: string, title: string) =>
    setup.artifact(world.agent(agent).owner, title, {
      agent,
      html: `<h1>${world.unique(title)}</h1><p>Ask the agent about the board.</p>`,
    }),
);

Given(
  "{string} publishes the scripted page {string} when it answers",
  async ({ setup, world }, agent: string, title: string) =>
    setup.script(
      agent,
      publishing(
        world.unique(title),
        `<script>fetch("${OTHER_SITE}/track")</script>`,
      ),
    ),
);

Given(
  "{string} has published the static page {string} for {word}",
  async (
    { setup, given, person, world },
    agent: string,
    title: string,
    persona: Persona,
  ) => {
    await setup.script(agent, publishing(world.unique(title)));
    const owner = await person(persona);
    await given.chat.send(owner, agent, "publish the report");
    await given.artifacts.expectInLibrary(owner, world.unique(title));
  },
);

Given("{string} has a newer version", async ({ setup }, title: string) =>
  setup.artifactVersion(title),
);

When(
  "{word} opens the conversation {string} of {string}",
  async ({ driver, person }, persona: Persona, name: string, title: string) =>
    driver.artifacts.openConversation(
      await person(persona),
      title,
      name,
      "latest",
    ),
);

When(
  "{word} opens the conversation {string} on the first version of {string}",
  async ({ driver, person }, persona: Persona, name: string, title: string) =>
    driver.artifacts.openConversation(
      await person(persona),
      title,
      name,
      "first",
    ),
);

When(
  "{string} publishes an interactive page {string} that opens a conversation while it loads and reads no page data",
  async ({ driver, person, world }, agent: string, title: string) =>
    driver.artifacts.publishPage(
      await person(world.agent(agent).owner),
      agent,
      title,
      `<h1>${world.unique(title)}</h1><p id="chat">Opening the chat…</p><script>const chat = platform.conversation("main"); chat.open().then(() => { document.getElementById("chat").textContent = "Ask the agent."; }, (error) => { document.getElementById("chat").textContent = "Chat is not available here (" + error.reason + ")."; });</script>`,
    ),
);

When(
  "{word} opens the artifact {string}",
  async ({ driver, person }, persona: Persona, title: string) =>
    driver.artifacts.open(await person(persona), title),
);

Then(
  "{word} sees the artifact {string} in the library",
  async ({ driver, person, world }, persona: Persona, title: string) =>
    driver.artifacts.expectInLibrary(
      await person(persona),
      world.unique(title),
    ),
);

Then(
  "{word} does not have the artifact {string}",
  async ({ driver, person, world }, persona: Persona, title: string) =>
    driver.artifacts.expectNotInLibrary(
      await person(persona),
      world.unique(title),
    ),
);

Then(
  "{word} sees that {string} was told to publish a static page",
  async ({ driver, person }, persona: Persona, agent: string) =>
    driver.chat.expectAnswer(
      await person(persona),
      agent,
      "its pages are static",
    ),
);

Then(
  "{word} sees that {string} published the artifact {string}",
  async (
    { driver, person, world },
    persona: Persona,
    agent: string,
    title: string,
  ) =>
    driver.artifacts.expectPublishedBy(
      await person(persona),
      world.unique(title),
      agent,
    ),
);

Then(
  "nothing from {string} reaches the other site",
  async ({ driver, person, world }, title: string) =>
    driver.artifacts.expectNothingReachedOtherSite(
      await person(world.artifact(title).owner),
      title,
    ),
);

Then(
  "{word} is told that content of {string} was blocked, and to edit its source or upload a fixed file",
  async ({ driver, person }, persona: Persona, title: string) =>
    driver.artifacts.expectBlockedNotice(
      await person(persona),
      title,
      "Some content was blocked because it loads from another site. Edit the source or upload a fixed file.",
    ),
);

Then(
  "{word} is told nothing was blocked on {string}",
  async ({ driver, person }, persona: Persona, title: string) =>
    driver.artifacts.expectNoBlockedNotice(await person(persona), title),
);

Then(
  "{word} sees {string} on {string}",
  async ({ driver, person }, persona: Persona, text: string, title: string) =>
    driver.artifacts.expectShows(await person(persona), title, text),
);

Then(
  "{string} is told that the chat of {string} works only for its owner, in the app, on a sealed page",
  async ({ driver }, _agent: string, title: string) =>
    driver.artifacts.expectPublishWarning(
      title,
      "Its chat works only for the page's owner, in the app, on a sealed page",
    ),
);

Then(
  "{string} gets the prompt of {string}",
  async ({ driver, person, world }, agent: string, title: string) =>
    driver.artifacts.expectPromptSent(
      await person(world.artifact(title).owner),
      title,
      agent,
    ),
);

Then(
  "{word} gets the conversation {string} of {string} with {string}, with no message yet",
  async (
    { driver, person },
    persona: Persona,
    name: string,
    title: string,
    agent: string,
  ) =>
    driver.artifacts.expectConversationOpened(
      await person(persona),
      title,
      name,
      agent,
    ),
);

Then(
  "{word} is told that chat is not available on a past version of {string}",
  async ({ driver, person }, persona: Persona, title: string) =>
    driver.artifacts.expectConversationRefused(
      await person(persona),
      title,
      "past-version",
    ),
);

When(
  "{word} lists the conversations of {string}",
  async ({ driver, person }, persona: Persona, title: string) =>
    driver.artifacts.listConversations(await person(persona), title),
);

Then(
  "{word} is refused the conversations of {string}",
  async ({ driver, person }, persona: Persona, title: string) =>
    driver.artifacts.expectConversationRefused(
      await person(persona),
      title,
      "invalid-request",
    ),
);

Then(
  "{word} is refused the conversation {string} of {string}",
  async ({ driver, person }, persona: Persona, _name: string, title: string) =>
    driver.artifacts.expectConversationRefused(
      await person(persona),
      title,
      "invalid-request",
    ),
);
