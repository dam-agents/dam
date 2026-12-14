#!/usr/bin/env python3
"""DAM dashboard: updates, sessions that wait for the user, agent runtime, approvals and search over old sessions.

  dashboard.py collect   gather the update report into state.json (used by the daily schedule)
  dashboard.py build     write dist.html = index.html + snapshots of the state files
  dashboard.py serve     HTTP API on 127.0.0.1:5555 for the artifact page (also follows the DAM event stream, live.py)
  dashboard.py sessions-collect [--precheck]   look at finished sessions (no model); with --precheck
                     exit 0 only when sessions wait for the agent's verdict (schedule precheck)
  dashboard.py sessions-pending [--limit N]    JSON of sessions waiting for a verdict
  dashboard.py sessions-set                    JSON verdicts on stdin -> sessions.json
  dashboard.py runtime-collect [--full|--wake|--precheck]   refresh the agent runtime tab's data (see runtime_board.py)
  dashboard.py runtime-show                                  short text summary of it
  dashboard.py approvals-collect [--precheck]  read the approval inbox (no model); with --precheck exit 0 only when
                     a web request waits for the agent's analysis
  dashboard.py approvals-pending               JSON of web requests waiting for an analysis
  dashboard.py approvals-set                   JSON analyses on stdin -> approvals.json
  dashboard.py search-index [--wake] [--running-only]   bring the session search index up to date
  dashboard.py search "query" [--agent ID]     run one search from the command line
  (sessions_review.py, runtime_board.py, approvals.py, search_board.py hold each tab's logic)

State lives in DATA (see paths.py). The state files are the single source of truth, shared by the page and the agent.
Mutations (apply, an approval decision, a reply) only ever act on ids that are in the current state;
nothing else is built from request input.
"""
import contextlib, datetime, fcntl, json, os, re, subprocess, sys, threading, time
from concurrent.futures import ThreadPoolExecutor
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from paths import APP, DATA
import sessions_review as sr
import runtime_board as rt  # "Agent runtime" tab: harness / provider / model per agent, routes /rt/*
import approvals as ap  # "Approvals" tab: approval inbox, web requests explained, routes /ap/*
import search_board as sb  # "Search" tab: agentic search over old sessions, routes /sr/*
import live  # DAM owner event stream -> targeted refreshes; GET /live tells the page what changed

STATE = os.path.join(DATA, "state.json")
LOCK = os.path.join(DATA, "state.lock")
AGENT_RE = re.compile(r"^agent-[0-9a-f]{16}$")
PORT = int(os.environ.get("DASHBOARD_PORT", "5555"))  # the artifact API port is fixed at 5555; change it only for local tests


def now():
    return datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


# ---------------------------------------------------------------- state ----
def default_state():
    return {"version": 0, "generatedAt": None, "agentsTotal": 0, "items": [], "notes": [],
            "selected": [], "results": {}, "history": [],
            "collect": {"status": "idle"}, "apply": {"status": "idle"}}


def read_state():
    try:
        with open(STATE) as f:
            s = json.load(f)
    except (FileNotFoundError, ValueError):
        return default_state()
    d = default_state()
    d.update(s)
    return d


@contextlib.contextmanager
def locked():
    """Exclusive access to state.json: yields the state, saves it on exit."""
    with open(LOCK, "w") as lf:
        fcntl.flock(lf, fcntl.LOCK_EX)
        s = read_state()
        yield s
        s["version"] = s.get("version", 0) + 1
        tmp = STATE + ".tmp"
        with open(tmp, "w") as f:
            json.dump(s, f, ensure_ascii=False, indent=1)
        os.replace(tmp, STATE)


# ------------------------------------------------------------------ dam ----
def dam(*args, timeout=120):
    p = subprocess.run(["dam", *args], capture_output=True, text=True, timeout=timeout,
                       env={**os.environ, "NO_COLOR": "1"})
    return p.returncode, p.stdout, p.stderr


def dam_json(*args, timeout=120):
    rc, out, err = dam(*args, "--json", timeout=timeout)
    if rc != 0:
        raise RuntimeError(f"dam {' '.join(args)} -> {rc}: {(err or out).strip()[-300:]}")
    return json.loads(out) if out.strip() else None


def short(sha):
    return (sha or "")[:7]


# -------------------------------------------------------------- collect ----
def is_kit_update_session(x, started_at):
    """The chat session a Kit Update opened: created at or after the update started."""
    return ((x.get("initialization") is True or "Kit Update" in (x.get("title") or ""))
            and x.get("type") in (None, "regular") and (x.get("createdAt") or "") >= (started_at or ""))


def kit_update_session(aid, started_at, agent_state, cached):
    """Session id of an unfinished Kit Update, or None. First the sessions tab cache (no call);
    `dam session list` only for a running agent (it would wake a hibernated one)."""
    found = [e for e in cached if e.get("agentId") == aid and is_kit_update_session(e, started_at)]
    if not found and agent_state == "running":
        try:
            found = [x for x in (dam_json("session", "list", aid) or []) if is_kit_update_session(x, started_at)]
        except Exception:
            found = []
    found.sort(key=lambda x: x.get("createdAt") or "")
    return found[-1]["sessionId"] if found else None


def gather():
    agents = dam_json("agent", "list")
    try:
        cached_sessions = list(sr.read()["sessions"].values())
    except Exception:
        cached_sessions = []
    sources = dam_json("skill", "source", "list")

    def find_source(url, path):
        for s in sources:
            if s.get("gitUrl") == url and (s.get("path") or "") == (path or ""):
                return s
        return None

    def per_agent(a):
        aid, name = a["id"], a["name"]
        items, notes = [], []
        info = dam_json("agent", "get", aid)

        ku = info.get("kitUpdate") or {}
        kit = (info.get("starterKit") or "").split("@")[0].split("/")[-1]
        if ku.get("state") in ("available", "pending"):
            ch = None
            try:
                ch = dam_json("kit", "changes", aid)
            except Exception:
                pass
            ch = ch or {}
            pend = ku.get("pending") or {}
            target = pend.get("targetCommit") or ku.get("latest")
            log = ch.get("changelog") or ""
            items.append({
                "id": f"kit:{aid}", "type": "kit", "agentId": aid, "agentName": name,
                "name": kit or "kit", "state": ku["state"],
                "versionFrom": ch.get("versionFrom") or short(ku.get("current")),
                "versionTo": ch.get("versionTo") or short(target),
                "behindLatest": bool(pend) and pend.get("targetCommit") != ku.get("latest"),
                "pendingSince": pend.get("startedAt"),
                "sessionId": (kit_update_session(aid, pend.get("startedAt"), a.get("state"), cached_sessions)
                              if ku["state"] == "pending" else None),
                "compareUrl": ch.get("compareUrl"),
                "changelog": log if len(log) <= 3000 else log[:3000] + "\n…",
            })
        elif ku.get("state") == "unreachable":
            notes.append(f"{name}: the kit source is unavailable, the version cannot be verified.")

        groups = {}
        for s in (dam_json("skill", "list", aid) or {}).get("installed", []):
            groups.setdefault((s["source"], s.get("path") or ""), []).append(s)
        for (url, path), skills in groups.items():
            src = find_source(url, path)
            if not src:
                names = ", ".join(s["name"] for s in skills)
                notes.append(f"{name}: skill {names} – source {url} is not among the skill sources, the version cannot be verified.")
                continue
            try:
                cat = {c["name"]: c for c in dam_json("skill", "catalog", src["id"], "--agent", aid)}
            except Exception as e:
                notes.append(f"{name}: could not check source {src['name']} ({e}).")
                continue
            for s in skills:
                if (cat.get(s["name"]) or {}).get("status") == "update-available":
                    items.append({
                        "id": f"skill:{aid}:{src['id']}:{s['name']}", "type": "skill",
                        "agentId": aid, "agentName": name, "name": s["name"],
                        "sourceId": src["id"], "sourceName": src["name"],
                    })
        return items, notes

    items, notes = [], []
    with ThreadPoolExecutor(6) as ex:
        for i, n in ex.map(per_agent, agents):
            items += i
            notes += n
    items.sort(key=lambda i: (i["agentName"].lower(), i["type"], i["name"]))
    return agents, items, sorted(notes)


def collect_job():
    with locked() as s:
        s["collect"] = {"status": "running", "startedAt": now()}
    try:
        agents, items, notes = gather()
    except Exception as e:
        with locked() as s:
            s["collect"] = {"status": "failed", "error": str(e)[-400:], "at": now()}
        raise
    with locked() as s:
        ids = {i["id"] for i in items}
        s["items"], s["notes"], s["agentsTotal"] = items, notes, len(agents)
        s["generatedAt"] = now()
        s["selected"] = [i for i in s["selected"] if i in ids]
        s["results"] = {k: v for k, v in s["results"].items() if k in ids}
        s["collect"] = {"status": "idle", "at": now()}


# ---------------------------------------------------------------- apply ----
def label(item):
    return f"{item['agentName']} · {'kit' if item['type'] == 'kit' else 'skill'} {item['name']}"


def run_item(item):
    aid = item["agentId"]
    if not AGENT_RE.match(aid):
        return "failed", "invalid agent ID", None
    if item["type"] == "skill":
        rc, out, err = dam("skill", "install", aid, f"--source={item['sourceId']}", f"--name={item['name']}", "--json")
        if rc != 0:
            return "failed", (err or out).strip()[-300:] or f"exit {rc}", None
        return "done", "Skill updated to the current HEAD of the source.", None
    t0 = time.time()
    rc, out, err = dam("kit", "update", aid, "--json")
    if rc != 0:
        return "failed", (err or out).strip()[-300:] or f"exit {rc}", None
    msg = "Update started. The agent opened a session and is asking you about each change – answer it there."
    sid = None
    try:  # the update just woke the agent, so listing its sessions wakes nothing
        for ses in dam_json("session", "list", aid):
            created = datetime.datetime.fromisoformat(ses["createdAt"].replace("Z", "+00:00")).timestamp()
            if created >= t0 - 10 and "Kit Update" in (ses.get("title") or ""):
                sid = ses["sessionId"]
                break
    except Exception:
        pass
    return "waiting", msg, sid


def apply_job(ids):
    with locked() as s:
        known = {i["id"]: i for i in s["items"]}
        ids = [i for i in dict.fromkeys(ids) if i in known]
        s["apply"] = {"status": "running", "startedAt": now(), "total": len(ids)}
        for i in ids:
            s["results"][i] = {"status": "queued"}
    try:
        for iid in ids:
            with locked() as s:
                item = next((i for i in s["items"] if i["id"] == iid), None)
                s["results"][iid] = {"status": "running", "at": now()}
            try:
                status, msg, sid = run_item(item)
            except Exception as e:  # never let one item stop the others
                status, msg, sid = "failed", str(e)[-300:], None
            with locked() as s:
                s["results"][iid] = {"status": status, "message": msg, "at": now(), **({"sessionId": sid} if sid else {})}
                s["history"] = ([{"at": now(), "label": label(item), "status": status, "message": msg}]
                                + s["history"])[:60]
                s["selected"] = [x for x in s["selected"] if x != iid]
    finally:
        try:
            collect_job()
        except Exception:
            pass
        with locked() as s:
            s["apply"] = {"status": "idle", "at": now()}


# ---------------------------------------------------------------- prefs ----
# UI preferences (language, last tab) kept on the server: the artifact's localStorage does not survive a new
# version / another browser, so the page reads them from here on every open.
PREFS = os.path.join(DATA, "prefs.json")
PREF_OK = {"lang": ("en", "cs"), "tab": ("updates", "sessions", "runtime", "approvals", "search")}


def read_prefs():
    try:
        with open(PREFS) as f:
            p = json.load(f)
    except (OSError, ValueError):
        p = {}
    return {k: p[k] for k in PREF_OK if p.get(k) in PREF_OK[k]}


def write_prefs(b):
    p = read_prefs()
    p.update({k: b[k] for k in PREF_OK if b.get(k) in PREF_OK[k]})
    tmp = PREFS + ".tmp"
    with open(tmp, "w") as f:
        json.dump(p, f)
    os.replace(tmp, PREFS)
    return p


# ---------------------------------------------------------------- build ----
def build():
    s = read_state()
    snap = json.dumps(s, ensure_ascii=False).replace("<", "\\u003c")
    with open(os.path.join(APP, "index.html")) as f:
        html = f.read()
    snap_s = json.dumps(sr.view(), ensure_ascii=False).replace("<", "\\u003c")
    with open(os.path.join(APP, "i18n.js")) as f:  # UI strings, shared by all tabs
        html = html.replace("/*I18N_JS*/", f.read().replace('"@@PREFS@@"', json.dumps(read_prefs())))
    with open(os.path.join(APP, "runtime_tab.css")) as f:
        html = html.replace("/*RUNTIME_CSS*/", f.read())
    with open(os.path.join(APP, "sessions_detail.js")) as f:  # expanded "waiting for you" card + reply
        html = html.replace("/*SESSIONS_JS*/", f.read())
    with open(os.path.join(APP, "runtime_tab.js")) as f:
        html = html.replace("/*RUNTIME_JS*/", f.read())
    snap_r = json.dumps(rt.view(), ensure_ascii=False).replace("<", "\\u003c")
    snap_a = json.dumps(ap.view(), ensure_ascii=False).replace("<", "\\u003c")
    with open(os.path.join(APP, "approvals_tab.js")) as f:
        html = html.replace("/*APPROVALS_JS*/", f.read().replace('"@@SNAPSHOT_AP@@"', snap_a))
    snap_q = json.dumps(sb.view(), ensure_ascii=False).replace("<", "\\u003c")
    with open(os.path.join(APP, "search_tab.js")) as f:
        html = html.replace("/*SEARCH_JS*/", f.read().replace('"@@SNAPSHOT_SR@@"', snap_q))
    html = html.replace("/*SNAPSHOT*/null", snap).replace("/*SNAPSHOT_SESSIONS*/null", snap_s).replace('"@@SNAPSHOT_RT@@"', snap_r)
    with open(os.path.join(DATA, "dist.html"), "w") as f:
        f.write(html)
    n_kit = sum(1 for i in s["items"] if i["type"] == "kit")
    n_skill = sum(1 for i in s["items"] if i["type"] == "skill")
    print(f"dist.html written: {n_kit} kit update(s), {n_skill} skill update(s), "
          f"{s['agentsTotal']} agents, generated {s['generatedAt']}")


# ---------------------------------------------------------------- serve ----
def start_job(kind, fn, *a):
    def run():
        try:
            fn(*a)
        except Exception as e:
            sys.stderr.write(f"{kind} job failed: {e}\n")
    threading.Thread(target=run, daemon=True).start()


class Handler(BaseHTTPRequestHandler):
    server_version = "dam-dashboard"

    def log_message(self, fmt, *args):
        pass

    def send(self, code, obj):
        body = json.dumps(obj, ensure_ascii=False).encode()
        self.send_response(code)
        self.send_header("content-type", "application/json; charset=utf-8")
        self.send_header("content-length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def body(self):
        n = int(self.headers.get("content-length") or 0)
        if n > 100_000:
            return {}
        try:
            return json.loads(self.rfile.read(n) or b"{}")
        except ValueError:
            return {}

    def do_GET(self):
        if self.path == "/health":
            return self.send(200, {"ok": True})
        r = rt.route("GET", self.path, self.headers) or ap.route("GET", self.path, self.headers) or sb.route("GET", self.path, self.headers)
        if r:
            return self.send(*r)
        role = self.headers.get("x-platform-caller-role")  # absent = not via the platform (the agent's own curl)
        if role is not None and role != "owner":  # a page shared with named people must not show the owner's agents
            return self.send(403, {"error": "Only the owner can see the dashboard."})
        if self.path.split("?")[0] == "/state":
            return self.send(200, read_state())
        if self.path.split("?")[0] == "/prefs":
            return self.send(200, read_prefs())
        if self.path.split("?")[0] == "/live":
            return self.send(200, live.status_full() if "full=1" in self.path else live.status())
        if self.path.split("?")[0] == "/sessions":
            return self.send(200, sr.view())
        if self.path.split("?")[0] == "/kit/conv":  # the questions a running kit update asks, answered from the page
            from urllib.parse import parse_qs, urlparse
            q = parse_qs(urlparse(self.path).query)
            iid = (q.get("id") or [""])[0]
            s = read_state()
            it = next((i for i in s["items"] if i["id"] == iid and i["type"] == "kit"), None)
            sid = it and ((s["results"].get(iid) or {}).get("sessionId") or it.get("sessionId"))
            if not sid or not AGENT_RE.match(it["agentId"]):
                return self.send(404, {"error": "Session not found."})
            return self.send(200, sr.track(it["agentId"], sid, it["agentName"], refresh=(q.get("refresh") or [""])[0] == "1"))
        if self.path.split("?")[0] == "/sessions/detail":
            from urllib.parse import parse_qs, urlparse
            q = parse_qs(urlparse(self.path).query)
            d = sr.detail((q.get("key") or [""])[0], retry=(q.get("retry") or [""])[0] == "1")
            return self.send(200 if d else 404, d or {"error": "Session not found."})
        self.send(404, {"error": "not found"})

    def do_POST(self):
        role = self.headers.get("x-platform-caller-role")
        if role is not None and role != "owner":
            return self.send(403, {"error": "Only the owner can change the selection and run updates."})
        path = self.path.split("?")[0]
        b = self.body()
        r = rt.route("POST", self.path, self.headers, b) or ap.route("POST", self.path, self.headers, b) or sb.route("POST", self.path, self.headers, b)
        if r:
            return self.send(*r)
        if path == "/prefs":
            return self.send(200, write_prefs(b))
        s = read_state()
        if path == "/selection":
            ids = {i["id"] for i in s["items"]}
            with locked() as st:
                st["selected"] = [i for i in dict.fromkeys(b.get("selected", [])) if i in ids]
            return self.send(200, {"ok": True})
        if path == "/refresh":
            if s["collect"]["status"] == "running":
                return self.send(409, {"error": "A check is already running."})
            start_job("collect", collect_job)
            return self.send(202, {"ok": True})
        if path == "/apply":
            if s["apply"]["status"] == "running":
                return self.send(409, {"error": "An update is already running."})
            ids = b.get("ids") or s["selected"]
            known = {i["id"] for i in s["items"]}
            ids = [i for i in ids if i in known]
            if not ids:
                return self.send(400, {"error": "Nothing is selected."})
            start_job("apply", apply_job, ids)
            return self.send(202, {"ok": True, "count": len(ids)})
        if path == "/sessions/refresh":
            if sr.read()["collect"].get("status") == "running":
                return self.send(409, {"error": "A check is already running."})
            start_job("sessions", sr.collect)
            return self.send(202, {"ok": True})
        if path in ("/sessions/dismiss", "/sessions/undismiss"):
            ok = sr.dismiss(str(b.get("key") or ""), undo=path.endswith("undismiss"))
            return self.send(200 if ok else 404, {"ok": ok})
        if path == "/sessions/reply":
            return self.send(*sr.reply(str(b.get("key") or ""), str(b.get("updatedAt") or ""), str(b.get("prompt") or ""), b.get("shown")))
        if path == "/sessions/settings":
            try:
                return self.send(200, {"webBase": sr.set_web_base(b.get("webBase"))})
            except ValueError as e:
                return self.send(400, {"error": str(e)})
        self.send(404, {"error": "not found"})


def serve():
    with locked() as s:  # jobs interrupted by a restart must not look alive
        for k in ("collect", "apply"):
            if s[k].get("status") == "running":
                s[k] = {"status": "idle", "note": "interrupted by a restart"}
        for k, v in s["results"].items():
            if v.get("status") in ("queued", "running"):
                s["results"][k] = {"status": "failed", "message": "Interrupted by a server restart.", "at": now()}
    with sr.locked() as ss:
        if ss["collect"].get("status") == "running":
            ss["collect"] = {"status": "idle", "note": "interrupted by a restart"}
    rt.reset_stale()
    ap.reset_stale()
    sb.reset_stale()
    sb.start_ticker()  # every 15 min: index sessions of agents that worked since the last look
    live.start()  # follow the DAM event stream; the tickers below are then only a slow fallback
    slow = lambda: 600 if live.connected() else 60
    ap.start_ticker(slow)  # read the approval inbox; a new web request starts one model run that explains it
    rt.start_ticker(slow)  # non-waking poll of `dam agent list`: catches short-lived sub-agents
    ThreadingHTTPServer(("127.0.0.1", PORT), Handler).serve_forever()


if __name__ == "__main__":
    cmd = sys.argv[1] if len(sys.argv) > 1 else ""
    if cmd == "collect":
        collect_job()
        build()
    elif cmd == "build":
        build()
    elif cmd == "serve":
        serve()
    elif cmd == "sessions-collect":
        try:
            n, listed = sr.collect()
        except Exception as e:  # exit 2 = "the check itself broke": a schedule precheck then runs its task anyway
            print(f"sessions-collect FAILED: {e}")
            sys.exit(2)
        v = sr.view()
        q = sum(1 for x in v["sessions"] if x["verdict"] == "question" and not x["dismissed"])
        print(f"sessions: {len(v['sessions'])} finished in window, {n} newly read ({listed} agents listed), {v['pending']} waiting for a verdict, {q} questions for the user")
        if "--precheck" in sys.argv:
            sys.exit(0 if v["pending"] else 1)
    elif cmd == "sessions-pending":
        lim = int(sys.argv[sys.argv.index("--limit") + 1]) if "--limit" in sys.argv else None
        print(json.dumps(sr.pending(lim), ensure_ascii=False, indent=1))
    elif cmd == "sessions-set":
        applied, skipped = sr.apply_verdicts(json.load(sys.stdin))
        print(f"applied {applied}, skipped {len(skipped)}" + (f": {skipped}" if skipped else ""))
    elif cmd in ("runtime-collect", "runtime-show"):
        rt.main([sys.argv[0], cmd.split("-", 1)[1]] + sys.argv[2:])
    elif cmd in ("approvals-collect", "approvals-pending", "approvals-set"):
        ap.main([sys.argv[0], cmd.split("-", 1)[1]] + sys.argv[2:])
    elif cmd in ("search-index", "search"):
        sb.main([sys.argv[0], "index" if cmd == "search-index" else "search"] + sys.argv[2:])
    else:
        sys.exit(__doc__)
