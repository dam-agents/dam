#!/usr/bin/env python3
"""Live updates for the DAM dashboard: follows the DAM server's owner event stream and refreshes only what changed.

The stream is the one the DAM web app itself listens to: tRPC subscription `events.owner` (SSE) at
$DAM_SERVER/api/trpc/events.owner. Each event only says *what* changed for *which* agent
(topics: sync, agents, approvals, schedules, harnessConfig, attention, artifacts, kbShares, gettingStarted);
the details are then read with the usual NON-waking calls:

  approvals            -> approvals.collect(light)  (+ the model run that explains a new web request)
  agents               -> runtime_board.tick()      (agent list: states, sub-agents) + refresh_config(agent)
  harnessConfig/schedules -> runtime_board.refresh_config(agent)  (agent get + schedule list)
  attention            -> sessions_review.live_update(agent)  (platform session records, no wake;
                          `session show` only for an agent that is awake)
  sync (connect / overflow) -> all of the above once, for every agent

The page cannot stream (platform.request is request/response), so it polls GET /live every few seconds:
a cheap answer with the mtimes of the state files; when one changes the page reloads that tab.
"""
import json, os, subprocess, sys, threading, time

import approvals as ap
import runtime_board as rt
import sessions_review as sr

from paths import DATA
FILES = {"u": "state.json", "s": "sessions.json", "rt": "runtime-data.json", "ap": "approvals.json", "sr": "search.json",
         "p": "prefs.json"}

_st = {"connected": False, "since": None, "lastEventAt": None, "lastError": None, "events": 0, "topics": {},
       "reconnects": 0, "runs": {}}
_lk = threading.Lock()


def log(msg):
    sys.stderr.write(time.strftime("%H:%M:%S ") + "live: " + msg + "\n")
    sys.stderr.flush()


# ------------------------------------------------------------ debounce ----
_deb = {}  # key -> {"running": bool, "again": bool, "last": float}


def debounce(key, gap, fn, *a):
    """Run fn now if it did not run in the last `gap` s, else once more right after the gap (trailing).
    A burst of events thus costs at most one run per gap, and the last change is never left unread."""
    with _lk:
        d = _deb.setdefault(key, {"running": False, "again": False, "last": 0.0})
        if d["running"]:
            d["again"] = True
            return
        d["running"] = True

    def run():
        while True:
            wait = d["last"] + gap - time.time()
            if wait > 0:
                time.sleep(wait)
            d["last"] = time.time()
            try:
                fn(*a)
                _st["runs"][key.split(":")[0]] = rt.iso()
            except Exception as e:
                log(f"{key} failed: {str(e)[-200:]}")
            with _lk:
                if not d["again"]:
                    d["running"] = False
                    return
                d["again"] = False
    threading.Thread(target=run, daemon=True).start()


# ------------------------------------------------------------ handlers ----
def on_approvals():
    ap.collect(True)
    if os.environ.get("DASHBOARD_APPROVALS_AUTORUN", "1") == "1":
        ap.start_model_run()


def on_sessions(aid=None):
    sr.live_update(aid)
    if os.environ.get("DASHBOARD_SESSIONS_AUTORUN", "1") == "1":
        sr.start_model_run()


def dispatch(ev):
    topic, aid = ev.get("topic"), ev.get("agentId")
    if topic == "approvals":
        debounce("ap", 3, on_approvals)
    elif topic == "agents":
        debounce("tick", 10, rt.tick)  # states + sub-agents; status writes come in bursts (~1/s while one boots)
        if aid:  # a changed grant / profile also comes as `agents`: re-read the config, but rarely
            debounce(f"cfga:{aid}", 120, rt.refresh_config, aid)
    elif topic in ("harnessConfig", "schedules") and aid:
        debounce(f"cfg:{aid}", 3, rt.refresh_config, aid)
    elif topic == "attention" and aid:
        debounce(f"ses:{aid}", 8, on_sessions, aid)
    elif topic == "sync":  # first event of every connection, and after an overflow: catch up on everything once
        debounce("ap", 3, on_approvals)
        debounce("tick", 10, rt.tick)
        debounce("sesall", 60, on_sessions, None)


# -------------------------------------------------------------- stream ----
def follow():
    url = os.environ.get("DAM_SERVER", "").rstrip("/") + "/api/trpc/events.owner"
    tok = os.environ.get("DAM_TOKEN", "")
    back = 2
    while True:
        started = time.time()
        p = None
        try:
            p = subprocess.Popen(["curl", "-sS", "-N", "--no-buffer", "--connect-timeout", "20", "-H", f"Authorization: Bearer {tok}",
                                  "-H", "Accept: text/event-stream", url],
                                 stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, bufsize=1)
            for line in p.stdout:
                line = line.rstrip("\n")
                if line.startswith("event: connected"):
                    _st.update(connected=True, since=rt.iso(), lastError=None)
                    log("connected")
                    back = 2
                elif line.startswith("data:"):
                    try:
                        ev = json.loads(line[5:].strip() or "{}")
                    except ValueError:
                        continue
                    if not isinstance(ev, dict) or not ev.get("topic"):
                        continue
                    _st["events"] += 1
                    _st["lastEventAt"] = rt.iso()
                    _st["topics"][ev["topic"]] = _st["topics"].get(ev["topic"], 0) + 1
                    dispatch(ev)
            p.wait(timeout=10)
            err = (p.stderr.read() or "").strip()[-200:] or f"stream ended (exit {p.returncode})"
        except Exception as e:
            err = str(e)[-200:]
        finally:
            if p and p.poll() is None:
                p.kill()
        _st.update(connected=False, lastError=err)
        _st["reconnects"] += 1
        if time.time() - started > 120:
            back = 2  # it ran fine for a while: the server closed it, come back quickly
        log(f"disconnected: {err}; retry in {back}s")
        time.sleep(back)
        back = min(back * 2, 60)


_thread = None


def start():
    global _thread
    if _thread or os.environ.get("DASHBOARD_LIVE", "1") != "1" or not os.environ.get("DAM_SERVER") or not os.environ.get("DAM_TOKEN"):
        return
    _thread = threading.Thread(target=follow, daemon=True)
    _thread.start()


def connected():
    return bool(_st["connected"])


def status():
    rev = {}
    for k, f in FILES.items():
        try:
            rev[k] = str(os.stat(os.path.join(DATA, f)).st_mtime_ns)
        except OSError:
            rev[k] = None
    return {"connected": _st["connected"], "since": _st["since"], "lastEventAt": _st["lastEventAt"],
            "lastError": _st["lastError"], "events": _st["events"], "rev": rev}


def status_full():
    return {**status(), "topics": _st["topics"], "reconnects": _st["reconnects"], "runs": _st["runs"]}


if __name__ == "__main__":  # debug: print the raw events for N seconds
    secs = int(sys.argv[1]) if len(sys.argv) > 1 else 30
    os.execvp("timeout", ["timeout", str(secs), "curl", "-sS", "-N", "-H", f"Authorization: Bearer {os.environ['DAM_TOKEN']}",
                          "-H", "Accept: text/event-stream", os.environ["DAM_SERVER"].rstrip("/") + "/api/trpc/events.owner"])
