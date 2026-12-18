Feature: Page conversations
  An interactive page holds a conversation with the agent that published it, in a Session the platform picks from the page, a name and the page's owner.
  The owner chats from the page in the app, sees the reply while the agent writes it and the title of each step, can stop it, and finds the conversation again later.
  A conversation opens only for the owner, on a sealed page, with the page conversations feature on; everywhere else the page is told why.

  Rule: A page's conversation opens only for its owner, on a sealed page

    Example: Ada opens the conversation "main" of her sealed board
      Given Ada has the page conversations feature turned on
      And Ada has the sealed artifacts feature turned on
      And Ada has a running agent called "helper"
      And "helper" has published an interactive page "board"
      When Ada opens the conversation "main" of "board"
      Then Ada gets the conversation "main" of "board" with "helper", with no message yet

    Example: Ben is refused a conversation of Ada's board
      Given Ada has the page conversations feature turned on
      And Ada has the sealed artifacts feature turned on
      And Ada has a running agent called "helper"
      And "helper" has published an interactive page "board"
      When Ben opens the conversation "main" of "board"
      Then Ben is refused the conversation "main" of "board"

    Example: Ben, an editor of helper, is refused a conversation of Ada's board
      Given Ada has the page conversations feature turned on
      And Ada has the sealed artifacts feature turned on
      And Ada has a running agent called "helper"
      And Ada has named Ben an editor of "helper"
      And "helper" has published an interactive page "board"
      When Ben opens the conversation "main" of "board"
      Then Ben is refused the conversation "main" of "board"

    Example: Ben, an editor of helper, is refused the list of conversations of Ada's board
      Given Ada has the page conversations feature turned on
      And Ada has the sealed artifacts feature turned on
      And Ada has a running agent called "helper"
      And Ada has named Ben an editor of "helper"
      And "helper" has published an interactive page "board"
      When Ben lists the conversations of "board"
      Then Ben is refused the conversations of "board"

    Example: Ada cannot open a conversation on a past version of her board
      Given Ada has the page conversations feature turned on
      And Ada has the sealed artifacts feature turned on
      And Ada has a running agent called "helper"
      And "helper" has published an interactive page "board"
      And "board" has a newer version
      When Ada opens the conversation "main" on the first version of "board"
      Then Ada is told that chat is not available on a past version of "board"

  @todo
  Rule: A page chats with its agent in a conversation of its own

  @todo
  Rule: The owner finds a conversation again

  @todo
  Rule: The owner can stop a reply

  @todo
  Rule: A page reads what the agent writes and the title of each step, never a step's result

  @todo
  Rule: A reply that needs an approval waits for the owner

  Rule: Where a page cannot chat, its prompts reach its agent as before

    @ui
    Example: Ada's unsealed board still asks helper with page conversations on
      Given Ada has the page conversations feature turned on
      And Ada has the sealed artifacts feature turned off
      And Ada has a running agent called "helper"
      And "helper" has published an interactive page "board" that shows its page data "all green" and asks "refresh the board"
      When Ada opens the artifact "board"
      Then "helper" gets the prompt of "board"
