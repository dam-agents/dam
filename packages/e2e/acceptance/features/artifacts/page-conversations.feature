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

    @ui
    Example: Ada is told at once that chat on her unsealed board needs a sealed page
      Given Ada has the page conversations feature turned on
      And Ada has the sealed artifacts feature turned off
      And Ada has a running agent called "helper"
      And "helper" has published a chat page "board"
      When Ada opens the artifact "board"
      Then Ada is told at once that chat on "board" needs a sealed page

    @ui
    Example: Ada, with page conversations off, is told at once that chat on her board is turned off
      Given Ada has the page conversations feature turned off
      And Ada has the sealed artifacts feature turned on
      And Ada has a running agent called "helper"
      And "helper" has published a chat page "board"
      When Ada opens the artifact "board"
      Then Ada is told at once that chat on "board" is turned off for her

    @ui
    Example: Ben is told on the share link of Ada's board that chat is not available there
      Given Ada has the page conversations feature turned on
      And Ada has the sealed artifacts feature turned on
      And Ada has a running agent called "helper"
      And "helper" has published a chat page "board"
      And Ada has named Ben a viewer of "board"
      When Ben opens the share link of "board"
      Then Ben is told on "board" at once that chat is not available on a share link

    @ui
    Example: Jo, signed out, is told on Ada's public board that chat is not available in its snapshot
      Given Ada has the page conversations feature turned on
      And Ada has the sealed artifacts feature turned on
      And Ada has a running agent called "helper"
      And "helper" has published a chat page "board"
      And Ada has made "board" public
      When Jo opens the share link of "board" without signing in
      Then Jo is told on "board" at once that chat is not available in a snapshot

  Rule: A page chats with its agent in a conversation of its own

    @ui
    Example: Ada says Hello from her board and reads helper's answer there, not in the chat beside it
      Given Ada has the page conversations feature turned on
      And Ada has the sealed artifacts feature turned on
      And Ada has a running agent called "helper" that answers "Hello Ada"
      And "helper" has published a chat page "board"
      And Ada has an answer from "helper" to "Good morning" in the chat
      When Ada sends "Hello" from "board" beside her chat with "helper"
      Then Ada reads "Hello Ada" in the chat of "board"
      And the chat beside "board" does not show "Hello"

  Rule: The owner finds a conversation again

    @ui
    Example: Ada opens her board again and finds what she and helper said
      Given Ada has the page conversations feature turned on
      And Ada has the sealed artifacts feature turned on
      And Ada has a running agent called "helper" that answers "Hello Ada"
      And "helper" has published a chat page "board"
      And Ada has sent "Hello" from "board" and read the answer "Hello Ada"
      When Ada opens the artifact "board"
      Then Ada reads her "Hello" and the answer "Hello Ada" in the chat of "board"

  Rule: The owner can stop a reply

    # The suite's mock agent answers session/cancel and goes on writing its
    # scripted reply, so a reply it writes never ends stopped. Stop is checked
    # with a real harness in the smoke test.
    @ui @skip
    Example: Ada stops helper's long reply on her board
      Given Ada has the page conversations feature turned on
      And Ada has the sealed artifacts feature turned on
      And Ada has a running agent called "helper"
      And "helper" writes a long reply that starts with "Counting"
      And "helper" has published a chat page "board"
      And Ada has sent "Count to sixty" from "board", and its reply runs
      When Ada stops the reply on "board"
      Then Ada is told on "board" that the reply stopped

  Rule: A page reads what the agent writes and the title of each step, never a step's result

    @ui
    Example: Ada's board shows the step "Read sales.csv" and helper's answer, never what the step read
      Given Ada has the page conversations feature turned on
      And Ada has the sealed artifacts feature turned on
      And Ada has a running agent called "helper"
      And "helper" answers "March fell by 4%" after a step "Read sales.csv" that read "the secret figures"
      And "helper" has published a chat page "board"
      When Ada sends "Why did March drop?" from "board"
      Then Ada reads the step "Read sales.csv" done and the answer "March fell by 4%" in the chat of "board"
      And the chat of "board" never shows "the secret figures"

  Rule: A reply that needs an approval waits for the owner

    @ui
    Example: Ada is told that helper's reply on her board waits for her approval
      Given Ada has the page conversations feature turned on
      And Ada has the sealed artifacts feature turned on
      And Ada has a running agent called "helper"
      And "helper" has published a chat page "board"
      When Ada sends from "board" a message whose reply needs her approval
      Then Ada is told on "board" that the reply waits for her approval
      And Ada is told beside "board" that the agent waits for her approval, with a way to its session

  Rule: Where a page cannot chat, its prompts reach its agent as before

    @ui
    Example: Ada's unsealed board still asks helper with page conversations on
      Given Ada has the page conversations feature turned on
      And Ada has the sealed artifacts feature turned off
      And Ada has a running agent called "helper"
      And "helper" has published an interactive page "board" that shows its page data "all green" and asks "refresh the board"
      When Ada opens the artifact "board"
      Then "helper" gets the prompt of "board"

  Rule: A page that uses a conversation is published, and its agent is told that the chat works only for the owner, in the app, on a sealed page

    Example: helper's ask page opens a conversation and is published with a warning
      Given Ada has an agent called "helper"
      When "helper" publishes an interactive page "ask" that opens a conversation while it loads and reads no page data
      Then Ada sees the artifact "ask" in the library
      And "helper" is told that the chat of "ask" works only for its owner, in the app, on a sealed page
