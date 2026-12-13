# Sourced by the launch scripts: points Copilot's BYOK provider at the Model
# Router on the machine's loopback. Copilot speaks one wire API per process, so it
# runs on the providers that serve Chat Completions.
# The app the image unpacked at build time, so no start unpacks it into $HOME.
# copilot on PATH is aube's shim in node_modules/.bin, or npm's link to the
# package's loader.
bin="$(dirname "$(readlink -f "$(command -v copilot)")")"
for dist in "$bin/../@github/copilot/dist" "$bin/dist"; do
  [ -d "$dist" ] && { COPILOT_CLI_DIST_DIR="$(cd "$dist" && pwd)"; export COPILOT_CLI_DIST_DIR; break; }
done
unset bin dist
COPILOT_PROVIDER_BASE_URL="${PLATFORM_MODEL_ROUTER_URL:-http://127.0.0.1:24180}/v1"
COPILOT_PROVIDER_TYPE=openai
COPILOT_PROVIDER_WIRE_API=completions
: "${COPILOT_PROVIDER_API_KEY:=dummy-placeholder}"
# BYOK refuses to start without a model: the session's, else the router's
# default the runtime names, else one the router refuses with its reason.
COPILOT_MODEL="${PLATFORM_MODEL:-${COPILOT_MODEL:-platform-no-model}}"
COPILOT_PROVIDER_HEADERS="X-Platform-Harness: copilot"
# Only a terminal sets HARNESS_SESSION_ID; a chat process serves many sessions.
[ -z "${HARNESS_SESSION_ID:-}" ] || COPILOT_PROVIDER_HEADERS="$COPILOT_PROVIDER_HEADERS
X-Platform-Session: $HARNESS_SESSION_ID"
# Copilot offers a session only the models its providers list, and the
# variables above list one, so it refused every other model the router serves.
# A providers file lists them all under one provider, "platform": Copilot names
# each `platform/<name>` (`valuePrefix` in the runtime manifest) and sends the
# name alone. A file named in COPILOT_PROVIDERS_CONFIG wins over the variables,
# which stay for a router that lists no model yet; the runtime recycles the
# process when the list lands. Each process gets its own file, since a
# terminal's headers name its session.
copilot_providers="$(mktemp "${TMPDIR:-/tmp}/copilot-providers.XXXXXX")"
if [ -n "$copilot_providers" ] && curl -fsS --max-time 20 -H "X-Platform-Harness: copilot" "$COPILOT_PROVIDER_BASE_URL/models" 2>/dev/null |
  jq -e --arg base "$COPILOT_PROVIDER_BASE_URL" --arg key "$COPILOT_PROVIDER_API_KEY" \
    --arg headers "$COPILOT_PROVIDER_HEADERS" '
    [.data[]?.id | strings] as $ids | select($ids | length > 0) |
    { providers: [{ name: "platform", type: "openai", wireApi: "completions", baseUrl: $base, apiKey: $key,
        headers: ($headers | split("\n") | map(capture("^(?<key>[^:]+): *(?<value>.*)$")) | from_entries) }],
      models: [$ids[] | { id: ., provider: "platform" }] }' >"$copilot_providers"; then
  COPILOT_PROVIDERS_CONFIG="$copilot_providers"
  # A terminal starts on this model, named as Copilot lists it; a chat gets
  # the session's model before each prompt.
  COPILOT_MODEL="$(jq -r --arg m "$COPILOT_MODEL" \
    '[.models[].id] | (if any(.[]; . == $m) then $m else .[0] end) | "platform/" + .' "$copilot_providers")"
  export COPILOT_PROVIDERS_CONFIG
else
  [ -z "$copilot_providers" ] || rm -f "$copilot_providers"
  echo "copilot-router: the model router listed no model; Copilot starts on $COPILOT_MODEL alone" >&2
fi
unset copilot_providers
# "true" also trusts the working directory; the pod is the boundary, and
# nobody answers a permission prompt on a schedule or channel turn.
COPILOT_ALLOW_ALL=true
export COPILOT_PROVIDER_BASE_URL COPILOT_PROVIDER_TYPE COPILOT_PROVIDER_WIRE_API \
  COPILOT_PROVIDER_API_KEY COPILOT_MODEL COPILOT_PROVIDER_HEADERS COPILOT_ALLOW_ALL
