Feature: Sharing a knowledge base
  Creating new knowledge base shares is paused while sharing is retired, so kbShares.create refuses new shares.
  Existing active shares remain served, refreshable, rotatable, and revocable.

  Rule: New knowledge base shares cannot be created while sharing is paused

    Example: Ada tries to share a knowledge base while sharing is paused
      Given Ada has a knowledge base called "handbook" that shares its folder "wiki"
      When Ada tries to share "handbook"
      Then Ada is refused because sharing is paused
