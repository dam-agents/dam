// TEST_OVERVIEW: A Shared Agent's page tells an Agent Editor up front which sections only the owner changes. A section carries a lock when the viewer holds none of the scopes that change something in it; a section where they hold some, like Providers, is not locked. With the scopes the editor of this test holds, that is People, Connections, Browser and Channels, and nothing else. The owner holds every scope, so their page has no lock. Notices name the owner by email, or a former user when the account is gone. A viewer may see a section only when they hold the one scope its read needs: the owner sees every section, an editor with the list every editor holds sees General, People and Schedules, and a longer list opens more sections, locked until the list also holds a scope that changes them.
import {
  type AgentAccess,
  EDITOR_SCOPES,
  isScope,
  SANDBOX_SECTIONS,
  type Scope,
} from "api-server-api";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { TooltipProvider } from "../../components/ui/tooltip.js";
import {
  isLockedSection,
  maySeeSection,
  ownerName,
  SECTION_READ_SCOPE,
} from "../../modules/agents/lib/agent-permissions.js";
import {
  SandboxSectionNav,
  SECTIONS,
} from "../../modules/sandboxes/components/sandbox-section-nav.js";

const OWNER: AgentAccess = {
  role: "owner",
  editors: ["bob@example.com"],
};

const EDITOR: AgentAccess = {
  role: "editor",
  ownerEmail: "alice@example.com",
  editors: ["bob@example.com"],
  scopes: [
    "agent:read",
    "settings:manage",
    "envVars:manage",
    "lifecycle:manage",
    "spendLimits:manage",
    "egressRules:manage",
    "skills:manage",
    "schedules:manage",
    "chatForms:manage",
    "environments:manage",
  ],
};

const lockedFor = (access: AgentAccess) =>
  SECTIONS.map((e) => e.section).filter((s) => isLockedSection(access, s));

describe("locked sections", () => {
  // TEST_SCENARIO: AC-5. An editor sees a lock on People, Connections and Channels, and on Browser while they may not use the Agent's sessions, whose side panels the browser is one of; on no other section.
  it("locks only the owner's sections for an editor", () => {
    expect(lockedFor(EDITOR)).toEqual([
      "people",
      "connections",
      "browser",
      "channels",
    ]);
  });

  // TEST_SCENARIO: AC-10. The owner's page is unchanged: no section carries a lock.
  it("locks nothing for the owner", () => {
    expect(lockedFor(OWNER)).toEqual([]);
  });

  // TEST_SCENARIO: The nav shows a lock with a reason next to each locked section's name.
  it("marks each locked section in the nav", () => {
    const html = renderToStaticMarkup(
      createElement(
        TooltipProvider,
        null,
        createElement(SandboxSectionNav, {
          sections: SECTIONS,
          active: "setup",
          onNavigate: () => {},
          locked: new Set(lockedFor(EDITOR)),
        }),
      ),
    );
    expect(html.match(/data-testid="section-lock"/g)).toHaveLength(4);
    expect(html).toContain("Only the owner changes this");
  });
});

const editorHolding = (scopes: readonly Scope[]): AgentAccess => ({
  ...EDITOR,
  scopes: [...scopes],
});

const seenBy = (access: AgentAccess) =>
  SANDBOX_SECTIONS.filter((s) => maySeeSection(access, s));

describe("the sections a viewer may see", () => {
  // TEST_SCENARIO: The owner holds every scope, so every section opens for them.
  it("shows the owner every section", () => {
    expect(seenBy(OWNER)).toEqual([...SANDBOX_SECTIONS]);
  });

  // TEST_SCENARIO: An editor holds `agent:read` and `schedules:manage` today. The server refuses them every other read on the Agent, so only General, People and Schedules open.
  it("shows General, People and Schedules to an editor with the list every editor holds", () => {
    expect(seenBy(editorHolding(EDITOR_SCOPES))).toEqual([
      "setup",
      "people",
      "schedules",
    ]);
  });

  // TEST_SCENARIO: The list will grow per Agent. A viewer who also holds `egressRules:read` opens Network access and finds it locked; with `egressRules:manage`, which includes the read, it opens without a lock.
  it("opens a section for a longer list, locked until the list changes it", () => {
    const reads = editorHolding([...EDITOR_SCOPES, "egressRules:read"]);
    expect(seenBy(reads)).toContain("network");
    expect(isLockedSection(reads, "network")).toBe(true);

    const manages = editorHolding([...EDITOR_SCOPES, "egressRules:manage"]);
    expect(seenBy(manages)).toContain("network");
    expect(isLockedSection(manages, "network")).toBe(false);
  });

  // TEST_SCENARIO: Every section names one scope to see it, and each of those is a scope the platform knows, so no section opens by default and none asks for a scope nobody can hold.
  it("names a known scope for every section", () => {
    expect(Object.keys(SECTION_READ_SCOPE).sort()).toEqual(
      [...SANDBOX_SECTIONS].sort(),
    );
    for (const scope of Object.values(SECTION_READ_SCOPE))
      expect(isScope(scope), scope).toBe(true);
  });
});

describe("the owner named in a notice", () => {
  // TEST_SCENARIO: A notice says who to ask: the owner's email, or a former user when the owner's account is gone.
  it("names the owner, or a former user", () => {
    expect(ownerName(EDITOR)).toBe("alice@example.com");
    expect(ownerName({ ...EDITOR, ownerEmail: null })).toBe("a former user");
  });
});
