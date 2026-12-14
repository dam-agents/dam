"""Approvals tab: the user's approval inbox, with the web-access requests explained.

Used by dashboard.py (routes /ap/*, ticker, CLI) and by the schedule. State lives in approvals.json.

Two-step design, as in sessions_review.py:
  1. collect()  (no model)  read `dam approval list --status all`, and for every web request
                (ext_authz = a held request to a host with no rule, egress_proposal = a rule an agent
                proposed ahead of need, web_search) gather facts: is the host on the platform's trusted
                list, which other agents already hold a rule for it, what the user decided for that host
                before, a category guess, and - only while the asking agent is running - the session it was
                working in and the tool calls that name the host. Never wakes a hibernated agent:
                `session list/show` runs only for agents in state running.
  2. the agent  (schedule / a run the ticker or the live stream starts) reads pending() and writes, per request,
                why the agent wants it and whether it is safe (risk + recommendation) through apply_analyses().

decide() answers a pending request on the user's click in the page (`dam approval approve|deny`), only for
ids that are pending in the current state; nothing else is built from request input.
"""
import contextlib, datetime, fcntl, ipaddress, json, os, re, subprocess, sys, threading, time
from concurrent.futures import ThreadPoolExecutor
from paths import DATA

FILE = os.path.join(DATA, "approvals.json")
LOCK = os.path.join(DATA, "approvals.lock")
WINDOW_DAYS = 14
WEB_TYPES = ("ext_authz", "egress_proposal", "web_search")
SELF_AGENT = os.environ.get("PLATFORM_AGENT_ID") or ""  # this agent: the explaining runs are started in it
RULES_TTL = 3600          # other agents' network rules, cached
TRUSTED_TTL = 86400
AUTORUN_GAP = 600         # a model run for the same request is not started again within this many seconds
ID_RE = re.compile(r"^[A-Za-z0-9:._-]{8,200}$")

# category guess for a host (first match wins); the model refines it
CATS = [
    ("risky", r"(^|\.)(pastebin\.com|paste\.ee|hastebin\.com|ghostbin\.\w+|webhook\.site|requestbin\.\w+|pipedream\.net|"
              r"ngrok(-free)?\.(io|app|dev)|trycloudflare\.com|loca\.lt|serveo\.net|transfer\.sh|file\.io|0x0\.st|"
              r"anonfiles\.\w+|temp\.sh|discord(app)?\.com|api\.telegram\.org|interact\.sh|oast\.\w+|burpcollaborator\.net)$"),
    ("registry", r"(^|\.)(npmjs\.(org|com)|yarnpkg\.com|pypi\.org|pythonhosted\.org|anaconda\.(org|com)|conda-forge\.org|"
                 r"crates\.io|rubygems\.org|maven\.org|gradle\.org|golang\.org|go\.dev|nuget\.org|packagist\.org|"
                 r"docker\.(io|com)|ghcr\.io|quay\.io|gcr\.io|k8s\.io|debian\.org|ubuntu\.com|alpinelinux\.org|"
                 r"fedoraproject\.org|nodejs\.org|deno\.land|jsr\.io|bun\.sh|rustup\.rs|rust-lang\.org|"
                 r"grpc\.io|playwright\.dev|cdn\.playwright\.dev|jsdelivr\.net|unpkg\.com|cdnjs\.cloudflare\.com)$"),
    ("code", r"(^|\.)(github\.com|githubusercontent\.com|github\.io|githubassets\.com|gitlab\.com|bitbucket\.org|"
             r"sourceforge\.net|codeberg\.org|gitea\.com)$"),
    ("ai", r"(^|\.)(openai\.com|anthropic\.com|claude\.ai|huggingface\.co|hf\.co|cohere\.(ai|com)|mistral\.ai|"
           r"googleapis\.com|groq\.com|together\.(ai|xyz)|replicate\.com|ollama\.com)$"),
    ("storage", r"(^|\.)(blob\.core\.windows\.net|amazonaws\.com|storage\.googleapis\.com|cloudfront\.net|"
                r"r2\.cloudflarestorage\.com|digitaloceanspaces\.com|backblazeb2\.com)$"),
    ("docs", r"(^|\.)(readthedocs\.(io|org)|stackoverflow\.com|stackexchange\.com|wikipedia\.org|mozilla\.org|"
             r"w3\.org|python\.org|microsoft\.com|apple\.com|mdn\.dev)$|^(docs|developer|developers|learn|wiki)\."),
]
# the user's own organisation's domains, e.g. DASHBOARD_INTERNAL_DOMAINS="example\.com|example\.net" (a regex alternation)
if os.environ.get("DASHBOARD_INTERNAL_DOMAINS", "").strip():
    CATS.append(("internal", r"(^|\.)(" + os.environ["DASHBOARD_INTERNAL_DOMAINS"].strip() + r")$"))
CAT_RES = [(k, re.compile(p, re.I)) for k, p in CATS]


def now():
    return datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def ts(iso):
    try:
        return datetime.datetime.fromisoformat(str(iso).replace("Z", "+00:00")).timestamp()
    except (TypeError, ValueError):
        return 0.0


# ---------------------------------------------------------------- state ----
def default():
    return {"version": 0, "generatedAt": None, "windowDays": WINDOW_DAYS, "collect": {"status": "idle"},
            "items": {}, "other": [], "agents": {}, "cache": {}, "autorun": {}}


def read():
    try:
        with open(FILE) as f:
            s = json.load(f)
    except (FileNotFoundError, ValueError):
        return default()
    d = default()
    d.update(s)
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


# -------------------------------------------------------------- signals ----
def category(host):
    h = (host or "").lower().rstrip(".")
    try:
        ip = ipaddress.ip_address(h.strip("[]"))
        return "ip-private" if ip.is_private or ip.is_loopback or ip.is_link_local else "ip"
    except ValueError:
        pass
    for k, r in CAT_RES:
        if r.search(h):
            return k
    return "unknown"


def host_match(pattern, host):
    pattern, host = (pattern or "").lower(), (host or "").lower()
    if pattern == "*" or pattern == host:
        return True
    return pattern.startswith("*.") and (host.endswith(pattern[1:]) or host == pattern[2:])


def base_domain(host):
    parts = (host or "").lower().split(".")
    return ".".join(parts[-3:]) if len(parts) > 2 and len(parts[-1]) == 2 and len(parts[-2]) <= 3 else ".".join(parts[-2:])


def flags_for(it):
    f = []
    p = it.get("payload") or {}
    host = p.get("host") or ""
    if category(host) == "risky":
        f.append("exfil-host")
    if category(host) in ("ip", "ip-private"):
        f.append("ip-literal")
    port = p.get("port")
    if port and int(port) not in (80, 443):
        f.append("odd-port")
    if (p.get("method") or "*").upper() in ("POST", "PUT", "PATCH", "DELETE"):
        f.append("write-method")
    if host.startswith("*") or host == "*":
        f.append("wildcard-host")
    if re.search(r"xn--", host):
        f.append("punycode")
    return f


# ------------------------------------------------------------- context ----
def find_context(aid, created, host):
    """The session the agent was working in when it asked, and the tool calls that name the host.
    Only called for agents in state running (session list/show wake a hibernated agent)."""
    c0 = ts(created)
    sessions = dam_json("session", "list", aid, timeout=90) or []
    cands = []
    for x in sessions:
        up, cr = ts(x.get("updatedAt")), ts(x.get("createdAt"))
        if (x.get("running") or up >= c0 - 120) and (cr or 0) <= c0 + 60:
            cands.append(x)
    cands.sort(key=lambda x: (not x.get("running"), abs(ts(x.get("updatedAt")) - c0)))
    needles = [host.lower()]
    bd = base_domain(host)
    if bd and bd != host.lower():
        needles.append(bd)
    best = None
    for x in cands[:3]:
        sid = x.get("sessionId")
        if not sid:
            continue
        try:
            sh = dam_json("session", "show", aid, sid, timeout=120) or {}
        except Exception:
            continue
        steps = sh.get("steps") or []
        task = next((s.get("text") for s in steps if s.get("kind") == "message" and s.get("role") == "user"), "") or ""
        task = re.sub(r"<a2ui-[\w-]+>.*?</a2ui-[\w-]+>", "", task, flags=re.S).strip()
        hits, near = [], []
        for i, s in enumerate(steps):
            blob = " ".join(str(s.get(k) or "") for k in ("summary", "text", "tool", "title"))
            if any(n in blob.lower() for n in needles):
                hits.append(i)
        for i in hits[-4:]:
            for j in range(max(0, i - 1), min(len(steps), i + 1)):
                if j not in near:
                    near.append(j)
        snippets = []
        for j in near[-8:]:
            s = steps[j]
            txt = s.get("summary") or s.get("text") or ""
            snippets.append({"kind": s.get("kind"), "role": s.get("role"), "tool": s.get("tool"),
                             "text": str(txt)[:600], "hit": j in hits})
        lastAgent = next((s.get("text") for s in reversed(steps) if s.get("kind") == "message" and s.get("role") == "agent"), "") or ""
        ctx = {"sessionId": sid, "title": x.get("title"), "origin": x.get("origin"), "updatedAt": x.get("updatedAt"),
               "task": task[:1200], "snippets": snippets, "hits": len(hits), "lastAgent": lastAgent[-800:],
               "tail": [{"kind": s.get("kind"), "tool": s.get("tool"),
                         "text": str(s.get("summary") or s.get("text") or "")[:300]} for s in steps[-5:]] if not hits else []}
        if hits:
            return ctx
        best = best or ctx
    return best or {"sessionId": None, "note": "I could not find the session the agent was working in at that moment."}


# ------------------------------------------------------------- collect ----
def other_rules(agents, cache, force=False):
    """{agentId: [rule...]} of every agent, cached RULES_TTL (network rules are a server table; listing them
    does not wake an agent)."""
    if not force and time.time() - cache.get("rulesAt", 0) < RULES_TTL and cache.get("rules"):
        return cache["rules"]
    out = {}

    def one(aid):
        try:
            return aid, [{"host": r.get("host"), "verdict": r.get("verdict"), "method": r.get("method"),
                          "path": r.get("pathPattern"), "source": r.get("source")} for r in (dam_json("network", "list", aid, timeout=60) or [])]
        except Exception:
            return aid, None
    with ThreadPoolExecutor(6) as ex:
        for aid, rules in ex.map(one, list(agents)):
            if rules is not None:
                out[aid] = rules
    cache["rules"], cache["rulesAt"] = out, time.time()
    return out


def trusted(cache):
    if time.time() - cache.get("trustedAt", 0) < TRUSTED_TTL and cache.get("trusted"):
        return cache["trusted"]
    try:
        cache["trusted"] = dam_json("network", "trusted-hosts", timeout=60) or []
        cache["trustedAt"] = time.time()
    except Exception:
        pass
    return cache.get("trusted") or []


def collect(light=False):
    """light=True (ticker): skip the rules refresh unless a new web request appeared."""
    with locked() as s:
        if s["collect"].get("status") == "running" and time.time() - ts(s["collect"].get("startedAt")) < 600:
            return None
        s["collect"] = {"status": "running", "startedAt": now()}
    try:
        res = _collect(light)
        with locked() as s:
            s["collect"] = {"status": "idle", "finishedAt": now(), **res}
        return res
    except Exception as e:
        with locked() as s:
            s["collect"] = {"status": "failed", "finishedAt": now(), "error": str(e)[-300:]}
        raise


def _collect(light):
    rows = dam_json("approval", "list", "--status", "all", "--limit", "500", timeout=90) or []
    agents = {a["id"]: {"name": a.get("name"), "state": a.get("state") or a.get("status")} for a in (dam_json("agent", "list", timeout=90) or [])}
    cutoff = time.time() - WINDOW_DAYS * 86400
    rows = [r for r in rows if ts(r.get("createdAt")) >= cutoff or r.get("status") == "pending"]
    st = read()
    cache = dict(st.get("cache") or {})
    items = st.get("items") or {}
    web = [r for r in rows if r.get("type") in WEB_TYPES]
    new_web = [r for r in web if r["id"] not in items]
    tr = trusted(cache)
    rules = other_rules(agents, cache, force=False) if (not light or new_web or not cache.get("rules")) else (cache.get("rules") or {})

    # what the user decided for each host before (all agents)
    past = {}
    for r in web:
        h = ((r.get("payload") or {}).get("host") or "").lower()
        k = r.get("verdict") or ("expired" if r.get("status") == "expired" else None)
        if h and k and r.get("status") != "pending":
            past.setdefault(h, {}).setdefault(k, 0)
            past[h][k] += 1

    out, ctx_todo = {}, []
    for r in web:
        p = r.get("payload") or {}
        host = (p.get("host") or "").lower()
        old = items.get(r["id"]) or {}
        it = {**old, "id": r["id"], "type": r["type"], "agentId": r.get("agentId"),
              "agentName": (agents.get(r.get("agentId")) or {}).get("name") or r.get("agentId"),
              "agentState": (agents.get(r.get("agentId")) or {}).get("state"),
              "host": host, "method": p.get("method") or "*", "path": p.get("path") or "*", "port": p.get("port"),
              "query": p.get("query"), "reason": p.get("reason"), "sessionId": r.get("sessionId"),
              "createdAt": r.get("createdAt"), "expiresAt": r.get("expiresAt"), "resolvedAt": r.get("resolvedAt"),
              "status": r.get("status"), "verdict": r.get("verdict")}
        sig = {"category": category(host), "trusted": any(host_match(t, host) for t in tr), "flags": flags_for(r),
               "past": {k: v for k, v in (past.get(host) or {}).items()},
               "otherAgents": sorted({(agents.get(aid) or {}).get("name") or aid
                                      for aid, rl in rules.items() if aid != r.get("agentId")
                                      for x in rl if x.get("verdict") == "allow" and x.get("host") != "*" and host_match(x.get("host"), host)}),
               "allowAll": sorted({(agents.get(aid) or {}).get("name") or aid for aid, rl in rules.items()
                                   if aid != r.get("agentId") for x in rl if x.get("verdict") == "allow" and x.get("host") == "*"}),
               "deniedBy": sorted({(agents.get(aid) or {}).get("name") or aid for aid, rl in rules.items()
                                   for x in rl if x.get("verdict") == "deny" and host_match(x.get("host"), host)}),
               "selfAgent": r.get("agentId") == SELF_AGENT}
        it["signals"] = sig
        out[r["id"]] = it
        if r.get("status") == "pending" and not (old.get("context") or {}).get("sessionId") and it["agentState"] == "running":
            ctx_todo.append(r["id"])

    errors = []

    def fetch(i):
        it = out[i]
        try:
            return i, find_context(it["agentId"], it["createdAt"], it["host"]), None
        except Exception as e:
            return i, None, str(e)[-200:]
    with ThreadPoolExecutor(4) as ex:
        for i, ctx, err in ex.map(fetch, ctx_todo):
            if ctx is not None:
                out[i]["context"] = {**ctx, "fetchedAt": now()}
            else:
                errors.append(f"{out[i]['agentName']}: {err}")

    other = []
    for r in rows:
        if r.get("type") in WEB_TYPES:
            continue
        p = r.get("payload") or {}
        other.append({"id": r["id"], "type": r.get("type"), "agentId": r.get("agentId"),
                      "agentName": (agents.get(r.get("agentId")) or {}).get("name") or r.get("agentId"),
                      "status": r.get("status"), "verdict": r.get("verdict"), "createdAt": r.get("createdAt"),
                      "expiresAt": r.get("expiresAt"), "resolvedAt": r.get("resolvedAt"),
                      "tool": (p.get("toolName") or "")[:200] or None,
                      "spend": {"amountMicros": p.get("amountMicros"), "day": p.get("day"),
                                "scope": (p.get("scope") or {}).get("kind")} if r.get("type") == "spend_limit" else None})
    other.sort(key=lambda x: x.get("createdAt") or "", reverse=True)

    with locked() as s:
        cur = s.get("items") or {}
        for i, it in out.items():  # keep analyses / actions written meanwhile
            for k in ("analysis", "action", "context"):
                if k in cur.get(i, {}) and k not in it:
                    it[k] = cur[i][k]
        s["items"], s["other"] = out, other[:150]
        s["agents"] = {k: v for k, v in agents.items()}
        s["cache"] = cache
        s["generatedAt"] = now()
    return {"web": len(out), "pending": sum(1 for x in out.values() if x["status"] == "pending"),
            "contexts": len(ctx_todo), "errors": errors[:5]}


# ---------------------------------------------------------------- model ----
def needs_analysis(it):
    return it.get("status") == "pending" and not it.get("analysis")


def pending(limit=None):
    """Web requests waiting for the model's verdict, with everything the script found."""
    s = read()
    xs = [it for it in s["items"].values() if needs_analysis(it)]
    xs.sort(key=lambda x: x.get("createdAt") or "")
    keep = ("id", "type", "agentName", "agentId", "agentState", "host", "method", "path", "port", "query", "reason",
            "createdAt", "expiresAt", "signals", "context")
    return [{k: it.get(k) for k in keep} for it in xs[:limit]]


RISKS = ("low", "medium", "high")
RECS = ("allow_once", "allow", "allow_host", "deny_once", "deny", "ask")


def apply_analyses(rows):
    applied, skipped = 0, []
    with locked() as s:
        for r in rows if isinstance(rows, list) else []:
            i = r.get("id")
            it = s["items"].get(i)
            if not it or r.get("risk") not in RISKS or r.get("recommend") not in RECS:
                skipped.append(i)
                continue
            tr = r.get("translations") if isinstance(r.get("translations"), dict) else {}
            tr = {k: {f: str(v.get(f) or "")[:900] for f in ("why", "safety") if str(v.get(f) or "").strip()}
                  for k, v in tr.items() if re.fullmatch(r"[a-z]{2}", str(k)) and isinstance(v, dict)}
            it["analysis"] = {"why": str(r.get("why") or "")[:600], "safety": str(r.get("safety") or "")[:900],
                              "translations": {k: v for k, v in tr.items() if v} or None,
                              "risk": r["risk"], "recommend": r["recommend"], "at": now()}
            applied += 1
    return applied, skipped


# ------------------------------------------------------------ autorun ----
AUTORUN_TITLE = "New web access requests of the agents to explain"  # sessions_review / search_board skip these runs
PROMPT = (AUTORUN_TITLE + " (the Approvals tab of the DAM dashboard). Follow references/approvals-review.md of the "
          "dam-dashboard skill: read `~/work/dam-dashboard/dashboard approvals-pending`, explain each request and store it with "
          "`~/work/dam-dashboard/dashboard approvals-set`. Never approve or deny anything, and do not publish the artifact "
          "(the page reloads by itself). End with one short sentence.")


def autorun_ids(s=None):
    """Pending web requests with no analysis whose model run was not started in the last AUTORUN_GAP seconds."""
    s = s or read()
    t = time.time()
    return [i for i, it in s["items"].items() if needs_analysis(it) and t - (s["autorun"].get(i) or 0) > AUTORUN_GAP]


def mark_autorun(ids):
    with locked() as s:
        t = time.time()
        s["autorun"] = {k: v for k, v in (s.get("autorun") or {}).items() if t - v < 86400}
        for i in ids:
            s["autorun"][i] = t


def start_model_run():
    """Start one headless run of this agent that analyses every pending web request (ticker, while awake)."""
    ids = autorun_ids()
    if not ids or not SELF_AGENT:
        return False
    mark_autorun(ids)
    p = subprocess.run(["dam", "run", SELF_AGENT, "--async", "--json", "-p", PROMPT], capture_output=True, text=True,
                       timeout=120, env={**os.environ, "NO_COLOR": "1"})
    if p.returncode != 0:
        sys.stderr.write(f"approvals autorun failed: {(p.stderr or p.stdout)[-300:]}\n")
        return False
    return True


# ---------------------------------------------------------------- decide ----
ACTIONS = {
    "allow_once": ["approve", "--once"], "allow": ["approve"], "allow_host": ["approve", "--entire-host"],
    "deny_once": ["deny", "--once"], "deny": ["deny"],
}


def decide(i, action):
    s = read()
    it = s["items"].get(i)
    if not it or not ID_RE.match(i) or action not in ACTIONS:
        return 404, {"error": "Request not found."}
    if it.get("status") != "pending":
        return 409, {"error": "The request is no longer open."}
    if it["type"] == "egress_proposal" and action in ("allow_once", "deny_once"):
        action = action.split("_")[0]
    if it["type"] == "web_search" and action == "allow_host":
        action = "allow"
    p = subprocess.run(["dam", "approval", *ACTIONS[action], i, "--json"], capture_output=True, text=True, timeout=90,
                       env={**os.environ, "NO_COLOR": "1"})
    with locked() as s2:
        x = s2["items"].get(i)
        if x is not None:
            x["action"] = {"action": action, "at": now(), "ok": p.returncode == 0,
                           "message": None if p.returncode == 0 else (p.stderr or p.stdout).strip()[-300:]}
            if p.returncode == 0:
                x["status"] = "resolved"
                x["verdict"] = action
    if p.returncode == 8:
        return 409, {"error": "The request is no longer open."}
    if p.returncode != 0:
        return 502, {"error": "The decision could not be sent: " + (p.stderr or p.stdout).strip()[-200:]}
    threading.Thread(target=lambda: _safe(collect, True), daemon=True).start()
    return 200, {"ok": True}


def _safe(fn, *a):
    try:
        return fn(*a)
    except Exception as e:
        sys.stderr.write(f"approvals {fn.__name__} failed: {e}\n")


# ----------------------------------------------------------------- view ----
def view():
    s = read()
    return {k: s.get(k) for k in ("version", "generatedAt", "windowDays", "collect", "items", "other")}


def route(method, path, headers, body=None):
    p = path.split("?")[0]
    if not p.startswith("/ap/"):
        return None
    role = headers.get("x-platform-caller-role")
    if role is not None and role != "owner":
        return 403, {"error": "Only the owner can see approvals."}
    if method == "GET" and p == "/ap/state":
        return 200, view()
    if method == "POST" and p == "/ap/refresh":
        threading.Thread(target=lambda: _safe(collect, False), daemon=True).start()
        return 202, {"ok": True}
    if method == "POST" and p == "/ap/decide":
        return decide(str((body or {}).get("id") or ""), str((body or {}).get("action") or ""))
    return 404, {"error": "not found"}


def reset_stale():
    with locked() as s:
        if s["collect"].get("status") == "running":
            s["collect"] = {"status": "idle", "note": "interrupted by a restart"}


_ticker = None


def start_ticker(period=60):
    """While the agent is awake: every minute read the inbox (cheap, non-waking) and, when a new web request
    waits, start one model run that explains it."""
    global _ticker
    if _ticker:
        return

    def loop():
        time.sleep(15)
        while True:
            _safe(collect, True)
            if os.environ.get("DASHBOARD_APPROVALS_AUTORUN", "1") == "1":
                _safe(start_model_run)
            time.sleep(period() if callable(period) else period)
    _ticker = threading.Thread(target=loop, daemon=True)
    _ticker.start()


def main(argv):
    cmd = argv[1] if len(argv) > 1 else ""
    if cmd == "collect":
        try:
            r = collect(light="--light" in argv)
        except Exception as e:
            print(f"approvals-collect FAILED: {e}")
            sys.exit(2)
        ids = autorun_ids()
        print(f"approvals: {json.dumps(r, ensure_ascii=False)}; {len(ids)} web request(s) waiting for analysis")
        if "--precheck" in argv:
            if ids:
                mark_autorun(ids)
            sys.exit(0 if ids else 1)
    elif cmd == "pending":
        print(json.dumps(pending(), ensure_ascii=False, indent=1))
    elif cmd == "set":
        a, sk = apply_analyses(json.load(sys.stdin))
        print(f"applied {a}, skipped {len(sk)}" + (f": {sk}" if sk else ""))
    else:
        sys.exit(__doc__)


if __name__ == "__main__":
    main(sys.argv)
