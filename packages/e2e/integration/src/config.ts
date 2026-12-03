export const baseUrl = process.env.PLATFORM_BASE_URL ?? "http://localhost:4444";

export const keycloakUrl =
  process.env.PLATFORM_KEYCLOAK_URL ?? "http://keycloak.localhost:4444";

export const keycloakRealm = process.env.PLATFORM_KEYCLOAK_REALM ?? "platform";

export const keycloakClientId =
  process.env.PLATFORM_KEYCLOAK_CLIENT_ID ?? "platform-ui";

export const testUser = {
  username: process.env.PLATFORM_E2E_USERNAME ?? "dev",
  password: process.env.PLATFORM_E2E_PASSWORD ?? "dev",
};

/* UNIT_BOUNDARY_DESCRIPTION: the name the install gives its assistant, which the chart's brand default sets and no e2e overlay changes; a spec reads it here rather than spelling it out. */
export const assistantName = process.env.PLATFORM_E2E_ASSISTANT_NAME ?? "Dammy";

/* UNIT_BOUNDARY_DESCRIPTION: the accounts 16-assistant.spec.ts signs in as, which no other spec uses: every account gets an assistant, so a spec that needs one must not share an account whose assistant another lane deleted. */
export const assistantFirstUser = {
  username: process.env.PLATFORM_E2E_ASSISTANT_FIRST_USERNAME ?? "dammy-first",
  password: process.env.PLATFORM_E2E_ASSISTANT_PASSWORD ?? "dammy-e2e",
};

export const assistantOwnerUser = {
  username: process.env.PLATFORM_E2E_ASSISTANT_OWNER_USERNAME ?? "dammy-owner",
  password: process.env.PLATFORM_E2E_ASSISTANT_PASSWORD ?? "dammy-e2e",
};

/* UNIT_BOUNDARY_DESCRIPTION: the account 30-runner-scale-to-zero.spec.ts signs in as, which no other spec uses: the controller scales an owner's VM runner to zero only once every Agent of that owner has been asleep for the install's idleScaleDown, so the spec needs an owner whose Agents are its own. */
export const scaleToZeroUser = {
  username: process.env.PLATFORM_E2E_SCALE_ZERO_USERNAME ?? "dammy-scale",
  password: process.env.PLATFORM_E2E_SCALE_ZERO_PASSWORD ?? "dammy-e2e",
};

/* UNIT_BOUNDARY_DESCRIPTION: the account 01-auth.spec.ts proves the Terms gate on, which no setup accepts the Terms for, so the gate stands when that spec runs whatever ran before it. */
export const termsGateUser = {
  username: process.env.PLATFORM_E2E_TERMS_GATE_USERNAME ?? "terms-gate",
  password: process.env.PLATFORM_E2E_TERMS_GATE_PASSWORD ?? "terms-gate-e2e",
};
