Feature: Sealed artifact pages
  A sealed artifact loads nothing from other sites and cannot send itself to another address.
  An owner seals all their artifacts with the sealed artifacts feature.

  # Waits for the steps that turn on an internal feature for a person and
  # open a share link in a browser; no step of the suite does either yet.
  @skip @wip
  Rule: A sealed artifact's share link loads nothing from another site

    Example: Ben opens the share link of Ada's sealed poster, which shows an image from another site
      Given Ada has the sealed artifacts feature turned on
      And Ada has an artifact "poster" that shows an image from another site
      And Ada has made "poster" public
      When Ben opens the share link of "poster" without signing in
      Then nothing from "poster" reaches the other site
