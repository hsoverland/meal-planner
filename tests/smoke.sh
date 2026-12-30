#!/bin/sh
# Starts the image the way truenas.yaml does and checks the basics. Usage: tests/smoke.sh IMAGE
set -eu
image=$1
name=meal-planner-smoke
storage=$(mktemp -d)
url=http://127.0.0.1:18095
start() { docker run -d --name "$name" -p 18095:8000 -e DATA_DIR=/storage/data -v "$storage:/storage" "$image" >/dev/null
  for _ in $(seq 30); do curl -fs "$url/healthz" >/dev/null 2>&1 && return; sleep 1; done
  docker logs "$name"; echo "FAIL: did not start"; exit 1; }
trap 'docker rm -f "$name" >/dev/null 2>&1 || true' EXIT

start
curl -fs "$url/" | grep -q "Meal planner" && echo "ok: page loads"
[ "$(curl -s -o /dev/null -w '%{http_code}' "$url/api/me")" = 401 ] && echo "ok: needs an account"
curl -fs -H 'Content-Type: application/json' -H "Origin: $url" -d '{"username":"smoke","name":"Smoke","password":"smoke-test-1"}' "$url/api/setup" >/dev/null
[ "$(docker exec "$name" sh -c 'awk "/^Uid/{print \$2}" /proc/1/status')" = 568 ] && echo "ok: not running as root"
[ "$(docker exec "$name" stat -c %u /storage/data)" = 568 ] && echo "ok: data belongs to the apps user"
docker rm -f "$name" >/dev/null
start
curl -fs -H 'Content-Type: application/json' -H "Origin: $url" -d '{"username":"smoke","password":"smoke-test-1"}' "$url/api/login" >/dev/null && echo "ok: account survives a new container"
