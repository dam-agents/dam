import { describe, expect, it } from "vitest";

import {
  classicColumns,
  classicDockToggle,
  headerFlanks,
} from "../../modules/sessions/lib/classic-chat-layout.js";

/**
 * TEST_OVERVIEW: Pure layout math for an Agent's chat: how columns share the
 * width with the docked slot, how top-bar dock toggles map to open/close/reveal,
 * and whether the chat header flanks the messages well.
 */

describe("how the columns share the width", () => {
  it("TEST_SCENARIO: an open slot fills the view when the sections, the conversation and the slot do not fit side by side", () => {
    expect(
      classicColumns({
        columnsW: 700,
        leftW: 240,
        savedPanelW: null,
        panelOpen: true,
        panelMaximized: false,
      }).panelFills,
    ).toBe(true);
    expect(
      classicColumns({
        columnsW: 1200,
        leftW: 240,
        savedPanelW: null,
        panelOpen: true,
        panelMaximized: false,
      }).panelFills,
    ).toBe(false);
  });

  it("TEST_SCENARIO: a maximized item fills the view however wide it is", () => {
    expect(
      classicColumns({
        columnsW: 1600,
        leftW: 240,
        savedPanelW: 500,
        panelOpen: true,
        panelMaximized: true,
      }).panelFills,
    ).toBe(true);
  });

  it("TEST_SCENARIO: a saved slot width shrinks to leave the conversation its minimum, but never below the slot's own", () => {
    expect(
      classicColumns({
        columnsW: 1000,
        leftW: 240,
        savedPanelW: 900,
        panelOpen: true,
        panelMaximized: false,
      }).panelW,
    ).toBe(440);
    expect(
      classicColumns({
        columnsW: 900,
        leftW: 400,
        savedPanelW: 900,
        panelOpen: true,
        panelMaximized: false,
      }).panelW,
    ).toBe(320);
    expect(
      classicColumns({
        columnsW: 1200,
        leftW: 0,
        savedPanelW: 280,
        panelOpen: true,
        panelMaximized: false,
      }).panelW,
    ).toBe(280);
  });
});

describe("the top bar's browser and changes toggles", () => {
  const base = { docked: true, front: true, hiddenOnPhone: false } as const;

  it("TEST_SCENARIO: an item the slot shows is pressed, and a click closes it", () => {
    expect(classicDockToggle({ ...base, panel: "dock" })).toEqual({
      pressed: true,
      click: "close",
    });
  });

  it("TEST_SCENARIO: an item a phone user hid with Back to chat is not pressed, and a click brings it back", () => {
    expect(
      classicDockToggle({ ...base, panel: "dock", hiddenOnPhone: true }),
    ).toEqual({ pressed: false, click: "reveal" });
  });

  it("TEST_SCENARIO: an item another docked item covers is not pressed, and a click opens it in front; so does a click on an item not docked", () => {
    expect(classicDockToggle({ ...base, panel: "dock", front: false })).toEqual(
      {
        pressed: false,
        click: "open",
      },
    );
    expect(classicDockToggle({ ...base, panel: null, front: false })).toEqual({
      pressed: false,
      click: "open",
    });
    expect(
      classicDockToggle({ ...base, docked: false, panel: "dock" }),
    ).toEqual({ pressed: false, click: "open" });
  });
});

describe("whether the chat header flanks the messages", () => {
  /* TEST_SCENARIO: a 1024 px chat leaves (1024 - 749) / 2 - 16 = 121.5 px left of the well, and the agent menu reaches 8 px past its gap */
  it("TEST_SCENARIO: a wide chat whose margins hold the agent menu and New chat flanks the messages, as the design draws it", () => {
    expect(headerFlanks({ headerW: 1024, startW: 129, endW: 100 })).toBe(true);
    expect(headerFlanks({ headerW: 1400, startW: 300, endW: 100 })).toBe(true);
  });

  it("TEST_SCENARIO: an agent menu wider than the margin, with the sidebar expanded, moves into the messages' column instead of spilling under the sidebar", () => {
    expect(headerFlanks({ headerW: 1024, startW: 230, endW: 100 })).toBe(false);
    expect(headerFlanks({ headerW: 1100, startW: 170, endW: 100 })).toBe(false);
  });

  it("TEST_SCENARIO: a New chat wider than the right margin moves in too, so nothing leaves the chat on that side either", () => {
    expect(headerFlanks({ headerW: 1024, startW: 100, endW: 130 })).toBe(false);
  });
});
