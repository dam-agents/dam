// @vitest-environment happy-dom
// TEST_OVERVIEW: The grey dots of a return show only once its load has taken longer than most do, and once shown they stay long enough not to flicker. A load that answers before the delay shows nothing.
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useShownAfter } from "../../modules/sessions/hooks/use-shown-after.js";

const TIMING = { delayMs: 400, minMs: 300 };

let root: Root;
let shown = false;

function Probe({ on }: { on: boolean }) {
  shown = useShownAfter(on, TIMING);
  return null;
}

const render = (on: boolean) =>
  act(() => root.render(createElement(Probe, { on })));
const advance = (ms: number) => act(() => vi.advanceTimersByTime(ms));

beforeEach(() => {
  (
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  vi.useFakeTimers();
  shown = false;
  root = createRoot(document.createElement("div"));
});

afterEach(() => {
  act(() => root.unmount());
  vi.useRealTimers();
});

describe("a state shown only when it lasts", () => {
  // TEST_SCENARIO: the load answers after 250 ms, before the delay; nothing shows at any point.
  it("never shows a state shorter than the delay", () => {
    render(true);
    advance(250);
    expect(shown).toBe(false);
    render(false);
    advance(1000);
    expect(shown).toBe(false);
  });

  // TEST_SCENARIO: the load takes a second; the state shows at 400 ms and goes in the same render as the load ends, never a tick later, so a reply that ends with the load never shows grey dots after its working dots.
  it("shows after the delay and goes when the state ends", () => {
    render(true);
    advance(399);
    expect(shown).toBe(false);
    advance(1);
    expect(shown).toBe(true);
    advance(600);
    render(false);
    expect(shown).toBe(false);
    advance(1000);
    expect(shown).toBe(false);
  });

  // TEST_SCENARIO: the load answers 50 ms after the dots showed; they stay until 300 ms have passed since they showed.
  it("stays for the minimum once shown", () => {
    render(true);
    advance(450);
    expect(shown).toBe(true);
    render(false);
    advance(200);
    expect(shown).toBe(true);
    advance(100);
    expect(shown).toBe(false);
  });
});
