#!/bin/sh
# Installs from the published image with the real TrueNAS files, signed out, the way a server would. Needs sudo.
set -eu
docker logout ghcr.io >/dev/null 2>&1 || true
docker compose -f truenas.yaml pull -q
echo "ok: image downloads without signing in"
if docker compose -p plan -f truenas.yaml up -d >/dev/null 2>&1; then echo "FAIL: started without the dataset"; exit 1; fi
echo "ok: a missing dataset stops the install"
docker compose -p plan -f truenas.yaml down >/dev/null 2>&1 || true
sudo mkdir -p /mnt/tank/meal-planner && sudo chmod 770 /mnt/tank/meal-planner
docker compose -p plan -f truenas.yaml up -d
for i in $(seq 30); do curl -fs http://127.0.0.1:8095/healthz >/dev/null 2>&1 && break; sleep 1; done
curl -fs http://127.0.0.1:8095/healthz >/dev/null && echo "ok: truenas.yaml runs"
sudo test -d /mnt/tank/meal-planner/data && echo "ok: data is in the dataset"
docker compose -p plan -f truenas.yaml down >/dev/null 2>&1
docker compose -p ts -f truenas-tailscale.yaml run --rm --no-deps -T --entrypoint cat tailscale /config/serve.json > serve.out 2>/dev/null
grep -qF '"${TS_CERT_DOMAIN}:443"' serve.out && python3 -m json.tool serve.out >/dev/null && echo "ok: Tailscale file sets up https"
