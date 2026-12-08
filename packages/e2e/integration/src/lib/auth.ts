import type { Page } from "@playwright/test";
import {
  type Account,
  acceptTerms,
  getAccessToken as sharedGetAccessToken,
  signInViaUi,
  submitKeycloakLoginForm as sharedSubmitKeycloakLoginForm,
} from "e2e-shared";

import { testUser } from "../config.js";

export { acceptTerms };

export function getAccessToken(user: Account = testUser): Promise<string> {
  return sharedGetAccessToken(user);
}

export function submitKeycloakLoginForm(
  page: Page,
  user: Account = testUser,
): Promise<void> {
  return sharedSubmitKeycloakLoginForm(page, user);
}

export function loginViaUi(
  page: Page,
  user: Account = testUser,
): Promise<void> {
  return signInViaUi(page, user);
}
