// @vitest-environment happy-dom
// TEST_OVERVIEW: The sign-in page shows one button per identity provider of the realm, labelled with the provider's display name. The IBM sign-in providers, w3id and IBMid, also show the IBM logo, so both can be offered side by side while sign-in moves from w3id to IBMid. Every other provider shows only its label.
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";

import { SocialProviderButton } from "../login/components/social-provider-button.js";

function renderButton(alias: string, displayName: string) {
  const host = document.createElement("div");
  host.innerHTML = renderToStaticMarkup(
    <SocialProviderButton
      provider={{ alias, displayName, loginUrl: `/broker/${alias}/login` }}
    />,
  );
  return host.querySelector(`#social-${alias}`)!;
}

// TEST_SCENARIO: Keycloak keeps the alias as the admin typed it, so an IBMid provider can be `ibmid` or `IBMid`. Each IBM provider's button carries the IBM logo next to its label.
it.each([
  ["w3id", "Continue with w3id"],
  ["ibmid", "Continue with IBMid"],
  ["IBMid", "Continue with IBMid"],
])("the %s button shows the IBM logo", (alias, displayName) => {
  const button = renderButton(alias, displayName);
  expect(button.querySelector("img")?.getAttribute("src")).toMatch(
    /ibm-logo\.svg$/,
  );
  expect(button.textContent).toBe(displayName);
});

// TEST_SCENARIO: A provider that is not an IBM one shows only its label, with no IBM logo.
it("another provider's button shows no logo", () => {
  const button = renderButton("github", "Continue with GitHub");
  expect(button.querySelector("img")).toBeNull();
  expect(button.textContent).toBe("Continue with GitHub");
});
