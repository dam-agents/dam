Feature: A restricted agent's artifacts
  A restricted agent publishes static pages: they run no script and load nothing from another site.
  Its artifacts are deleted with it, and their share links end.

  Rule: A page that runs a script is refused, and the agent is told why

    Example: vault's scripted report is not published
      Given Ada has a running restricted agent called "vault"
      And "vault" publishes the scripted page "report" when it answers
      When Ada sends "publish the report" to "vault"
      Then Ada sees that "vault" was told to publish a static page
      And Ada does not have the artifact "report"

  Rule: Deleting the agent deletes its artifacts

    Example: vault's report goes with vault
      Given Ada has a running restricted agent called "vault"
      And "vault" has published the static page "report" for Ada
      When Ada deletes "vault"
      Then Ada does not have the artifact "report"
