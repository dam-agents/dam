import { describe, it, expect } from "vitest";
import {
  findExternalLinksByIdentity,
  findIdentityByExternalUser,
} from "../../modules/channels/infrastructure/identity-links-repository.js";

/**
 * TEST_OVERVIEW: What the readers of Slack identity links do with a stored
 * source they do not know. The column is text, so a row written by a newer build
 * could name one; such a row is left out of every reader rather than being taken
 * for a sign-in link, which would carry the trust a sign-in link has.
 */

function linksDb(
  source: string,
): Parameters<typeof findExternalLinksByIdentity>[0] {
  const rows = [
    { externalUserId: "U-1", teamId: "T1", source },
    { externalUserId: "U-2", teamId: "T1", source: "email" },
  ];
  return {
    select: () => ({
      from: () => ({
        where: () => ({ orderBy: async () => rows }),
      }),
    }),
  } as never;
}

function oneDb(
  source: string,
): Parameters<typeof findIdentityByExternalUser>[0] {
  const rows = [
    {
      provider: "slack",
      externalUserId: "U-1",
      keycloakSub: "kc|owner-1",
      source,
      teamId: "T1",
    },
  ];
  return {
    select: () => ({
      from: () => ({
        where: () => ({ limit: async () => rows }),
      }),
    }),
  } as never;
}

describe("an identity link source this build does not know", () => {
  /**
   * TEST_SCENARIO: An owner's links leave a row of an unknown source out, so no
   * destination, card or click is chosen from it, while their known links stay.
   */
  it("leaves the unknown row out of an owner's links", async () => {
    const links = await findExternalLinksByIdentity(linksDb("telegram"))(
      "slack",
      "kc|owner-1",
    );
    expect(links).toEqual([
      { externalUserId: "U-2", teamId: "T1", source: "email" },
    ]);
  });

  /**
   * TEST_SCENARIO: A click through such a row resolves no link at all, so it
   * answers nothing instead of passing for a sign-in.
   */
  it("resolves an unknown row as no link", async () => {
    const link = await findIdentityByExternalUser(oneDb("telegram"))(
      "slack",
      "U-1",
    );
    expect(link).toBeNull();
    const known = await findIdentityByExternalUser(oneDb("oauth"))(
      "slack",
      "U-1",
    );
    expect(known?.source).toBe("oauth");
  });
});
