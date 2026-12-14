// TEST_OVERVIEW: the Slack channel list the owner picks a channel limit from. The api-server reads it from Slack's `users.conversations` with the Connection's own user token, one page at a time, following `next_cursor` until Slack answers none, for at most a fixed number of pages and one deadline. Only channels whose id is a channel id are kept, and direct and group messages are dropped, since a limit names channels. A Slack answer of `ok: false` keeps only its error code, and a request that cannot be made says so without the token.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createSlackChannelLister } from "../../modules/connections/infrastructure/slack-channel-lister.js";
import { configureOutboundTransport } from "../../modules/connections/infrastructure/outbound-fetch.js";
import { configureOutboundTargets } from "../../modules/connections/infrastructure/refused-target.js";

interface Asked {
  url: URL;
  authorization: string | undefined;
}

function stubSlack(pages: (asked: Asked) => unknown) {
  const asked: Asked[] = [];
  configureOutboundTransport(async (target, init) => {
    const url = new URL(String(target));
    const entry = {
      url,
      authorization: (init?.headers as Record<string, string> | undefined)
        ?.Authorization,
    };
    asked.push(entry);
    return Response.json(pages(entry));
  });
  return asked;
}

beforeEach(() => {
  configureOutboundTargets({
    allowPrivateTargets: false,
    resolveHost: async () => [{ address: "203.0.113.5", family: 4 }],
  });
});

afterEach(() => {
  configureOutboundTransport();
  configureOutboundTargets({ allowPrivateTargets: false });
});

describe("the Slack channel list", () => {
  // TEST_SCENARIO: the workspace has more channels than one page holds, so Slack answers a cursor. The list follows it with the Connection's token, keeps the channels and their privacy and member count, and drops a direct message, a group message and anything whose id is no channel id.
  it("follows Slack's cursor and keeps channels only", async () => {
    const asked = stubSlack(({ url }) =>
      url.searchParams.get("cursor") === null
        ? {
            ok: true,
            channels: [
              { id: "C0123456789", name: "general", num_members: 12 },
              {
                id: "C9876543210",
                name: "secret-plans",
                is_private: true,
                num_members: 4,
              },
              { id: "D0123456789", name: "direct", is_im: true },
              { id: "G0123456789", name: "group", is_mpim: true },
              { id: "general", name: "not-an-id" },
            ],
            response_metadata: { next_cursor: "page-2" },
          }
        : {
            ok: true,
            channels: [{ id: "C1111111111", name: "random" }],
            response_metadata: { next_cursor: "" },
          },
    );

    expect(await createSlackChannelLister().list("xoxp-real")).toEqual({
      ok: true,
      channels: [
        {
          id: "C0123456789",
          name: "general",
          isPrivate: false,
          memberCount: 12,
        },
        {
          id: "C9876543210",
          name: "secret-plans",
          isPrivate: true,
          memberCount: 4,
        },
        { id: "C1111111111", name: "random", isPrivate: false },
      ],
    });
    expect(asked).toHaveLength(2);
    expect(asked[0]!.url.searchParams.get("types")).toBe(
      "public_channel,private_channel",
    );
    expect(asked[0]!.url.searchParams.get("exclude_archived")).toBe("true");
    expect(asked[0]!.url.searchParams.get("limit")).toBe("200");
    expect(asked[1]!.url.searchParams.get("cursor")).toBe("page-2");
    expect(asked.map(({ authorization }) => authorization)).toEqual([
      "Bearer xoxp-real",
      "Bearer xoxp-real",
    ]);
  });

  // TEST_SCENARIO: a token Slack refuses, because its scope was dropped or the app was removed. The owner reads Slack's own error code and nothing else.
  it("answers Slack's error code", async () => {
    stubSlack(() => ({ ok: false, error: "missing_scope" }));
    expect(await createSlackChannelLister().list("xoxp-real")).toEqual({
      ok: false,
      reason: "missing_scope",
    });
  });

  // TEST_SCENARIO: a refusal carries a code the owner can act on, so only the shape of a Slack error code is passed on. Any other text Slack sends, which could hold a token or a page of HTML, becomes one fixed reason, and so does a refusal with no error at all.
  it("keeps only a Slack error code", async () => {
    stubSlack(() => ({
      ok: false,
      error: "<html>Invalid auth: xoxp-secret</html>",
    }));
    expect(await createSlackChannelLister().list("xoxp-real")).toEqual({
      ok: false,
      reason: "unknown_error",
    });

    stubSlack(() => ({ ok: false }));
    expect(await createSlackChannelLister().list("xoxp-real")).toEqual({
      ok: false,
      reason: "unknown_error",
    });
  });

  // TEST_SCENARIO: Slack keeps answering a cursor, so the pages could go on forever. The list stops at its page ceiling and says it was cut off, so the owner still gets the channels it read.
  it("stops at its page ceiling and says the list was cut off", async () => {
    const asked = stubSlack(({ url }) => ({
      ok: true,
      channels: [{ id: "C0123456789", name: "general" }],
      response_metadata: {
        next_cursor: `page-${asked.length + 1}-${url.hash}`,
      },
    }));
    const outcome = await createSlackChannelLister().list("xoxp-real");
    expect(asked).toHaveLength(20);
    expect(outcome.ok).toBe(true);
    expect(outcome).toMatchObject({ truncated: true });
  });

  // TEST_SCENARIO: the request never reaches Slack, and its answer is no JSON the list can read. Neither failure reports a token or a body: the owner reads that the list could not be read.
  it("answers a request it could not make", async () => {
    configureOutboundTransport(async () => {
      throw new Error("the connection was reset");
    });
    expect(await createSlackChannelLister().list("xoxp-real")).toEqual({
      ok: false,
      reason: "unreachable",
    });

    stubSlack(() => "not json");
    expect(await createSlackChannelLister().list("xoxp-real")).toEqual({
      ok: false,
      reason: "invalid_response",
    });
  });
});
