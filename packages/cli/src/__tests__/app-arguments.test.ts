// TEST_OVERVIEW: what `dam app` reads from the arguments a person or an agent types, before any call: an expiry as hours, days, a date or "never"; an idle timeout as minutes, hours or days, where "never" and zero keep the App awake and nothing else is guessed at; an endpoint as name:port with an optional ready path; and a changed ready path, or none.
import { describe, expect, it } from "vitest";
import {
  parseExpiry,
  parseIdleTimeout,
} from "../modules/app/domain/durations.js";
import { parseEndpoint, parseReady } from "../modules/app/domain/endpoints.js";

const NOW = new Date("2026-12-11T10:00:00.000Z");

describe("an App's expiry", () => {
  // TEST_SCENARIO: hours and days count from now, a date is kept as typed, and "never" publishes the App
  it("reads hours, days, a date and never", () => {
    expect(parseExpiry("48h", NOW)).toEqual({
      ok: true,
      value: "2026-12-13T10:00:00.000Z",
    });
    expect(parseExpiry("7d", NOW)).toEqual({
      ok: true,
      value: "2026-12-18T10:00:00.000Z",
    });
    expect(parseExpiry("2027-01-01T00:00:00Z", NOW)).toEqual({
      ok: true,
      value: "2027-01-01T00:00:00.000Z",
    });
    expect(parseExpiry("Never", NOW)).toEqual({ ok: true, value: "never" });
  });

  // TEST_SCENARIO: a word that is no date is refused with what the flag takes
  it("refuses what is no date", () => {
    const parsed = parseExpiry("soon", NOW);
    expect(parsed.ok).toBe(false);
    expect(!parsed.ok && parsed.message).toContain("--expires: soon");
  });
});

describe("an App's idle timeout", () => {
  // TEST_SCENARIO: minutes, hours and days become whole minutes
  it("reads minutes, hours and days", () => {
    expect(parseIdleTimeout("90m")).toEqual({ ok: true, value: 90 });
    expect(parseIdleTimeout("4h")).toEqual({ ok: true, value: 240 });
    expect(parseIdleTimeout("1d")).toEqual({ ok: true, value: 1440 });
    expect(parseIdleTimeout(" 2 H ")).toEqual({ ok: true, value: 120 });
  });

  // TEST_SCENARIO: "never" and a zero, bare or with a unit, keep the App awake
  it("keeps the App awake for never and zero", () => {
    for (const value of ["never", "NEVER", "0", "0m", "00h"])
      expect(parseIdleTimeout(value)).toEqual({ ok: true, value: "never" });
  });

  // TEST_SCENARIO: a bare number, another word, or a unit it does not know is refused, so nothing is guessed at
  it("refuses what it would have to guess", () => {
    for (const value of ["60", "off", "2w", "-5m", ""])
      expect(parseIdleTimeout(value).ok).toBe(false);
  });
});

describe("an App's endpoint", () => {
  // TEST_SCENARIO: name:port, and name:port:/path with the path that says it is ready
  it("reads a name, a port and a ready path", () => {
    expect(parseEndpoint("app:3000")).toEqual({
      ok: true,
      value: { name: "app", port: 3000 },
    });
    expect(parseEndpoint("api:8000:/healthz")).toEqual({
      ok: true,
      value: { name: "api", port: 8000, ready: "/healthz" },
    });
  });

  // TEST_SCENARIO: no port, a port out of range, a name the server would refuse and a ready path with a space are each refused before any call
  it("refuses what the server would refuse", () => {
    for (const value of ["app", "app:70000", "App:3000", "app:3000:/a b"])
      expect(parseEndpoint(value).ok).toBe(false);
  });

  // TEST_SCENARIO: a port the App's machine uses itself is refused before any call, with the reason
  it("refuses a port the App's machine uses itself", () => {
    for (const port of [8080, 5999, 24180])
      expect(parseEndpoint(`web:${port}`)).toEqual({
        ok: false,
        message: expect.stringContaining(`port ${port} is taken`),
      });
  });

  // TEST_SCENARIO: a changed ready path is endpoint=/path, and endpoint= with nothing after removes it
  it("reads a changed ready path, or none", () => {
    expect(parseReady("app=/up")).toEqual({ ok: true, value: ["app", "/up"] });
    expect(parseReady("app=")).toEqual({ ok: true, value: ["app", null] });
    expect(parseReady("=/up").ok).toBe(false);
    expect(parseReady("app=up").ok).toBe(false);
  });
});
