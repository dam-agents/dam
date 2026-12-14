# Sourced by the launch scripts before they exec claude: for an agent that has
# the platform's own search tool (PLATFORM_WEB_SEARCH_TOOL), sets the flag that
# starts Claude Code without its built-in WebSearch tool. Such an agent searches
# through the platform tool, and its gateway refuses the search WebSearch sends.
# The flag takes a list of names, so the scripts put it last or in front of
# another flag, never in front of a prompt.
CLAUDE_WEB_SEARCH_OPTS=""
if [ -n "$PLATFORM_WEB_SEARCH_TOOL" ]; then
  CLAUDE_WEB_SEARCH_OPTS="--disallowedTools WebSearch"
fi
