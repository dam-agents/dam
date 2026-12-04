#!/usr/bin/env python3
"""Runtime tab of the DAM dashboard: which agent runs on which harness / provider / model.

  dashboard.py runtime-collect [--full]   refresh runtime-data.json (config snapshot, change log, usage history)
  dashboard.py runtime-collect --precheck same, then exit 1 (free collector for a schedule precheck)
  dashboard.py runtime-show               print a short text summary
(the same commands work as `runtime_board.py collect|show`)

Sources (all through the `dam` CLI, read-only):
  dam agent list / get / kept, dam schedule list, dam connection list --providers, dam metrics.
  Plus one call the CLI is built on but does not print: the tRPC read spend.breakdown, whose `byConnection` says which
  connection (key) every call went through - the only exact answer when several keys share one provider alias.
What the platform does NOT record: the harness of a past session. So the history is
  * "usage"   - models/providers really used per UTC day, rebuilt from measured spend (since measuring began),
  * "events"  - changes of the default configuration, recorded by this collector from its first run on.

State is runtime-data.json (single source of truth, shared by page and agent); it is only ever
written under an exclusive lock. Nothing here changes anything on DAM.

WAKING: `dam metrics`, `dam session ...` (and possibly `schedule list` / `agent kept`) WAKE a hibernated agent.
So a normal collect asks them only for agents that are `running` right now; a hibernated agent keeps its
cached data (and `dam spend daily`, which does not wake, tells how many calls the cache is missing).
`collect --wake` (page button "Load hibernating ones too") is the explicit opt-in to wake them.
"""
import contextlib, datetime, fcntl, json, math, os, subprocess, sys, threading, time, urllib.parse
from concurrent.futures import ThreadPoolExecutor

from paths import DATA as DATA_DIR
DATA = os.path.join(DATA_DIR, "runtime-data.json")
LOCK = os.path.join(DATA_DIR, "runtime.lock")
RUN_LOCK = os.path.join(DATA_DIR, "runtime.collect.lock")
DAYS = 30          # `dam metrics --since` reaches at most 720 h = 30 days
MAX_EVENTS = 400


def utcnow():
    return datetime.datetime.now(datetime.timezone.utc)


def iso(dt=None):
    return (dt or utcnow()).strftime("%Y-%m-%dT%H:%M:%SZ")


# ---------------------------------------------------------------- state ----
def default_state():
    return {"version": 0, "generatedAt": None, "collect": {"status": "idle"}, "agents": [],
            "providers": {}, "events": [], "fingerprints": {}, "days": {}, "older": {}, "final": {}, "backfilled": {},
            "aliasMap": {}, "aliases": [], "measuredSince": None}


def read_state():
    try:
        with open(DATA) as f:
            s = json.load(f)
    except (FileNotFoundError, ValueError):
        return default_state()
    d = default_state()
    d.update(s)
    return d


@contextlib.contextmanager
def locked():
    with open(LOCK, "w") as lf:
        fcntl.flock(lf, fcntl.LOCK_EX)
        s = read_state()
        yield s
        s["version"] = s.get("version", 0) + 1
        tmp = DATA + ".tmp"
        with open(tmp, "w") as f:
            json.dump(s, f, ensure_ascii=False, separators=(",", ":"))
        os.replace(tmp, DATA)


# ------------------------------------------------------------------ dam ----
def dam_json(*args, timeout=120, tries=4):
    for i in range(tries):
        p = subprocess.run(["dam", *args, "--json"], capture_output=True, text=True, timeout=timeout,
                           env={**os.environ, "NO_COLOR": "1"})
        if p.returncode == 0:
            return json.loads(p.stdout) if p.stdout.strip() else None
        if i < tries - 1:  # the server answers "internal server error" under load: back off and retry
            time.sleep(3 * (i + 1))
    raise RuntimeError(f"dam {' '.join(args)} -> {p.returncode}: {(p.stderr or p.stdout).strip()[-200:]}")


def safe(fn, default=None):
    try:
        return fn()
    except Exception as e:  # one broken agent must not break the whole snapshot
        sys.stderr.write(f"runtime_board: {e}\n")
        return default


# --------------------------------------------------------------- config ----
def provider_map(plist):
    """`connection list --providers` -> {connection id: name, alias, template, account hint}. One alias can have several
    connections (several keys of one provider); an agent holds at most one per alias."""
    out = {}
    for p in plist:
        pv = p.get("provider") or {}
        chk = p.get("keyCheck") or p.get("check") or {}
        out[p["id"]] = {"name": p.get("name"), "alias": pv.get("alias"), "templateId": p.get("templateId"),
                        "account": chk.get("account"), "preferred": bool(pv.get("preferred"))}
    return out


def strip_alias(model, aliases):
    """'ibm/aws/claude-x' -> ('ibm', 'aws/claude-x') when the first part is a known provider alias."""
    if model and "/" in model:
        head, rest = model.split("/", 1)
        if head in aliases:
            return head, rest
    return None, model


def pick(d, providers, aliases):
    """Normalise one `defaults.chat`-like block."""
    if not d:
        return None
    pv = providers.get(d.get("provider")) or {}
    alias, mid = strip_alias(d.get("model"), aliases)
    return {"harness": d.get("harness"), "providerId": d.get("provider"),
            "provider": pv.get("name") or d.get("provider"), "alias": alias or pv.get("alias"),
            "model": mid, "settings": d.get("settings") or None}


def kept_nodes(raw):
    """Flatten whatever `dam agent kept --json` gives into [{name, id, harness, model, until, depth}]."""
    out = []

    def walk(items, depth):
        for n in items or []:
            if not isinstance(n, dict):
                continue
            out.append({"name": n.get("name") or n.get("label") or n.get("id"), "id": n.get("id"),
                        "harness": n.get("harness"), "model": n.get("model"),
                        "until": n.get("keptUntil") or n.get("until") or n.get("expiresAt"), "depth": depth})
            walk(n.get("children") or n.get("subAgents") or n.get("subagents"), depth + 1)

    if isinstance(raw, dict):
        raw = raw.get("tree") or raw.get("kept") or raw.get("subAgents") or raw.get("items") or []
    walk(raw, 0)
    return out


def per_agent(a, providers, aliases, prev, live):
    """`live`: the agent may be asked things that wake a sleeping one (it is running, or the user opted in)."""
    aid = a["id"]
    info = safe(lambda: dam_json("agent", "get", aid, tries=1), {}) or {}
    if not info and a.get("spawnedBy"):
        return None  # a sub-agent that finished between `agent list` and `agent get`
    models = info.get("models") or {}
    df = models.get("defaults") or {}
    child = bool(a.get("spawnedBy"))
    scheds, kept, m, big_fail = [], [], {}, None
    if live and not child:
        scheds = safe(lambda: dam_json("schedule", "list", aid), []) or []
        kept = safe(lambda: dam_json("agent", "kept", aid), []) or []
        # the big call (every call of 30 days) times out for the chattiest agents: fall back to totals only
        skip_big = bool(prev and (prev.get("bigFailAt") or "") > iso(utcnow() - datetime.timedelta(hours=24)))
        m = None if skip_big else safe(lambda: dam_json("metrics", aid, "--since", "720", "--limit", "1000", timeout=100, tries=1))
        if m is None:
            big_fail = (prev or {}).get("bigFailAt") if skip_big else iso()  # do not retry the slow call for a day
            m = safe(lambda: dam_json("metrics", aid, "--since", "720", "--limit", "1", timeout=240), {}) or {}

    over = []
    for s in scheds:
        if any(s.get(k) for k in ("harness", "model", "profile", "settings")):
            alias, mid = strip_alias(s.get("model"), aliases)
            over.append({"name": s.get("name"), "type": s.get("type"), "enabled": bool(s.get("enabled")),
                         "harness": s.get("harness"), "alias": alias, "model": mid,
                         "profile": s.get("profile"), "settings": s.get("settings")})
    sessions = m.get("sessions") or []
    sub_micros = sum(x.get("costMicros", 0) for ss in sessions for x in (ss.get("subAgentAmounts") or [])
                     if x.get("unit") == "usd")
    last = max((ss.get("lastAt") or "" for ss in sessions), default="") or None
    amap, cdays = {}, {}
    calls = m.get("calls") or []
    total_calls = sum(x.get("calls", 0) for x in m.get("totals") or [])
    complete = bool(m) and len(calls) == total_calls  # every call of the 30 days is in the list
    for c in calls:
        al, mid = strip_alias(c.get("model"), aliases)
        if al and mid:
            amap.setdefault(mid, set()).add(al)
        e = cdays.setdefault(str(c.get("at"))[:10], {}).setdefault(mid or "unknown", [0, 0, 0, 0])
        cost = c.get("cost") or {}
        e[0] += 1
        if cost.get("unit") == "usd":
            e[1] += cost.get("costMicros", 0)
        elif cost.get("unit") == "usd_list":
            e[2] += cost.get("costMicros", 0)
        e[3] += (c.get("inputTokens") or 0) + (c.get("outputTokens") or 0) + (c.get("cacheReadTokens") or 0)
    fresh = bool(m)
    out = {
        "id": aid, "name": a["name"], "state": a.get("state"), "createdAt": a.get("createdAt"),
        "spawnedBy": a.get("spawnedBy"), "environmentOf": a.get("environmentOf"),
        "templateHarness": a.get("harness"), "description": a.get("description"),
        "chat": pick(df.get("chat"), providers, aliases),
        "channel": pick(df.get("channel"), providers, aliases),
        "scheduled": pick(df.get("scheduled"), providers, aliases),
        "profileId": df.get("chatProfileId"),
        "subagentDefault": ({"profileId": df.get("platformSubagentProfileId"),
                             "settings": df.get("platformSubagentSettings")}
                            if df.get("platformSubagentProfileId") or df.get("platformSubagentSettings") else None),
        "granted": [{"id": p.get("id"), "name": p.get("name"), "alias": p.get("alias")}
                    for p in models.get("providers") or []],
        "harnesses": models.get("harnesses") or [],
        "schedules": {"total": len(scheds), "enabled": sum(1 for s in scheds if s.get("enabled")), "overrides": over},
        "kept": kept_nodes(kept),
        "subSpendMicros": sub_micros, "sessions30": len(sessions), "lastSessionAt": last,
        "_amap": {k: sorted(v) for k, v in amap.items()},  # becomes "modelAlias" once merged with what we knew
        "_cdays": cdays if complete else None,
        "_fresh": fresh, "dataAt": iso() if fresh else (prev or {}).get("dataAt"),
        "_whole": fold(m.get("byModel")), "_since": m.get("measuredSince"), "bigFailAt": big_fail,
    }
    if prev and not (live and not child):  # asleep: keep what we knew, flagged by dataAt
        for k in ("schedules", "kept", "subSpendMicros", "sessions30", "lastSessionAt"):
            out[k] = prev.get(k, out[k])
    return out


# ---------------------------------------------------------------- usage ----
def daily_totals(aid):
    """{date: [calls, usd micros]} from `dam spend daily` (does not wake the agent)."""
    out = {}
    for r in dam_json("spend", "daily", aid, "--days", str(DAYS), timeout=120) or []:
        e = out.setdefault(r["day"], [0, 0])
        e[0] += r.get("calls", 0)
        if r.get("unit") == "usd":
            e[1] += r.get("costMicros", 0)
    return out


def spend_day(aid, day):
    """spend.breakdown of one UTC day (the read behind `dam metrics`; the CLI leaves byConnection out). Asks the
    api-server, not the agent, so it does not wake it."""
    q = urllib.parse.quote(json.dumps({"agentId": aid, "from": day, "to": day}, separators=(",", ":")))
    url = f"{os.environ['DAM_SERVER'].rstrip('/')}/api/trpc/spend.breakdown?input={q}"
    p = subprocess.run(["curl", "-sS", "-m", "60", "-w", "\n%{http_code}", "-H", f"Authorization: Bearer {os.environ['DAM_TOKEN']}", url],
                       capture_output=True, text=True, timeout=90)
    body, _, code = p.stdout.rpartition("\n")
    if p.returncode != 0 or code != "200":
        raise RuntimeError(f"spend.breakdown {aid} {day}: HTTP {code} {(p.stderr or body)[-120:]}")
    return json.loads(body)["result"]["data"]


def split_day(x):
    """One day's breakdown -> ({connection: [calls, usd, usd_list]}, {model: connection} for the models that can be pinned,
    {connection: name}). A model is pinned when one connection is the only candidate: the agent used one connection that
    day, or the model's cost unit (usd / free / ...) occurs under one connection only."""
    conns, units, names = {}, {}, {}
    for r in x.get("byConnection") or []:
        cid = r["connectionId"]
        e = conns.setdefault(cid, [0, 0, 0])
        e[0] += r.get("calls", 0)
        if r.get("unit") == "usd":
            e[1] += r.get("costMicros", 0)
        elif r.get("unit") == "usd_list":
            e[2] += r.get("costMicros", 0)
        units.setdefault(r.get("unit"), set()).add(cid)
        if r.get("connectionName"):
            names[cid] = r["connectionName"]
    cand = {}
    for r in x.get("byModel") or []:
        c = {next(iter(conns))} if len(conns) == 1 else units.get(r.get("unit"), set())
        cand.setdefault(r.get("model") or "unknown", set()).update(c)
    return conns, {m: next(iter(c)) for m, c in cand.items() if len(c) == 1}, names


def collect_conns(agents, dailies, full, have):
    """{date: {agent: {"c": {connection: [calls, usd, list]}, "m": {model: connection}}}} for every agent-day with calls
    that is not known yet (today and the two days before it are always read again). Gives up after 5 failures in a row."""
    today = utcnow().date()
    jobs = []
    for a in agents:
        for d, dt in (dailies.get(a["id"]) or {}).items():
            if dt[0] <= 0:
                continue
            fresh = (today - datetime.date.fromisoformat(d)).days <= 2
            if full or fresh or a["id"] not in have.get(d, {}):
                jobs.append((a["id"], d))
    out, names, fails = {}, {}, [0]

    def one(job):
        if fails[0] >= 5:
            return None
        try:
            c, m, nm = split_day(spend_day(*job))
        except Exception as e:
            fails[0] += 1
            sys.stderr.write(f"runtime_board: {e}\n")
            return None
        fails[0] = 0
        return job, {"c": c, "m": m}, nm

    with ThreadPoolExecutor(3) as ex:
        for r in ex.map(one, jobs):
            if r:
                (aid, d), v, nm = r
                out.setdefault(d, {})[aid] = v
                names.update(nm)
    return out, names


def fold(rows):
    """`byModel` rows (one per model and unit) -> {model: [calls, usd, usd_list, tokens]}."""
    out = {}
    for r in rows or []:
        e = out.setdefault(r.get("model") or "unknown", [0, 0, 0, 0])
        e[0] += r.get("calls", 0)
        if r.get("unit") == "usd":
            e[1] += r.get("costMicros", 0)
        elif r.get("unit") == "usd_list":
            e[2] += r.get("costMicros", 0)
        e[3] += r.get("uncachedInputTokens", 0) + r.get("outputTokens", 0) + r.get("cacheReadTokens", 0)
    return out


def cum(aid, hours, tries=4):
    """byModel totals of the last `hours` hours (None = every measured day)."""
    args = ["metrics", aid, "--limit", "1"] + (["--since", str(hours)] if hours else [])
    m = dam_json(*args, timeout=240, tries=tries)
    return fold(m.get("byModel")), m.get("measuredSince")


def diff(a, b):
    """a - b per model, dropping empty rows."""
    out = {}
    for k in set(a) | set(b):
        x, y = a.get(k, [0] * 4), b.get(k, [0] * 4)
        v = [max(0, p - q) for p, q in zip(x, y)]
        if v[0] or any(v):
            out[k] = v
    return out


def day_hours(now, k):
    start = datetime.datetime.combine((now - datetime.timedelta(days=k)).date(), datetime.time(0),
                                      tzinfo=datetime.timezone.utc)
    return max(1, math.ceil((now - start).total_seconds() / 3600)), start.date().isoformat()


def usage_for(aid, ks, now, daily, giveup=None):
    """({date: models}, complete) for the day offsets in `ks`; only days with calls (per `spend daily`) cost a window.
    The server gives up on very long windows of the chattiest agents ("internal server error"): the days that
    need them stay unexplained (the page shows them as 'bez rozpisu') instead of failing the whole agent."""
    dates = {k: day_hours(now, k)[1] for k in ks}
    active = [k for k in ks if (daily.get(dates[k]) or [0])[0] > 0]
    need = sorted({j for k in active for j in (k, k - 1) if j >= 0})
    cums, failk = {}, None
    for k in need:  # ascending = shortest windows first; a failure means every longer one fails as well
        if giveup is not None and k >= giveup:
            failk = giveup
            break
        try:
            cums[k] = cum(aid, day_hours(now, k)[0], tries=2)[0]
        except Exception as e:
            failk = k
            sys.stderr.write(f"runtime_board: {aid} window {k} d failed, older days stay unexplained ({str(e)[-80:]})\n")
            break
    res = {dates[k]: diff(cums[k], cums.get(k - 1, {})) for k in active if k in cums and (k == 0 or k - 1 in cums)}
    return res, len(res) == len(active), failk


def collect_usage(agents, full, dailies):
    """Day buckets are 24 h windows ending at UTC midnight, +-1 h (`dam metrics` counts whole hours).
    Past days are final once computed; a first run for an agent backfills all 30 days."""
    now = utcnow()
    st = read_state()
    back = st.get("backfilled", {})
    wf = {a: v for a, v in st.get("windowFail", {}).items() if v.get("at", "") > iso(now - datetime.timedelta(hours=24))}

    def one(a):
        kmax = DAYS - 1 if (full or (not back.get(a["id"]) and a["id"] not in wf)) else 2  # hourly runs keep today..2 days ago fresh
        ks = list(range(kmax + 1))
        gu = (wf.get(a["id"]) or {}).get("k")
        return a["id"], ks, safe(lambda: usage_for(a["id"], ks, now, dailies.get(a["id"]) or {}, gu))

    results, done_ks, fails = {}, {}, {}
    with ThreadPoolExecutor(3) as ex:
        for aid, ks, r in ex.map(one, agents):
            if r is not None:
                results[aid] = r[0]
                if r[1]:  # every day with calls was explained: do not redo the backfill
                    done_ks[aid] = ks
                if r[2] is not None:  # the server gave up on a long window: do not retry it for a day
                    fails[aid] = {"k": r[2], "at": wf.get(aid, {}).get("at") if aid in wf else iso(now)}
    with locked() as s:
        s["windowFail"] = fails
    return done_ks, results


def single_model_days(whole, daily, now):
    """One model in the whole 30 days: every day belongs to it. Cost split by calls."""
    (m, tot), = whole.items()
    out = {}
    for k in range(DAYS):
        d = day_hours(now, k)[1]
        n, usd = (daily.get(d) or [0, 0])
        if n > 0:
            f = n / max(tot[0], n)
            out[d] = {m: [n, usd, round(tot[2] * f), round(tot[3] * f)]}
    return out


# -------------------------------------------------------------- collect ----
FIELDS = [("chat", "Chat"), ("channel", "Channels (Slack/Telegram)"), ("scheduled", "Schedules")]


def override_text(o):
    """'plan-name: harness alias/model {settings}' without empty parts."""
    what = " ".join(x for x in (o.get("harness"), f"{o['alias']}/{o['model']}" if o.get("alias") and o.get("model")
                                else o.get("model"), json.dumps(o["settings"], sort_keys=True) if o.get("settings") else None,
                                f"profil {o['profile']}" if o.get("profile") else None) if x)
    return f"{o['name']}: {what}"


def fingerprint(ag):
    fp = {"templateHarness": ag["templateHarness"], "granted": sorted(g["name"] or "" for g in ag["granted"]),
          "subagentDefault": json.dumps(ag["subagentDefault"], sort_keys=True),
          "overrides": sorted(override_text(o) for o in ag["schedules"]["overrides"])}
    for key, _ in FIELDS:
        c = ag[key]
        fp[key] = None if not c else {"harness": c["harness"], "provider": c["provider"], "model": c["model"],
                                      "settings": json.dumps(c["settings"], sort_keys=True)}
    return fp


def describe(c):
    if c is None:
        return "same as chat"
    if isinstance(c, str):
        return c
    s = f"{c['harness']} · {c['provider']} · {c['model']}"
    if c.get("settings") and c["settings"] != "null":
        s += f" ({c['settings']})"
    return s


def diff_events(name, aid, old, new, at):
    ev = []

    def add(field, a, b):
        if a != b:
            ev.append({"at": at, "agentId": aid, "agent": name, "kind": "changed", "field": field,
                       "from": a, "to": b})

    labels = {"templateHarness": "Template harness", "granted": "Connected providers",
              "subagentDefault": "Default for sub-agents", "overrides": "Schedules with their own model/harness"}
    for key, lab in FIELDS:
        o, n = old.get(key), new.get(key)
        if o == n:
            continue
        if isinstance(o, dict) and isinstance(n, dict):
            for part, plab in (("harness", "harness"), ("provider", "provider"), ("model", "model"), ("settings", "settings")):
                add(f"{lab} – {plab}", o.get(part), n.get(part))
        else:
            add(lab, describe(o), describe(n))
    for key, lab in labels.items():
        o, n = old.get(key), new.get(key)
        if o != n:
            if isinstance(n, list):  # show only what was removed / added
                gone, new_ = [x for x in o or [] if x not in n], [x for x in n if x not in (o or [])]
                add(lab, "; ".join(gone) or "–", "; ".join(new_) or "–")
            else:
                add(lab, o if o not in (None, "null") else "–", n if n not in (None, "null") else "–")
    return ev


def update_subruns(s, cfgs, at):
    """Platform sub-agents (agents with `spawnedBy`) come and go within minutes: keep a record of each."""
    runs = s.setdefault("subruns", {})
    seen = set()
    for ag in cfgs:
        if not ag.get("spawnedBy"):
            continue
        seen.add(ag["id"])
        c = ag["chat"] or {}
        r = runs.setdefault(ag["id"], {"firstSeen": at})
        r.update({"id": ag["id"], "name": ag["name"], "parent": ag["spawnedBy"], "harness": c.get("harness"),
                  "provider": c.get("provider"), "alias": c.get("alias"), "model": c.get("model"),
                  "settings": c.get("settings"), "state": ag["state"], "lastSeen": at, "gone": False,
                  "createdAt": ag.get("createdAt")})
    for rid, r in runs.items():
        if rid not in seen and not r.get("gone"):
            r["gone"] = True
            r["goneAt"] = at
    keep = sorted(runs.values(), key=lambda r: r.get("firstSeen") or "", reverse=True)[:300]
    s["subruns"] = {r["id"]: r for r in keep}


def collect(full=False, wake=False):
    with open(RUN_LOCK, "w") as rl:
        try:
            fcntl.flock(rl, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            return {"skipped": "collect already running"}
        with locked() as s:
            s["collect"] = {"status": "running", "startedAt": iso(), "wake": wake}
        try:
            return _collect(full, wake)
        except Exception as e:
            with locked() as s:
                s["collect"] = {"status": "failed", "error": str(e)[-300:], "at": iso()}
            raise


def _collect(full, wake):
    providers = provider_map(dam_json("connection", "list", "--providers") or [])
    aliases = sorted({p["alias"] for p in providers.values() if p["alias"]})
    agents = dam_json("agent", "list") or []
    prev = {a["id"]: a for a in read_state()["agents"]}
    live = lambda a: wake or a.get("state") == "running"
    with ThreadPoolExecutor(3) as ex:
        cfgs = list(ex.map(lambda a: per_agent(a, providers, aliases, prev.get(a["id"]), live(a)), agents))
        agents = [a for a, c in zip(agents, cfgs) if c is not None]
        cfgs = [c for c in cfgs if c is not None]
        dailies = dict(zip((a["id"] for a in agents),
                           ex.map(lambda a: None if a.get("spawnedBy") else safe(lambda: daily_totals(a["id"])), agents)))
    # only agents we really asked (running, or woken on purpose) can be re-read; heavy ones (> 1000 calls)
    # need windowed totals, light ones come out of the call list for free
    now_ = utcnow()
    heavy, singles = [], {}
    for a, c in zip(agents, cfgs):
        if not c["_fresh"] or c["_cdays"] is not None:
            continue
        if len(c["_whole"]) <= 1:
            singles[a["id"]] = single_model_days(c["_whole"], dailies.get(a["id"]) or {}, now_) if c["_whole"] else {}
        else:
            heavy.append(a)
    done_ks, usage = collect_usage(heavy, full, dailies) if heavy else ({}, {})
    conn_new, conn_names = safe(lambda: collect_conns([a for a in agents if not a.get("spawnedBy")], dailies, full,
                                                      read_state().get("connDays") or {}), ({}, {}))
    at = iso()
    with locked() as s:
        first = not s["fingerprints"]
        events = s["events"]
        new_fps, new_ev = {}, []
        for ag in cfgs:
            if ag.get("spawnedBy"):
                continue  # ephemeral: tracked in subruns, not as configuration changes
            fp = fingerprint(ag)
            if not ag["_fresh"] and ag["id"] in s["fingerprints"]:  # schedules unknown while asleep
                fp["overrides"] = s["fingerprints"][ag["id"]]["overrides"]
            new_fps[ag["id"]] = fp
            old = s["fingerprints"].get(ag["id"])
            if old is None and not first:
                new_ev.append({"at": at, "agentId": ag["id"], "agent": ag["name"], "kind": "added",
                               "field": "Agent created", "from": None, "to": describe(ag["chat"])})
            elif old is not None:
                new_ev += diff_events(ag["name"], ag["id"], old, fp, at)
        for aid, old in s["fingerprints"].items():
            if aid not in new_fps:
                nm = next((x.get("name") for x in s["agents"] if x["id"] == aid), aid)
                new_ev.append({"at": at, "agentId": aid, "agent": nm, "kind": "removed",
                               "field": "Agent deleted", "from": None, "to": None})
        if first:
            new_ev.append({"at": at, "agentId": None, "agent": None, "kind": "baseline", "field": "Tracking started",
                           "from": None, "to": f"{len(new_fps)} agents"})
        s["events"] = (new_ev[::-1] + events)[:MAX_EVENTS]
        s["fingerprints"] = new_fps
        update_subruns(s, cfgs, at)
        since = [c["_since"] for c in cfgs if c.get("_since")]
        amap = {k: set(v) for k, v in s["aliasMap"].items()}
        old_ag = {a["id"]: a for a in s["agents"]}
        for ag in cfgs:
            cdays = ag.pop("_cdays")
            ag.pop("_fresh"), ag.pop("_whole"), ag.pop("_since")
            if cdays is not None:  # exact per-call history; replaces this agent's days
                for d in list(s["days"]):
                    s["days"][d].pop(ag["id"], None)
                for d, models in cdays.items():
                    s["days"].setdefault(d, {})[ag["id"]] = models
            own = {k: set(v) for k, v in (old_ag.get(ag["id"]) or {}).get("modelAlias", {}).items()}
            for k, v in ag.pop("_amap").items():
                amap.setdefault(k, set()).update(v)
                own.setdefault(k, set()).update(v)
            ag["modelAlias"] = {k: sorted(v) for k, v in own.items()}
            for c in (ag["chat"], ag["channel"], ag["scheduled"]):
                if c and c["alias"] and c["model"]:
                    amap.setdefault(c["model"], set()).add(c["alias"])
        s["aliasMap"] = {k: sorted(v) for k, v in amap.items()}
        s["aliases"] = aliases
        s["providers"] = {**{k: {**v, "gone": True} for k, v in (s.get("providers") or {}).items() if k not in providers},
                          **providers}  # a deleted connection keeps its name for the history
        s["agents"] = cfgs
        ids = {a["id"] for a in cfgs}
        hist = s.setdefault("connHist", {})  # which connection (key) an agent held per alias, since when
        for ag in cfgs:
            cur = {g["alias"]: g["id"] for g in ag["granted"] if g.get("alias") and g.get("id")}
            if ag.get("spawnedBy") or not cur:
                continue
            h = hist.setdefault(ag["id"], [])
            if not h:
                h.append({"from": None, "map": cur})
            elif h[-1]["map"] != cur:
                h.append({"from": at, "map": cur})
        s["connHist"] = {k: v for k, v in hist.items() if k in ids}
        for cid, nm in conn_names.items():  # a connection that no longer exists keeps the name the api-server gave
            s["providers"].setdefault(cid, {"name": nm, "alias": None, "gone": True})
        cd = s.setdefault("connDays", {})
        for d, per in conn_new.items():
            cd.setdefault(d, {}).update(per)
        for d in list(cd):
            cd[d] = {k: v for k, v in cd[d].items() if k in ids}
            if d < (utcnow() - datetime.timedelta(days=DAYS + 1)).date().isoformat():
                del cd[d]
        for aid, days in list(usage.items()) + list(singles.items()):
            for d in list(s["days"]):  # windows rewrite what they cover; clear the agent's stale buckets first
                if aid in singles or d in days:
                    s["days"][d].pop(aid, None)
            for d, models in days.items():
                s["days"].setdefault(d, {})[aid] = models
        if since:
            s["measuredSince"] = min(since)
        s.setdefault("daily", {})
        for aid, dt in dailies.items():
            if dt:
                s["daily"][aid] = dt
        s["daily"] = {k: v for k, v in s["daily"].items() if k in ids}
        back = s.setdefault("backfilled", {})
        for aid, ks in done_ks.items():
            if len(ks) >= DAYS:
                back[aid] = True
        cutoff = (utcnow() - datetime.timedelta(days=DAYS + 1)).date().isoformat()
        for d in list(s["days"]):
            s["days"][d] = {k: v for k, v in s["days"][d].items() if k in ids}
            if d < cutoff:
                del s["days"][d]
        s["generatedAt"] = at
        s["collect"] = {"status": "idle", "at": at, "full": any(len(v) >= DAYS for v in done_ks.values()), "wake": wake}
        return {"agents": len(cfgs), "asked": sum(1 for a in agents if live(a)), "events": len(new_ev),
                "windowed": len(done_ks)}


def tick():
    """Cheap and non-waking: `dam agent list` + `agent get` of new sub-agents. Catches short-lived sub-agents."""
    providers = provider_map(dam_json("connection", "list", "--providers") or [])
    aliases = sorted({p["alias"] for p in providers.values() if p["alias"]})
    agents = dam_json("agent", "list") or []
    known = read_state().get("subruns", {})
    kids = [a for a in agents if a.get("spawnedBy")]
    cfgs = []
    for a in kids:
        if a["id"] in known and not known[a["id"]].get("gone") and known[a["id"]].get("state") == a.get("state"):
            cfgs.append({**{"id": a["id"], "name": a["name"], "spawnedBy": a["spawnedBy"], "state": a.get("state"),
                            "createdAt": a.get("createdAt")}, "chat": {k: known[a["id"]].get(k) for k in
                                                                       ("harness", "provider", "alias", "model", "settings")}})
        else:
            c = per_agent(a, providers, aliases, None, False)
            if c:
                cfgs.append(c)
    with locked() as s:
        update_subruns(s, cfgs, iso())
        for ag in s["agents"]:  # keep the state column of the main list fresh too
            cur = next((a for a in agents if a["id"] == ag["id"]), None)
            if cur:
                ag["state"] = cur.get("state")
    return len(kids)


_prov_cache = {"at": 0, "providers": None}


def refresh_config(aid):
    """Live update of ONE agent's configuration (harness / provider / model defaults, granted connections, schedules
    with their own model). Non-waking: `agent get` + `schedule list` are answered by the platform. Usage numbers stay
    as the last collect left them. Writes a change event when the configuration changed."""
    if time.time() - _prov_cache["at"] > 600 or not _prov_cache["providers"]:
        _prov_cache.update(at=time.time(), providers=provider_map(dam_json("connection", "list", "--providers") or []))
    providers = _prov_cache["providers"]
    aliases = sorted({p["alias"] for p in providers.values() if p["alias"]})
    prev = next((a for a in read_state()["agents"] if a["id"] == aid), None)
    if not prev or prev.get("spawnedBy"):
        return False  # a new agent or a sub-agent: tick() / the next collect picks it up
    a = {k: prev.get(k) for k in ("id", "name", "state", "createdAt", "spawnedBy", "environmentOf", "description")}
    a["harness"] = prev.get("templateHarness")
    c = per_agent(a, providers, aliases, prev, False)  # its `agent get` does not wake
    if c is None or (not c["harnesses"] and prev.get("harnesses")):
        return False  # `agent get` failed: keep what we knew rather than record a bogus change
    scheds = safe(lambda: dam_json("schedule", "list", aid, tries=2), None)
    new = dict(prev)
    for k in ("templateHarness", "chat", "channel", "scheduled", "profileId", "subagentDefault", "granted", "harnesses"):
        new[k] = c[k]
    if scheds is not None:
        over = []
        for x in scheds:
            if any(x.get(k) for k in ("harness", "model", "profile", "settings")):
                alias, mid = strip_alias(x.get("model"), aliases)
                over.append({"name": x.get("name"), "type": x.get("type"), "enabled": bool(x.get("enabled")),
                             "harness": x.get("harness"), "alias": alias, "model": mid,
                             "profile": x.get("profile"), "settings": x.get("settings")})
        new["schedules"] = {"total": len(scheds), "enabled": sum(1 for x in scheds if x.get("enabled")), "overrides": over}
    if new == prev:
        return False
    at = iso()
    with locked() as s:
        s["agents"] = [new if x["id"] == aid else x for x in s["agents"]]
        fp = fingerprint(new)
        old = s["fingerprints"].get(aid)
        if old is not None:
            ev = diff_events(new["name"], aid, old, fp, at)
            s["events"] = (ev[::-1] + s["events"])[:MAX_EVENTS]
        s["fingerprints"][aid] = fp
        cur = {g["alias"]: g["id"] for g in new["granted"] if g.get("alias") and g.get("id")}
        h = s.setdefault("connHist", {}).setdefault(aid, [])
        if cur and not h:
            h.append({"from": None, "map": cur})
        elif cur and h[-1]["map"] != cur:
            h.append({"from": at, "map": cur})
        for ch in (new["chat"], new["channel"], new["scheduled"]):
            if ch and ch.get("alias") and ch.get("model"):
                s["aliasMap"][ch["model"]] = sorted(set(s["aliasMap"].get(ch["model"], [])) | {ch["alias"]})
        s["liveAt"] = at
    return True


_ticker = None


def start_ticker(period=60):
    global _ticker
    if _ticker:
        return

    def loop():
        while True:
            time.sleep(period() if callable(period) else period)
            try:
                tick()
            except Exception as e:
                sys.stderr.write(f"runtime tick failed: {e}\n")

    _ticker = threading.Thread(target=loop, daemon=True)
    _ticker.start()


# ----------------------------------------------------------------- view ----
def view():
    """What the page gets: the whole state minus bookkeeping."""
    s = read_state()
    return {k: s.get(k) for k in ("version", "generatedAt", "collect", "agents", "providers", "events", "days",
                                  "older", "aliasMap", "aliases", "measuredSince", "subruns", "daily", "connHist", "connDays")}


# ---------------------------------------------------------------- route ----
def route(method, path, headers, body=None):
    """HTTP hook for dashboard.py: returns (status, obj) when `path` is ours, else None."""
    p = path.split("?")[0]
    if not p.startswith("/rt/"):
        return None
    role = headers.get("x-platform-caller-role")
    if role is not None and role != "owner":
        return 403, {"error": "Only the owner can see the agent runtime."}
    if method == "GET" and p == "/rt/state":
        return 200, view()
    if method == "POST" and p == "/rt/refresh":
        if read_state()["collect"].get("status") == "running":
            return 409, {"error": "A check is already running."}
        full, wake = bool((body or {}).get("full")), bool((body or {}).get("wake"))

        def run():
            try:
                collect(full, wake)
            except Exception as e:
                sys.stderr.write(f"runtime collect failed: {e}\n")

        threading.Thread(target=run, daemon=True).start()
        return 202, {"ok": True}
    return 404, {"error": "not found"}


def reset_stale():
    """Server start: a collect interrupted by a restart must not look alive."""
    with locked() as s:
        if s["collect"].get("status") == "running":
            s["collect"] = {"status": "idle", "note": "interrupted by a restart"}


def main(argv):
    cmd = argv[1] if len(argv) > 1 else "collect"
    if cmd == "collect":
        try:
            r = collect(full="--full" in argv, wake="--wake" in argv)
            print(json.dumps(r, ensure_ascii=False))
        except Exception as e:
            print(f"collect failed: {e}", file=sys.stderr)
            if "--precheck" not in argv:
                sys.exit(1)
        if "--precheck" in argv:
            sys.exit(1)  # never start a model turn: this schedule only collects
    elif cmd == "tick":
        print(tick())
    elif cmd == "show":
        v = view()
        for a in v["agents"]:
            c = a["chat"] or {}
            print(f"{a['name'][:40]:40} {a['state']:10} {c.get('harness')} · {c.get('provider')} · {c.get('model')}")
        print(f"events: {len(v['events'])}, days: {len(v['days'])}, subruns: {len(v.get('subruns') or {})}, generated {v['generatedAt']}")
    else:
        sys.exit(__doc__)


if __name__ == "__main__":
    main(sys.argv)
