Feature: Sharing an artifact
  An owner shares an artifact through its share link: a private artifact has none, a restricted one opens to the people the owner names, a public one to anyone holding it.
  A folder has a public page of its own.

  @todo
  Rule: A private artifact has no share link

  @todo
  Rule: A public artifact's share link opens for anyone who holds it, without signing in

  # Waits for the steps that restrict an artifact to named people and open
  # its share link signed in on the share host; no step of the suite does
  # either yet.
  @skip @wip
  Rule: A restricted artifact's share link opens only for its owner and the people the owner names

    Example: Ben, a viewer of report, reads report and is refused notes
      Given Ada has a running agent called "builder" that publishes the artifacts "report" and "notes"
      And Ada has restricted "report" and "notes" to the people she names
      And Ada has named Ben a viewer of "report"
      When Ben opens the share links of "report" and "notes"
      Then Ben reads "report"
      And Ben is refused "notes"

    Example: Ben, a viewer of report, changes nothing of it
      Given Ada has a running agent called "builder" that publishes an artifact "report"
      And Ada has restricted "report" to the people she names
      And Ada has named Ben a viewer of "report"
      When Ben tries to delete "report"
      Then Ben does not find "report"
      And Ada still has the artifact "report"

  @todo
  Rule: Only the owner makes a restricted artifact public; an agent only adds and removes its viewers

  @todo
  Rule: A folder's public page lists only the public artifacts in it
