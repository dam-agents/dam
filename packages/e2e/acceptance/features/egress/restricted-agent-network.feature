Feature: A restricted agent's network
  A restricted agent reaches hosts inside the organization freely.
  A request to any other host leaves only when the owner saw the whole request and allowed it, once.
  On the suite's install "postman-echo.com" is inside the organization and "httpbin.org" is not.

  # Every Rule is skipped as well as marked @wip: it waits for the
  # implementation pull requests of #7529, and its steps need calls that land
  # with them.

  @skip @wip
  Rule: A restricted agent reaches a host inside the organization without asking

    Example: vault reaches a status page inside the organization
      Given Ada has a running restricted agent called "vault"
      When Ada asks "vault" to call "https://postman-echo.com/status/204"
      Then Ada sees that "vault" got status 204
      And Ada sees no waiting network approval of "vault"

  @skip @wip
  Rule: A request to a host outside the organization waits with everything it carries, and an allow sends only that request

    @ui
    Example: Ada sees the whole of vault's request
      Given Ada has a running restricted agent called "vault"
      When Ada asks "vault" to post "name=Ada" to "https://httpbin.org/post?team=blue" with the header "X-Note: hello"
      Then Ada sees a waiting network approval of "vault" for "POST httpbin.org/post?team=blue"
      And that approval shows the header "X-Note: hello" and the body "name=Ada"

    @ui
    Example: vault's allowed request goes out and leaves no rule
      Given Ada has a running restricted agent called "vault"
      And "vault" is waiting for Ada's verdict on a post of "name=Ada" to "https://httpbin.org/post"
      When Ada allows that request once
      Then the waiting request of "vault" gets status 200
      And Ada sees no rule of "vault" for all of "httpbin.org"

  @skip @wip
  Rule: A request that cannot be shown whole is refused and never waits

    Example: vault's large upload is refused
      Given Ada has a running restricted agent called "vault"
      When Ada asks "vault" to post 100 KiB of text to "https://httpbin.org/post"
      Then Ada sees that "vault" was refused, because the request is too large to show
      And Ada sees no waiting network approval of "vault"

  @skip @wip
  Rule: Nobody opens the network or the web search of a restricted agent

    Example: Ada cannot allow a host by hand
      Given Ada has a running restricted agent called "vault"
      When Ada allows "GET" requests to "httpbin.org/*" for "vault"
      Then Ada is refused, because "vault" is restricted

    Example: Ada cannot let vault search the web without asking
      Given Ada has a running restricted agent called "vault"
      When Ada turns web search control off for "vault"
      Then Ada is refused, because "vault" is restricted
