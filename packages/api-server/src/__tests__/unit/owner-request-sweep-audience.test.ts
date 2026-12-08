import { describe, it, expect } from "vitest";
import { PgDialect } from "drizzle-orm/pg-core";
import { ownersWhoGetCardsWhere } from "../../modules/channels/infrastructure/owner-request-cards-repository.js";

/**
 * TEST_OVERVIEW: The audience the owner-request sweep reads in one query. It has
 * to name the owners whose link answers approvals — a sign-in link in an active
 * workspace, a legacy sign-in link while only one install is active, and an
 * email pairing in a workspace that is both active and trusted — and it has to
 * leave out a workspace nobody trusts. The check renders the production
 * condition, so a query that forgot the email branch fails it again.
 */

const TEAM = "T1";
const OTHER = "T2";

function render(audience: "everyone" | "stored-on", trusted: string[]) {
  const query = new PgDialect().sqlToQuery(
    ownersWhoGetCardsWhere(audience, trusted) as never,
  );
  return { sql: query.sql, params: query.params };
}

describe("the sweep's audience query", () => {
  /**
   * TEST_SCENARIO: A trusted email pairing is part of the audience, next to the
   * sign-in links, in an install that leaves the feature to each owner.
   */
  it("reads a sign-in link and a trusted email pairing", () => {
    const { sql, params } = render("stored-on", [TEAM]);
    expect(params).toContain("oauth");
    expect(params).toContain("email");
    expect(params).toContain(TEAM);
    expect(sql).toContain("is null");
    expect(sql).toContain("count(*)");
  });

  /**
   * TEST_SCENARIO: With no workspace trusted, no email link is read at all, so
   * an install that never vouched for one sweeps exactly the owners main swept.
   */
  it("leaves every email link out while nothing is trusted", () => {
    const { params } = render("stored-on", []);
    expect(params).toContain("oauth");
    expect(params).not.toContain("email");
    expect(params).not.toContain(TEAM);
  });

  /**
   * TEST_SCENARIO: With the feature on for everyone, the audience is the links
   * alone: nothing reads a stored switch.
   */
  it("reads no stored switch for an install that turns the feature on", () => {
    const everyone = render("everyone", [TEAM]);
    const storedOn = render("stored-on", [TEAM]);
    expect(everyone.sql).not.toContain("user_features");
    expect(storedOn.sql).toContain("user_features");
    expect(everyone.params).not.toContain(OTHER);
  });
});
