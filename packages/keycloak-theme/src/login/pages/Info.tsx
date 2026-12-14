import { kcSanitize } from "keycloakify/lib/kcSanitize";
import type { PageProps } from "keycloakify/login/pages/PageProps";

import { buttonClass } from "../../components/button.js";
import type { I18n } from "../i18n.js";
import type { KcContext } from "../KcContext.js";

export default function Info(
  props: PageProps<Extract<KcContext, { pageId: "info.ftl" }>, I18n>,
) {
  const { kcContext, i18n, doUseDefaultCss, Template, classes } = props;
  const {
    messageHeader,
    message,
    requiredActions,
    skipLink,
    pageRedirectUri,
    actionUri,
    client,
  } = kcContext;
  const { advancedMsgStr, msg } = i18n;

  const bodyHtml =
    (message.summary?.trim() ?? "") +
    (requiredActions
      ? ` <b>${requiredActions.map((a) => advancedMsgStr(`requiredAction.${a}`)).join(", ")}</b>`
      : "");

  const action = (() => {
    if (skipLink) return null;
    if (pageRedirectUri)
      return { href: pageRedirectUri, label: msg("backToApplication") };
    if (actionUri) return { href: actionUri, label: msg("proceedWithAction") };
    if (client?.baseUrl)
      return { href: client.baseUrl, label: msg("backToApplication") };
    return null;
  })();

  return (
    <Template
      kcContext={kcContext}
      i18n={i18n}
      doUseDefaultCss={doUseDefaultCss}
      classes={classes}
      displayMessage={false}
      headerNode={
        <span
          dangerouslySetInnerHTML={{
            __html: kcSanitize(
              messageHeader ? advancedMsgStr(messageHeader) : message.summary,
            ),
          }}
        />
      }
    >
      <div className="space-y-6">
        <p
          className="text-foreground text-base leading-relaxed"
          dangerouslySetInnerHTML={{ __html: kcSanitize(bodyHtml) }}
        />

        {action && (
          <a
            href={action.href}
            className={buttonClass({
              variant: "outline",
              size: "lg",
              className: "w-full",
            })}
          >
            {action.label}
          </a>
        )}
      </div>
    </Template>
  );
}
