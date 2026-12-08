// TEST_OVERVIEW: The words of the security check. Its Internal features row
// TEST_OVERVIEW: names the install's assistant from the brand and says where the
// TEST_OVERVIEW: person chooses how much a check does. The levels say in a few
// TEST_OVERVIEW: plain words what each one runs, and only the top one says that
// TEST_OVERVIEW: it runs the person's other agents and costs there. None of the
// TEST_OVERVIEW: words is a term of the platform. The alert's headline counts
// TEST_OVERVIEW: the problems.
import { describe, expect, it } from "vitest";

import { getBrand } from "../../brand.js";
import {
  securityCheckLevelIntro,
  securityCheckLevelOptions,
} from "../../modules/assistants/lib/security-check-levels.js";
import { securityCheckFeatureRow } from "../../modules/features/lib/security-check-feature-row.js";
import { securityCheckHeadline } from "../../modules/home/lib/security-check-copy.js";

const brand = { ...getBrand(), assistantName: "Ada" };

describe("the security check's row in Internal features", () => {
  // TEST_SCENARIO: the row is the `security-check` feature. A branded install shows its own assistant's name, so nothing is hardcoded, and points to the assistant's settings under General.
  it("takes the assistant's name from the brand", () => {
    const row = securityCheckFeatureRow(brand);
    expect(row.id).toBe("security-check");
    expect(row.description).toContain("Ada looks for security problems");
    expect(row.description).toContain("Ada's settings, under General");
    expect(row.description).not.toContain("Dambledore");
  });
});

describe("the levels of the security check", () => {
  const described = (value: string): string =>
    securityCheckLevelOptions(brand).find((option) => option.value === value)
      ?.description ?? "";

  // TEST_SCENARIO: a person reads three levels, from none to the most, in that order, before they choose.
  it("lists the levels from off to deep", () => {
    expect(
      securityCheckLevelOptions(brand).map((option) => option.label),
    ).toEqual(["Off", "Standard", "Deep"]);
  });

  // TEST_SCENARIO: the standard level says that the assistant checks alone and that the person's other agents do not run.
  it("says that the standard check runs no other agent", () => {
    expect(described("standard")).toMatch(/Ada checks on its own/i);
    expect(described("standard")).toMatch(/other agents do not run/i);
  });

  // TEST_SCENARIO: the top level is the only one that runs the person's other agents, so its words say that those agents run and cost what they usually cost. The words promise no number of runs, because the platform enforces none.
  it("says that only the top level runs other agents, at their cost", () => {
    expect(described("deep")).toContain("Ada");
    expect(described("deep")).toMatch(/agents you share with other people/i);
    expect(described("deep")).toMatch(/run\b.*\bat their usual cost\b/i);
    expect(described("deep")).not.toMatch(/\bonce\b/);
    expect(described("off")).toBe("No weekly check.");
  });

  // TEST_SCENARIO: a person who does not know the platform's terms reads the intro and every level: one or two short sentences each, with no "turn", no "model", no "effort" and no "accounts at risk".
  it("keeps the words short and free of the platform's terms", () => {
    const intro = securityCheckLevelIntro(brand);
    const words = [
      intro,
      securityCheckFeatureRow(brand).description,
      ...securityCheckLevelOptions(brand).map((option) => option.description),
    ];
    for (const text of words) {
      expect(text).not.toMatch(/\bturns?\b|\bmodel\b|\beffort\b|at risk/);
      expect(text.length).toBeLessThanOrEqual(190);
    }
    expect(intro).toContain("Ada");
    expect(intro).toMatch(/once a week/i);
    expect(intro).toMatch(/security problems.*alerts you when it finds one/i);
  });
});

describe("the security check alert's headline", () => {
  // TEST_SCENARIO: one problem reads in the singular and several are counted.
  it("counts the problems", () => {
    expect(securityCheckHeadline(1)).toBe("Your setup has 1 security problem");
    expect(securityCheckHeadline(3)).toBe("Your setup has 3 security problems");
  });
});
