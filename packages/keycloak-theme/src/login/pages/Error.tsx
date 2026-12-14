import { kcSanitize } from "keycloakify/lib/kcSanitize";
import type { PageProps } from "keycloakify/login/pages/PageProps";

import { buttonClass } from "../../components/button.js";
import type { I18n } from "../i18n.js";
import type { KcContext } from "../KcContext.js";

export default function Error(
  props: PageProps<Extract<KcContext, { pageId: "error.ftl" }>, I18n>,
) {
  const { kcContext, i18n, doUseDefaultCss, Template, classes } = props;
  const { message, client, skipLink } = kcContext;
  const { msg } = i18n;

  return (
    <Template
      kcContext={kcContext}
      i18n={i18n}
      doUseDefaultCss={doUseDefaultCss}
      classes={classes}
      displayMessage={false}
      headerNode={msg("errorTitle")}
    >
      <div className="space-y-6">
        <p
          className="text-foreground text-base leading-relaxed"
          dangerouslySetInnerHTML={{ __html: kcSanitize(message.summary) }}
        />

        {!skipLink && !!client?.baseUrl && (
          <a
            id="backToApplication"
            href={client.baseUrl}
            className={buttonClass({
              variant: "outline",
              size: "lg",
              className: "w-full",
            })}
          >
            {msg("backToApplication")}
          </a>
        )}
      </div>
    </Template>
  );
}
