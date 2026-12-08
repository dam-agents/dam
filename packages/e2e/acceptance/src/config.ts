export {
  baseUrl,
  keycloakClientId,
  keycloakRealm,
  keycloakUrl,
} from "e2e-shared";

export const mockTemplateId = "mock";

export const accountPassword =
  process.env.PLATFORM_ACCEPTANCE_PASSWORD ?? "acceptance-e2e";

export const accountSlots = 1;
