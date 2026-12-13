#!/usr/bin/env bash
# Starts the production image the way Forge does and checks it comes up:
# migrations run from the image as a one-shot, then the app starts as a
# non-root user, answers /api/health with the build's revision, and Docker's
# own HEALTHCHECK reports it healthy. Catches a runtime stage that is missing
# a file the build stage had, which every other check would miss.
#
#   scripts/smoke-image.sh <image> <admin postgres URL> <expected revision>
#
# The admin URL must reach a disposable PostgreSQL from the host network
# (CI's service container). A throwaway database is created there and
# dropped afterwards. Nothing is published and no real service is contacted.
set -euo pipefail

image=$1
admin_url=$2
revision=$3
database="trackarr_smoke_$(date +%s)_$RANDOM"
database_url="${admin_url%/*}/$database"
name="trackarr-smoke-$RANDOM"
port=3212

in_image() {
  docker run --rm --network host "$@"
}
sql() {
  in_image -e ADMIN_URL="$admin_url" "$image" bun -e "
    const sql = (await import('postgres')).default(process.env.ADMIN_URL, { max: 1, connect_timeout: 2, onnotice: () => {} })
    await sql.unsafe(process.argv.at(-1))
    await sql.end()" "$1"
}
cleanup() {
  docker logs "$name" 2>&1 | tail -n 40 || true
  docker rm -f "$name" >/dev/null 2>&1 || true
  sql "DROP DATABASE IF EXISTS \"$database\" WITH (FORCE)" || true
}
trap cleanup EXIT

sql "CREATE DATABASE \"$database\""
echo "Migrating from the image"
in_image -e DATABASE_URL="$database_url" "$image" bun server/migrate.ts

echo "Starting the image"
docker run -d --name "$name" --network host \
  -e DATABASE_URL="$database_url" \
  -e PORT="$port" \
  -e APP_ORIGIN=https://trackarr.smoke.test \
  -e BETTER_AUTH_URL=https://trackarr.smoke.test \
  -e BETTER_AUTH_SECRET="$(openssl rand -hex 32)" \
  -e BREVO_API_KEY=smoke-never-sends \
  -e AUTH_EMAIL_FROM=trackarr@smoke.test \
  -e AUTH_EMAIL_DAILY_LIMIT=40 \
  -e AUTH_ALLOWED_EMAILS=member@smoke.test \
  -e EMBY_URL=http://127.0.0.1:9 \
  -e EMBY_API_KEY=smoke-never-used \
  "$image" >/dev/null

user=$(docker inspect --format '{{.Config.User}}' "$name")
[[ -n $user && ${user%%:*} != 0 && ${user%%:*} != root ]] ||
  { echo "The image runs as root ('$user')"; exit 1; }
uid=$(docker exec "$name" id -u)
[[ $uid != 0 ]] || { echo "The app process runs as root"; exit 1; }

# Requests are made from a container on the same network as the app, so this
# works the same against Docker Desktop or Colima as on a Linux runner.
# Prints "<status> <location> <cache-control> <revision header> <body>".
get() {
  in_image -e URL="http://127.0.0.1:$port$1" "$image" bun -e '
    const r = await fetch(process.env.URL, { redirect: "manual" })
    const h = (name) => r.headers.get(name) ?? "-"
    console.log([r.status, h("location"), h("cache-control"), h("x-trackarr-revision"), await r.text()].join(" "))'
}
for _ in $(seq 1 30); do
  [[ $(get /api/health 2>/dev/null) == 200\ * ]] && break
  sleep 1
done
health=$(get /api/health)
echo "Health: $health"
[[ $health == "200 - no-store $revision {\"status\":\"ok\",\"revision\":\"$revision\"}" ]] ||
  { echo "Expected a 200, no-store health answer for revision $revision"; exit 1; }

# Signed out, a page redirects to sign-in and the API refuses, from the image.
page=$(get /)
[[ $page == 30[27]\ /auth/sign-in?redirectTo=%2F\ * ]] ||
  { echo "Expected / to redirect to sign-in, got: ${page:0:120}"; exit 1; }
api=$(get /api/activity)
[[ $api == 401\ * ]] || { echo "Expected 401 from /api/activity, got: ${api:0:120}"; exit 1; }

echo "Waiting for Docker's HEALTHCHECK"
for _ in $(seq 1 45); do
  health=$(docker inspect --format '{{.State.Health.Status}}' "$name")
  [[ $health == healthy ]] && break
  sleep 2
done
[[ $health == healthy ]] || { echo "HEALTHCHECK reported $health"; exit 1; }
echo "The production image starts, migrates and reports healthy as user $user."
