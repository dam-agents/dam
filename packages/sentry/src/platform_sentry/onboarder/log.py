"""The onboarder's structured log: one JSON object per line, ``{"event": ..., ...}``."""

from __future__ import annotations

import json
import logging
from typing import Any

LOGGER_NAME = "platform_sentry.onboarder"
LOG = logging.getLogger(LOGGER_NAME)


def log(event: str, **fields: Any) -> None:
    LOG.info(json.dumps({"event": event, **fields}, default=str))
