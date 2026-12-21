Feature: What a restricted agent shows
  A person's own browser loads what an agent wrote, so no network rule of the agent sees it.
  What a restricted agent wrote loads nothing from another site, and a link out of the organization asks first.
  An ordinary agent's reply shows as before.

  Rule: A restricted agent's reply loads no image from another site

    @ui
    Example: Ada sees the image in vault's reply as a link
      Given Ada has a running restricted agent called "vault"
      And "vault" has answered Ada with an image from another site
      When Ada reads the answer of "vault"
      Then Ada sees the image in the answer of "vault" as a link
      And nothing from the answer of "vault" reaches the other site

  Rule: A link out of the organization opens only after the person saw its whole address

    @ui
    Example: Ada is shown the whole address before vault's link opens
      Given Ada has a running restricted agent called "vault"
      And "vault" has answered Ada with a link to another site
      When Ada follows the link in the answer of "vault"
      Then Ada is asked whether to open the link, with its whole address
      And nothing from the answer of "vault" reaches the other site

  Rule: A PDF is readable without activating the agent's hidden actions

    @ui
    Example: Ada reads vault's PDF without sending its hidden data out
      Given Ada has a running restricted agent called "vault"
      And "vault" has given Ada a PDF with hidden outside actions
      When Ada reads the PDF from "vault"
      Then Ada can read the drawn PDF without activating its actions
      And nothing from the answer of "vault" reaches the other site

  Rule: An ordinary agent's reply still shows its image

    @ui
    Example: Ada sees the image in scout's reply
      Given Ada has a running agent called "scout"
      And "scout" has answered Ada with an image from another site
      When Ada reads the answer of "scout"
      Then the image in the answer of "scout" is loaded from the other site
