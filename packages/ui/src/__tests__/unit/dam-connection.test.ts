// TEST_OVERVIEW: The Connection an Agent reaches this install through says the truth wherever the owner meets it. Where no one Agent's grant is in view its row says that agents act as themselves; an Agent the owner let act as them warns that anyone who can drive it can act as them on the platform, on its Connections page and in the editors and channel-bind flows. The owner creates it from the catalog, which never takes a credential by hand.
import { describe, expect, it } from "vitest";

import { getBrand } from "../../brand.js";
import { connectionKindSubtitle } from "../../modules/connections/lib/catalog-providers.js";
import { connectionDetail } from "../../modules/connections/lib/connection-detail.js";
import {
  damAudienceSentence,
  damHoldWarns,
  isDamConnection,
} from "../../modules/connections/lib/dam-connection.js";

describe("the DAM connection", () => {
  // TEST_SCENARIO: the Connection is named by its template. Where no one Agent's grant is in view, its line says what an Agent that gets it does: it acts as itself. It never says "acts as you" there, since that is true only of an Agent the owner chose it for.
  it("reads as agents acting as themselves where no grant is in view", () => {
    const connection = {
      templateId: "dam",
      authKind: "header" as const,
    };
    expect(isDamConnection(connection)).toBe(true);
    expect(isDamConnection({ templateId: "github" })).toBe(false);
    expect(connectionDetail(connection).account).toBe(
      "Agents act as themselves on " + getBrand().name,
    );
  });

  // TEST_SCENARIO: an Agent that holds it as its owner warns on every surface that widens who can drive the Agent; an unread library counts as holding it, since a missing warning costs more than a wrong one.
  it("warns for an agent that holds it, also when that cannot be read", () => {
    expect(damHoldWarns("held")).toBe(true);
    expect(damHoldWarns("unknown")).toBe(true);
    expect(damHoldWarns("not-held")).toBe(false);
  });

  // TEST_SCENARIO: the tag beside a Connection's name never shows the address the Connection that drives this install reaches, while another header Connection still shows its own host.
  it("keeps the install's own address off its row", () => {
    expect(
      connectionKindSubtitle(
        {
          templateId: "dam",
          authKind: "header",
          host: "dam-platform-apiserver.dam-dev.svc.cluster.local",
        } as never,
        undefined,
      ),
    ).toBe("");
    expect(
      connectionKindSubtitle(
        {
          templateId: "wiki",
          authKind: "header",
          host: "wiki.example.com",
        } as never,
        undefined,
      ),
    ).toBe("wiki.example.com");
  });

  // TEST_SCENARIO: whoever can steer the agent acts as the owner, so each flow names who that is.
  it("names its audience in one sentence", () => {
    expect(damAudienceSentence("Acme", "anyone you add as an editor")).toBe(
      "This agent holds the Acme connection, so anyone you add as an editor can act as you on Acme.",
    );
    expect(damAudienceSentence("Acme", "anyone in this chat")).toContain(
      "anyone in this chat can act as you on Acme",
    );
  });
});
