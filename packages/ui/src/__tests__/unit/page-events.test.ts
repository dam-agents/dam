// TEST_OVERVIEW: What a page may read of its conversation is decided by one allow-list over the follower's messages. The owner's messages come as typed, without the platform's framing blocks; the agent's replies come as their text, without thinking; a step comes as its id, title, kind and status alone; the queue as each waiting prompt's id and text; and the state says whether an approval waits, a turn runs, or how the last turn ended. Nothing else of a message, a part or a field reaches the page, also when the projection carries it, and the events that bring a page up to date name each change once, under the message's own id.
import type { QueuedPrompt } from "api-server-api";
import { describe, expect, it } from "vitest";

import {
  diffPageEvents,
  pageEvents,
  pageHistory,
  type PageView,
} from "../../modules/artifacts/lib/page-events.js";
import type { FollowerStatus } from "../../modules/sessions/lib/session-follower.js";
import type { Message, MessagePart } from "../../types.js";

const WITHHELD = "WITHHELD-7599";

function user(id: string, text: string, extra: Partial<Message> = {}): Message {
  return {
    id,
    role: "user",
    parts: [{ kind: "text", text }],
    streaming: false,
    ...extra,
  };
}

function agent(
  id: string,
  parts: MessagePart[],
  extra: Partial<Message> = {},
): Message {
  return { id, role: "assistant", parts, streaming: false, ...extra };
}

function facts(
  messages: Message[],
  extra: {
    queue?: QueuedPrompt[];
    turnRunning?: boolean;
    turnFailed?: boolean;
    waitingApproval?: boolean;
    status?: FollowerStatus;
  } = {},
) {
  return {
    messages,
    queue: extra.queue ?? [],
    turnRunning: extra.turnRunning ?? false,
    turnFailed: extra.turnFailed ?? false,
    waitingApproval: extra.waitingApproval ?? false,
    status: extra.status ?? "live",
  };
}

const read = (messages: Message[]) => pageEvents(facts(messages));

describe("what a page reads of a message", () => {
  // TEST_SCENARIO: a reply holds thinking as a part and as a `<thinking>` passage written into its text; the page gets the reply's text and never a word of the thought.
  it("never gives a thought", () => {
    const view = read([
      agent("a1", [
        { kind: "thought", text: `${WITHHELD} reasoning` },
        {
          kind: "text",
          text: `<thinking>${WITHHELD}</thinking>\nThe answer is 4.`,
        },
      ]),
    ]);
    expect(view.messages).toStrictEqual([
      {
        id: "a1",
        role: "agent",
        text: "The answer is 4.",
        streaming: false,
        at: null,
      },
    ]);
    expect(JSON.stringify(view)).not.toContain(WITHHELD);
  });

  // TEST_SCENARIO: a step carries its input as a description and its result as content; the page gets the step's id, the message it belongs to, its title, kind and status, and those five keys only.
  it("gives a step its title, kind and status and nothing else", () => {
    const view = read([
      agent("a1", [
        { kind: "text", text: "Reading the file." },
        {
          kind: "tool",
          toolCallId: "t1",
          title: "Read report.csv",
          status: "completed",
          toolKind: "read",
          description: `${WITHHELD} input`,
          content: [{ type: "content", text: `${WITHHELD} result` }],
        },
      ]),
    ]);
    expect(view.steps).toStrictEqual([
      {
        id: "t1",
        messageId: "a1",
        title: "Read report.csv",
        kind: "read",
        status: "done",
      },
    ]);
    expect(Object.keys(view.steps[0]!).sort()).toEqual([
      "id",
      "kind",
      "messageId",
      "status",
      "title",
    ]);
    expect(JSON.stringify(view)).not.toContain(WITHHELD);
  });

  // TEST_SCENARIO: each step status of the projection maps to the page's five, and a kind the protocol does not name reads as other.
  it("maps the step statuses and kinds", () => {
    const tool = (id: string, status: string, toolKind?: string) => ({
      kind: "tool" as const,
      toolCallId: id,
      title: id,
      status,
      ...(toolKind !== undefined && { toolKind }),
    });
    const view = read([
      agent("a1", [
        tool("p", "pending", "execute"),
        tool("r", "in_progress", "edit"),
        tool("d", "completed", "search"),
        tool("f", "failed", "fetch"),
        tool("c", "cancelled", "made-up-kind"),
        tool("u", "something-new"),
      ]),
    ]);
    expect(view.steps.map((s) => [s.id, s.status, s.kind])).toEqual([
      ["p", "pending", "execute"],
      ["r", "running", "edit"],
      ["d", "done", "search"],
      ["f", "failed", "fetch"],
      ["c", "cancelled", "other"],
      ["u", "pending", "other"],
    ]);
  });

  // TEST_SCENARIO: a part of a kind the allow-list does not name, an image, a file, a verdict, a channel history and a part kind added later, is dropped from both roles.
  it("drops every part kind it does not name", () => {
    const view = read([
      user("u1", "", {
        parts: [
          { kind: "text", text: "look at this" },
          { kind: "image", data: WITHHELD, mimeType: "image/png" },
          {
            kind: "file",
            name: `${WITHHELD}.pdf`,
            mimeType: "application/pdf",
          },
          { kind: "history", text: WITHHELD },
        ],
      }),
      agent("a1", [
        { kind: "text", text: "Done." },
        { kind: "image", data: WITHHELD, mimeType: "image/png" },
        {
          kind: "verdict",
          toolCallId: "t1",
          label: WITHHELD,
          subject: WITHHELD,
          allowed: true,
        },
        { kind: "future-kind", text: WITHHELD } as unknown as MessagePart,
      ]),
    ]);
    expect(view.messages.map((m) => m.text)).toEqual(["look at this", "Done."]);
    expect(view.steps).toEqual([]);
    expect(JSON.stringify(view)).not.toContain(WITHHELD);
  });

  // TEST_SCENARIO: the projection's messages carry many fields of the chat's own, an error's detail, a retry payload, telemetry and the model among them; the page's message has exactly its five keys, whatever the input holds.
  it("builds each message from the named fields only", () => {
    const view = read([
      user("u1", "hello", {
        at: "2026-12-17T10:00:00.000Z",
        retryWith: { text: WITHHELD },
        sentHere: true,
      }),
      agent("a1", [{ kind: "text", text: "hi" }], {
        at: "2026-12-17T10:00:01.000Z",
        error: { message: `${WITHHELD} stack trace` },
        telemetryPromptId: WITHHELD,
        model: WITHHELD,
        lastMessageId: WITHHELD,
        turnId: WITHHELD,
        promptId: WITHHELD,
        extra: WITHHELD,
      } as Partial<Message>),
    ]);
    for (const message of view.messages)
      expect(Object.keys(message).sort()).toEqual([
        "at",
        "id",
        "role",
        "streaming",
        "text",
      ]);
    expect(view.messages.map((m) => m.at)).toEqual([
      "2026-12-17T10:00:00.000Z",
      "2026-12-17T10:00:01.000Z",
    ]);
    expect(JSON.stringify(view)).not.toContain(WITHHELD);
  });

  // TEST_SCENARIO: a platform notice, such as the marker for older history or a note that a restart cut a turn off, is the platform's text, not the agent's, and stays out of the messages; the marker's cursor becomes `older`.
  it("keeps platform notices out and reads the older cursor", () => {
    const view = read([
      agent("n1", [{ kind: "text", text: "Older messages not shown" }], {
        notice: true,
        loadOlderBefore: "cursor-1",
      }),
      user("u1", "hello"),
      agent(
        "n2",
        [{ kind: "text", text: "This conversation was interrupted" }],
        {
          notice: true,
        },
      ),
    ]);
    expect(view.messages.map((m) => m.id)).toEqual(["u1"]);
    expect(view.older).toBe("cursor-1");
    expect(read([user("u1", "hello")]).older).toBeNull();
  });

  // TEST_SCENARIO: a field that answers differently each time it is read, or holds no string, cannot slip an object past the check: each value is read once, checked, and that one value is copied, and a message whose id is no string is left out.
  it("copies the value it checked, read once", () => {
    const twoFaced = (first: unknown, then: unknown) => {
      let reads = 0;
      return {
        get() {
          reads += 1;
          return reads === 1 ? first : then;
        },
      };
    };
    const tool = Object.defineProperties(
      { kind: "tool", status: "completed" },
      {
        toolCallId: twoFaced("t1", { hidden: WITHHELD }),
        title: twoFaced("ls", { hidden: WITHHELD }),
      },
    ) as unknown as MessagePart;
    const text = Object.defineProperty(
      { kind: "text" },
      "text",
      twoFaced("hi", { hidden: WITHHELD }),
    ) as unknown as MessagePart;
    const reply = Object.defineProperties(
      { role: "assistant", parts: [text, tool], streaming: false },
      {
        id: twoFaced("a1", { hidden: WITHHELD }),
        at: twoFaced("2026-12-17T10:00:00.000Z", { hidden: WITHHELD }),
      },
    ) as unknown as Message;
    const view = read([
      reply,
      agent({ hidden: WITHHELD } as unknown as string, [
        { kind: "text", text: "x" },
      ]),
    ]);
    expect(view.messages).toStrictEqual([
      {
        id: "a1",
        role: "agent",
        text: "hi",
        streaming: false,
        at: "2026-12-17T10:00:00.000Z",
      },
    ]);
    expect(view.steps).toStrictEqual([
      { id: "t1", messageId: "a1", title: "ls", kind: "other", status: "done" },
    ]);
    expect(JSON.stringify(view)).not.toContain(WITHHELD);
  });

  // TEST_SCENARIO: a message of a role the contract does not name is dropped and does not stop the others from being read.
  it("drops a message of an unknown role", () => {
    const view = read([
      { ...user("x1", WITHHELD), role: "system" } as unknown as Message,
      user("u1", "hello"),
    ]);
    expect(view.messages.map((m) => m.id)).toEqual(["u1"]);
  });

  // TEST_SCENARIO: a reply placeholder with nothing written yet is no message; one with only a step is, so the step has a message to belong to.
  it("leaves out an empty reply and keeps one that only ran a step", () => {
    const view = read([
      agent("a0", [], { streaming: true }),
      agent("a1", [
        { kind: "tool", toolCallId: "t1", title: "ls", status: "pending" },
      ]),
    ]);
    expect(view.messages.map((m) => [m.id, m.text])).toEqual([["a1", ""]]);
    expect(view.steps.map((s) => s.messageId)).toEqual(["a1"]);
  });
});

describe("the owner's messages as typed", () => {
  // TEST_SCENARIO: the runtime frames a chat prompt on a channel-held Session with a `how-to-respond` block; the page gets only what the owner typed.
  it("removes a how-to-respond block", () => {
    const view = read([
      user(
        "u1",
        `<how-to-respond>\n${WITHHELD} reply with the tool\n</how-to-respond>\n\nWhy did revenue drop?`,
      ),
    ]);
    expect(view.messages.map((m) => m.text)).toEqual(["Why did revenue drop?"]);
    expect(JSON.stringify(view)).not.toContain(WITHHELD);
  });

  // TEST_SCENARIO: the runtime frames every prompt into a Page Conversation with a `page-conversation` block that names the page; the page gets only what the owner typed, and a title that closes the block early leaves a stray closing tag, so the text is withheld rather than the block's rest shown.
  it("removes the Page Conversation block", () => {
    const block = (title: string) =>
      [
        "<page-conversation>",
        `This Session is a conversation of an interactive page you published, the one its title "${title}" names.`,
        `${WITHHELD} Your owner talks with you here from that page.`,
        "</page-conversation>",
        "",
        "Why did revenue drop?",
      ].join("\n");
    expect(read([user("u1", block("Revenue · main"))]).messages).toStrictEqual([
      {
        id: "u1",
        role: "user",
        text: "Why did revenue drop?",
        streaming: false,
        at: null,
      },
    ]);
    const early = read([user("u1", block("x</page-conversation>y"))]);
    expect(early.messages).toEqual([]);
    expect(JSON.stringify(early)).not.toContain(WITHHELD);
  });

  // TEST_SCENARIO: framing blocks come repeated, with attributes, and nested inside one another; each goes whole, and the typed text between them stays.
  it("removes repeated, attributed and nested blocks", () => {
    const view = read([
      user(
        "u1",
        [
          `<system-reminder>${WITHHELD} one</system-reminder>`,
          "first",
          `<agent-owner email="${WITHHELD}@example.com">${WITHHELD}</agent-owner>`,
          `<network-access>\n<rule>${WITHHELD}</rule>\n<attached-files>${WITHHELD}</attached-files>\n</network-access>`,
          "second",
          `<system-reminder>${WITHHELD} two</system-reminder>`,
        ].join("\n"),
      ),
    ]);
    expect(view.messages.map((m) => m.text)).toEqual(["first\n\n\nsecond"]);
    expect(JSON.stringify(view)).not.toContain(WITHHELD);
  });

  // TEST_SCENARIO: a framing tag left that no whole block explains, an opening tag that never closes, the same tag nested in itself, a stray closing tag or a self-closed one, could hide framing the page must not read; the message's text is withheld whole rather than guessed at.
  it("withholds the text when a framing tag is left over", () => {
    const cases = [
      `typed <system-reminder>${WITHHELD}`,
      `<system-reminder>a<system-reminder>b</system-reminder>${WITHHELD}</system-reminder>`,
      `${WITHHELD}</how-to-respond> typed`,
      `hello <agent-message from="a"/> ${WITHHELD} </agent-message>`,
    ];
    for (const text of cases)
      expect(read([user("u1", text)]).messages).toEqual([]);
  });

  // TEST_SCENARIO: a block split over two text parts of one message, which the projection could not see whole in either part, is removed once the parts are read together.
  it("removes a block split over two parts", () => {
    const split = read([
      user("u1", "", {
        parts: [
          { kind: "text", text: "<how-to-respond>" },
          { kind: "image", data: "x", mimeType: "image/png" },
          { kind: "text", text: `${WITHHELD}</how-to-respond>typed` },
        ],
      }),
    ]);
    expect(split.messages.map((m) => m.text)).toEqual(["typed"]);
    expect(JSON.stringify(split)).not.toContain(WITHHELD);
  });

  // TEST_SCENARIO: a tag that only looks like the platform's, in another case or with another name, is the owner's own text and stays.
  it("keeps a tag that is not the platform's", () => {
    const view = read([user("u1", "wrap it in <b-tag>x</b-tag>")]);
    expect(view.messages.map((m) => m.text)).toEqual([
      "wrap it in <b-tag>x</b-tag>",
    ]);
  });

  // TEST_SCENARIO: a chat form's answer travels as renderer blocks the composer never shows; the page gets the typed text without them.
  it("removes a chat form's renderer blocks", () => {
    const view = read([
      user(
        "u1",
        `Here you go\n\n<a2ui-data-model>{"pin":"${WITHHELD}"}</a2ui-data-model>`,
      ),
    ]);
    expect(view.messages.map((m) => m.text)).toEqual(["Here you go"]);
  });
});

describe("the queue", () => {
  const queued = (
    promptId: string | null,
    text: string,
    extra: Partial<QueuedPrompt> = {},
  ): QueuedPrompt => ({
    promptId,
    blocks: [
      { type: "text", text },
      { type: "image", data: WITHHELD, mimeType: "image/png" },
    ],
    queuedAt: "2026-12-17T10:00:00.000Z",
    editable: true,
    sender: { sub: WITHHELD, email: `${WITHHELD}@example.com` },
    ...extra,
  });

  // TEST_SCENARIO: each waiting prompt gives its id and its text, framed as a typed message is; who sent it and what else it carries stay out, and a prompt with no id, which nothing can match to a message, is left out.
  it("gives each waiting prompt's id and typed text", () => {
    const view = pageEvents(
      facts([], {
        queue: [
          queued("p1", "next question"),
          queued(
            "p2",
            `<system-reminder>${WITHHELD}</system-reminder>then this`,
          ),
          queued(null, "from somewhere"),
        ],
      }),
    );
    expect(view.queue).toStrictEqual([
      { promptId: "p1", text: "next question" },
      { promptId: "p2", text: "then this" },
    ]);
    expect(JSON.stringify(view)).not.toContain(WITHHELD);
  });

  // TEST_SCENARIO: a prompt the runtime is starting stays in the queue until its message enters the conversation, as the chat's own queue shows it.
  it("drops a starting prompt once its message is in the conversation", () => {
    const starting = queued("p1", "go", { starting: true });
    expect(pageEvents(facts([], { queue: [starting] })).queue).toHaveLength(1);
    expect(
      pageEvents(facts([user("p1", "go")], { queue: [starting] })).queue,
    ).toEqual([]);
  });
});

describe("the state", () => {
  const reply = agent("a1", [{ kind: "text", text: "hi" }]);

  // TEST_SCENARIO: every state of the contract is reached; a follower that failed, because the agent stays unreachable or the Session does not load, wins over everything, a waiting approval over a running turn, and a running turn over how the last turn ended.
  it("reaches each state", () => {
    const state = (
      messages: Message[],
      extra: Parameters<typeof facts>[1] = {},
    ) => pageEvents(facts(messages, extra)).state;
    expect(state([user("u1", "hi"), reply])).toBe("idle");
    expect(state([], {})).toBe("idle");
    expect(state([user("u1", "hi")], { turnRunning: true })).toBe("working");
    expect(
      state([user("u1", "hi"), agent("a1", [], { streaming: true })]),
    ).toBe("working");
    expect(
      state([user("u1", "hi")], { turnRunning: true, waitingApproval: true }),
    ).toBe("waiting-approval");
    expect(state([user("u1", "hi")], { turnFailed: true })).toBe("failed");
    expect(
      state([
        user("u1", "hi"),
        agent("a1", [{ kind: "text", text: "x" }], {
          error: { message: "boom" },
        }),
      ]),
    ).toBe("failed");
    expect(
      state([user("u1", "hi", { error: { message: "Not delivered" } })]),
    ).toBe("failed");
    expect(
      state([
        user("u1", "hi"),
        agent("a1", [{ kind: "text", text: "x" }], { stopped: true }),
      ]),
    ).toBe("stopped");
    expect(
      state([
        user("u1", "hi"),
        agent("a1", [{ kind: "text", text: "x" }], { stopped: true }),
        agent("n1", [{ kind: "text", text: "notice" }], { notice: true }),
      ]),
    ).toBe("stopped");
    expect(
      state([user("u1", "hi")], {
        status: "failed",
        turnRunning: true,
        waitingApproval: true,
      }),
    ).toBe("failed");
  });
});

describe("history", () => {
  // TEST_SCENARIO: a page of older history follows the same rules, and its own marker gives the cursor to the page before it, or null at the start of the conversation.
  it("reads a page of older history with its cursor", () => {
    const page = [
      agent("n0", [{ kind: "text", text: "Older messages not shown" }], {
        notice: true,
        loadOlderBefore: "cursor-0",
      }),
      user("u0", `<system-reminder>${WITHHELD}</system-reminder>first`),
      agent("a0", [
        { kind: "thought", text: WITHHELD },
        { kind: "text", text: "ok" },
      ]),
    ];
    const history = pageHistory(page);
    expect(history.messages.map((m) => m.text)).toEqual(["first", "ok"]);
    expect(history.older).toBe("cursor-0");
    expect(JSON.stringify(history)).not.toContain(WITHHELD);
    expect(pageHistory(page.slice(1)).older).toBeNull();
  });
});

describe("the events a page is sent", () => {
  const view = (messages: Message[], extra: Parameters<typeof facts>[1] = {}) =>
    pageEvents(facts(messages, extra));

  // TEST_SCENARIO: a reply grows chunk by chunk; each change is one message event under the reply's own id, carrying the whole text so far, and a change of nothing sends nothing.
  it("sends one message event per change of a growing reply", () => {
    const asked = user("u1", "hi");
    const texts = ["Hel", "Hello", "Hello, Ada"];
    let previous: PageView = view([asked], { turnRunning: true });
    const sent = texts.map((text, i) => {
      const next = view(
        [asked, agent("a1", [{ kind: "text", text }], { streaming: i < 2 })],
        { turnRunning: i < 2 },
      );
      const events = diffPageEvents(previous, next);
      previous = next;
      return events;
    });
    expect(sent[0]).toEqual([
      {
        kind: "message",
        message: {
          id: "a1",
          role: "agent",
          text: "Hel",
          streaming: true,
          at: null,
        },
      },
    ]);
    expect(sent[1]).toEqual([
      {
        kind: "message",
        message: {
          id: "a1",
          role: "agent",
          text: "Hello",
          streaming: true,
          at: null,
        },
      },
    ]);
    expect(sent[2]).toEqual([
      {
        kind: "message",
        message: {
          id: "a1",
          role: "agent",
          text: "Hello, Ada",
          streaming: false,
          at: null,
        },
      },
      { kind: "state", state: "idle" },
    ]);
    expect(diffPageEvents(previous, previous)).toEqual([]);
  });

  // TEST_SCENARIO: a step that starts and then finishes is sent when it appears and again when its status changes, after the message it belongs to.
  it("sends a step when it appears and when it changes", () => {
    const step = (status: string) =>
      agent("a1", [
        {
          kind: "tool",
          toolCallId: "t1",
          title: "ls",
          status,
          toolKind: "execute",
        },
      ]);
    const first = view([user("u1", "go")]);
    const running = view([user("u1", "go"), step("in_progress")], {
      turnRunning: true,
    });
    const done = view([user("u1", "go"), step("completed")], {
      turnRunning: true,
    });
    expect(diffPageEvents(first, running).map((e) => e.kind)).toEqual([
      "message",
      "step",
      "state",
    ]);
    expect(diffPageEvents(running, done)).toEqual([
      {
        kind: "step",
        step: {
          id: "t1",
          messageId: "a1",
          title: "ls",
          kind: "execute",
          status: "done",
        },
      },
    ]);
  });

  // TEST_SCENARIO: a sent message waits in the queue, then enters the conversation; the page hears the queue change and the new message.
  it("sends the queue when it changes", () => {
    const waiting: QueuedPrompt = {
      promptId: "p2",
      blocks: [{ type: "text", text: "and then?" }],
      queuedAt: "2026-12-17T10:00:00.000Z",
      editable: true,
    };
    const before = view([user("u1", "hi")], { turnRunning: true });
    const queuedView = view([user("u1", "hi")], {
      turnRunning: true,
      queue: [waiting],
    });
    expect(diffPageEvents(before, queuedView)).toEqual([
      { kind: "queue", queue: [{ promptId: "p2", text: "and then?" }] },
    ]);
    const entered = view([user("u1", "hi"), user("p2", "and then?")], {
      turnRunning: true,
    });
    expect(diffPageEvents(queuedView, entered)).toEqual([
      {
        kind: "message",
        message: {
          id: "p2",
          role: "user",
          text: "and then?",
          streaming: false,
          at: null,
        },
      },
      { kind: "queue", queue: [] },
    ]);
  });

  // TEST_SCENARIO: older history the page asked for lands above the messages it has; it comes in the history answer, so no event carries it, while a message that arrives below still does.
  it("sends no event for older history put above", () => {
    const shown = view([user("u2", "latest")]);
    const withOlder = view([
      user("u0", "first"),
      agent("a0", [
        { kind: "text", text: "ok" },
        { kind: "tool", toolCallId: "t0", title: "ls", status: "completed" },
      ]),
      user("u2", "latest"),
      agent("a2", [{ kind: "text", text: "new" }]),
    ]);
    expect(diffPageEvents(shown, withOlder)).toEqual([
      {
        kind: "message",
        message: {
          id: "a2",
          role: "agent",
          text: "new",
          streaming: false,
          at: null,
        },
      },
    ]);
  });
});
