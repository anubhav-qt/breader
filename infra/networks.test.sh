#!/bin/sh
# Starts compose.yml for real under a name of its own, with small stand-ins for everything but Redis,
# and checks who reaches whom: the API and the worker reach Suwayomi, and Suwayomi reaches nothing of
# Breader's. Needs Docker, node:24-alpine and redis:8-alpine. It takes everything away after.
#   sh infra/networks.test.sh
set -eu
HERE=$(cd "$(dirname "$0")" && pwd)
WORK=$(mktemp -d)
PROJECT=breader-networks-test
STANDIN=breader-networks-test:standin

compose() { docker compose -p "$PROJECT" -f "$WORK/compose.yml" -f "$WORK/standins.yml" "$@"; }
finish() {
  compose down -v --timeout 1 > /dev/null 2>&1 || true
  docker image rm "$STANDIN" > /dev/null 2>&1 || true
  rm -rf "$WORK"
}
trap finish EXIT

# The server image's stand-in: each command only listens on the ports the real one does.
mkdir -p "$WORK/image/dist/engine"
cat > "$WORK/image/listen.js" <<'EOF'
const net = require('node:net');
const http = require('node:http');
// 5 MB, as a page may be: enough to come in many pieces.
const PAGE = Buffer.alloc(5 * 1024 * 1024, 'breader');
for (const port of process.argv.slice(2)) {
  http.createServer((_req, res) => res.end(PAGE)).listen(Number(port));
}
EOF
cat > "$WORK/image/tries.js" <<'EOF'
// Says "open" if any of the addresses given (host:port) takes a connection within 2 seconds.
const net = require('node:net');
let left = process.argv.length - 2;
const done = () => { if (--left === 0) { console.log('shut'); process.exit(0); } };
for (const at of process.argv.slice(2)) {
  const [host, port] = at.split(':');
  const s = net.connect({ host, port: Number(port) });
  s.setTimeout(2000, () => s.destroy(new Error('timeout')));
  s.on('connect', () => { console.log(`open ${at}`); process.exit(0); });
  s.on('error', done);
}
EOF
cat > "$WORK/image/asks.js" <<'EOF'
// Says how many bytes the address answers with, or "away".
fetch(process.argv[2], { signal: AbortSignal.timeout(5000) })
  .then((r) => r.arrayBuffer())
  .then((b) => console.log(b.byteLength), () => console.log('away'));
EOF
echo "process.argv.push('8787'); require('/app/listen.js')" > "$WORK/image/dist/cluster.js"
echo "process.argv.push('8327'); require('/app/listen.js')" > "$WORK/image/dist/worker.js"
echo "process.argv.push('8790'); require('/app/listen.js')" > "$WORK/image/dist/engine/main.js"
echo "" > "$WORK/image/dist/migrate.js"
# Says whether the server's own Redis client gets an answer at REDIS_URL.
cat > "$WORK/image/redis.mjs" <<'EOF'
import { createClient } from '@redis/client';
const client = createClient({ url: process.env.REDIS_URL, socket: { reconnectStrategy: false } });
client.on('error', () => {});
console.log(await client.connect().then(() => client.ping()).catch((e) => e.message));
process.exit(0);
EOF
cat > "$WORK/image/Dockerfile" <<'EOF'
FROM node:24-alpine
WORKDIR /app
COPY . .
ENV NODE_ENV=production
CMD ["node", "dist/cluster.js"]
EOF
mkdir -p "$WORK/image/node_modules/@redis"
cp -RL "$HERE/../node_modules/@redis/client" "$WORK/image/node_modules/@redis/client"
docker build -q -t "$STANDIN" "$WORK/image" > /dev/null

cp "$HERE/compose.yml" "$WORK/compose.yml"
cat > "$WORK/standins.yml" <<EOF
services:
  suwayomi:
    image: $STANDIN
    command: ["node", "listen.js", "4567"]
  suwayomi-trial:
    image: $STANDIN
    command: ["node", "listen.js", "4567"]
  mirror:
    image: $STANDIN
    command: ["node", "listen.js", "5432"]
    healthcheck: { test: ["CMD", "true"], interval: 1s }
  tunnel:
    image: $STANDIN
    command: ["node", "listen.js", "9999"]
EOF
# An infra/.env from before any of the settings that may be left out.
cat > "$WORK/.env" <<EOF
IMAGE=$STANDIN
MIRROR_PASSWORD=mirror
PRIMARY_URL=postgres://primary
PRIMARY_SESSION_URL=postgres://session
TUNNEL_TOKEN=tunnel
ADMIN_TOKEN=admin
EOF

failed=0
check() {
  what=$1
  shift
  if "$@"; then
    echo "  ok    $what"
  else
    echo "  FAIL  $what"
    failed=$((failed + 1))
  fi
}

in_service() { service=$1; shift; compose exec -T "$service" "$@"; }
# The service's address on every network it is on, as "ip:port ip:port".
addresses() {
  for ip in $(docker inspect --format '{{range .NetworkSettings.Networks}}{{.IPAddress}} {{end}}' "$(compose ps -q "$1")"); do
    printf '%s:%s ' "$ip" "$2"
  done
}
# By its name and by its address, as an extension could guess that.
shut_off() {
  # shellcheck disable=SC2046
  said=$(in_service "$1" node tries.js "$2:$3" $(addresses "$2" "$3"))
  if [ "$said" = shut ]; then return 0; fi
  echo "        $1 reached $2: $said"
  return 1
}
answers() { test "$(in_service "$1" node asks.js "$2")" = 5242880; }
away() { test "$(in_service "$1" node asks.js "$2")" = away; }
has() { in_service "$1" printenv "$2" > /dev/null; }
has_not() { ! has "$1" "$2"; }
redis_says() { test "$(in_service redis sh -c "$1" 2>&1)" = "$2"; }
goes_out() { test "$(docker network inspect --format '{{.Internal}}' "${PROJECT}_$1")" = false; }

echo "with an .env from before:"
compose up -d --wait --quiet-pull > /dev/null 2>&1 || { compose ps -a; compose logs --tail 5; }

check "the API reaches Suwayomi" answers api http://suwayomi-relay:4567/
check "the worker reaches it too" answers worker http://suwayomi-relay:4567/
check "the worker reaches the trial one" answers worker http://suwayomi-trial-relay:4567/
for from in suwayomi suwayomi-trial; do
  check "$from can't reach Redis" shut_off "$from" redis 6379
  check "$from can't reach the copy" shut_off "$from" mirror 5432
  check "$from can't reach the worker's proxy" shut_off "$from" worker 8327
  check "$from can't reach the API" shut_off "$from" api 8787
  check "$from can't reach the engine" shut_off "$from" engine 8790
  check "$from's network leads to the internet" goes_out "$from"
done
check "the trial one can't reach Suwayomi" shut_off suwayomi-trial suwayomi 4567
check "nor its relay" shut_off suwayomi-trial suwayomi-relay 4567
check "Suwayomi can't reach the trial one" shut_off suwayomi suwayomi-trial 4567
check "the API reaches Redis" test "$(in_service api node tries.js redis:6379)" = "open redis:6379"

check "and gets an answer from it" test "$(in_service api node redis.mjs)" = PONG

# How the README opens Suwayomi's page: a relay with a port on this machine, while it's wanted.
door=$(compose run --rm -d -p 127.0.0.1::4567 suwayomi-relay 2> /dev/null)
port=$(docker port "$door" 4567 | sed 's/.*://')
sleep 1
check "its page opens on this machine while asked for" test "$(curl -s "http://127.0.0.1:$port/" | wc -c | xargs)" = 5242880
docker stop -t 1 "$door" > /dev/null

compose stop --timeout 1 suwayomi > /dev/null 2>&1
check "Suwayomi stopped: the relay says so at once" away api http://suwayomi-relay:4567/
compose start suwayomi > /dev/null 2>&1
sleep 1
check "started again: it answers" answers api http://suwayomi-relay:4567/

check "Redis asks for no password" redis_says "env -u REDISCLI_AUTH redis-cli ping" PONG
check "the worker has the admin token" has worker ADMIN_TOKEN
check "the worker still runs as production" test "$(in_service worker printenv NODE_ENV)" = production
check "a setting .env doesn't have isn't there at all" has_not worker NVIDIA_NIM_API_KEY
check "the engine has no admin token" has_not engine ADMIN_TOKEN
check "the relay has no settings" has_not suwayomi-relay ADMIN_TOKEN

echo "with REDIS_PASSWORD:"
echo "REDIS_PASSWORD=secret" >> "$WORK/.env"
compose up -d --wait > /dev/null 2>&1 || { compose ps -a; compose logs --tail 5; }
check "Redis is healthy" redis_says "redis-cli ping 2> /dev/null" PONG
check "Redis refuses who hasn't it" redis_says "env -u REDISCLI_AUTH redis-cli ping" "NOAUTH Authentication required."
check "the API's address has it" test "$(in_service api printenv REDIS_URL)" = "redis://:secret@redis:6379"
check "and Redis answers it" test "$(in_service api node redis.mjs)" = PONG
check "the worker isn't given it" has_not worker REDIS_PASSWORD

if [ "$failed" -gt 0 ]; then
  echo "$failed failed"
  exit 1
fi
echo "all passed"
