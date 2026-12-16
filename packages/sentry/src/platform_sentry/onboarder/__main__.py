"""``python -m platform_sentry.onboarder``: run the onboarder (``run``, the default), or decide one
agent on one Connection with no cluster and no API (``decide``, a dev tool)."""

from __future__ import annotations

import argparse
import json
import logging
import sys
from pathlib import Path

from sentry.util.logging import log_level

from .log import log


def _configure_logging() -> None:
    # One JSON object per line: the message is the whole line.
    logging.basicConfig(stream=sys.stdout, level=log_level(), format="%(message)s", force=True)


def run() -> int:
    from .health import serve
    from .service import Service
    from .settings import Settings

    _configure_logging()
    settings = Settings.from_env()
    problems = settings.problems()
    if problems:
        log("config-invalid", problems=problems)
        return 2
    service = Service.from_settings(settings)
    if settings.health_port:
        serve(service.health, settings.health_host, settings.health_port)
    service.load()
    log(
        "started",
        decided=sorted(service.agents),
        company_version=service.company.get("version"),
        settings=settings.summary(),
    )
    service.run_forever()
    return 0


def decide_cli(argv: list[str]) -> int:
    from .onboarding import decide, load_agent_cr
    from .org_policy import organisation_policy

    ap = argparse.ArgumentParser(
        prog="python -m platform_sentry.onboarder decide",
        description="Decide one agent's tools on one MCP Connection (LLM_* set).",
    )
    ap.add_argument(
        "--agent-json",
        type=Path,
        required=True,
        help="an Agent CR as JSON (kubectl get agents.agent-platform.ai <id> -o json)",
    )
    ap.add_argument(
        "--connection-json",
        type=Path,
        required=True,
        help="one MCP Connection as the internal Sentry API lists it: name, host, tools, operations",
    )
    ap.add_argument("--org-policy", type=Path, help="more organisation policy text, after the built-in one")
    ap.add_argument("--out", type=Path, required=True)
    args = ap.parse_args(argv)

    agent = load_agent_cr(json.loads(args.agent_json.read_text()))
    if not agent["description"]:
        print(f"agent {agent['name']} has no description: sentry has nothing to reason from", file=sys.stderr)
        return 2
    connection = json.loads(args.connection_json.read_text())
    if connection.get("tools") is None:
        print(
            f"the platform has not read the tools of {connection.get('name')} yet: nothing to decide", file=sys.stderr
        )
        return 2
    policy = organisation_policy(extra_file=str(args.org_policy) if args.org_policy else "")
    decisions = decide(agent, {**connection, "name": connection.get("name") or connection["connection"]}, policy)
    args.out.write_text(json.dumps(decisions, indent=1) + "\n")
    allowed = sorted(n for n, d in decisions["tools"].items() if d["effect"] == "allow")
    print(f"{agent['name']}: {len(allowed)} allowed, {len(decisions['tools']) - len(allowed)} denied")
    print("allowed:", ", ".join(allowed))
    return 0


def main(argv: list[str] | None = None) -> int:
    argv = sys.argv[1:] if argv is None else argv
    if argv and argv[0] == "decide":
        return decide_cli(argv[1:])
    if argv and argv[0] not in ("run",):
        print("usage: python -m platform_sentry.onboarder [run | decide ...]", file=sys.stderr)
        return 2
    return run()


if __name__ == "__main__":
    sys.exit(main())
