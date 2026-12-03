@journey @ui
Feature: First use
  A new owner meets a first agent, gets an answer, and tidies up.

  # @skip: the Generalist card makes an agent on the default image, with a
  # real harness, and the suite's accounts hold only a dummy model provider
  # key, so the agent cannot answer here: the journey would boot a whole
  # machine to fail (#7070).
  @skip
  Scenario: Jo meets a first agent
    Given Jo has a model provider connected
    When Jo signs in
    And Jo makes an agent from the Generalist starter kit, known here as "first"
    Then Jo sees an agent called "first"
    When Jo sends "hello" to "first"
    Then Jo sees "first" answer
    When Jo deletes "first"
    Then Jo does not see an agent called "first"
