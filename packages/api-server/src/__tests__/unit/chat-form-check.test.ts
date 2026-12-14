// TEST_OVERVIEW: check_chat_form validates an agent's chat form the way the web chat replays it, reports forms that go against the agent's chat form preferences, and after the third failed attempt tells the agent to ask in plain text.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { describe, expect, it } from "vitest";
import {
  A2UI_CHAT_EXTENSION_ID,
  A2UI_PLATFORM_CATALOG_ID,
  buildConversation,
  checkChatForm,
  DEFAULT_CHAT_FORM_PREFERENCES,
  type ChatFormPreferences,
} from "api-server-api/chat-forms";
import { registerChatFormTools } from "../../modules/chat-forms/index.js";

function block(messages: unknown[]): string {
  return `Pick one:\n<a2ui-json>\n${JSON.stringify(messages)}\n</a2ui-json>`;
}

const LOCKED_WITHOUT_BUTTON = block([
  {
    version: "1.0",
    createSurface: {
      surfaceId: "pick",
      catalogId: A2UI_PLATFORM_CATALOG_ID,
      metadata: {
        extensions: { [A2UI_CHAT_EXTENSION_ID]: { lockComposer: true } },
      },
      components: [
        { id: "root", component: "Text", text: "Hi" },
        {
          id: "orphan",
          component: "Button",
          child: "label",
          action: { event: { name: "go" } },
        },
        { id: "label", component: "Text", text: "Go" },
      ],
    },
  },
]);

const TWO_QUESTIONS_LOCKED = block([
  {
    version: "1.0",
    createSurface: {
      surfaceId: "setup",
      catalogId: A2UI_PLATFORM_CATALOG_ID,
      metadata: {
        extensions: { [A2UI_CHAT_EXTENSION_ID]: { lockComposer: true } },
      },
      components: [
        { id: "root", component: "Column", children: ["cadence", "on", "go"] },
        {
          id: "cadence",
          component: "ChoicePicker",
          options: [{ label: "Weekly (Recommended)", value: "weekly" }],
          value: { "@path": "/cadence" },
        },
        { id: "on", component: "Switch", label: "Notify", value: true },
        {
          id: "go",
          component: "Button",
          child: "label",
          action: { event: { name: "save" } },
        },
        { id: "label", component: "Text", text: "Save" },
      ],
    },
  },
]);

async function client(
  preferences: ChatFormPreferences = DEFAULT_CHAT_FORM_PREFERENCES,
) {
  const server = new McpServer({ name: "test", version: "1.0.0" });
  registerChatFormTools(server, preferences);
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  const mcp = new Client({ name: "test", version: "1.0.0" });
  await mcp.connect(clientSide);
  return mcp;
}

function text(result: Awaited<ReturnType<Client["callTool"]>>): string {
  return (result.content as { text: string }[])[0]?.text ?? "";
}

describe("check_chat_form", () => {
  // TEST_SCENARIO: a surface that locks the composer must render a Button with an event from root, so one no component lists does not count, and an update to a surface an earlier reply created is checked without asking for createSurface.
  it("reports a locked form whose answer button is not rendered and accepts an update to an earlier surface", () => {
    const locked = checkChatForm(LOCKED_WITHOUT_BUTTON);
    expect(locked.ok).toBe(false);
    expect(locked.problems.map((problem) => problem.message)).toEqual([
      'Surface "pick" locks the composer but renders no Button with an event action, so the user could not answer.',
    ]);
    const update = checkChatForm(
      JSON.stringify({
        version: "1.0",
        updateComponents: {
          surfaceId: "earlier",
          components: [{ id: "note", component: "Text", text: "Saved" }],
        },
      }),
    );
    expect(update).toEqual({
      ok: true,
      surfaces: [{ surfaceId: "earlier", created: false, lockComposer: false }],
      problems: [],
    });
  });
  // TEST_SCENARIO: an object with only a "path" key in an action context or an input value is not a data binding, so the tool reports it and names {"@path": "/x"}, and a real binding passes.
  it("reports a path key written without the @ and names the binding shape", () => {
    const withBindings = (context: unknown, value: unknown) =>
      checkChatForm(
        block([
          {
            version: "1.0",
            createSurface: {
              surfaceId: "ask",
              catalogId: A2UI_PLATFORM_CATALOG_ID,
              components: [
                { id: "root", component: "Column", children: ["pick", "go"] },
                {
                  id: "pick",
                  component: "ChoicePicker",
                  options: [{ label: "A", value: "a" }],
                  value,
                },
                {
                  id: "go",
                  component: "Button",
                  child: "label",
                  action: {
                    event: { name: "save", context: { choice: context } },
                  },
                },
                { id: "label", component: "Text", text: "Save" },
              ],
            },
          },
        ]),
      );
    expect(
      withBindings({ "@path": "/choice" }, { "@path": "/choice" }),
    ).toEqual(expect.objectContaining({ ok: true, problems: [] }));
    const wrongContext = withBindings(
      { path: "/choice" },
      { "@path": "/choice" },
    );
    expect(wrongContext.ok).toBe(false);
    expect(wrongContext.problems[0]?.message).toContain(
      'write {"@path": "/x"}',
    );
    const wrongValue = withBindings(
      { "@path": "/choice" },
      { path: "/choice" },
    );
    expect(wrongValue.ok).toBe(false);
    expect(wrongValue.problems[0]?.message).toContain(
      'a binding is written "@path", not "path"',
    );
  });

  // TEST_SCENARIO: an update that replaces root on a surface an earlier reply created must also send the children it lists, since the chat rejects it otherwise, and an update that leaves root alone is still accepted.
  it("reports a child that an update replacing root lists but does not send", () => {
    const update = (components: unknown[]) =>
      checkChatForm(
        JSON.stringify({
          version: "1.0",
          updateComponents: { surfaceId: "earlier", components },
        }),
      );
    const missing = update([
      { id: "root", component: "Column", children: ["q", "chat"] },
    ]);
    expect(missing.ok).toBe(false);
    expect(missing.problems.map((problem) => problem.message)).toEqual([
      expect.stringContaining('refers to missing component "q"'),
      expect.stringContaining('refers to missing component "chat"'),
    ]);
    expect(
      update([
        { id: "root", component: "Column", children: ["q"] },
        { id: "q", component: "Text", text: "Next?" },
      ]).ok,
    ).toBe(true);
    expect(update([{ id: "note", component: "Text", text: "Saved" }]).ok).toBe(
      true,
    );
  });

  // TEST_SCENARIO: with one question per form, no recommendations and no input lock, the tool reports each of them on a form the defaults accept.
  it("reports a form that goes against the agent's chat form preferences", async () => {
    expect(checkChatForm(TWO_QUESTIONS_LOCKED).ok).toBe(true);
    const mcp = await client({
      forms: "input",
      pacing: "one-at-a-time",
      recommend: "off",
      lockComposer: false,
    });
    const result = await mcp.callTool({
      name: "check_chat_form",
      arguments: { reply: TWO_QUESTIONS_LOCKED, attempt: 1 },
    });
    const { ok, problems } = JSON.parse(text(result)) as {
      ok: boolean;
      problems: { code: string; message: string }[];
    };
    expect(ok).toBe(false);
    expect(problems.map((problem) => problem.code)).toEqual([
      "USER_PREFERENCE",
      "USER_PREFERENCE",
      "USER_PREFERENCE",
    ]);
    expect(problems.map((problem) => problem.message).join("\n")).toMatch(
      /one question per form[\s\S]*recommendations[\s\S]*Remove lockComposer/,
    );
  });

  // TEST_SCENARIO: a regex check's pattern compiles the way the chat's renderer compiles it (no flags, at most 256 characters, no catastrophic backtracking), so a pattern the chat could not run is reported with its component, and an unescaped "-" at the end of a class is accepted.
  it("reports a regex pattern the chat cannot run and accepts one it can", () => {
    const withPattern = (pattern: string) =>
      checkChatForm(
        block([
          {
            version: "1.0",
            createSurface: {
              surfaceId: "host",
              catalogId: A2UI_PLATFORM_CATALOG_ID,
              components: [
                {
                  id: "root",
                  component: "TextField",
                  label: "Hostname",
                  value: { "@path": "/host" },
                  "@checks": [
                    {
                      condition: {
                        "@call": "regex",
                        args: { value: { "@path": "/host" }, pattern },
                      },
                      message: "Letters, digits, dots and dashes only.",
                    },
                  ],
                },
              ],
            },
          },
        ]),
      );
    for (const pattern of ["^[A-Za-z0-9.-]+$", "^[A-Za-z0-9.\\-]+$"])
      expect(withPattern(pattern)).toMatchObject({ ok: true, problems: [] });
    const invalid = withPattern("[a-");
    expect(invalid.ok).toBe(false);
    expect(invalid.problems).toEqual([
      expect.objectContaining({
        code: "VALIDATION_FAILED",
        surfaceId: "host",
        path: "/components/root",
        message: expect.stringMatching(
          /^Component "root" has a regex check whose pattern "\[a-" the chat cannot run: Invalid regular expression/,
        ),
      }),
    ]);
    const unsafe = withPattern("(a+)+");
    expect(unsafe.ok).toBe(false);
    expect(unsafe.problems.map((problem) => problem.message)).toEqual([
      expect.stringContaining("catastrophic backtracking"),
    ]);
    expect(withPattern("(?<=@)example").problems[0]?.message).toContain(
      "lookbehind",
    );
  });

  // TEST_SCENARIO: a block in the "v1.0" draft still replays in the chat but the check sends the agent to "1.0", and a "1.0" component with a bare envelope key, a hyphenated id or a TextField without value is reported.
  it("replays the v1.0 draft but checks replies against A2UI 1.0", () => {
    const form = (version: string, components: unknown[]) =>
      block([
        {
          version,
          createSurface: {
            surfaceId: "ask",
            catalogId: A2UI_PLATFORM_CATALOG_ID,
            components,
          },
        },
      ]);
    const draft = [
      { id: "root", component: "Column", children: ["user-name"] },
      {
        id: "user-name",
        component: "TextField",
        label: "Name",
        checks: [{ condition: { "@call": "required", args: { value: "" } } }],
      },
    ];
    const replayed = buildConversation(
      [
        {
          key: "0",
          messageId: "m",
          source: form("v1.0", draft).split("\n")[2] ?? "",
          closed: true,
        },
      ],
      { callFunction: () => null },
    );
    expect(replayed.blocks.get("0")?.errors).toEqual([]);
    expect(replayed.surfaces.get("ask")?.components.size).toBe(2);
    expect(checkChatForm(form("v1.0", draft)).problems).toEqual([
      expect.objectContaining({
        message: expect.stringContaining('send "1.0"'),
      }),
    ]);
    expect(checkChatForm(form("1.0", draft)).problems[0]?.message).toContain(
      '"checks" is written "@checks"',
    );
    const field = (id: string, value?: unknown) =>
      checkChatForm(
        form("1.0", [
          { id: "root", component: "Column", children: [id] },
          { id, component: "TextField", label: "Name", value },
        ]),
      ).problems.map((problem) => problem.message);
    expect(field("user-name", { "@path": "/name" })[0]).toContain(
      "not a UAX #31 identifier",
    );
    expect(field("userName")[0]).toContain("A TextField needs a value");
    expect(field("userName", { "@path": "/name" })).toEqual([]);
  });

  // TEST_SCENARIO: the chat renders each text part of a reply on its own, so a valid form that a tool call cuts into two parts is reported, while the same form whole in one part, after a part with text only, passes, also when its part opens with the tag.
  it("reports a form that a tool call cuts into two text parts", () => {
    const form = block([
      {
        version: "1.0",
        createSurface: {
          surfaceId: "note",
          catalogId: A2UI_PLATFORM_CATALOG_ID,
          components: [{ id: "root", component: "Text", text: "Hi" }],
        },
      },
    ]);
    const cutAt = form.indexOf("[{");
    expect(checkChatForm(form).ok).toBe(true);

    const split = checkChatForm([form.slice(0, cutAt), form.slice(cutAt)]);

    expect(split.ok).toBe(false);
    expect(split.problems.map((problem) => problem.message)).toEqual([
      expect.stringContaining("Block 0 is cut in two by a tool call"),
    ]);
    expect(checkChatForm(["Let me look.", form]).ok).toBe(true);
    expect(
      checkChatForm(["Let me look.", form.slice(form.indexOf("<a2ui-json>"))])
        .ok,
    ).toBe(true);
  });

  // TEST_SCENARIO: the third failed check tells the agent to ask in plain text, and a fourth attempt is refused.
  it("sends the agent to plain text after the third failed attempt", async () => {
    const mcp = await client();
    const second = await mcp.callTool({
      name: "check_chat_form",
      arguments: { reply: LOCKED_WITHOUT_BUTTON, attempt: 2 },
    });
    expect(JSON.parse(text(second)).next).toContain("attempt 3");
    const third = await mcp.callTool({
      name: "check_chat_form",
      arguments: { reply: LOCKED_WITHOUT_BUTTON, attempt: 3 },
    });
    expect(JSON.parse(text(third)).next).toContain("plain text");
    const fourth = await mcp.callTool({
      name: "check_chat_form",
      arguments: { reply: LOCKED_WITHOUT_BUTTON, attempt: 4 },
    });
    expect(fourth.isError).toBe(true);
    expect(text(fourth)).toContain("plain text");
  });
});
