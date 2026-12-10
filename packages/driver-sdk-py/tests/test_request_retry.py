"""GET polls must survive transient failures; non-GETs must not blind-retry."""

import io
import urllib.error
import urllib.request
from unittest.mock import Mock

import pytest

import driver_sdk as d


def _http_error(code: int) -> urllib.error.HTTPError:
    return urllib.error.HTTPError("u", code, "err", {}, io.BytesIO(b"boom"))


@pytest.fixture
def platform(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("PLATFORM_MCP_URL", "http://api.test/api/agents/agent-1/mcp")
    monkeypatch.setattr(d.time, "sleep", lambda _s: None)
    return monkeypatch


@pytest.mark.parametrize(
    ("failures", "expected_calls"),
    [
        pytest.param(
            [lambda: _http_error(503), lambda: _http_error(503)], 3, id="503-twice"
        ),
        pytest.param(
            [lambda: urllib.error.URLError("connection reset")],
            2,
            id="connection-reset",
        ),
        pytest.param([lambda: _http_error(500)], 2, id="500-once"),
    ],
)
def test_get_recovers_from_transient_failure(
    platform, failures, expected_calls
) -> None:
    urlopen = Mock(
        side_effect=[*(make() for make in failures), io.BytesIO(b'{"ok": true}')]
    )
    platform.setattr(urllib.request, "urlopen", urlopen)
    assert d._request("GET", "/invocations/i-1") == {"ok": True}
    assert urlopen.call_count == expected_calls


@pytest.mark.parametrize(
    ("method", "path", "body", "status", "expected_calls"),
    [
        pytest.param(
            "GET",
            "/invocations/i-1",
            None,
            503,
            d._RETRY_ATTEMPTS,
            id="get-503-exhausted",
        ),
        pytest.param("GET", "/x", None, 400, 1, id="get-400-no-retry"),
        pytest.param("POST", "/x", {"a": 1}, 503, 1, id="post-503-no-retry"),
    ],
)
def test_request_stops_after_expected_attempts(
    platform, method, path, body, status, expected_calls
) -> None:
    def _fail(_req: object) -> None:
        raise _http_error(status)

    urlopen = Mock(side_effect=_fail)
    platform.setattr(urllib.request, "urlopen", urlopen)
    with pytest.raises(RuntimeError, match=str(status)):
        d._request(method, path, body)
    assert urlopen.call_count == expected_calls
