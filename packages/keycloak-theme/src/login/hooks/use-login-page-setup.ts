import { useInitialize } from "keycloakify/login/Template.useInitialize";
import { useSetClassName } from "keycloakify/tools/useSetClassName";
import { useEffect } from "react";

import type { I18n } from "../i18n.js";
import type { KcContext } from "../KcContext.js";
import { useRotatingNameMeaning } from "./use-rotating-name-meaning.js";

export const BRAND_FALLBACK = "Platform";

const THEME_STORAGE_KEY = "platform-theme";
const THEME_URL_PARAM = "kc_theme";
const VALID_THEMES = new Set(["light", "dark", "system"]);

// UNIT_BOUNDARY_DESCRIPTION: what every page of the theme does before it draws, whatever its layout: applying the light/dark class on mount, Keycloak's own scripts (the session polling that notices a sign-in in another tab, and the realm's scripts) through keycloakify's useInitialize, the tab title, cleared html/body classes, and the brand name's rotating meaning. A page renders nothing until isReadyToRender.
export function useLoginPageSetup({
  kcContext,
  i18n,
  doUseDefaultCss,
  documentTitle,
}: {
  kcContext: KcContext;
  i18n: I18n;
  doUseDefaultCss: boolean;
  documentTitle?: string;
}) {
  const { realm } = kcContext;
  const { msgStr } = i18n;

  useEffect(() => {
    try {
      const fromUrl = new URLSearchParams(window.location.search).get(
        THEME_URL_PARAM,
      );
      let pref: string | undefined;
      if (fromUrl && VALID_THEMES.has(fromUrl)) {
        pref = fromUrl;
        try {
          localStorage.setItem(THEME_STORAGE_KEY, pref);
        } catch {}
      } else {
        try {
          const stored = localStorage.getItem(THEME_STORAGE_KEY);
          if (stored && VALID_THEMES.has(stored)) pref = stored;
        } catch {}
      }
      pref = pref || "system";

      const isDark =
        pref === "dark" ||
        (pref === "system" &&
          window.matchMedia("(prefers-color-scheme: dark)").matches);
      document.documentElement.classList.toggle("dark", isDark);
    } catch (e) {
      console.warn("[keycloak-theme] theme apply failed", e);
    }
  }, []);
  const nameMeaning = useRotatingNameMeaning(
    kcContext.properties.PLATFORM_BRAND_NAME_MEANINGS,
  );

  useEffect(() => {
    document.title =
      documentTitle ??
      (realm.displayNameHtml ||
        msgStr("loginTitle", realm.displayName || BRAND_FALLBACK));
  }, [documentTitle, msgStr, realm.displayNameHtml, realm.displayName]);

  useSetClassName({ qualifiedName: "html", className: "" });
  useSetClassName({ qualifiedName: "body", className: "" });

  const { isReadyToRender } = useInitialize({ kcContext, doUseDefaultCss });
  return { isReadyToRender, nameMeaning };
}

// UNIT_BOUNDARY_DESCRIPTION: whether a page shows Keycloak's message, as keycloakify's own Template decides: a warning raised by an app-initiated action is left out.
export function showsMessage(
  kcContext: Pick<KcContext, "message" | "isAppInitiatedAction">,
  displayMessage: boolean,
): boolean {
  return (
    displayMessage &&
    kcContext.message !== undefined &&
    (kcContext.message.type !== "warning" || !kcContext.isAppInitiatedAction)
  );
}
