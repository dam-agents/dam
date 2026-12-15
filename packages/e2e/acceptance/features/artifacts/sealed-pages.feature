Feature: Sealed artifact pages
  A sealed artifact loads nothing from other sites and cannot send itself to another address.
  An owner seals all their artifacts with the sealed artifacts feature.

  Rule: A sealed artifact loads nothing from another site and cannot leave

    @ui
    Example: Ada's sealed logo page shows no image from another site
      Given Ada has the sealed artifacts feature turned on
      And Ada has an artifact "logo page" that shows an image from another site
      When Ada opens the artifact "logo page"
      Then nothing from "logo page" reaches the other site

    @ui
    Example: Ada's sealed tracker page sends no request from its script
      Given Ada has the sealed artifacts feature turned on
      And Ada has an artifact "tracker" whose script sends a request to another site
      When Ada opens the artifact "tracker"
      Then nothing from "tracker" reaches the other site

    @ui
    Example: Ada's sealed redirect page does not reach the site it sends itself to
      Given Ada has the sealed artifacts feature turned on
      And Ada has an artifact "redirect" that sends itself to another site
      When Ada opens the artifact "redirect"
      Then nothing from "redirect" reaches the other site

  Rule: A sealed artifact still works with its agent

    @ui
    Example: Ada's sealed board reads its page data and asks helper
      Given Ada has the sealed artifacts feature turned on
      And Ada has a running agent called "helper"
      And "helper" has published an interactive page "board" that shows its page data "all green" and asks "refresh the board"
      When Ada opens the artifact "board"
      Then Ada sees "all green" on "board"
      And "helper" gets the prompt of "board"

  # Waits for the steps that make an artifact public and open its share link
  # in a browser; no step of the suite does either yet.
  @skip @wip
  Rule: A sealed artifact's share link loads nothing from another site

    Example: Ben opens the share link of Ada's sealed poster, which shows an image from another site
      Given Ada has the sealed artifacts feature turned on
      And Ada has an artifact "poster" that shows an image from another site
      And Ada has made "poster" public
      When Ben opens the share link of "poster" without signing in
      Then nothing from "poster" reaches the other site
