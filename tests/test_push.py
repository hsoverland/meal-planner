"""Checks notices against independent libraries. Needs: pip install cryptography http_ece pyjwt"""
import json, os, sys, tempfile, threading
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
import http_ece, jwt
from cryptography.hazmat.primitives.asymmetric import ec
os.environ.update(DATA_DIR=tempfile.mkdtemp())
sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "app"))
import push, server

phone, secret = ec.generate_private_key(ec.SECP256R1()), os.urandom(16)
got, answer, release = [], [201], {"tag_name": "v1.0.0", "body": ""}


class Fake(BaseHTTPRequestHandler):
    def do_POST(self):
        body = self.rfile.read(int(self.headers["Content-Length"]))
        got.append((dict(self.headers), json.loads(http_ece.decrypt(body, private_key=phone, auth_secret=secret, version="aes128gcm"))))
        self.send_response(answer[0]); self.send_header("Content-Length", "0"); self.end_headers()

    def do_GET(self):
        b = json.dumps(release).encode()
        self.send_response(200); self.send_header("Content-Length", str(len(b))); self.end_headers(); self.wfile.write(b)

    def log_message(self, *a): pass


fake = HTTPServer(("127.0.0.1", 0), Fake)
threading.Thread(target=fake.serve_forever, daemon=True).start()
base = f"http://127.0.0.1:{fake.server_port}"
os.environ["RELEASE_URL"] = base + "/latest"


def subs(*who):
    p = server.read("push.json", server.PUSH_EMPTY)
    p["key"] = p["key"] or push.new_key()
    p["subs"] = {u: {"uid": u, "endpoint": f"{base}/{u}", "p256dh": push.b64(push.point(phone.public_key())), "auth": push.b64(secret), "at": 0} for u in who}
    server.save("push.json", p)
    return p["key"]


def check(name, ok):
    print("ok:" if ok else "FAIL:", name)
    if not ok: sys.exit(1)


def run():
    got.clear(); server.check_updates(); return [m["title"] for _, m in got]


server.save_auth({**server.AUTH_EMPTY, "users": {"boss": {"admin": True}, "sam": {"admin": False}}})
server.VERSION = "1.9.0"; server.RELEASE = {"version": "1.9.0", "notes": ["Nine"]}
key = subs("boss", "sam")
check("nothing on the first run", run() == [])
release.update(tag_name="v1.10.0", body="- Ten\n- More")
check("only the admin hears that an update is ready", run() == ["Meal planner 1.10.0 is ready to install"] and got[0][1]["body"] == "Ten")
token = got[0][0]["Authorization"].split("t=")[1].split(",")[0]
claims = jwt.decode(token, push.load(key).public_key(), algorithms=["ES256"], audience=base.replace("http:", "https:"))
check("signed with this server's key", claims["sub"].startswith("https://"))
check("said only once", run() == [])
server.VERSION = "1.10.0"; server.RELEASE = {"version": "1.10.0", "notes": ["Ten"]}
check("everyone hears after installing", run() == ["Meal planner was updated to 1.10.0"] * 2)
check("a plain restart is quiet", run() == [])
answer[0] = 410; server.notify({"title": "x"})
check("devices that left are removed", server.read("push.json", server.PUSH_EMPTY)["subs"] == {})
check("only real push services are allowed", push.allowed("https://web.push.apple.com/abc") and push.allowed("https://fcm.googleapis.com/fcm/send/x")
      and not any(map(push.allowed, ["http://fcm.googleapis.com/", "https://192.168.1.1/", "https://evilfcm.googleapis.com.example/", "https://xfcm.googleapis.com/", "https://a@fcm.googleapis.com/"])))
