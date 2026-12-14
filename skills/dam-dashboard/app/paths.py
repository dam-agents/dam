"""Where the dashboard keeps things.

APP   the code (this folder); read-only at run time.
DATA  state files, locks and the built page. Survives a re-install of the code.
      DASHBOARD_DATA overrides it; the default is ~/work/dam-dashboard/data.

It also makes `dam`, a node script, runnable from a bare `bash -lc` (a schedule's precheck): mise there can pin a
node version the image no longer ships, so `node` is missing and every `dam` call exits 127. Then the newest
installed node is put on PATH.
"""
import glob, os, shutil

APP = os.path.dirname(os.path.abspath(__file__))
DATA = os.environ.get("DASHBOARD_DATA") or os.path.join(os.path.expanduser("~"), "work", "dam-dashboard", "data")
os.makedirs(DATA, exist_ok=True)

if not shutil.which("node"):
    for _d in ["/usr/share/mise/installs/node/latest/bin"] + sorted(glob.glob("/usr/share/mise/installs/node/*/bin"), reverse=True):
        if os.path.exists(os.path.join(_d, "node")):
            os.environ["PATH"] = _d + os.pathsep + os.environ.get("PATH", "")
            break
