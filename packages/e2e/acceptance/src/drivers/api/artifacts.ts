import { expect, test } from "@playwright/test";
import type { LibraryArtifact } from "api-server-api";

import { attempt } from "../../keys.js";
import type { Person } from "../../people.js";
import type { World } from "../../world.js";
import type { ArtifactsDriver } from "../driver.js";

export function apiArtifacts(world: World): ArtifactsDriver {
  const library = async (person: Person) => {
    const items = (await person.api.artifactLibrary.list.query()).map((a) => ({
      title: a.title,
      agentId: a.agentId,
    }));
    world.note({ step: "library listed", persona: person.persona, items });
    return items;
  };
  const warnings = new Map<string, string[]>();
  return {
    async expectInLibrary(person, title) {
      expect((await library(person)).map((a) => a.title)).toContain(title);
    },
    async expectNotInLibrary(person, title) {
      await expect
        .poll(async () => (await library(person)).map((a) => a.title), {
          timeout: 30_000,
        })
        .not.toContain(title);
    },
    async expectPublishedBy(person, title, agentName) {
      const item = (await library(person)).find((a) => a.title === title);
      expect(item, `no artifact "${title}" in the library`).toBeDefined();
      expect(item!.agentId).toBe(world.agent(agentName).id);
    },
    async open() {
      test.skip(true, "an artifact's page runs only in a browser");
    },
    async expectNothingReachedOtherSite() {
      test.skip(true, "an artifact's page runs only in a browser");
    },
    async expectShows() {
      test.skip(true, "an artifact's page runs only in a browser");
    },
    async expectBlockedNotice() {
      test.skip(true, "an artifact's page runs only in a browser");
    },
    async expectNoBlockedNotice() {
      test.skip(true, "an artifact's page runs only in a browser");
    },
    async expectPromptSent() {
      test.skip(true, "an artifact's page runs only in a browser");
    },
    async openConversation(person, title, name, version) {
      const artifact = world.artifact(title);
      world.outcome = await attempt(() =>
        person.api.artifactLibrary.openConversation.mutate({
          artifactId: artifact.id,
          conversation: name,
          ...(version === "first" ? { version: 1 } : {}),
        }),
      );
      world.note({
        step: "conversation opened",
        persona: person.persona,
        artifactId: artifact.id,
        name,
        outcome: world.outcome,
      });
    },
    async listConversations(person, title) {
      const artifact = world.artifact(title);
      world.outcome = await attempt(() =>
        person.api.artifactLibrary.listConversations.query({
          artifactId: artifact.id,
        }),
      );
      world.note({
        step: "conversations listed",
        persona: person.persona,
        artifactId: artifact.id,
        outcome: world.outcome,
      });
    },
    async expectConversationOpened(_person, title, name, agentName) {
      const artifact = world.artifact(title);
      expect(world.outcome?.refused).toBeUndefined();
      expect(world.outcome?.value).toMatchObject({
        ok: true,
        agentId: world.agent(agentName).id,
        sessionId: null,
        start: {
          platform: {
            type: "page_conversation",
            customTitle: `${artifact.title} · chat · ${name}`,
            threadTs: expect.stringContaining(
              `page-conversation:${artifact.id}:${name}:`,
            ),
          },
        },
      });
    },
    async expectConversationRefused(person, title, reason) {
      world.note({
        step: "conversation refused",
        persona: person.persona,
        artifactId: world.artifact(title).id,
        reason,
      });
      expect(world.outcome?.refused).toBeUndefined();
      expect(world.outcome?.value).toEqual({ ok: false, reason });
    },
    openShareLink: pageChatOnly,
    openBesideChat: pageChatOnly,
    sendFromPage: pageChatOnly,
    expectChatReads: pageChatOnly,
    expectChatWithout: pageChatOnly,
    expectChatBesideWithout: pageChatOnly,
    expectChatUnavailable: pageChatOnly,
    expectApprovalNotice: pageChatOnly,
    async publishPage(person, agentName, title, html) {
      const unique = world.unique(title);
      const published: LibraryArtifact & { pageWarnings?: string[] } =
        await person.api.artifactLibrary.create.mutate({
          title: unique,
          content: html,
          kind: "html",
          agentId: world.agent(agentName).id,
          interactive: true,
        });
      world.artifacts.set(title, {
        owner: person.persona,
        title: unique,
        id: published.id,
      });
      world.made.push({
        kind: "artifact",
        owner: person.persona,
        id: published.id,
      });
      warnings.set(title, published.pageWarnings ?? []);
      world.note({
        step: "page published",
        persona: person.persona,
        title: unique,
        id: published.id,
        warnings: warnings.get(title),
      });
    },
    async expectPublishWarning(title, text) {
      const told = warnings.get(title);
      expect(told, `no step published "${title}"`).toBeDefined();
      expect(told).toContainEqual(expect.stringContaining(text));
    },
  };
}

function pageChatOnly(): Promise<void> {
  test.skip(true, "a page's chat runs only in a browser");
  return Promise.resolve();
}
