# Sourced by the launch scripts before they exec codex: with web search control
# on for the agent (PLATFORM_WEB_SEARCH_CONTROL), puts the -c flag that turns
# Codex's built-in web search off in front of "$@". Codex declares that search
# as a hosted tool in every model call, the provider runs it inside its reply,
# and the gateway of such an agent refuses a call that declares it. A -c flag
# outranks every config file, so ~/.codex/config.toml cannot turn it back on.
if [ -n "$PLATFORM_WEB_SEARCH_CONTROL" ]; then
  set -- -c 'web_search="disabled"' "$@"
fi
