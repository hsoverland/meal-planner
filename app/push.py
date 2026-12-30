"""Update notices: watches GitHub for new releases and sends Web Push notifications.

Messages are encrypted for each device (RFC 8291) and signed with this server's own key (RFC 8292).
"""
import base64
import json
import os
import secrets
import time
import urllib.error
import urllib.request
from urllib.parse import urlsplit

try:
    from cryptography.hazmat.primitives import hashes, serialization
    from cryptography.hazmat.primitives.asymmetric import ec
    from cryptography.hazmat.primitives.asymmetric.utils import decode_dss_signature
    from cryptography.hazmat.primitives.ciphers.aead import AESGCM
    from cryptography.hazmat.primitives.kdf.hkdf import HKDF
    READY = True
except ImportError:   # running straight from source without the library: everything else still works
    READY = False

REPO = "hsoverland/meal-planner"
# The browser makers' push services. Nothing is ever sent anywhere else.
SERVICES = ("fcm.googleapis.com", "push.apple.com", "push.services.mozilla.com", "notify.windows.com")


def b64(data):
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode()


def unb64(text):
    return base64.urlsafe_b64decode(text + "=" * (-len(text) % 4))


def allowed(endpoint):
    try:
        u = urlsplit(endpoint)
        return u.scheme == "https" and u.port in (None, 443) and not u.username and any(
            u.hostname == s or (u.hostname or "").endswith("." + s) for s in SERVICES)
    except ValueError:
        return False


def new_key():
    return ec.generate_private_key(ec.SECP256R1()).private_bytes(
        serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()).decode()


def load(pem):
    return serialization.load_pem_private_key(pem.encode(), None)


def point(public):
    return public.public_bytes(serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint)


def public_key(pem):
    return b64(point(load(pem).public_key()))


def derive(secret, salt, info, size):
    return HKDF(hashes.SHA256(), size, salt, info).derive(secret)


def encrypt(message, p256dh, auth):
    theirs = unb64(p256dh)
    mine = ec.generate_private_key(ec.SECP256R1())
    ours = point(mine.public_key())
    shared = mine.exchange(ec.ECDH(), ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), theirs))
    secret = derive(shared, unb64(auth), b"WebPush: info\0" + theirs + ours, 32)
    salt = secrets.token_bytes(16)
    key = derive(secret, salt, b"Content-Encoding: aes128gcm\0", 16)
    nonce = derive(secret, salt, b"Content-Encoding: nonce\0", 12)
    return salt + (4096).to_bytes(4, "big") + bytes([len(ours)]) + ours + AESGCM(key).encrypt(nonce, message + b"\2", None)


def signature(pem, endpoint):
    u = urlsplit(endpoint)
    claims = {"aud": f"https://{u.netloc}", "exp": int(time.time()) + 12 * 3600, "sub": f"https://github.com/{REPO}"}
    text = ".".join(b64(json.dumps(x, separators=(",", ":")).encode()) for x in ({"typ": "JWT", "alg": "ES256"}, claims))
    r, s = decode_dss_signature(load(pem).sign(text.encode(), ec.ECDSA(hashes.SHA256())))
    return f"vapid t={text}.{b64(r.to_bytes(32, 'big') + s.to_bytes(32, 'big'))}, k={public_key(pem)}"


def send(pem, sub, message):
    """Returns "ok", "gone" (the device unsubscribed) or "failed"."""
    try:
        req = urllib.request.Request(sub["endpoint"], method="POST",
                                     data=encrypt(json.dumps(message).encode(), sub["p256dh"], sub["auth"]),
                                     headers={"Authorization": signature(pem, sub["endpoint"]), "TTL": "259200",
                                              "Content-Encoding": "aes128gcm", "Content-Type": "application/octet-stream",
                                              "Urgency": "normal"})
        with urllib.request.urlopen(req, timeout=15):
            return "ok"
    except urllib.error.HTTPError as e:
        if e.code in (404, 410):
            return "gone"
        print(f"Push service {urlsplit(sub['endpoint']).hostname} answered {e.code}", flush=True)
    except (OSError, ValueError) as e:
        print(f"Couldn't send a notification: {e}", flush=True)
    return "failed"


def number(version):
    """"1.10.2" -> (1, 10, 2), so versions compare properly."""
    try:
        return tuple(int(x) for x in version.lstrip("v").split("."))
    except (AttributeError, ValueError):
        return ()


def latest():
    """The newest published release, or None if GitHub can't be reached."""
    url = os.environ.get("RELEASE_URL", f"https://api.github.com/repos/{REPO}/releases/latest")
    try:
        req = urllib.request.Request(url, headers={"Accept": "application/vnd.github+json", "User-Agent": "meal-planner"})
        with urllib.request.urlopen(req, timeout=15) as r:
            o = json.loads(r.read(200_000))
        version = str(o["tag_name"]).lstrip("v")
        notes = [x.strip("-* ").strip()[:300] for x in str(o.get("body") or "").splitlines() if x.strip()][:12]
        return {"version": version, "notes": notes} if number(version) else None
    except (OSError, ValueError, KeyError, TypeError):
        return None
