"""Search tab: agentic full-text search over old sessions of all the user's agents.

Two parts:
  1. index   (no model)  search-index/<agentId>.json: every non-schedule session of every agent, its messages and a short
                         trace of its tool calls (`dam session list` + `dam session show`). Incremental: a session is read
                         again only when its updatedAt changed. `session list/show` WAKE a hibernated agent, so a sleeping
                         agent is listed only when `dam spend daily` (non-waking) shows calls since the last look, or on --wake.
  2. search  (model)     a small tool loop over the agent's Model Router ($PLATFORM_MODEL_ROUTER_URL) on DASHBOARD_SEARCH_MODEL:
                         the model plans the search (agents, dates, terms in the user's language and English, synonyms), calls search_sessions (script: prefilter + keyword score +
                         snippets) and read_session (condensed transcript), and finishes with a ranked list + reasons.
State of searches: search.json (last MAX_SEARCHES). Routes /sr/* (dashboard.py).

  dashboard search-index [--wake] [--running-only]
  dashboard search "query" [--agent ID]

Settings (environment, e.g. in dashboard.env):
  DASHBOARD_SEARCH_MODEL    provider-qualified model the search runs on, e.g. anthropic/claude-sonnet-4-5; unset = search off
                            (the index is still built)
  DASHBOARD_SEARCH_DIALECT  "anthropic" (default: /v1/messages) or "openai" (/v1/chat/completions), whichever the
                            model's connection serves
  DASHBOARD_TZ              IANA time zone dates are shown and interpreted in (default UTC)
  DASHBOARD_SEARCH_HINTS    optional extra lines for the search model, e.g. nicknames of agents ("CG = Code Guardian")
"""
import contextlib, datetime, fcntl, json, math, os, re, subprocess, sys, threading, time, unicodedata, uuid, urllib.error, urllib.request
from concurrent.futures import ThreadPoolExecutor
from zoneinfo import ZoneInfo
from paths import DATA

IDX_DIR = os.path.join(DATA, "search-index")
META = os.path.join(IDX_DIR, "meta.json")
IDX_LOCK = os.path.join(DATA, "search-index.lock")
FILE = os.path.join(DATA, "search.json")
LOCK = os.path.join(DATA, "search.lock")
TZ_NAME = os.environ.get("DASHBOARD_TZ") or "UTC"
TZ = ZoneInfo(TZ_NAME)
AGENT_RE = re.compile(r"^agent-[0-9a-f]{16}$")
ROUTER = (os.environ.get("PLATFORM_MODEL_ROUTER_URL") or "http://127.0.0.1:24180").rstrip("/")
MODEL = os.environ.get("DASHBOARD_SEARCH_MODEL", "").strip()
DIALECT = os.environ.get("DASHBOARD_SEARCH_DIALECT", "anthropic").strip().lower()
HINTS = os.environ.get("DASHBOARD_SEARCH_HINTS", "").strip()
MAX_SEARCHES = 40
MAX_STEPS = 8
MSG_MAX, TOOLS_MAX, SESSION_MAX = 5000, 8000, 80000
AUTORUN_TITLES = ("New web access requests of the agents to explain", "New answers of the agents to judge")  # this agent's own headless runs


def now():
    return datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def dam_json(*args, timeout=120):
    p = subprocess.run(["dam", *args, "--json"], capture_output=True, text=True, timeout=timeout, env={**os.environ, "NO_COLOR": "1"})
    if p.returncode != 0:
        raise RuntimeError(f"dam {' '.join(args)} -> {p.returncode}: {(p.stderr or p.stdout).strip()[-300:]}")
    return json.loads(p.stdout) if p.stdout.strip() else None


def _write(path, obj):
    tmp = path + ".tmp"
    with open(tmp, "w") as f:
        json.dump(obj, f, ensure_ascii=False)
    os.replace(tmp, path)


def _read(path, default):
    try:
        with open(path) as f:
            return json.load(f)
    except (OSError, ValueError):
        return default


# ================================================================ index ====
def wanted(x):
    t = x.get("type") or ""
    if t.startswith("schedule") or x.get("scheduleId"):
        return False  # schedule runs: hundreds of repetitive sessions, not what the user "solved"
    if t == "cli_run" and (x.get("title") or "").startswith(AUTORUN_TITLES):
        return False
    return True


CAPS_RE = re.compile(r"<a2ui-capabilities>.*?</a2ui-capabilities>", re.S)


def clean(text):
    text = CAPS_RE.sub("", text or "").strip()
    return text if len(text) <= MSG_MAX else text[: MSG_MAX // 2] + "\n…\n" + text[-MSG_MAX // 2:]


def digest(show):
    """`dam session show --json` -> {"m": [[role, text], ...], "t": "tool trace"} kept for search."""
    msgs, tools, tl = [], [], 0
    for st in show.get("steps", []):
        if st.get("kind") == "message":
            txt = clean(st.get("text"))
            if txt:
                msgs.append(["u" if st.get("role") == "user" else "a", txt])
        elif st.get("kind") == "tool" and tl < TOOLS_MAX:
            line = (st.get("summary") or st.get("tool") or "")[:200]
            out = (st.get("output") or "").strip()
            if st.get("status") == "failed" or re.search(r"error|killed|oom|memory|exception|traceback|denied|timeout", out[:400], re.I):
                line += " → " + re.sub(r"\s+", " ", out[:240])
            tools.append(line)
            tl += len(line)
    total = sum(len(m[1]) for m in msgs)
    while total > SESSION_MAX and len(msgs) > 4:  # very long session: drop from the middle
        mid = len(msgs) // 2
        total -= len(msgs[mid][1])
        msgs.pop(mid)
    return {"m": msgs, "t": "\n".join(tools)}


def probe_of(aid):
    try:
        rows = dam_json("spend", "daily", aid, "--days", "2") or []
    except Exception:
        return None
    return sorted([r.get("day"), r.get("calls", 0)] for r in rows)


def probe_changed(old, new):
    """New model calls on any day since the last look (a day leaving the 2-day window is not a change)."""
    od = {d: c for d, c in (old or [])}
    return any(c > od.get(d, 0) for d, c in new)


def agent_file(aid):
    return os.path.join(IDX_DIR, f"{aid}.json")


def index_update(wake=False, running_only=False, progress=None):
    """Bring the index up to date. -> summary dict. Skips (returns None) when another update runs."""
    os.makedirs(IDX_DIR, exist_ok=True)
    lf = open(IDX_LOCK, "w")
    try:
        fcntl.flock(lf, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError:
        lf.close()
        return None
    try:
        return _index_update(wake, running_only, progress)
    finally:
        lf.close()


def _index_update(wake, running_only, progress):
    meta = _read(META, {"agents": {}})
    meta["status"] = {"status": "running", "startedAt": now()}
    _write(META, meta)
    agents = dam_json("agent", "list")
    agents = [a for a in agents if not a.get("spawnedBy")]
    errors, read_n, listed = [], 0, 0

    def one(a):
        nonlocal read_n, listed
        aid = a["id"]
        m = meta["agents"].get(aid) or {}
        awake = a.get("state") in ("running", "starting")
        if running_only and not awake:
            return
        pr = probe_of(aid)
        if not wake:
            # listing keeps an agent busy (and wakes a sleeping one): only when it made model calls since the last look
            if not m.get("listedAt"):
                if not awake:
                    return
            elif pr is None:
                if not awake:
                    return
            elif not probe_changed(m.get("probe"), pr):
                return
        try:
            rows = [x for x in dam_json("session", "list", aid) or [] if wanted(x)]
        except Exception as e:
            errors.append(f"{a['name']}: {str(e)[-150:]}")
            return
        listed += 1
        data = _read(agent_file(aid), {})
        ids = {x["sessionId"] for x in rows}
        data = {k: v for k, v in data.items() if k in ids}
        todo = []
        for x in rows:
            old = data.get(x["sessionId"])
            if old and old.get("for") == x.get("updatedAt"):
                old["title"] = x.get("title") or old.get("title")
            else:
                todo.append(x)

        def show(x):
            try:
                return x, digest(dam_json("session", "show", aid, x["sessionId"], timeout=180)), None
            except Exception as e:
                return x, None, str(e)[-120:]

        with ThreadPoolExecutor(4) as ex2:  # newest first, saved every 20 reads (a long first run survives a stop)
            todo.sort(key=lambda x: x.get("updatedAt") or "", reverse=True)
            for i, (x, d, err) in enumerate(ex2.map(show, todo), 1):
                if err and "could not be loaded" not in err:
                    errors.append(f"{a['name']} {x['sessionId'][:8]}: {err}")
                    continue
                if err:  # transcript gone on the platform (old sessions): keep the title, do not ask again
                    d = {"m": [], "t": "", "gone": True}
                data[x["sessionId"]] = {"title": x.get("title"), "type": x.get("type"), "createdAt": x.get("createdAt"),
                                        "updatedAt": x.get("updatedAt"), "for": x.get("updatedAt"), "running": bool(x.get("running")), **d}
                read_n += 1
                if progress:
                    progress(read_n)
                if i % 20 == 0:
                    _write(agent_file(aid), data)
                    _cache.pop(aid, None)
        _write(agent_file(aid), data)
        meta["agents"][aid] = {"name": a["name"], "probe": pr, "listedAt": now(), "sessions": len(data)}

    with ThreadPoolExecutor(5) as ex:
        list(ex.map(one, agents))
    names = {a["id"]: a["name"] for a in agents}
    for aid, m in list(meta["agents"].items()):
        if aid not in names:
            meta["agents"].pop(aid)
            with contextlib.suppress(OSError):
                os.remove(agent_file(aid))
        else:
            m["name"] = names[aid]
    meta["updatedAt"] = now()
    meta["status"] = {"status": "idle", "at": now(), "read": read_n, "listed": listed, **({"warnings": errors[:5]} if errors else {})}
    _write(META, meta)
    _cache.clear()
    return meta["status"]


# ============================================================== corpus ====
_cache = {}


def fold(s):
    """lower case, no diacritics, same length as s (positions map back to the original text)."""
    return "".join((unicodedata.normalize("NFD", c)[0] if c.isalpha() else c).lower() for c in s)


def corpus():
    """All indexed sessions as dicts with folded text, cached by file mtimes."""
    meta = _read(META, {"agents": {}})
    out = []
    try:
        files = sorted(f[:-5] for f in os.listdir(IDX_DIR) if AGENT_RE.match(f[:-5]) and f.endswith(".json"))
    except OSError:
        files = []
    for aid in files:
        m = meta["agents"].get(aid) or {}
        p = agent_file(aid)
        try:
            mt = os.path.getmtime(p)
        except OSError:
            continue
        c = _cache.get(aid)
        if not c or c[0] != mt:
            rows = []
            for sid, d in _read(p, {}).items():
                user = "\n".join(t for r, t in d["m"] if r == "u")
                agent = "\n".join(t for r, t in d["m"] if r == "a")
                title = d.get("title") or ""
                rows.append({"key": f"{aid}:{sid}", "agentId": aid, "sessionId": sid, "title": title, "type": d.get("type"),
                             "createdAt": d.get("createdAt"), "updatedAt": d.get("updatedAt"), "d": d,
                             "parts": {"title": (title, fold(title)), "user": (user, fold(user)), "agent": (agent, fold(agent)),
                                       "tools": (d.get("t") or "", fold(d.get("t") or ""))}})
            c = _cache[aid] = (mt, rows)
        for r in c[1]:
            r["agentName"] = m.get("name") or agent_names().get(aid, aid)
        out += c[1]
    return out, meta


WORD = re.compile(r"\w+", re.U)
WEIGHT = {"title": 3.0, "user": 1.6, "agent": 1.0, "tools": 0.6}


def local(iso):
    if not iso:
        return ""
    return datetime.datetime.fromisoformat(iso.replace("Z", "+00:00")).astimezone(TZ).strftime("%Y-%m-%d %H:%M")


def term_hits(term, folded):
    """Positions of term in folded text: a phrase as substring, a word as a word prefix (Czech endings)."""
    t = fold(term.strip())
    if not t:
        return []
    if " " in t or not t.isalnum():
        return [m.start() for m in re.finditer(re.escape(t), folded)][:200]
    return [m.start() for m in re.finditer(r"(?<!\w)" + re.escape(t), folded)][:200]


def in_range(r, d_from, d_to):
    c, u = local(r["createdAt"])[:10], local(r["updatedAt"])[:10]
    if d_from and u < d_from:
        return False
    if d_to and c > d_to:
        return False
    return True


def snippet(text, pos, n=110):
    a, b = max(0, pos - n), min(len(text), pos + n)
    s = re.sub(r"\s+", " ", text[a:b]).strip()
    return ("…" if a else "") + s + ("…" if b < len(text) else "")


def as_list(v):
    """Models sometimes pass an array as a string ('a, b' or '["a","b"]')."""
    if isinstance(v, list):
        return [str(x) for x in v if isinstance(x, (str, int, float))]
    if isinstance(v, str) and v.strip():
        with contextlib.suppress(ValueError):
            j = json.loads(v)
            if isinstance(j, list):
                return [str(x) for x in j]
        parts = re.findall(r'"([^"]+)"|([^,;\s]+)', v)
        return [q or w for q, w in parts]
    return []


def search_sessions(terms=None, agents=None, date_from=None, date_to=None, types=None, limit=20, forced_agents=None):
    rows, _ = corpus()
    terms, agents = as_list(terms), as_list(agents)
    agents = [a for a in (forced_agents or agents or []) if a]
    rows = [r for r in rows if (not agents or r["agentId"] in agents) and in_range(r, date_from, date_to)
            and (not types or (r["type"] or "") in types)]
    terms = [t for t in (terms or []) if isinstance(t, str) and t.strip()][:30]
    n = max(1, len(rows))
    df = {t: sum(1 for r in rows if any(term_hits(t, p[1]) for p in r["parts"].values())) for t in terms}
    scored = []
    for r in rows:
        score, hit_terms, snips = 0.0, [], []
        for t in terms:
            tf = 0.0
            first = None
            for part, (orig, fo) in r["parts"].items():
                h = term_hits(t, fo)
                if h:
                    tf += WEIGHT[part] * math.log1p(len(h))
                    if first is None or part in ("title", "user"):
                        first = (part, orig, h[0]) if first is None or first[0] not in ("title", "user") else first
            if tf:
                score += tf * math.log(1 + n / (1 + df[t]))
                hit_terms.append(t)
                if first and len(snips) < 3 and first[0] != "title":
                    snips.append(f"[{ {'user': 'user', 'agent': 'agent', 'tools': 'tool'}[first[0]] }] {snippet(first[1], first[2])}")
        if terms and not score:
            continue
        score *= 1 + 0.5 * len(hit_terms) / max(1, len(terms))  # sessions matching more of the terms first
        scored.append((score, r, hit_terms, snips))
    scored.sort(key=lambda x: (x[0], x[1]["updatedAt"] or ""), reverse=True)
    if not terms:
        scored.sort(key=lambda x: x[1]["updatedAt"] or "", reverse=True)
    out = []
    for score, r, ht, sn in scored[: max(1, min(int(limit or 20), 40))]:
        first_user = next((t for ro, t in r["d"]["m"] if ro == "u"), "")
        out.append({"key": r["key"], "agent": r["agentName"], "title": r["title"], "type": r["type"],
                    "created": local(r["createdAt"]), "updated": local(r["updatedAt"]), "score": round(score, 2),
                    "matched": ht, "firstUserMessage": re.sub(r"\s+", " ", first_user)[:220], "snippets": sn,
                    "messages": len(r["d"]["m"]), **({"transcriptGone": True} if r["d"].get("gone") else {})})
    return {"total_in_filter": len(rows), "matched": len(scored), "results": out}


def read_session(key, focus=None, max_chars=14000):
    rows, _ = corpus()
    r = next((x for x in rows if x["key"] == key), None)
    if not r:
        return {"error": "unknown key"}
    msgs = r["d"]["m"]
    focus = [fold(f) for f in (focus or []) if isinstance(f, str) and f.strip()]
    each = max(500, max_chars // max(1, len(msgs)))
    parts = []
    for role, t in msgs:
        lim = each * (2 if role == "u" else 1)
        if len(t) > lim:
            ft = fold(t)
            pos = next((ft.find(f) for f in focus if ft.find(f) >= 0), -1)
            if pos > lim // 2:
                t = t[: lim // 3] + " … " + t[max(0, pos - lim // 3): pos + lim // 3] + " …"
            else:
                t = t[:lim] + " …"
        parts.append(("USER: " if role == "u" else "AGENT: ") + t)
    body = "\n\n".join(parts)
    if len(body) > max_chars:
        body = body[: max_chars // 2] + "\n…\n" + body[-max_chars // 2:]
    return {"key": key, "agent": r["agentName"], "title": r["title"], "created": local(r["createdAt"]),
            "updated": local(r["updatedAt"]), "transcript": body, "toolTrace": (r["d"].get("t") or "")[:2500]}


# ============================================================ the agent ====
TOOLS = [
    {"name": "search_sessions",
     "description": "Prefilter + keyword search over the indexed sessions. Matching ignores case and diacritics; a single word matches "
                    "word prefixes (use stems for inflected languages: 'connect' matches connection/connected), a phrase with a space is a "
                    "substring. Score = keyword relevance (title > user messages > agent messages > tool trace). With no terms it "
                    "lists sessions in the filter, newest first (good for 'what did I do yesterday').",
     "input_schema": {"type": "object", "properties": {
         "terms": {"type": "array", "items": {"type": "string"}, "description": "Keywords/stems/phrases in the user's language AND English, synonyms, error names, tech terms."},
         "agents": {"type": "array", "items": {"type": "string"}, "description": "Agent ids to restrict to (omit = all)."},
         "date_from": {"type": "string", "description": "YYYY-MM-DD local, session active on/after."},
         "date_to": {"type": "string", "description": "YYYY-MM-DD local, session active on/before."},
         "limit": {"type": "integer", "description": "max results, default 20, max 40"}}}},
    {"name": "read_session",
     "description": "Read a condensed transcript of one session (user + agent messages, tool trace) to judge what it is really about.",
     "input_schema": {"type": "object", "properties": {"key": {"type": "string"}, "focus": {"type": "array", "items": {"type": "string"}}},
                      "required": ["key"]}},
    {"name": "finish",
     "description": "Return the final ranked answer. Only sessions that are actually relevant, best first.",
     "input_schema": {"type": "object", "properties": {
         "answer": {"type": "string", "description": "1-2 sentences in the user's language answering the question directly (what was solved, outcome)."},
         "results": {"type": "array", "items": {"type": "object", "properties": {
             "key": {"type": "string"},
             "relevance": {"type": "integer", "description": "0-100"},
             "kind": {"type": "string", "enum": ["match", "related"], "description": "match = what the user looks for, related = connected/follow-up"},
             "reason": {"type": "string", "description": "one sentence in the user's language: what the session is about and why it fits"}},
             "required": ["key", "relevance", "kind", "reason"]}}},
         "required": ["answer", "results"]}},
]


_names = {"at": 0, "v": {}}


def agent_names():
    """id -> name of the user's agents (`dam agent list` does not wake anyone), cached 10 min."""
    if time.time() - _names["at"] > 600:
        with contextlib.suppress(Exception):
            _names["v"] = {a["id"]: a["name"] for a in dam_json("agent", "list") if not a.get("spawnedBy")}
            _names["at"] = time.time()
    return _names["v"]


def system_prompt(meta, forced):
    today = datetime.datetime.now(TZ)
    meta = {"agents": {**{a: {"name": n} for a, n in agent_names().items()}, **meta.get("agents", {})}}
    ag = "\n".join(f"- {aid}: {m.get('name')} ({m.get('sessions', 0)} sessions)" for aid, m in sorted(meta["agents"].items(), key=lambda x: x[1].get("name") or ""))
    f = ""
    if forced:
        f = "\nThe user RESTRICTED the search to: " + ", ".join(f"{a} ({(meta['agents'].get(a) or {}).get('name', a)})" for a in forced) + \
            ". search_sessions is always limited to them.\n"
    hints = f"\n{HINTS}\n" if HINTS else ""
    return f"""You are a search agent over the past chat sessions of the user's AI agents (DAM platform). The user describes
something they remember; find the session(s) they mean and rank them by real relevance, not by keyword count.

Now: {today.strftime('%A %Y-%m-%d %H:%M')} {TZ_NAME}. Interpret relative dates yourself (yesterday, last week, on Monday…); when a date
is given, filter by it but if nothing fits widen the range by a day or two (people misremember).
Agents (id: name):
{ag}
{f}{hints}
Several agents may share a name prefix – consider all of them unless the user is specific.

Method:
1. Plan: agents, date range, and search terms in BOTH the user's language (stems without endings, no diacritics needed) and English,
   plus synonyms and concrete technical terms (e.g. memory → memory, OOM, "out of memory", RAM, heap, limit, Gi, killed, OOMKilled).
2. Call search_sessions (you may call it several times with different terms/filters; also once without terms for the date range when a
   date is known). Sessions with few keyword hits can still be the right ones – judge by title, first user message and snippets.
3. read_session the most promising candidates (typically 2–6) to verify what they are really about.
4. finish: the session(s) the user means as kind=match first, then other relevant ones as kind=related (follow-ups, same problem on
   another agent/day). Leave out anything that does not fit. relevance: 90+ certain match, 60–89 likely, 30–59 related.
   Write answer and reasons in the language of the query. Be efficient: at most {MAX_STEPS} tool rounds."""


def _post(path, body, extra=None):
    headers = {"content-type": "application/json", "x-api-key": "platform:conn:router", "authorization": "Bearer platform:conn:router"}
    if os.environ.get("PLATFORM_HARNESS"):
        headers["X-Platform-Harness"] = os.environ["PLATFORM_HARNESS"]  # the Model Router books the call to this harness
    req = urllib.request.Request(ROUTER + path, data=json.dumps(body).encode(), method="POST", headers={**headers, **(extra or {})})
    last = None
    for attempt in range(3):
        try:
            with urllib.request.urlopen(req, timeout=180) as r:
                return json.loads(r.read())
        except urllib.error.HTTPError as e:
            last = f"{e.code} {e.read()[:300].decode(errors='replace')}"
            if e.code < 500 and e.code != 429:
                break  # a refusal (wrong model, dialect the connection does not serve) does not get better
        except Exception as e:  # transient router / provider hiccups
            last = e
        time.sleep(2 + attempt * 3)
    raise RuntimeError(f"model call failed: {last}")


def _to_openai(messages, system):
    """Anthropic-shaped conversation -> OpenAI chat messages (the loop keeps the Anthropic shape)."""
    out = [{"role": "system", "content": system}]
    for m in messages:
        c = m["content"]
        if isinstance(c, str):
            out.append({"role": m["role"], "content": c})
        elif m["role"] == "assistant":
            txt = "".join(b.get("text", "") for b in c if b.get("type") == "text")
            calls = [{"id": b["id"], "type": "function", "function": {"name": b["name"], "arguments": json.dumps(b.get("input") or {})}}
                     for b in c if b.get("type") == "tool_use"]
            out.append({"role": "assistant", "content": txt or None, **({"tool_calls": calls} if calls else {})})
        else:
            for b in c:
                if b.get("type") == "tool_result":
                    out.append({"role": "tool", "tool_call_id": b["tool_use_id"], "content": b.get("content") or ""})
                elif b.get("type") == "text":
                    out.append({"role": "user", "content": b.get("text", "")})
    return out


def llm(messages, system):
    """One model turn through the Model Router; the answer always comes back in the Anthropic shape."""
    if not MODEL:
        raise RuntimeError("no search model: set DASHBOARD_SEARCH_MODEL (see the dam-dashboard skill)")
    if DIALECT != "openai":
        return _post("/v1/messages", {"model": MODEL, "max_tokens": 4000, "system": system, "tools": TOOLS, "messages": messages},
                     {"anthropic-version": "2023-06-01"})
    tools = [{"type": "function", "function": {"name": t["name"], "description": t["description"], "parameters": t["input_schema"]}}
             for t in TOOLS]
    r = _post("/v1/chat/completions", {"model": MODEL, "max_tokens": 4000, "tools": tools, "messages": _to_openai(messages, system)})
    msg = ((r.get("choices") or [{}])[0].get("message")) or {}
    content = [{"type": "text", "text": msg["content"]}] if msg.get("content") else []
    for tc in msg.get("tool_calls") or []:
        fn = tc.get("function") or {}
        try:
            args = json.loads(fn.get("arguments") or "{}")
        except ValueError:
            args = {}
        content.append({"type": "tool_use", "id": tc.get("id") or uuid.uuid4().hex[:12], "name": fn.get("name"), "input": args})
    return {"content": content}


def run_agent(query, forced=None, on_step=None):
    """The search loop. -> {"answer", "results": [...], "steps": [...]}"""
    _, meta = corpus()
    forced = [a for a in (forced or []) if AGENT_RE.match(a)]
    system = system_prompt(meta, forced)
    messages = [{"role": "user", "content": query}]
    steps = []
    for rnd in range(MAX_STEPS + 2):
        if rnd == MAX_STEPS:
            messages.append({"role": "user", "content": "Enough searching – call finish now with what you have."})
        resp = llm(messages, system)
        content = resp.get("content") or []
        messages.append({"role": "assistant", "content": content})
        calls = [c for c in content if c.get("type") == "tool_use"]
        if not calls:
            txt = " ".join(c.get("text", "") for c in content if c.get("type") == "text").strip()
            messages.append({"role": "user", "content": "Call finish with the ranked results."})
            if rnd >= MAX_STEPS + 1:
                return {"answer": txt, "results": [], "steps": steps}
            continue
        results = []
        for c in calls:
            a = c.get("input") or {}
            if c["name"] == "finish":
                return {"answer": str(a.get("answer") or ""), "results": a.get("results") or [], "steps": steps}
            if c["name"] == "search_sessions":
                out = search_sessions(a.get("terms"), a.get("agents"), a.get("date_from"), a.get("date_to"), limit=a.get("limit") or 20,
                                      forced_agents=forced)
                st = {"kind": "search", "terms": as_list(a.get("terms"))[:12], "from": a.get("date_from"), "to": a.get("date_to"),
                      "agents": [(meta["agents"].get(x) or {}).get("name", x) for x in (forced or as_list(a.get("agents")))], "found": out["matched"]}
            elif c["name"] == "read_session":
                out = read_session(str(a.get("key") or ""), as_list(a.get("focus")))
                st = {"kind": "read", "title": out.get("title"), "agent": out.get("agent")}
            else:
                out, st = {"error": "unknown tool"}, None
            if st:
                steps.append(st)
                if on_step:
                    on_step(steps)
            results.append({"type": "tool_result", "tool_use_id": c["id"], "content": json.dumps(out, ensure_ascii=False)[:60000]})
        messages.append({"role": "user", "content": results})
    return {"answer": "", "results": [], "steps": steps}


# ============================================================== searches ====
@contextlib.contextmanager
def locked():
    with open(LOCK, "w") as lf:
        fcntl.flock(lf, fcntl.LOCK_EX)
        s = _read(FILE, {"searches": []})
        yield s
        _write(FILE, s)


def _set(sid, **kv):
    with locked() as s:
        for x in s["searches"]:
            if x["id"] == sid:
                x.update(kv)


def _job(sid, query, forced):
    try:
        meta = _read(META, {})
        last = (meta.get("updatedAt") or "")
        fresh = last and (datetime.datetime.now(datetime.timezone.utc) - datetime.datetime.fromisoformat(last.replace("Z", "+00:00"))).total_seconds() < 300
        if not fresh:  # sessions of awake agents only (waking nobody), so "today/yesterday" is current
            _set(sid, phase="index")
            t = threading.Thread(target=lambda: index_update(running_only=True), daemon=True)
            t.start()
            t.join(90)
        _set(sid, phase="agent")
        res = run_agent(query, forced, on_step=lambda st: _set(sid, steps=list(st)))
        rows, _ = corpus()
        by = {r["key"]: r for r in rows}
        out = []
        for it in res["results"]:
            r = by.get(str(it.get("key")))
            if not r or any(o["key"] == r["key"] for o in out):
                continue
            out.append({"key": r["key"], "agentId": r["agentId"], "agentName": r["agentName"], "sessionId": r["sessionId"],
                        "title": r["title"], "type": r["type"], "createdAt": r["createdAt"], "updatedAt": r["updatedAt"],
                        "relevance": max(0, min(100, int(it.get("relevance") or 0))), "kind": it.get("kind") if it.get("kind") in ("match", "related") else "related",
                        "reason": str(it.get("reason") or "")[:400]})
        out.sort(key=lambda x: (x["kind"] != "match", -x["relevance"]))
        _set(sid, status="done", phase=None, answer=res["answer"][:800], results=out, steps=res["steps"], doneAt=now())
    except Exception as e:
        _set(sid, status="failed", phase=None, error=str(e)[-300:], doneAt=now())


def start_search(query, agents=None):
    query = (query or "").strip()
    if not MODEL:
        return 409, {"error": "No search model is set."}
    if not query or len(query) > 1000:
        return 400, {"error": "Empty or too long query."}
    agents = [a for a in (agents or []) if isinstance(a, str) and AGENT_RE.match(a)][:10]
    sid = uuid.uuid4().hex[:12]
    with locked() as s:
        if sum(1 for x in s["searches"] if x.get("status") == "running") >= 3:
            return 409, {"error": "Three searches are already running, please wait."}
        s["searches"] = [{"id": sid, "query": query, "agents": agents, "status": "running", "phase": "start", "startedAt": now(),
                          "steps": [], "results": []}] + s["searches"][: MAX_SEARCHES - 1]
    threading.Thread(target=_job, args=(sid, query, agents), daemon=True).start()
    return 202, {"id": sid}


def view():
    s = _read(FILE, {"searches": []})
    rows, meta = corpus()
    cnt = {}
    for r in rows:
        cnt[r["agentId"]] = cnt.get(r["agentId"], 0) + 1
    names = agent_names()
    agents = sorted(({"id": a, "name": (meta["agents"].get(a) or {}).get("name") or names.get(a, a), "sessions": n} for a, n in cnt.items()),
                    key=lambda x: (x["name"] or "").lower())
    return {"model": MODEL or None, "index": {"updatedAt": meta.get("updatedAt"), "status": meta.get("status") or {"status": "idle"},
                      "sessions": sum(a["sessions"] for a in agents), "agents": agents},
            "searches": s["searches"]}


def reset_stale():
    with locked() as s:
        for x in s["searches"]:
            if x.get("status") == "running":
                x.update(status="failed", error="Interrupted by a server restart.", phase=None)
    meta = _read(META, None)
    if meta and (meta.get("status") or {}).get("status") == "running":
        meta["status"] = {"status": "idle", "note": "interrupted by a restart"}
        _write(META, meta)


def route(method, path, headers, body=None):
    p = path.split("?")[0]
    if not p.startswith("/sr/"):
        return None
    role = headers.get("x-platform-caller-role")
    if role is not None and role != "owner":
        return 403, {"error": "Only the owner can see sessions."}
    if method == "GET" and p == "/sr/state":
        return 200, view()
    if method == "POST" and p == "/sr/search":
        return start_search(str((body or {}).get("q") or ""), (body or {}).get("agents"))
    if method == "POST" and p == "/sr/delete":
        with locked() as s:
            s["searches"] = [x for x in s["searches"] if x["id"] != (body or {}).get("id") or x.get("status") == "running"]
        return 200, {"ok": True}
    if method == "POST" and p == "/sr/index":
        if (_read(META, {}).get("status") or {}).get("status") == "running":
            return 409, {"error": "Indexing is already running."}
        threading.Thread(target=lambda: index_update(wake=bool((body or {}).get("wake"))), daemon=True).start()
        return 202, {"ok": True}
    return 404, {"error": "not found"}


_ticker = None


def start_ticker(period=900):
    """While the agent is awake: every 15 min index the sessions of awake agents (and sleeping ones with new spend)."""
    global _ticker
    if _ticker:
        return

    def loop():
        time.sleep(60)
        while True:
            with contextlib.suppress(Exception):
                index_update()
            time.sleep(period)
    _ticker = threading.Thread(target=loop, daemon=True)
    _ticker.start()


def main(argv):
    cmd = argv[1] if len(argv) > 1 else ""
    if cmd == "index":
        r = index_update(wake="--wake" in argv, running_only="--running-only" in argv,
                         progress=lambda n: n % 25 == 0 and print(f"  read {n}", flush=True))
        print(json.dumps(r, ensure_ascii=False) if r else "another index update runs")
    elif cmd == "search":
        ag = [argv[argv.index("--agent") + 1]] if "--agent" in argv else None
        t0 = time.time()
        r = run_agent(argv[2], ag, on_step=lambda st: print("  step:", json.dumps(st[-1], ensure_ascii=False), flush=True))
        print(json.dumps(r, ensure_ascii=False, indent=1))
        print(f"{time.time() - t0:.1f}s")
    else:
        sys.exit(__doc__)


if __name__ == "__main__":
    main(sys.argv)
