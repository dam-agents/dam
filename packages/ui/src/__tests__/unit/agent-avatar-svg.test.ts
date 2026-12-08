// TEST_OVERVIEW: Every agent shows one of a fixed set of characters: the one its owner chose, or else one picked from a hash of its owner and name, so the same agent looks the same everywhere. A new agent is offered the character its owner uses least. One SVG string serves the UI and the Slack PNG, so the mood must already be right without page CSS: an awake character shows open eyes and an asleep one closed eyes, both in the character's own colours.
import { avatarSchema } from "api-server-api";
import {
  AVATAR_CHARACTERS,
  avatarCharacter,
  avatarSvg,
  leastUsedCharacter,
} from "api-server-api/avatar/svg";
import { describe, expect, it } from "vitest";

import { avatarMood } from "../../modules/agents/components/avatar/agent-avatar.js";

const NAMES = Array.from({ length: 500 }, (_, i) => `agent-${i}`);
const picked = (name: string) => avatarCharacter(undefined, "owner-1", name);

function hidden(svg: string, group: string): boolean {
  return new RegExp(`class="${group}" display="none"`).test(svg);
}

describe("avatarCharacter", () => {
  // TEST_SCENARIO: The same name must draw the same character everywhere it appears, and a few hundred names must reach every character, so no character is dead weight.
  it("is deterministic and reaches every character", () => {
    expect(picked("velvet-comet")).toBe(picked("velvet-comet"));
    expect(new Set(NAMES.map(picked))).toEqual(new Set(AVATAR_CHARACTERS));
  });
});

describe("avatarCharacter with a stored value", () => {
  // TEST_SCENARIO: a spec that still carries an `emoji:` or `image:` value from before custom avatars were removed shows the character picked from its owner and name, in the UI as in Slack, and no client can store such a value again.
  it("falls back to the picked character and refuses to store a custom one", () => {
    const picked = avatarCharacter(undefined, "o", "n");
    for (const leftover of [
      "emoji:👩‍💻",
      "emoji:<script>",
      `image:${"f".repeat(64)}`,
      "image:xyz",
      "robot",
    ]) {
      expect(avatarCharacter(leftover, "o", "n")).toBe(picked);
      expect(avatarSchema.safeParse(leftover).success).toBe(false);
    }
    expect(avatarSchema.safeParse("lens").success).toBe(true);
  });
});

describe("avatarSvg", () => {
  // TEST_SCENARIO: Each character is well formed in every mood, so the browser and the Slack renderer parse the whole figure.
  it("emits well-formed markup for every character and mood", () => {
    for (const character of AVATAR_CHARACTERS)
      for (const mood of ["awake", "asleep"] as const) {
        const svg = avatarSvg(character, mood);
        expect(svg, character).not.toMatch(/NaN|undefined|Infinity/);
        const opened = svg.match(/<[a-z][^>]*[^/]>/g)?.length ?? 0;
        const closed = svg.match(/<\/[a-z]+>/g)?.length ?? 0;
        expect(opened, character).toBe(closed);
      }
  });

  // TEST_SCENARIO: The mood alone decides which eyes a static render shows, and an asleep character keeps its colours.
  it("shows the eyes of the mood in the character's colours", () => {
    const awake = avatarSvg("spark", "awake");
    const asleep = avatarSvg("spark", "asleep");
    expect(hidden(awake, "avatar-eyes-closed")).toBe(true);
    expect(hidden(awake, "avatar-eyes-open")).toBe(false);
    expect(hidden(asleep, "avatar-eyes-open")).toBe(true);
    expect(hidden(asleep, "avatar-eyes-closed")).toBe(false);
    const colours = (svg: string) => new Set(svg.match(/#[0-9a-fA-F]{6}/g));
    expect(colours(asleep)).toEqual(colours(awake));
  });
});

describe("leastUsedCharacter", () => {
  // TEST_SCENARIO: An owner with no agents gets the first character, and each next agent gets one the owner does not use yet, so eight agents get eight different characters before any repeats.
  it("offers the character the owner uses least", () => {
    const used: (typeof AVATAR_CHARACTERS)[number][] = [];
    for (let i = 0; i < AVATAR_CHARACTERS.length; i++)
      used.push(leastUsedCharacter(used));
    expect(new Set(used)).toEqual(new Set(AVATAR_CHARACTERS));
    expect(leastUsedCharacter([...used, "stack"])).toBe("shield");
  });
});

describe("avatarMood", () => {
  const agent = (over: { disabled?: boolean } = {}) => ({
    disabled: false,
    ...over,
  });

  // TEST_SCENARIO: a running agent, and one stopped or stopping for idleness, is awake.
  it("reads awake whatever the machine does", () => {
    expect(avatarMood("running", agent())).toBe("awake");
    expect(avatarMood("hibernated", agent())).toBe("awake");
    expect(avatarMood("hibernating", agent())).toBe("awake");
  });

  // TEST_SCENARIO: a disabled agent reads disabled in every state.
  it("reads disabled before anything else", () => {
    expect(avatarMood("running", agent({ disabled: true }))).toBe("disabled");
    expect(avatarMood("disabled", null)).toBe("disabled");
  });
});
