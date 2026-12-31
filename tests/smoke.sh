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

check() { if [ "$2" = "$3" ]; then echo "ok: $1"; else echo "FAIL: $1 (got $2, wanted $3)"; exit 1; fi; }
code() { curl -s -o /dev/null -w '%{http_code}' -H 'Content-Type: application/json' -H "Origin: $url" "$@"; }

start
check "page loads" "$(code "$url/")" 200
check "first account" "$(code -d '{"username":"smoke","name":"Smoke","password":"smoke-test-1"}' "$url/api/setup")" 200
check "strangers are refused" "$(code "$url/api/me")" 401
check "no second first account" "$(code -d '{"username":"other","name":"Other","password":"smoke-test-1"}' "$url/api/setup")" 403
check "not running as root" "$(docker exec "$name" awk '/^Uid/{print $2}' /proc/1/status)" 568
check "data belongs to the apps user" "$(docker exec "$name" stat -c %u /storage/data)" 568
check "notifications work in the image" "$(docker exec "$name" python -c 'import sys; sys.path.insert(0, "/app"); import push; print(len(push.unb64(push.public_key(push.new_key()))))')" 65
jar=$(mktemp)
curl -s -o /dev/null -c "$jar" -H 'Content-Type: application/json' -H "Origin: $url" -d '{"username":"smoke","password":"smoke-test-1"}' "$url/api/login"
check "private log saves" "$(code -b "$jar" -X PATCH -d '{"changes":[[["weight","2026-01-05"],180]]}' "$url/api/log")" 200
check "private log reads back" "$(curl -s -b "$jar" "$url/api/log" | grep -c '"2026-01-05": 180')" 1
check "strangers can't read the log" "$(code "$url/api/log")" 401
check "font is included" "$(code "$url/gabarito.woff2")" 200
docker rm -f "$name" >/dev/null
start
check "account survives a new container" "$(code -d '{"username":"smoke","password":"smoke-test-1"}' "$url/api/login")" 200
