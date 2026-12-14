"""Sessions review: which finished sessions of the user's DAM agents wait for the user's answer.

Used by dashboard.py (page API + CLI) and by the hourly schedule. State lives in sessions.json.

Two-step design (the model is only used for what a script cannot decide):
  1. collect()   (no model)  list the user's finished chat sessions of the last WINDOW_DAYS days,
                 fetch the final answer of every session that changed since the last look and
                 settle the ones that obviously ask nothing (no question mark, no request words).
  2. the agent   (hourly schedule / a run the live stream starts / "Evaluate now") reads pending() and writes a
                 verdict ("question" | "info") with a one-line English summary through apply_verdicts().

Sessions of schedules, Slack and Telegram ("schedule_*", "channel_*") and artifact-button
sessions ("artifact") are ignored on purpose.
"""
import contextlib, datetime, fcntl, json, os, re, subprocess, threading
from concurrent.futures import ThreadPoolExecutor
from urllib.parse import urlparse
from paths import DATA

FILE = os.path.join(DATA, "sessions.json")
LOCK = os.path.join(DATA, "sessions.lock")
WINDOW_DAYS = 14
EXCERPT_TAIL = 3500
ANSWER_MAX = 14000  # the agent's last answer kept for the expanded card
# what the web chat attaches to every prompt, so the agent may answer with a form again
CAPABILITIES = ('<a2ui-capabilities>\n{"1.0":{"supportedCatalogIds":["urn:platform:a2ui:catalog:chat:v1",'
                '"https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json"]},"urn:platform:a2ui:extension:chat:v1":'
                '{"preferences":{"forms":"all","pacing":"agent","recommend":"preselect","lockComposer":true}}}\n</a2ui-capabilities>')
IGNORED_PREFIXES = ("schedule", "channel")
IGNORED_TYPES = ("artifact",)

# Words that make a final answer worth a model's look even without a question mark.
# English only; for sessions in another language add words (a regex alternation, e.g. "potvrď|schval|řekni")
# in the environment variable DASHBOARD_EXTRA_CUES. A session that no cue and no "?" flags is settled as "info"
# without a model, so a language with no cues here would hide questions that have no question mark.
_EXTRA = os.environ.get("DASHBOARD_EXTRA_CUES", "").strip()
CUES = re.compile(
    r"waiting for|let me know|confirm|approve|proceed|go ahead|"
    r"should i|shall i|would you|do you want|which (one|option)|please (choose|pick|reply|tell|provide|confirm)|"
    r"your (call|choice|decision)|before (i|we) (continue|proceed)|"
    r"<a2ui-json>" + (f"|{_EXTRA}" if _EXTRA else ""), re.I)


def now():
    return datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


# ---------------------------------------------------------------- state ----
def default():
    return {"version": 0, "generatedAt": None, "windowDays": WINDOW_DAYS, "settings": {"webBase": None},
            "collect": {"status": "idle"}, "sessions": {}}


def read():
    try:
        with open(FILE) as f:
            s = json.load(f)
    except (FileNotFoundError, ValueError):
        return default()
    d = default()
    d.update(s)
    d["settings"] = {**default()["settings"], **(s.get("settings") or {})}
    return d


@contextlib.contextmanager
def locked():
    with open(LOCK, "w") as lf:
        fcntl.flock(lf, fcntl.LOCK_EX)
        s = read()
        yield s
        s["version"] = s.get("version", 0) + 1
        tmp = FILE + ".tmp"
        with open(tmp, "w") as f:
            json.dump(s, f, ensure_ascii=False, indent=1)
        os.replace(tmp, FILE)


# ------------------------------------------------------------------ dam ----
def dam_json(*args, timeout=120):
    p = subprocess.run(["dam", *args, "--json"], capture_output=True, text=True, timeout=timeout,
                       env={**os.environ, "NO_COLOR": "1"})
    if p.returncode != 0:
        raise RuntimeError(f"dam {' '.join(args)} -> {p.returncode}: {(p.stderr or p.stdout).strip()[-300:]}")
    return json.loads(p.stdout) if p.stdout.strip() else None


# -------------------------------------------------------------- analyse ----
def is_candidate(s):
    t = s.get("type") or ""
    return (not t.startswith(IGNORED_PREFIXES) and t not in IGNORED_TYPES
            and s.get("mode") == "chat" and not s.get("scheduleId") and not s.get("threadTs")
            and not (t == "cli_run" and (s.get("title") or "").startswith((AUTORUN_TITLE, AUTORUN_TITLE_S))))


AUTORUN_TITLE = "New web access requests of the agents to explain"  # headless runs the approvals ticker starts (approvals.PROMPT)
AUTORUN_TITLE_S = "New answers of the agents to judge"  # headless verdict runs the live stream starts (PROMPT_S)
SELF_AGENT = os.environ.get("PLATFORM_AGENT_ID") or ""
AUTORUN_GAP = 600  # at most one verdict run per 10 minutes; the hourly schedule stays the fallback
AUTORUN_SETTLE = 45  # wait until nothing new came for this long, so one run takes a burst
PROMPT_S = (AUTORUN_TITLE_S + " (the Waiting for you tab of the DAM dashboard). Follow references/sessions-review.md of the "
            "dam-dashboard skill: read `~/work/dam-dashboard/dashboard sessions-pending`, decide question or info for each session, "
            "write the summaries (and the one-click replies of a question) and store them with `~/work/dam-dashboard/dashboard sessions-set`. "
            "Do NOT run sessions-collect and do NOT publish the artifact (the page reloads by itself). Never continue those "
            "sessions, never write to the agents, never run `dam run`, `dam kit update` or `dam skill install`. "
            "End with one short sentence.")


# ------------------------------------------------------------------ live ----
def attention_rows(aid=None):
    """Session records the PLATFORM keeps (what the web app's attention feed shows): no call reaches the agent, so
    nothing wakes. Same shape as `dam session list` rows (activityAt == updatedAt, working == running)."""
    import urllib.parse
    url = os.environ["DAM_SERVER"].rstrip("/") + "/api/trpc/" + (
        "attention.sessionsForAgent?input=" + urllib.parse.quote(json.dumps({"agentId": aid})) if aid else "attention.listForOwner")
    p = subprocess.run(["curl", "-sS", "--max-time", "30", "-H", f"Authorization: Bearer {os.environ['DAM_TOKEN']}", url],
                       capture_output=True, text=True, timeout=40)
    d = json.loads(p.stdout or "{}")
    if "result" not in d:
        raise RuntimeError(f"attention: {(p.stdout or p.stderr)[-200:]}")
    d = d["result"]["data"]
    rows = d if isinstance(d, list) else d.get("items") or []
    return [{**r, "updatedAt": r.get("activityAt"), "running": bool(r.get("working"))} for r in rows if r.get("sessionId")]


def live_update(aid=None):
    """Live stream (topic `attention`): bring one agent's sessions (or, aid=None, the owner's latest 200) up to date.
    `session show` only for an agent that is awake right now (`dam agent list`, non-waking); a sleeping one is left
    to the hourly collect. Returns how many answers were read."""
    cutoff = (datetime.datetime.now(datetime.timezone.utc) - datetime.timedelta(days=WINDOW_DAYS)).strftime("%Y-%m-%dT%H:%M:%SZ")
    rows = [r for r in attention_rows(aid) if is_candidate(r) and (r.get("updatedAt") or "") >= cutoff]
    if not rows:
        return 0
    agents = {a["id"]: a for a in dam_json("agent", "list") or []}
    old, broken = read()["sessions"], read().get("failed", {})
    key = lambda x: f"{x['agentId']}:{x['sessionId']}"
    awake = lambda i: (agents.get(i) or {}).get("state") == "running"
    todo = [x for x in rows if not x["running"] and (old.get(key(x)) or {}).get("fetchedFor") != x["updatedAt"]
            and broken.get(key(x)) != x["updatedAt"] and awake(x["agentId"])]
    asleep = {x["agentId"] for x in rows if not x["running"] and (old.get(key(x)) or {}).get("fetchedFor") != x["updatedAt"]
              and not awake(x["agentId"])}

    def fetch(x):
        try:
            return x, analyse(dam_json("session", "show", x["agentId"], x["sessionId"], timeout=120)), None
        except Exception as e:
            return x, None, str(e)[-200:]

    fetched, newly_broken = {}, {}
    with ThreadPoolExecutor(4) as ex:
        for x, an, err in ex.map(fetch, todo):
            if err:
                newly_broken[key(x)] = x["updatedAt"]
            else:
                fetched[key(x)] = an
    changed = bool(fetched or newly_broken)
    with locked() as s:
        for x in rows:
            k = key(x)
            cur = s["sessions"].get(k)
            if not cur and k not in fetched:
                continue  # never read and not readable now: the hourly collect finds it
            e = dict(cur or {})
            name = (agents.get(x["agentId"]) or {}).get("name") or e.get("agentName") or x["agentId"]
            e.update({"agentId": x["agentId"], "agentName": name, "sessionId": x["sessionId"], "type": x.get("type"),
                      "createdAt": x.get("createdAt"), "updatedAt": x["updatedAt"], "seenAt": x.get("seenAt"),
                      "running": x["running"]})
            if k in fetched:
                _store_answer(e, x, fetched[k])
            e.setdefault("title", x.get("title") or "(untitled)")
            if e["running"] and (e.get("reply") or {}).get("status") == "sent" and e["reply"].get("at", "") < x["updatedAt"]:
                e["reply"]["picked"] = True
            if e != cur:
                s["sessions"][k] = e
                changed = True
        if newly_broken:
            s["failed"] = {**s.get("failed", {}), **newly_broken}
        if aid and fetched and aid not in asleep and not newly_broken:
            act = activity(aid)  # all read: the hourly collect need not list (and wake) this agent for it
            if act:
                s.setdefault("probe", {})[aid] = act
        s["liveAt"] = now()
    return len(fetched)


_timer = None


def start_model_run():
    """One headless run of this agent that writes the verdicts of the sessions waiting for one; at most every
    AUTORUN_GAP s, and only after AUTORUN_SETTLE s with no new answer (a burst then costs one run)."""
    import time
    s = read()
    tried = s.get("autorunFor") or {}  # one run per answer: one the model could not settle waits for the hourly schedule
    waiting = {k: e for k, e in s["sessions"].items()
               if not e.get("running") and e.get("verdict") is None and e.get("fetchedFor") and tried.get(k) != e["fetchedFor"]}
    if not waiting or not SELF_AGENT:
        return False
    global _timer
    newest = max(datetime.datetime.strptime(e["fetchedFor"][:19], "%Y-%m-%dT%H:%M:%S").replace(tzinfo=datetime.timezone.utc).timestamp()
                 for e in waiting.values())
    delay = max((s.get("autorunAt") or 0) + AUTORUN_GAP, newest + AUTORUN_SETTLE) - time.time()
    if delay > 0:  # come back when the gap is over / the burst settled
        if not (_timer and _timer.is_alive() and _timer is not threading.current_thread()):
            _timer = threading.Timer(delay + 1, start_model_run)
            _timer.daemon = True
            _timer.start()
        return False
    with locked() as st:
        if time.time() - (st.get("autorunAt") or 0) < AUTORUN_GAP:
            return False
        st["autorunAt"] = time.time()
        st["autorunFor"] = {**{k: v for k, v in (st.get("autorunFor") or {}).items() if k in st["sessions"]},
                            **{k: e["fetchedFor"] for k, e in waiting.items()}}
    p = subprocess.run(["dam", "run", SELF_AGENT, "--async", "--json", "-p", PROMPT_S], capture_output=True, text=True,
                       timeout=120, env={**os.environ, "NO_COLOR": "1"})
    if p.returncode != 0:
        import sys
        sys.stderr.write(f"sessions autorun failed: {(p.stderr or p.stdout)[-300:]}\n")
        return False
    return True


def one_line(text, n=140):
    for line in (text or "").splitlines():
        line = re.sub(r"[#*`>|_]+", "", line).strip()
        if len(line) > 3:
            return line if len(line) <= n else line[: n - 1].rstrip() + "…"
    return ""


def excerpt(text):
    text = text.strip()
    m = re.search(r"<a2ui-json>", text)
    if m:
        return text[: m.start()].strip()[-1500:] + "\n[FORM FOR THE USER]\n" + text[m.start():][:2500]
    return text[-EXCERPT_TAIL:]


def analyse(show):
    """From `dam session show --json`: the agent's final answer of the last turn."""
    msgs = [x for x in show.get("steps", []) if x.get("kind") == "message"]
    last_user = max((i for i, m in enumerate(msgs) if m.get("role") == "user"), default=-1)
    answer = "\n\n".join((m.get("text") or "").strip() for m in msgs[last_user + 1:] if m.get("role") != "user").strip()
    first_user = next((m.get("text") or "" for m in msgs if m.get("role") == "user"), "")
    return {"answer": answer, "lastIsUser": bool(msgs) and msgs[-1].get("role") == "user" and not answer,
            "firstUser": one_line(first_user, 90)}


def auto_verdict(an):
    """('info', summary) when nothing is asked, else None (a model has to look)."""
    if an["lastIsUser"] or not an["answer"]:
        return "info", "The agent did not reply to the last message."
    tail = an["answer"][-EXCERPT_TAIL:]
    if "?" in tail or CUES.search(tail):
        return None
    return "info", one_line(an["answer"]) or "No text."


# -------------------------------------------------------------- collect ----
def collect(window_days=WINDOW_DAYS):
    with locked() as s:
        s["collect"] = {"status": "running", "startedAt": now()}
    try:
        return _collect(window_days)
    except Exception as e:
        with locked() as s:
            s["collect"] = {"status": "failed", "error": str(e)[-400:], "at": now()}
        raise


def activity(aid):
    """Today's measured LLM calls of an agent. `dam spend daily` is answered by the platform and does NOT wake a
    hibernated agent (unlike `dam session list` / `dam metrics`), so it tells whether a listing is worth the wake."""
    today = datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%d")
    try:
        rows = dam_json("spend", "daily", aid, "--days", "1") or []
    except Exception:
        return None
    return {"day": today, "calls": sum(r.get("calls", 0) for r in rows if r.get("day") == today)}


def _collect(window_days):
    cutoff = (datetime.datetime.now(datetime.timezone.utc) - datetime.timedelta(days=window_days)).strftime("%Y-%m-%dT%H:%M:%SZ")
    agents = dam_json("agent", "list")
    names = {a["id"]: a["name"] for a in agents}
    errors, kept_agents = [], set()
    state0 = read()
    probe, old = state0.get("probe", {}), state0["sessions"]
    new_probe = {}

    def no_chat_known(aid):
        """First look at a sleeping agent: the platform's own session records (non-waking; its latest 50) show no chat
        session in the window, so `session list` would wake it for nothing. False when the records do not reach back
        past the window."""
        try:
            rows = attention_rows(aid)
        except Exception:
            return False
        if len(rows) >= 50 and min((r.get("updatedAt") or "") for r in rows) >= cutoff:
            return False
        return not any(is_candidate(r) and (r.get("updatedAt") or "") >= cutoff for r in rows)

    def listing(a):
        aid = a["id"]
        act = activity(aid)
        has_running = any(e.get("running") for e in old.values() if e.get("agentId") == aid)
        if act and probe.get(aid) == act and not has_running:
            return aid, None  # no LLM call since the last look: nothing new, and the agent is left asleep
        if aid not in probe and a.get("state") != "running" and no_chat_known(aid):
            if act:
                new_probe[aid] = act
            return aid, []  # never looked at, and the platform knows no chat session of it in the window
        try:
            part = [(aid, x) for x in dam_json("session", "list", aid) if is_candidate(x) and (x.get("updatedAt") or "") >= cutoff]
        except Exception as e:
            errors.append(f"{a['name']}: {str(e)[-150:]}")
            return aid, None
        if act:
            new_probe[aid] = act
        return aid, part

    cands = []
    with ThreadPoolExecutor(6) as ex:
        for aid, part in ex.map(listing, agents):
            if part is None:
                kept_agents.add(aid)  # keep what we knew about this agent
            else:
                cands += part
    def key(aid, x):
        return f"{aid}:{x['sessionId']}"

    broken = read().get("failed", {})
    todo = [(aid, x) for aid, x in cands
            if not x.get("running") and (old.get(key(aid, x)) or {}).get("fetchedFor") != x["updatedAt"]
            and broken.get(key(aid, x)) != x["updatedAt"]]

    def fetch(item):
        aid, x = item
        try:
            return item, analyse(dam_json("session", "show", aid, x["sessionId"], timeout=120)), None
        except Exception as e:  # one broken session must not stop the others
            return item, None, str(e)[-200:]

    fetched, newly_broken = {}, {}
    with ThreadPoolExecutor(6) as ex:
        for item, an, err in ex.map(fetch, todo):
            if err:
                errors.append(f"{names.get(item[0], item[0])}: {err}")
                newly_broken[key(*item)] = item[1]["updatedAt"]
            else:
                fetched[key(*item)] = an

    with locked() as s:
        sessions = {k: {**e, "agentName": names.get(e["agentId"], e.get("agentName"))} for k, e in s["sessions"].items()
                    if e.get("agentId") in kept_agents and e.get("updatedAt", "") >= cutoff}
        for aid, x in cands:
            k = key(aid, x)
            e = dict(s["sessions"].get(k) or {})
            e.update({"agentId": aid, "agentName": names.get(aid, aid), "sessionId": x["sessionId"], "type": x.get("type"),
                      "createdAt": x.get("createdAt"), "updatedAt": x["updatedAt"], "seenAt": x.get("seenAt"),
                      "running": bool(x.get("running"))})
            if k in fetched:
                _store_answer(e, x, fetched[k])
            elif "fetchedFor" not in e:
                continue  # still running and never looked at, or the fetch failed: try again next time
            e.setdefault("title", x.get("title") or "(untitled)")
            sessions[k] = e
        s["sessions"] = sessions
        s["probe"] = {**{a: v for a, v in s.get("probe", {}).items() if a in names}, **new_probe}
        s["failed"] = {k: v for k, v in {**s.get("failed", {}), **newly_broken}.items() if k in {key(a, x) for a, x in cands}}
        s["windowDays"] = window_days
        s["generatedAt"] = now()
        s["collect"] = {"status": "idle", "at": now(), **({"warnings": errors[:5]} if errors else {})}
    return len(fetched), len(agents) - len(kept_agents)


def _store_answer(e, x, an):
    """Put a freshly read answer (analyse()) of listing row x into session entry e, as collect does."""
    e["title"] = x.get("title") or an["firstUser"] or "(untitled)"
    e["fetchedFor"] = x["updatedAt"]
    e["answer"], e["answerFor"] = an["answer"][-ANSWER_MAX:], x["updatedAt"]
    e.pop("replies", None)
    if (e.get("reply") or {}).get("at", "") < x["updatedAt"]:
        e.pop("reply", None)  # the agent moved on since the reply: the new answer counts
    av = auto_verdict(an)
    if av:
        e.update({"verdict": av[0], "summary": av[1], "summaries": None, "auto": True, "classifiedFor": x["updatedAt"], "excerpt": ""})
    else:
        e.update({"verdict": None, "summary": None, "summaries": None, "auto": False, "classifiedFor": None,
                  "excerpt": excerpt(an["answer"])})


# ------------------------------------------- one session (kit update panel) ----
_track = {}  # key -> {"status": "loading"|"failed", "error"}


def _track_one(aid, sid, agent_name):
    key = f"{aid}:{sid}"
    try:
        x = next((x for x in dam_json("session", "list", aid) or [] if x.get("sessionId") == sid), None)
        if not x:
            raise RuntimeError("Session not found.")
        old = read()["sessions"].get(key) or {}
        an = None
        if not x.get("running") and old.get("answerFor") != x["updatedAt"]:
            an = analyse(dam_json("session", "show", aid, sid, timeout=180))
        with locked() as s:
            e = dict(s["sessions"].get(key) or {})
            e.update({"agentId": aid, "agentName": e.get("agentName") or agent_name, "sessionId": sid, "type": x.get("type"),
                      "createdAt": x.get("createdAt"), "updatedAt": x["updatedAt"], "seenAt": x.get("seenAt"),
                      "running": bool(x.get("running"))})
            if an:
                _store_answer(e, x, an)
            e.setdefault("title", x.get("title") or "(untitled)")
            if e["running"] and (e.get("reply") or {}).get("status") == "sent" and e["reply"].get("at", "") < x["updatedAt"]:
                e["reply"]["picked"] = True  # the agent took the answer and works on it
            s["sessions"][key] = e
        with _jobs_lock:
            _track.pop(key, None)
    except Exception as ex:
        with _jobs_lock:
            _track[key] = {"status": "failed", "error": str(ex)[-300:]}


def track(aid, sid, agent_name="", refresh=False):
    """The kit update panel: the update session's state and, once the agent stopped, its last answer and forms.
    refresh re-reads the session in the background (`dam session list` + `show`; a kit update keeps the agent awake)."""
    key = f"{aid}:{sid}"
    with _jobs_lock:
        st = _track.get(key)
        if refresh and (st is None or st.get("status") != "loading"):
            _track[key] = st = {"status": "loading"}
            threading.Thread(target=_track_one, args=(aid, sid, agent_name), daemon=True).start()
    e = read()["sessions"].get(key)
    refreshing = bool(st and st.get("status") == "loading")
    if not e or (st and st.get("status") == "failed" and not e.get("answerFor")):
        return {"key": key, **(st or {"status": "loading"})}
    base = {"key": key, "agentId": aid, "sessionId": sid, "updatedAt": e.get("updatedAt"), "running": bool(e.get("running")),
            "reply": e.get("reply"), "refreshing": refreshing, **({"error": st["error"]} if st and st.get("error") else {})}
    if e.get("running"):
        return {**base, "status": "running"}
    if e.get("answerFor") != e.get("updatedAt"):
        return {**base, "status": "loading"}
    return {**(detail(key) or {}), **base}


# ----------------------------------------------------- model's part (agent) ----
def pending(limit=None, tail=1800):
    s = read()
    out = [{"key": k, "fetchedFor": e["fetchedFor"], "agent": e["agentName"], "title": e["title"], "updatedAt": e["updatedAt"],
            "text": (e.get("excerpt") or "")[-tail:]}
           for k, e in s["sessions"].items() if not e.get("running") and e.get("verdict") is None and e.get("fetchedFor")]
    out.sort(key=lambda x: x["updatedAt"], reverse=True)
    return out[:limit] if limit else out


def clean_replies(v):
    out = []
    for r in (v if isinstance(v, list) else [])[:4]:
        r = re.sub(r"\s+", " ", str(r or "")).strip()[:160]
        if r and r not in out:
            out.append(r)
    return out


def apply_verdicts(items):
    """items: [{key, fetchedFor, verdict: 'question'|'info', summary (English), summaries (optional {lang: text}),
    replies (optional, up to 4 one-click answers in the session's language)}] -> (applied, skipped).
    `summaries` holds translations of the summary for the page's other UI languages."""
    applied, skipped = 0, []
    with locked() as s:
        for it in items:
            e = s["sessions"].get(it.get("key"))
            v = it.get("verdict")
            if not e or v not in ("question", "info") or e.get("fetchedFor") != it.get("fetchedFor"):
                skipped.append(it.get("key"))
                continue
            tr = it.get("summaries") if isinstance(it.get("summaries"), dict) else {}
            summaries = {k: str(x).strip()[:400] for k, x in tr.items() if re.fullmatch(r"[a-z]{2}", str(k)) and str(x).strip()}
            e.update({"verdict": v, "summary": str(it.get("summary") or "").strip()[:400],
                      "summaries": summaries or None, "auto": False,
                      "classifiedFor": e["fetchedFor"], "excerpt": ""})
            if v == "question" and clean_replies(it.get("replies")):
                e["replies"] = clean_replies(it.get("replies"))
            else:
                e.pop("replies", None)
            applied += 1
    return applied, skipped


def dismiss(key, undo=False):
    with locked() as s:
        e = s["sessions"].get(key)
        if not e:
            return False
        if undo:
            e.pop("dismissedFor", None)
        else:
            e["dismissedFor"] = e["updatedAt"]
    return True


def set_web_base(value):
    """Accepts any DAM web address (a session link too) and keeps only its origin."""
    value = (value or "").strip()
    base = None
    if value:
        u = urlparse(value if "://" in value else "https://" + value)
        if u.scheme not in ("http", "https") or not u.netloc or any(c in u.netloc for c in " <>\"'"):
            raise ValueError("Invalid address.")
        base = f"{u.scheme}://{u.netloc}"
    with locked() as s:
        s["settings"]["webBase"] = base
    return base


# ------------------------------------------------- expanded card + reply ----
A2UI_RE = re.compile(r"^[ \t]*<a2ui-json(?:\s[^>]*)?>(.*?)(?:</a2ui-json\s*>|\Z)", re.S | re.I | re.M)
_loading, _jobs_lock = {}, threading.Lock()


def surfaces_of(text):
    """The A2UI surfaces an answer creates (with later updates in the same answer applied), and the text without blocks.
    Surfaces only updated here were created by an earlier reply: they are counted in `foreign`, not rendered."""
    surfaces, order, foreign = {}, [], 0
    for m in A2UI_RE.finditer(text or ""):
        try:
            msgs = json.loads(m.group(1).strip())
        except ValueError:
            foreign += 1
            continue
        for msg in msgs if isinstance(msgs, list) else [msgs]:
            if not isinstance(msg, dict):
                continue
            if "createSurface" in msg:
                c = msg["createSurface"] or {}
                sid = c.get("surfaceId")
                if not sid:
                    continue
                surfaces[sid] = {"surfaceId": sid, "catalogId": c.get("catalogId"), "sendDataModel": bool(c.get("sendDataModel")),
                                 "components": {x.get("id"): x for x in c.get("components") or [] if isinstance(x, dict)},
                                 "dataModel": c.get("dataModel") or {}}
                order.append(sid)
            elif "updateComponents" in msg:
                u = msg["updateComponents"] or {}
                if u.get("surfaceId") in surfaces:
                    surfaces[u["surfaceId"]]["components"].update({x.get("id"): x for x in u.get("components") or [] if isinstance(x, dict)})
                else:
                    foreign += 1
            elif "updateDataModel" in msg:
                u = msg["updateDataModel"] or {}
                sf = surfaces.get(u.get("surfaceId"))
                if not sf:
                    foreign += 1
                elif not u.get("path") or u["path"] == "/":
                    sf["dataModel"] = u.get("value") or {}
                else:
                    cur, parts = sf["dataModel"], [p for p in u["path"].split("/") if p]
                    for p in parts[:-1]:
                        cur = cur.setdefault(p, {}) if isinstance(cur, dict) else {}
                    if isinstance(cur, dict):
                        cur[parts[-1]] = u.get("value")
            elif "deleteSurface" in msg:
                sid = (msg["deleteSurface"] or {}).get("surfaceId")
                surfaces.pop(sid, None)
                order = [x for x in order if x != sid]
    rest = A2UI_RE.sub("", text or "").strip()
    return rest, [surfaces[x] for x in order if x in surfaces and "root" in surfaces[x]["components"]], foreign


def _fetch_answer(key):
    try:
        aid, sid = key.split(":", 1)
        an = analyse(dam_json("session", "show", aid, sid, timeout=180))
        with locked() as s:
            e = s["sessions"].get(key)
            if e:
                e["answer"], e["answerFor"] = an["answer"][-ANSWER_MAX:], e.get("updatedAt")
        with _jobs_lock:
            _loading.pop(key, None)
    except Exception as ex:
        with _jobs_lock:
            _loading[key] = {"status": "failed", "error": str(ex)[-300:]}


def detail(key, retry=False):
    """The expanded card: the agent's last answer (markdown, forms cut out), its forms and one-click replies.
    An answer not read yet is fetched in the background (`dam session show`, which wakes a sleeping agent)."""
    e = read()["sessions"].get(key)
    if not e:
        return None
    if e.get("answerFor") != e.get("updatedAt") or "answer" not in e:
        with _jobs_lock:
            st = _loading.get(key)
            if st is None or (retry and st.get("status") == "failed"):
                _loading[key] = {"status": "loading"}
                threading.Thread(target=_fetch_answer, args=(key,), daemon=True).start()
                st = _loading[key]
        return {"key": key, **st}
    text, surfaces, foreign = surfaces_of(e["answer"])
    return {"key": key, "status": "ready", "updatedAt": e["updatedAt"], "text": text, "surfaces": surfaces, "foreign": foreign,
            "replies": e.get("replies") or [], "truncated": len(e["answer"]) >= ANSWER_MAX}


def _send(key, aid, sid, prompt):
    try:
        p = subprocess.run(["dam", "run", aid, "--session", sid, "--prompt-file", "-", "--async"], input=prompt,
                           capture_output=True, text=True, timeout=600, env={**os.environ, "NO_COLOR": "1"})
        ok, err = p.returncode == 0, (p.stderr or p.stdout).strip()[-300:]
    except Exception as ex:
        ok, err = False, str(ex)[-300:]
    with locked() as s:
        e = s["sessions"].get(key)
        if e and e.get("reply"):
            e["reply"].update({"status": "sent", "sentAt": now()} if ok else {"status": "failed", "error": err})


def reply(key, updated_at, prompt, shown=None):
    """Send the owner's answer into the agent's session (`dam run --session --async`): a plain text answer, or the
    A2UI action message a form button builds, as the web chat sends it. -> (http status, body)"""
    prompt = (prompt or "").strip()
    if not prompt or len(prompt) > 20000:
        return 400, {"error": "Empty or too long reply."}
    with locked() as s:
        e = s["sessions"].get(key)
        if not e:
            return 404, {"error": "Session not found."}
        if e.get("updatedAt") != updated_at:
            return 409, {"error": "The agent answered again meanwhile – refresh the card."}
        if (e.get("reply") or {}).get("status") in ("sending", "sent"):
            return 409, {"error": "The reply has already been sent."}
        e["reply"] = {"status": "sending", "text": str(shown or prompt)[:600], "at": now()}
    full = prompt if "<a2ui-capabilities>" in prompt else f"{prompt}\n\n{CAPABILITIES}"
    threading.Thread(target=_send, args=(key, e["agentId"], e["sessionId"], full), daemon=True).start()
    return 202, {"ok": True}


def tidy_title(title):
    t = (title or "").strip()
    if t.startswith("The user started a Kit Update"):
        return "Kit update"
    return t


def tidy_summary(text, agent_name):
    """The row already names the agent: drop a leading agent name from the summary."""
    t = (text or "").strip()
    short = agent_name.split(" - ")[0].strip()
    if short and t.lower().startswith(short.lower()):
        rest = t[len(short):].lstrip()
        m = re.match(r"\(([^)]{1,60})\)[:,]?\s*(.*)", rest, re.S)
        if m and m.group(2):
            t = f"{m.group(1)}: {m.group(2)}"
        elif rest.startswith(":"):
            t = rest[1:].lstrip()
        elif rest:
            t = rest
        t = t[:1].upper() + t[1:]
    return t


def view():
    """State for the page: no excerpts, finished sessions only."""
    s = read()
    out = []
    for k, e in s["sessions"].items():
        if e.get("running") and not e.get("reply"):
            continue
        out.append({"key": k, **{f: e.get(f) for f in ("agentId", "agentName", "sessionId", "updatedAt", "verdict", "auto", "reply")},
                    "running": bool(e.get("running")), "form": "<a2ui-json" in (e.get("answer") or "") if e.get("answerFor") == e.get("updatedAt") else None,
                    "title": tidy_title(e.get("title")), "summary": tidy_summary(e.get("summary"), e.get("agentName") or ""),
                    "summaries": {k: tidy_summary(x, e.get("agentName") or "") for k, x in (e.get("summaries") or {}).items()} or None,
                    "dismissed": e.get("dismissedFor") == e.get("updatedAt")})
    out.sort(key=lambda x: x["updatedAt"], reverse=True)
    return {"version": s["version"], "generatedAt": s["generatedAt"], "windowDays": s["windowDays"], "settings": s["settings"],
            "collect": s["collect"], "sessions": out, "pending": sum(1 for x in out if x["verdict"] is None)}
