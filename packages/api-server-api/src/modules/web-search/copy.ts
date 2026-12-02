// UNIT_BOUNDARY_DESCRIPTION: how many more queries one allowed search request may run on the provider. The IBM LiteLLM proxy lets the model search again with queries it writes itself after reading the first results, up to its default of three searches per request, and reports only the first, so an approval covers the approved query and this many more.
export const WEB_SEARCH_FOLLOW_UP_QUERIES = 2;

export const WEB_SEARCH_HARNESSES_COVERED =
  "Claude Code, and any harness that searches through the Messages API, on an Anthropic key, the Claude subscription or IBM LiteLLM";

// UNIT_BOUNDARY_DESCRIPTION: the searches the control cannot hold, because the provider runs them inside its reply to a normal model call. The gateway refuses a model call that asks for one, and Codex, which asks in every call, starts with its built-in search off.
export const WEB_SEARCH_HARNESSES_REFUSED =
  "A search that a model provider runs inside its reply, as Codex's built-in web search is,";
// UNIT_BOUNDARY_DESCRIPTION: how an agent with control on searches on an install with a search key: through the platform's own search tool, which every harness has, and not through a search of the harness or of the model provider.
export const WEB_SEARCH_PLATFORM_TOOL =
  "The agent searches through the platform's own web search tool, on every harness, and the platform runs exactly the query you allowed.";
