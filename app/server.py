"""Meal planner server. Needs only the standard library, plus cryptography for notifications (see push.py).

Environment:
  DATA_DIR   where everything is saved (default /data)
  PORT       port to listen on (default 8000)
  UPDATE_CHECK  set to "off" to stop looking for new versions on GitHub
  PUID/PGID  when started as root, the user and group to run as (default 568, the TrueNAS apps user)

Forgot the admin password? Run this in the container's shell:
  python /app/server.py --reset USERNAME
"""
import getpass
import hashlib
import hmac
import http.client
import ipaddress
import json
import os
import re
import secrets
import shutil
import socket
import ssl
import sys
import tempfile
import threading
import time
from html.parser import HTMLParser
from http.cookies import CookieError, SimpleCookie
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urljoin, urlsplit

import push

APP = Path(__file__).resolve().parent
DATA = Path(os.environ.get("DATA_DIR", "/data"))
PORT = int(os.environ.get("PORT", "8000"))
MAX_BODY = 2_000_000
RELEASE = json.loads((APP / "version.json").read_text("utf-8"))
VERSION = RELEASE["version"]
SESSION_DAYS, INVITE_DAYS = 180, 7
KEY = re.compile(r"^[A-Za-z0-9_-]{1,80}$")
DATE = re.compile(r"^\d{4}-\d\d-\d\d$")
USERNAME = re.compile(r"^[a-z0-9][a-z0-9._-]{1,30}$")
LOCK = threading.RLock()
GROUP_EMPTY = {"rev": 0, "weeks": {}, "recipes": {}, "items": {}, "pantry": {}, "prefs": {}}
AUTH_EMPTY = {"users": {}, "sessions": {}, "groups": {}, "invites": {}}
LOG_EMPTY = {"rev": 0, "days": {}, "weight": {}, "steps": {}, "prefs": {}}
PUSH_EMPTY = {"key": "", "subs": {}, "ran": "", "told": "", "latest": None}
FAILS = {}   # sign-in failures by user name: [count, time of last]


# ---------- files ----------
def read(name, empty):
    path = DATA / name
    # A damaged file raises here on purpose: starting empty would overwrite it.
    data = json.loads(path.read_text("utf-8")) if path.exists() else {}
    return {k: data.get(k, json.loads(json.dumps(v))) for k, v in empty.items()}


def save(name, data):
    """Write to a temporary file, then swap it in, so a crash can't leave half a file."""
    path = DATA / name
    if path.exists():
        folder = DATA / "backups"
        folder.mkdir(exist_ok=True)
        backup = folder / f"{path.stem}-{time.strftime('%Y-%m-%d')}.json"
        if not backup.exists():
            shutil.copyfile(path, backup)
            backup.chmod(0o600)
            for old in sorted(folder.glob(f"{path.stem}-????-??-??.json"))[:-14]:
                old.unlink()
    fd, tmp = tempfile.mkstemp(dir=DATA, suffix=".tmp")   # created readable by this user only
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            json.dump(data, f, ensure_ascii=False)
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp, path)
    except BaseException:
        Path(tmp).unlink(missing_ok=True)
        raise


auth = lambda: read("auth.json", AUTH_EMPTY)
save_auth = lambda a: save("auth.json", a)
group_file = lambda gid: f"group-{gid}.json"
log_file = lambda uid: f"log-{uid}.json"   # what one person ate and weighed. Only ever sent to that person


# ---------- update notices ----------
def notify(message, admins=False, only=None):
    """Send to every device that asked for notices. The network part runs outside the lock."""
    with LOCK:
        p, users = read("push.json", PUSH_EMPTY), auth()["users"]
        subs = {k: s for k, s in p["subs"].items()
                if s["uid"] in users and (only is None or s["uid"] == only) and (not admins or users[s["uid"]]["admin"])}
    results = {k: push.send(p["key"], s, message) for k, s in subs.items()} if push.READY else {}
    gone = [k for k, r in results.items() if r == "gone"]
    if gone:
        with LOCK:
            p = read("push.json", PUSH_EMPTY)
            for k in gone:
                p["subs"].pop(k, None)
            save("push.json", p)
    return list(results.values())


def first_note(notes):
    return notes[0] if notes else "Tap to see what's new."


def check_updates():
    """Tell everyone after an update is installed, and tell admins when one is ready to install."""
    with LOCK:
        p = read("push.json", PUSH_EMPTY)
        ran, p["ran"] = p["ran"], VERSION
        if ran != VERSION:
            save("push.json", p)
    if ran and push.number(VERSION) > push.number(ran):
        notify({"title": f"Meal planner was updated to {VERSION}", "body": first_note(RELEASE["notes"]), "url": "/#updates"})
    if os.environ.get("UPDATE_CHECK", "").lower() == "off":
        return
    new = push.latest()
    if not new:
        return
    with LOCK:
        p = read("push.json", PUSH_EMPTY)
        fresh = push.number(new["version"]) > push.number(VERSION) and p["told"] != new["version"]
        if p["latest"] != new or fresh:
            p["latest"] = new
            if fresh:
                p["told"] = new["version"]
            save("push.json", p)
    if fresh:
        notify({"title": f"Meal planner {new['version']} is ready to install", "body": first_note(new["notes"]), "url": "/#updates"}, admins=True)


def watch_updates():
    while True:
        try:
            check_updates()
        except Exception as e:   # a notice must never take the planner down
            print(f"Update check failed: {e}", flush=True)
        time.sleep(3 * 3600)


# ---------- accounts ----------
class Problem(Exception):
    def __init__(self, code, text):
        super().__init__(text)
        self.code = code


def sha(text):
    return hashlib.sha256(text.encode()).hexdigest()


def hash_password(password, salt=None):
    salt = salt or secrets.token_hex(16)
    key = hashlib.scrypt(password.encode(), salt=bytes.fromhex(salt), n=2**14, r=8, p=1).hex()
    return f"{salt}${key}"


def check_password(password, stored):
    return hmac.compare_digest(hash_password(password, stored.split("$")[0]), stored)


NOBODY = hash_password(secrets.token_hex(8))   # compared against when the user name is unknown


def good_password(value):
    if not isinstance(value, str) or not 8 <= len(value) <= 200:
        raise Problem(400, "Use a password with at least 8 characters.")
    return value


def text(value, what, limit=60):
    value = " ".join(str(value or "").split())
    if not 1 <= len(value) <= limit:
        raise Problem(400, f"Enter a {what}.")
    return value


def number(value, low, high):
    ok = isinstance(value, (int, float)) and not isinstance(value, bool) and low <= value <= high
    return value if ok else None


def new_user(a, body, admin=False):
    username = str(body.get("username", "")).strip().lower()
    if not USERNAME.match(username):
        raise Problem(400, "User names need 2 or more letters or numbers, with no spaces.")
    if any(u["username"] == username for u in a["users"].values()):
        raise Problem(409, "That user name is taken.")
    uid = "u" + secrets.token_hex(5)
    cal = number(body.get("cal"), 800, 8000)
    a["users"][uid] = {"username": username, "name": text(body.get("name"), "name", 30),
                       "hash": hash_password(good_password(body.get("password"))), "admin": admin,
                       "targets": {"cal": int(cal)} if cal else {},
                       # The built-in recipes add up to about 2,000 calories a day.
                       "size": round(cal / 100) / 20 if cal else 1}
    return uid


def new_group(a, name, uid):
    gid = "g" + secrets.token_hex(5)
    a["groups"][gid] = {"name": name, "owner": uid, "members": [uid]}
    return gid


def start_session(a, uid):
    now = time.time()
    a["sessions"] = {k: s for k, s in a["sessions"].items()
                     if s["uid"] in a["users"] and now - s["seen"] < SESSION_DAYS * 86400}
    token = secrets.token_urlsafe(32)
    a["sessions"][sha(token)] = {"uid": uid, "seen": now}
    return token


def use_invite(a, code, uid=None):
    """Check an invite. With uid, also add that person to the group and use the invite up."""
    key = sha(re.sub(r"[^A-Z0-9]", "", str(code).upper()))
    inv = a["invites"].get(key)
    if not inv or inv["exp"] < time.time() or inv["gid"] not in a["groups"]:
        raise Problem(404, "That invite isn't valid any more. Ask for a new one.")
    if uid:
        members = a["groups"][inv["gid"]]["members"]
        if uid not in members:
            members.append(uid)
        del a["invites"][key]
    return inv["gid"]


def drop_member(a, gid, uid):
    """Take someone out of a group. An empty group is kept on disk but no longer listed."""
    g = a["groups"][gid]
    g["members"].remove(uid)
    if not g["members"]:
        del a["groups"][gid]
        if (DATA / group_file(gid)).exists():
            os.replace(DATA / group_file(gid), DATA / f"deleted-{gid}.json")
    elif g["owner"] == uid:
        g["owner"] = g["members"][0]


def ensure_group(a, uid):
    if not any(uid in g["members"] for g in a["groups"].values()):
        new_group(a, "My plan", uid)


def profile(a, uid):
    u = a["users"][uid]
    groups = [{"id": gid, "name": g["name"], "owner": g["owner"],
               "members": [{"id": m, "name": a["users"][m]["name"], "size": a["users"][m].get("size", 1)}
                           for m in g["members"]]}
              for gid, g in a["groups"].items() if uid in g["members"]]
    out = {"user": {"id": uid, "username": u["username"], "name": u["name"], "admin": u["admin"],
                    "targets": u["targets"], "size": u.get("size", 1)}, "groups": groups}
    if u["admin"]:
        out["users"] = [{"id": k, "username": v["username"], "name": v["name"]} for k, v in a["users"].items()]
    return out


def group_mark(a, gid):
    """Changes whenever the group's name, people or portion sizes change, so other devices know to update."""
    g = a["groups"][gid]
    return sha(json.dumps([g, [(a["users"][m]["name"], a["users"][m].get("size", 1)) for m in g["members"]]]))[:12]


def migrate_single_user(gid):
    """Bring in the plan from the first version of the app, which had one shared state.json."""
    old = DATA / "state.json"
    if not old.exists():
        return
    data = json.loads(old.read_text("utf-8"))
    g = json.loads(json.dumps(GROUP_EMPTY))
    for part in ("recipes", "items", "pantry"):
        g[part] = data.get(part, {})
    plus = max(0, int(data.get("settings", {}).get("people", 1)) - 1)
    for week, w in data.get("weeks", {}).items():
        meals = {}
        for d, day in enumerate(w.get("days", [])):
            for slot, entries in day.items():
                for m in entries:
                    meals[f"m{len(meals)}"] = {"d": d, "s": slot, "r": m["r"], "o": len(meals),
                                               **({"made": True} if m.get("made") else {}),
                                               **({"plus": plus} if plus else {})}
        g["weeks"][week] = {"meals": meals, "have": w.get("have", {}), "bought": w.get("bought", {}),
                            "custom": {c["id"]: {"name": c["name"], "bought": bool(c.get("bought"))}
                                       for c in w.get("custom", [])}}
    save(group_file(gid), g)
    os.replace(old, DATA / "state-imported.json")


# ---------- plan changes ----------
def apply_changes(g, changes):
    """Each change sets or removes one small piece, so two people's edits don't overwrite each other."""
    if not isinstance(changes, list) or len(changes) > 5000:
        raise Problem(400, "bad request")
    for c in changes:
        if not (isinstance(c, list) and len(c) == 2 and isinstance(c[0], list)
                and all(isinstance(p, str) and KEY.match(p) for p in c[0])):
            raise Problem(400, "bad request")
        path, value = c
        if len(path) == 2 and path[0] in ("recipes", "items", "pantry"):
            box = g[path[0]]
        elif path == ["prefs", "trip"] and (value is None or isinstance(value, dict) and DATE.match(str(value.get("from"))) and value.get("weeks") in (1, 2, 3, 4)):
            box = g["prefs"]   # how many weeks one grocery order covers
        elif len(path) == 4 and path[0] == "weeks" and path[2] in ("meals", "have", "bought", "custom"):
            box = g["weeks"].setdefault(path[1], {}).setdefault(path[2], {})
        else:
            raise Problem(400, "bad request")
        if value is None:
            box.pop(path[-1], None)
        else:
            box[path[-1]] = value


def apply_log(g, changes):
    """The same idea for someone's private log: days/<date>/<entry>, weight/<date>, steps/<date>, prefs/<name>."""
    if not isinstance(changes, list) or len(changes) > 5000:
        raise Problem(400, "bad request")
    for c in changes:
        if not (isinstance(c, list) and len(c) == 2 and isinstance(c[0], list)
                and all(isinstance(p, str) and KEY.match(p) for p in c[0])):
            raise Problem(400, "bad request")
        path, value = c
        dated = len(path) > 1 and DATE.match(path[1])
        if len(path) == 3 and path[0] == "days" and dated and (value is None or isinstance(value, dict) and len(json.dumps(value)) < 2000):
            box = g["days"].setdefault(path[1], {})
        elif len(path) == 2 and path[0] in ("weight", "steps") and dated and (value is None or number(value, 1, 20000)):
            box = g[path[0]]
        elif len(path) == 2 and path[0] == "prefs" and (value is None or isinstance(value, (str, int, float)) and len(str(value)) < 100):
            box = g["prefs"]
        else:
            raise Problem(400, "bad request")
        if value is None:
            box.pop(path[-1], None)
            if len(path) == 3 and not box:
                del g["days"][path[1]]
        else:
            box[path[-1]] = value


class RecipeData(HTMLParser):
    """Collects the structured recipe data (JSON-LD) that most recipe sites embed for search engines."""

    def __init__(self):
        super().__init__()
        self.on, self.buf, self.found = False, "", []

    def handle_starttag(self, tag, attrs):
        if tag == "script" and (dict(attrs).get("type") or "").lower().startswith("application/ld+json"):
            self.on, self.buf = True, ""

    def handle_data(self, data):
        if self.on:
            self.buf += data

    def handle_endtag(self, tag):
        if tag == "script" and self.on:
            self.on = False
            try:
                self.found.append(json.loads(self.buf, strict=False))
            except ValueError:
                pass


class FetchError(Exception):
    pass


def fetch_page(url):
    """Download a public web page. Refuses private addresses so a link can't reach devices on your network."""
    for _ in range(5):
        u = urlsplit(url)
        if u.scheme not in ("http", "https") or not u.hostname:
            raise FetchError("That doesn't look like a web address.")
        port = u.port or (443 if u.scheme == "https" else 80)
        try:
            ip = socket.getaddrinfo(u.hostname, port, type=socket.SOCK_STREAM)[0][4][0]
        except OSError:
            raise FetchError("Couldn't find that website.")
        if not ipaddress.ip_address(ip.split("%")[0]).is_global:
            raise FetchError("That address is on a private network.")
        if u.scheme == "https":
            conn = http.client.HTTPSConnection(u.hostname, port, timeout=15, context=ssl.create_default_context())
        else:
            conn = http.client.HTTPConnection(u.hostname, port, timeout=15)
        # Connect to the address that was just checked, not to a second lookup.
        conn._create_connection = lambda addr, timeout=15, source=None: socket.create_connection((ip, port), timeout)
        try:
            conn.request("GET", (u.path or "/") + (f"?{u.query}" if u.query else ""),
                         headers={"User-Agent": "Mozilla/5.0 (compatible; MealPlanner/1.0; personal use)",
                                  "Accept": "text/html,application/xhtml+xml", "Accept-Encoding": "identity"})
            res = conn.getresponse()
            if res.status in (301, 302, 303, 307, 308) and res.getheader("Location"):
                url = urljoin(url, res.getheader("Location"))
                continue
            if res.status != 200:
                raise FetchError(f"The website refused the request ({res.status}).")
            return res.read(6_000_000).decode(res.headers.get_content_charset() or "utf-8", "replace")
        except (OSError, http.client.HTTPException, LookupError):
            raise FetchError("Couldn't load that page.")
        finally:
            conn.close()
    raise FetchError("Too many redirects.")


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    server_version = "MealPlanner"
    timeout = 30

    def log_message(self, fmt, *args):
        if self.path != "/healthz" and not self.path.endswith("/rev"):
            super().log_message(fmt, *args)

    def send(self, code, body=b"", ctype="application/json; charset=utf-8", extra=()):
        if not isinstance(body, bytes):
            body = json.dumps(body, ensure_ascii=False).encode()
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-cache")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("X-Frame-Options", "SAMEORIGIN")
        self.send_header("Referrer-Policy", "same-origin")
        self.send_header("Content-Security-Policy",
                         "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; "
                         "img-src 'self' data:; base-uri 'none'; form-action 'self'")
        for k, v in extra:
            self.send_header(k, v)
        self.end_headers()
        self.wfile.write(body)

    # ----- sessions -----
    def token(self):
        try:
            c = SimpleCookie(self.headers.get("Cookie", "")).get("meals")
        except CookieError:
            return ""
        return c.value if c else ""

    def cookie(self, token, days=SESSION_DAYS):
        secure = "; Secure" if self.headers.get("X-Forwarded-Proto") == "https" else ""
        return ("Set-Cookie", f"meals={token}; Path=/; Max-Age={days * 86400}; HttpOnly; SameSite=Lax{secure}")

    def who(self, a):
        s = a["sessions"].get(sha(self.token())) if self.token() else None
        if not s or s["uid"] not in a["users"] or time.time() - s["seen"] > SESSION_DAYS * 86400:
            raise Problem(401, "Please sign in.")
        if time.time() - s["seen"] > 86400:
            s["seen"] = time.time()
            save_auth(a)
        return s["uid"]

    def member(self, a, gid):
        uid = self.who(a)
        if gid not in a["groups"] or uid not in a["groups"][gid]["members"]:
            raise Problem(404, "You're not in that group.")
        return uid

    # ----- requests -----
    FILES = {"/": ("index.html", "text/html; charset=utf-8"),
             "/app.js": ("app.js", "text/javascript; charset=utf-8"),
             "/theme.js": ("theme.js", "text/javascript; charset=utf-8"),
             "/gabarito.woff2": ("gabarito.woff2", "font/woff2"),
             "/style.css": ("style.css", "text/css; charset=utf-8"),
             "/sw.js": ("sw.js", "text/javascript; charset=utf-8"),
             "/manifest.webmanifest": ("manifest.webmanifest", "application/manifest+json"),
             "/icon-192.png": ("icon-192.png", "image/png"),
             "/icon-512.png": ("icon-512.png", "image/png"),
             "/icon-maskable.png": ("icon-maskable.png", "image/png"),
             "/apple-touch-icon.png": ("apple-touch-icon.png", "image/png"),
             "/seed.json": ("seed.json", "application/json; charset=utf-8")}

    def do_GET(self):
        path = urlsplit(self.path).path
        if path == "/healthz":
            return self.send(200, {"ok": True})
        if path in self.FILES:
            name, ctype = self.FILES[path]
            data = (APP / name).read_bytes()
            if name == "index.html":
                data = data.replace(b'data-version=""', f'data-version="{VERSION}"'.encode())
            return self.send(200, data, ctype)
        self.run(path, None)

    def do_POST(self):
        self.with_body()

    do_PUT = do_PATCH = do_DELETE = do_POST

    def with_body(self):
        # Requiring JSON stops other websites from posting here through your browser.
        try:
            size = int(self.headers.get("Content-Length", ""))
        except ValueError:
            size = -1
        if (self.headers.get("Content-Type", "").split(";")[0].strip() != "application/json"
                or not 0 <= size <= MAX_BODY):
            self.close_connection = True
            return self.send(400, {"error": "bad request"})
        try:
            body = json.loads(self.rfile.read(size))
        except ValueError:
            body = None
        if not isinstance(body, dict):
            return self.send(400, {"error": "bad request"})
        self.run(urlsplit(self.path).path, body)

    def run(self, path, body):
        try:
            for method, pattern, fn in ROUTES:
                m = re.fullmatch(pattern, path)
                if m and method == self.command:
                    return fn(self, body, *m.groups())
            raise Problem(404, "not found")
        except Problem as e:
            self.send(e.code, {"error": str(e)})
        except OSError as e:
            if isinstance(e, (ConnectionError, TimeoutError)):   # the browser left before the reply was sent
                self.close_connection = True
                return
            print(f"Could not use {DATA}: {e}", flush=True)
            self.send(500, {"error": "The server couldn't save. Check the data folder's permissions."})

    def sign_in_as(self, a, uid):
        token = start_session(a, uid)
        save_auth(a)
        self.send(200, profile(a, uid), extra=[self.cookie(token)])

    def me(self, _):
        with LOCK:
            a = auth()
            if not a["users"]:
                return self.send(200, {"setup": True})
            self.send(200, profile(a, self.who(a)))

    def first_account(self, body):
        with LOCK:
            a = auth()
            if a["users"]:
                raise Problem(403, "This app is already set up. Sign in instead.")
            uid = new_user(a, body, admin=True)
            migrate_single_user(new_group(a, "My plan", uid))
            self.sign_in_as(a, uid)

    def login(self, body):
        username = str(body.get("username", "")).strip().lower()[:40]
        with LOCK:
            count, last = FAILS.get(username, (0, 0))
            wait = 0 if count < 5 else min(900, 30 * 2 ** (count - 5)) - (time.time() - last)
            if wait > 0:
                raise Problem(429, f"Too many tries. Wait {int(wait // 60) + 1} min and try again.")
            uid, user = next(((k, u) for k, u in auth()["users"].items() if u["username"] == username), (None, None))
        ok = check_password(str(body.get("password", ""))[:200], user["hash"] if user else NOBODY)
        with LOCK:
            if not user or not ok:
                if len(FAILS) > 1000:
                    FAILS.clear()
                FAILS[username] = (FAILS.get(username, (0, 0))[0] + 1, time.time())
                raise Problem(403, "That user name or password isn't right.")
            FAILS.pop(username, None)
            a = auth()
            self.sign_in_as(a, uid)

    def logout(self, _):
        with LOCK:
            a = auth()
            if a["sessions"].pop(sha(self.token()), None):
                save_auth(a)
        self.send(200, {"ok": True}, extra=[self.cookie("", 0)])

    def invite_info(self, body):
        with LOCK:
            a = auth()
            self.send(200, {"group": a["groups"][use_invite(a, body.get("code"))]["name"]})

    def join(self, body):
        """Join with an invite, making an account first if nobody is signed in."""
        with LOCK:
            a = auth()
            use_invite(a, body.get("code"))
            if body.get("username"):
                uid = new_user(a, body)
                use_invite(a, body["code"], uid)
                return self.sign_in_as(a, uid)
            uid = self.who(a)
            gid = use_invite(a, body["code"], uid)
            save_auth(a)
            self.send(200, {**profile(a, uid), "joined": gid})

    def edit_me(self, body):
        with LOCK:
            a = auth()
            uid = self.who(a)
            u = a["users"][uid]
            if "name" in body:
                u["name"] = text(body["name"], "name", 30)
            if isinstance(body.get("targets"), dict):
                u["targets"] = {k: int(body["targets"][k]) for k in ("cal", "protein", "carbs", "fat", "fiber", "sodium")
                                if isinstance(body["targets"].get(k), (int, float)) and 0 < body["targets"][k] < 100000}
            if number(body.get("size"), 0.1, 5):
                u["size"] = round(body["size"], 2)
            save_auth(a)
            self.send(200, profile(a, uid))

    def password(self, body):
        with LOCK:
            a = auth()
            uid = self.who(a)
            if not check_password(str(body.get("old", ""))[:200], a["users"][uid]["hash"]):
                raise Problem(403, "Your current password isn't right.")
            a["users"][uid]["hash"] = hash_password(good_password(body.get("new")))
            a["sessions"] = {k: s for k, s in a["sessions"].items() if s["uid"] != uid}
            self.sign_in_as(a, uid)

    def make_group(self, body):
        with LOCK:
            a = auth()
            uid = self.who(a)
            gid = new_group(a, text(body.get("name"), "group name", 40), uid)
            source = body.get("copy")
            if source:
                self.member(a, source)
                g = read(group_file(source), GROUP_EMPTY)
                g["weeks"], g["rev"] = {}, 0
                save(group_file(gid), g)
            save_auth(a)
            self.send(200, {**profile(a, uid), "made": gid})

    def rename_group(self, body, gid):
        with LOCK:
            a = auth()
            uid = self.member(a, gid)
            a["groups"][gid]["name"] = text(body.get("name"), "group name", 40)
            save_auth(a)
            self.send(200, profile(a, uid))

    def invite(self, _, gid):
        with LOCK:
            a = auth()
            uid = self.member(a, gid)
            now = time.time()
            a["invites"] = {k: i for k, i in a["invites"].items() if i["exp"] > now}
            code = "".join(secrets.choice("ABCDEFGHJKMNPQRSTUVWXYZ23456789") for _ in range(12))
            a["invites"][sha(code)] = {"gid": gid, "by": uid, "exp": now + INVITE_DAYS * 86400}
            save_auth(a)
            self.send(200, {"code": "-".join(code[i:i + 4] for i in (0, 4, 8)), "days": INVITE_DAYS})

    def leave(self, _, gid, target):
        with LOCK:
            a = auth()
            uid = self.member(a, gid)
            if target != uid and a["groups"][gid]["owner"] != uid:
                raise Problem(403, "Only the group's owner can remove people.")
            if target not in a["groups"][gid]["members"]:
                raise Problem(404, "They're not in this group.")
            drop_member(a, gid, target)
            ensure_group(a, target)
            save_auth(a)
            self.send(200, profile(a, uid))

    def admin_reset(self, body, target):
        with LOCK:
            a = auth()
            uid = self.who(a)
            if not a["users"][uid]["admin"] or target not in a["users"] or target == uid:
                raise Problem(403, "Only the admin can do that.")
            a["users"][target]["hash"] = hash_password(good_password(body.get("password")))
            a["sessions"] = {k: s for k, s in a["sessions"].items() if s["uid"] != target}
            save_auth(a)
            self.send(200, profile(a, uid))

    def admin_delete(self, _, target):
        with LOCK:
            a = auth()
            uid = self.who(a)
            if not a["users"][uid]["admin"] or target not in a["users"] or target == uid:
                raise Problem(403, "Only the admin can do that.")
            for gid in [k for k, g in a["groups"].items() if target in g["members"]]:
                drop_member(a, gid, target)
            del a["users"][target]
            a["sessions"] = {k: s for k, s in a["sessions"].items() if s["uid"] != target}
            save_auth(a)
            for old in [DATA / log_file(target), *(DATA / "backups").glob(f"log-{target}-????-??-??.json")]:
                old.unlink(missing_ok=True)
            self.send(200, profile(a, uid))

    def state(self, _, gid):
        with LOCK:
            a = auth()
            self.member(a, gid)
            self.send(200, {**read(group_file(gid), GROUP_EMPTY), "group": group_mark(a, gid)})

    def rev(self, _, gid):
        with LOCK:
            a = auth()
            uid = self.member(a, gid)
            self.send(200, {"rev": read(group_file(gid), GROUP_EMPTY)["rev"], "group": group_mark(a, gid),
                            "log": read(log_file(uid), LOG_EMPTY)["rev"], "app": VERSION})

    # ----- the private log. There is no way to ask for anyone else's -----
    def log(self, _):
        with LOCK:
            self.send(200, read(log_file(self.who(auth())), LOG_EMPTY))

    def log_change(self, body):
        with LOCK:
            name = log_file(self.who(auth()))
            g = read(name, LOG_EMPTY)
            apply_log(g, body.get("changes"))
            g["rev"] += 1
            save(name, g)
            self.send(200, {"rev": g["rev"]})

    # ----- notifications -----
    def version(self, _):
        with LOCK:
            a = auth()
            admin = a["users"][self.who(a)]["admin"]
            new = read("push.json", PUSH_EMPTY)["latest"]
        out = {"version": VERSION, "notes": RELEASE["notes"]}
        if admin and new and push.number(new["version"]) > push.number(VERSION):
            out["ready"] = new
        self.send(200, out)

    def push_key(self, _):
        with LOCK:
            self.who(auth())
            if not push.READY:
                raise Problem(501, "Notifications aren't available on this server.")
            p = read("push.json", PUSH_EMPTY)
            if not p["key"]:
                p["key"] = push.new_key()
                save("push.json", p)
        self.send(200, {"key": push.public_key(p["key"])})

    def push_on(self, body):
        endpoint, keys = str(body.get("endpoint", "")), body.get("keys")
        try:
            good = push.allowed(endpoint) and len(endpoint) < 1000 and len(push.unb64(keys["p256dh"])) == 65 and len(push.unb64(keys["auth"])) == 16
        except (TypeError, KeyError, ValueError):
            good = False
        if not good:
            raise Problem(400, "This browser's notification service isn't supported.")
        with LOCK:
            uid = self.who(auth())
            p = read("push.json", PUSH_EMPTY)
            p["subs"][sha(endpoint)] = {"uid": uid, "endpoint": endpoint, "p256dh": keys["p256dh"], "auth": keys["auth"], "at": time.time()}
            mine = sorted((k for k, s in p["subs"].items() if s["uid"] == uid), key=lambda k: p["subs"][k]["at"])
            for k in mine[:-20]:
                del p["subs"][k]
            save("push.json", p)
        self.send(200, {"ok": True})

    def push_off(self, body):
        with LOCK:
            uid = self.who(auth())
            p, k = read("push.json", PUSH_EMPTY), sha(str(body.get("endpoint", "")))
            if p["subs"].get(k, {}).get("uid") == uid:
                del p["subs"][k]
                save("push.json", p)
        self.send(200, {"ok": True})

    def push_test(self, _):
        with LOCK:
            uid = self.who(auth())
        results = notify({"title": "Notifications are on", "body": "You'll hear from the meal planner when it's updated.", "url": "/"}, only=uid)
        if "ok" not in results:
            raise Problem(500, "The notification couldn't be sent. Check that the server can reach the internet.")
        self.send(200, {"ok": True})

    def change(self, body, gid):
        with LOCK:
            self.member(auth(), gid)
            g = read(group_file(gid), GROUP_EMPTY)
            apply_changes(g, body.get("changes"))
            g["rev"] += 1
            save(group_file(gid), g)
            self.send(200, {"rev": g["rev"]})

    def fetch(self, body):
        with LOCK:
            self.who(auth())
        try:
            page = RecipeData()
            page.feed(fetch_page(str(body.get("url", "")).strip()))
        except (FetchError, ValueError) as e:
            raise Problem(422, str(e))
        self.send(200, {"data": page.found})


ID = r"([A-Za-z0-9]{1,40})"
ROUTES = [("GET", "/api/me", Handler.me), ("PUT", "/api/me", Handler.edit_me),
          ("POST", "/api/setup", Handler.first_account), ("POST", "/api/login", Handler.login),
          ("POST", "/api/logout", Handler.logout), ("POST", "/api/password", Handler.password),
          ("POST", "/api/invite", Handler.invite_info), ("POST", "/api/join", Handler.join),
          ("POST", "/api/fetch", Handler.fetch), ("POST", "/api/groups", Handler.make_group),
          ("PUT", f"/api/groups/{ID}", Handler.rename_group),
          ("POST", f"/api/groups/{ID}/invite", Handler.invite),
          ("DELETE", f"/api/groups/{ID}/members/{ID}", Handler.leave),
          ("PUT", f"/api/users/{ID}", Handler.admin_reset), ("DELETE", f"/api/users/{ID}", Handler.admin_delete),
          ("GET", f"/api/g/{ID}/state", Handler.state), ("GET", f"/api/g/{ID}/rev", Handler.rev),
          ("PATCH", f"/api/g/{ID}", Handler.change),
          ("GET", "/api/log", Handler.log), ("PATCH", "/api/log", Handler.log_change),
          ("GET", "/api/version", Handler.version), ("GET", "/api/push", Handler.push_key),
          ("POST", "/api/push", Handler.push_on), ("DELETE", "/api/push", Handler.push_off),
          ("POST", "/api/push/test", Handler.push_test)]


def reset_from_shell(username):
    a = auth()
    uid = next((k for k, u in a["users"].items() if u["username"] == username.lower()), None)
    if not uid:
        raise SystemExit("No such user. User names: " + ", ".join(u["username"] for u in a["users"].values()))
    try:
        a["users"][uid]["hash"] = hash_password(good_password(getpass.getpass("New password: ")))
    except Problem as e:
        raise SystemExit(str(e))
    a["sessions"] = {k: s for k, s in a["sessions"].items() if s["uid"] != uid}
    save_auth(a)
    print("Password changed.")


def drop_root():
    """Started as root: hand the data folder to the apps user, then stop being root."""
    uid, gid = int(os.environ.get("PUID", "568")), int(os.environ.get("PGID", "568"))
    for path in [DATA, *DATA.rglob("*")]:
        if not path.is_symlink() and (path.stat().st_uid, path.stat().st_gid) != (uid, gid):
            os.chown(path, uid, gid)
    os.setgroups([])
    # A new dataset can be closed to everyone but its owner. If that blocks the way in, take over the folder itself, not its contents.
    os.setegid(gid)
    os.seteuid(uid)
    blocked = not os.access(DATA, os.R_OK | os.W_OK | os.X_OK, effective_ids=True)
    os.seteuid(0)
    os.setegid(0)
    if blocked and DATA.parent != Path("/"):
        os.chown(DATA.parent, uid, gid)
    os.setgid(gid)
    os.setuid(uid)


if __name__ == "__main__":
    DATA.mkdir(parents=True, exist_ok=True)
    if os.getuid() == 0:
        drop_root()
    if not os.access(DATA, os.W_OK):
        raise SystemExit(f"Cannot write to {DATA}. Give user {os.getuid()} write access to that folder.")
    if len(sys.argv) == 3 and sys.argv[1] == "--reset":
        reset_from_shell(sys.argv[2])
    else:
        auth()
        print(f"Meal planner {VERSION} listening on port {PORT}", flush=True)
        threading.Thread(target=watch_updates, daemon=True).start()
        ThreadingHTTPServer(("0.0.0.0", PORT), Handler).serve_forever()
