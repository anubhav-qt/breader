#!/usr/bin/env bash
# Ships dev to production from this machine: what GitHub's CI did, run here instead.
#
#   infra/ship.sh            every step, in order
#   infra/ship.sh app        only the steps named (check always runs first)
#   infra/ship.sh rollback <commit>          goes back to a commit that was shipped
#   infra/ship.sh rollback <commit> --dry    says what that would do, and changes nothing
#
# Steps: check, test, push, model, image, migrate, deploy, app, live, release.
# Settings come from infra/.env.ship (copy infra/.env.ship.example). The laptop picks the new
# image up by itself within 5 minutes (infra/update.sh); other servers are told by their deploy
# hooks (DEPLOY_HOOKS); `live` waits until every server in VITE_API_SERVERS is on it, then asks each
# standby (VITE_API_STANDBY), which updates only by hand, and fails when one is far behind.
set -euo pipefail
cd "$(dirname "$0")/.."

IMAGE=ghcr.io/anubhav-qt/breader-server
PROJECT=breader
# Breader's Cloudflare account, as a login can see more than one.
export CLOUDFLARE_ACCOUNT_ID=84647e95d51947e4149cbfc398afc4e1
SETTINGS=infra/.env.ship
SHA=$(git rev-parse HEAD)
STEPS=(check test push model image migrate deploy app live release)
# How many days a standby may be behind before `live` fails.
STANDBY_DAYS=14
# How often `live` asks a server, and how many times: every 10 seconds for 15 minutes.
ASK_EVERY=${ASK_EVERY:-10}
ASK_TIMES=${ASK_TIMES:-90}

say() {
  printf '\n== %s\n' "$*"
}

fail() {
  printf '\nship: %s\n' "$*" >&2
  exit 1
}

sha256() {
  shasum -a 256 "$1" | cut -d' ' -f1
}

# Is this machine ready, and is dev what it says it is?
step_check() {
  say "check"
  if [ "$(git branch --show-current)" != dev ]; then
    fail "ship from dev, not $(git branch --show-current)"
  fi
  if [ -n "$(git status --porcelain)" ]; then
    fail "commit or put away your changes first"
  fi
  git fetch -q origin dev
  if ! git merge-base --is-ancestor origin/dev HEAD; then
    fail "origin/dev has commits you don't: pull first"
  fi

  local node
  node=$(node -p 'process.versions.node.split(".")[0]')
  if [ "$node" != "$(cat server/.nvmrc)" ]; then
    fail "use Node $(cat server/.nvmrc) (nvm use $(cat server/.nvmrc)); this is Node $node"
  fi
  if ! docker info > /dev/null 2>&1; then
    fail "start Docker first"
  fi

  settings
}

# infra/.env.ship, and the logins every step and the way back need.
settings() {
  if [ ! -f "$SETTINGS" ]; then
    fail "copy infra/.env.ship.example to $SETTINGS and fill it in"
  fi
  set -a
  # shellcheck source=/dev/null
  . "$SETTINGS"
  set +a
  # The older names, from before any number of servers.
  PRIMARY_MIGRATE_URL=${PRIMARY_MIGRATE_URL:-${SUPABASE_SESSION_URL:-}}
  DEPLOY_HOOKS=${DEPLOY_HOOKS:-${RENDER_DEPLOY_HOOK:-}}
  if [ -z "${VITE_API_SERVERS:-}" ] && [ -n "${VITE_API_URL:-}" ]; then
    VITE_API_SERVERS="$VITE_API_URL${VITE_API_FALLBACK_URL:+,$VITE_API_FALLBACK_URL}"
  fi
  export VITE_API_SERVERS
  local name
  for name in PRIMARY_MIGRATE_URL VITE_API_SERVERS VITE_SENTRY_DSN; do
    if [ -z "${!name:-}" ]; then
      fail "$name is empty in $SETTINGS"
    fi
  done

  if [ -n "${IMAGE_SIGN_KEY:-}" ]; then
    if [ ! -f "$IMAGE_SIGN_KEY" ]; then
      fail "IMAGE_SIGN_KEY in $SETTINGS names no file"
    fi
    if ! command -v cosign > /dev/null; then
      fail "install cosign, which signs the image: brew install cosign"
    fi
  fi

  if ! gh auth status > /dev/null 2>&1; then
    fail "sign in to GitHub: gh auth login"
  fi
  if ! npx --yes wrangler@4 whoami 2>/dev/null | grep -q 'associated with'; then
    fail "sign in to Cloudflare: npx wrangler@4 login"
  fi
}

# Type checks, lint and every test, against the same stand-ins as local development.
step_test() {
  say "test"
  if standInsUp; then
    # The restore test runs pg_dump inside the copy's container (server/test/pg-tools.ts).
    MIRROR_CONTAINER=$(docker ps --filter publish=54333 --format '{{.Names}}')
    export MIRROR_CONTAINER
    echo "the stand-ins are up already, the copy in $MIRROR_CONTAINER"
  else
    docker compose -f infra/compose.dev.yml up -d --wait primary mirror s3 redis
  fi
  until curl -s -o /dev/null http://localhost:9000; do
    sleep 1
  done
  npm ci
  npm --prefix ai ci
  npm run typecheck
  npm run lint
  # CI: a test that can't run fails, and isn't left out.
  CI=true npm test
  npx playwright install --only-shell chromium webkit
  # Some of them listen to a voice. The app's build needs the same files, so they're fetched once.
  npm run voices -w frontend
  CI=true npm run test:browser
}

# Postgres, its copy, S3 and Redis answering on the ports the tests use (server/test/env.ts), from this
# stack or another checkout's.
standInsUp() {
  local port
  for port in 54322 54333 9000 56379; do
    if ! (exec 3<> "/dev/tcp/localhost/$port") 2> /dev/null; then
      return 1
    fi
  done
}

step_push() {
  say "push"
  git push origin dev
}

# Each round of the panel model goes out once as a release, which the app build fetches. It isn't
# in git (Git LFS's budget is spent): live.json names it by its hash, and a machine that didn't make
# it fetches it from its release, for the server image.
step_model() {
  say "model"
  local file=ai/panels/model/live.onnx
  local want
  want=$(node -p "require('./ai/panels/model/live.json').sha256")
  local tag="panels-${want:0:12}"
  if [ ! -f "$file" ] || [ "$(head -c 7 "$file")" = version ] || [ "$(sha256 "$file")" != "$want" ]; then
    gh release download "$tag" -R anubhav-qt/breader -p live.onnx -O "$file" --clobber \
      || fail "$file isn't here, nor in the release $tag: make it with npm --prefix ai run panels-live -- N"
  fi
  [ "$(sha256 "$file")" = "$want" ] || fail "$file isn't the model live.json names"
  if gh release view "$tag" > /dev/null 2>&1; then
    echo "$tag is out already"
    return
  fi
  local round
  round=$(node -p "require('./ai/panels/model/live.json').round")
  gh release create "$tag" "$file" --target "$SHA" --latest=false \
    --title "Panel model, round $round" \
    --notes "Round $round of the manga panel model (ai/panels), for the app to run on readers' devices. SHA-256 $(sha256 "$file")."
}

# The server image: amd64 for the laptop, Azure and GCP, arm64 for Macs. With IMAGE_SIGN_KEY it's signed, by
# the digest the build says it made, so a server with the public key runs no other (update.sh).
step_image() {
  say "image"
  local made
  local digest
  made=$(mktemp)
  docker buildx build --platform linux/amd64,linux/arm64 \
    --build-arg "RELEASE=$SHA" \
    -f server/Dockerfile \
    -t "$IMAGE:latest" -t "$IMAGE:$SHA" \
    --metadata-file "$made" \
    --push .
  if [ -n "${IMAGE_SIGN_KEY:-}" ]; then
    digest=$(node -p 'JSON.parse(require("node:fs").readFileSync(0, "utf8"))["containerimage.digest"]' < "$made")
    cosign sign --yes --key "$IMAGE_SIGN_KEY" "$IMAGE@$digest"
  else
    echo "not signed: IMAGE_SIGN_KEY is empty"
  fi
  rm -f "$made"
}

# Migrations only ever add, so the running servers keep working while this runs.
step_migrate() {
  say "migrate"
  docker run --rm -e PRIMARY_URL="$PRIMARY_MIGRATE_URL" -e PRIMARY_SSL="${PRIMARY_MIGRATE_SSL:-require}" \
    "$IMAGE:$SHA" node dist/migrate.js
}

# Servers that pull :latest when told to, which now points at this commit. Each migrates its own
# read copy as it starts (server/src/mirror/copy.ts).
step_deploy() {
  say "deploy"
  local hook
  local hooks=()
  local told=0
  IFS=',' read -ra hooks <<< "${DEPLOY_HOOKS:-}"
  # macOS's bash counts an empty array as unset.
  if [ ${#hooks[@]} -eq 0 ]; then
    echo "no deploy hooks"
    return
  fi
  for hook in "${hooks[@]}"; do
    hook=$(echo "$hook" | xargs)
    if [ -z "$hook" ]; then
      continue
    fi
    curl -fsS -X POST "$hook" > /dev/null
    told=$((told + 1))
  done
  echo "told $told server(s) to deploy"
}

# The app, built here as Pages would build it, then uploaded.
step_app() {
  say "app"
  CF_PAGES=1 CF_PAGES_COMMIT_SHA="$SHA" npm run build -w frontend
  npx --yes wrangler@4 pages deploy frontend/dist \
    --project-name "$PROJECT" --branch dev \
    --commit-hash "$SHA" --commit-message "$(git log -1 --format=%s)" --commit-dirty=false
}

# Waits until every server reports this commit and breader.site serves this build.
step_live() {
  say "live"
  local server
  local servers
  IFS=',' read -ra servers <<< "$VITE_API_SERVERS"
  for server in "${servers[@]}"; do
    server=$(echo "$server" | xargs)
    server=${server%/}
    if [ -z "$server" ]; then
      continue
    fi
    waitFor "$server" "curl -fsS --max-time 20 $server/health | grep -q $SHA"
  done
  local file
  file=$(mainFile < "${1:-frontend/dist/index.html}")
  if [ -z "$file" ]; then
    fail "the build's page names no main file"
  fi
  waitFor https://breader.site "curl -fsS --max-time 20 https://breader.site/ | grep -q $file"
  standbys
  echo "all live on ${SHA:0:7}"
}

# The app's main file, from its page on stdin: another build has another name for it.
mainFile() {
  grep -o 'assets/main-[^"]*\.js' | head -n 1 || true
}

# Each standby says which release it is on: a line when it isn't this one, and a failure once that
# one is over STANDBY_DAYS older, as readers would get it the day home is away.
standbys() {
  local server
  local servers
  local stale=0
  IFS=',' read -ra servers <<< "${VITE_API_STANDBY:-}"
  if [ ${#servers[@]} -eq 0 ]; then
    return
  fi
  for server in "${servers[@]}"; do
    server=$(echo "$server" | xargs)
    server=${server%/}
    if [ -n "$server" ] && ! standbyFine "$server"; then
      stale=$((stale + 1))
    fi
  done
  if [ "$stale" -gt 0 ]; then
    fail "all else is live on ${SHA:0:7}, but $stale standby is stale: update it (infra/README.md, Azure)"
  fi
}

standbyFine() {
  local release
  # It may be asleep, and takes a while to wake.
  release=$(curl -fsS --max-time 90 "$1/health" 2> /dev/null | sed -n 's/.*"release":"\([^"]*\)".*/\1/p') || true
  if [ -z "$release" ]; then
    echo "$1 doesn't answer"
    return 1
  fi
  if [ "$release" = "$SHA" ]; then
    echo "$1 is on ${SHA:0:7}"
    return
  fi
  local theirs
  # An image built by hand says "dev", which is a branch here.
  if ! [[ "$release" =~ ^[0-9a-f]{40}$ ]] || ! theirs=$(git show -s --format=%ct "$release" 2> /dev/null); then
    echo "$1 is on $release, which isn't in this repository"
    return 1
  fi
  local days=$((($(git show -s --format=%ct "$SHA") - theirs) / 86400))
  if [ "$days" -lt 0 ]; then
    echo "$1 is on ${release:0:7}, a newer one"
    return
  fi
  echo "$1 is on ${release:0:7}, $days day(s) older"
  [ "$days" -le "$STANDBY_DAYS" ]
}

# Tries `$2` every ASK_EVERY seconds, ASK_TIMES times.
waitFor() {
  local tries=0
  until eval "$2" > /dev/null 2>&1; do
    tries=$((tries + 1))
    if [ "$tries" -ge "$ASK_TIMES" ]; then
      fail "$1 isn't on ${SHA:0:7} after $((ASK_TIMES * ASK_EVERY / 60)) minutes"
    fi
    sleep "$ASK_EVERY"
  done
  echo "$1 is on ${SHA:0:7}"
}

# A release of this ship on GitHub, named by its day, with the commits since the one before. Only with
# SHIP_RELEASES=on in infra/.env.ship.
step_release() {
  say "release"
  if [ "${SHIP_RELEASES:-off}" != on ]; then
    echo "SHIP_RELEASES is off"
    return
  fi
  git fetch -q --tags origin
  local last
  last=$(git describe --tags --abbrev=0 --match '20[0-9][0-9].[0-9][0-9].[0-9][0-9]*' "$SHA" 2> /dev/null) || last=""
  if [ -n "$last" ] && [ "$(git rev-parse "$last^{commit}")" = "$SHA" ]; then
    echo "$last is out already"
    return
  fi
  local day
  day=$(date +%Y.%m.%d)
  local tag=$day
  local nth=2
  while git rev-parse --verify --quiet "refs/tags/$tag" > /dev/null; do
    tag="$day.$nth"
    nth=$((nth + 1))
  done
  # The first one tells of its own commit alone.
  local since="$SHA^!"
  if [ -n "$last" ]; then
    since="$last..$SHA"
  fi
  git log --format='- %s' "$since" | gh release create "$tag" --target "$SHA" --title "$tag" --latest --notes-file -
}

# Cloudflare's API, for the one thing wrangler can't do: put an older build back. The token goes in
# through stdin, so it shows in no list of processes.
pages() {
  printf 'header = "Authorization: Bearer %s"\n' "$PAGES_TOKEN" | curl -fsS --max-time 60 --config - "$@"
}

# The app's build of this commit on Pages, as "id address": the newest one that went well.
pagesBuild() {
  local list
  local found
  local page
  for page in 1 2 3 4 5 6 7 8; do
    list=$(pages "$PAGES_API?env=production&per_page=25&page=$page")
    found=$(SHA="$SHA" node -e '
      const { result } = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
      const ours = (d) => d.deployment_trigger.metadata.commit_hash === process.env.SHA;
      const well = (d) => d.latest_stage.status === "success";
      const build = result.find((d) => ours(d) && well(d));
      if (build) console.log(build.id, build.url);
      else if (result.length === 0) console.log("end");
    ' <<< "$list")
    if [ "$found" = end ]; then
      return
    fi
    if [ -n "$found" ]; then
      echo "$found"
      return
    fi
  done
}

# Goes back to a commit that was shipped: the app first, as an older app runs on newer servers but not
# always the other way round, then the image every server follows.
rollback() {
  local dry=no
  if [ "${2:-}" = --dry ]; then
    dry=yes
  elif [ -n "${2:-}" ]; then
    fail "rollback takes a commit, then --dry or nothing"
  fi
  say "rollback"
  if [ -z "${1:-}" ]; then
    fail "say which commit: infra/ship.sh rollback <commit> [--dry]"
  fi
  settings
  git fetch -q origin dev
  if ! SHA=$(git rev-parse --verify --quiet "$1^{commit}"); then
    fail "there's no commit $1 here"
  fi
  if ! docker buildx imagetools inspect "$IMAGE:$SHA" > /dev/null 2>&1; then
    fail "${SHA:0:7} was never shipped: there's no server image of it"
  fi
  # cosign makes the two keys side by side, as cosign.key and cosign.pub.
  if [ -n "${IMAGE_SIGN_KEY:-}" ] && ! cosign verify --key "${IMAGE_SIGN_KEY%.key}.pub" "$IMAGE:$SHA" > /dev/null 2>&1; then
    fail "the image of ${SHA:0:7} isn't signed, so no server would take it (infra/README.md, Signed images)"
  fi
  PAGES_API="https://api.cloudflare.com/client/v4/accounts/$CLOUDFLARE_ACCOUNT_ID/pages/projects/$PROJECT/deployments"
  PAGES_TOKEN=$(npx --yes wrangler@4 auth token --json 2> /dev/null \
    | node -p 'JSON.parse(require("node:fs").readFileSync(0, "utf8")).token')
  local build
  build=$(pagesBuild)
  if [ -z "$build" ]; then
    fail "${SHA:0:7} was never shipped: Pages has no build of it"
  fi
  local id=${build% *}
  local address=${build#* }

  echo "to ${SHA:0:7}, $(git show -s --format='%s (%cs)' "$SHA")"
  local added
  added=$(git diff --name-only --diff-filter=A "$SHA" origin/dev -- 'server/drizzle/*.sql')
  if [ -n "$added" ]; then
    echo "The database keeps what came after it. Migrations only add, so older code runs on it:"
    echo "$added" | sed 's/^/  /'
  fi
  if [ "$dry" = yes ]; then
    echo "It would, in order:"
    echo "  put the app's build $address back on breader.site"
    echo "  point $IMAGE:latest at $IMAGE:$SHA"
    echo "  tell the servers in DEPLOY_HOOKS, and wait for every server and the app"
    echo "Nothing was changed."
    return
  fi

  say "app"
  pages -X POST "$PAGES_API/$id/rollback" > /dev/null
  echo "breader.site has the build of ${SHA:0:7}"
  say "image"
  docker buildx imagetools create -t "$IMAGE:latest" "$IMAGE:$SHA"
  step_deploy
  local page
  page=$(mktemp)
  curl -fsS --max-time 60 "$address" > "$page"
  step_live "$page"
  rm -f "$page"
  echo "The next infra/ship.sh ships dev again, so fix or revert what was wrong there first."
}

main() {
  if [ "${1:-}" = rollback ]; then
    rollback "${2:-}" "${3:-}"
    return
  fi
  local wanted=("$@")
  if [ ${#wanted[@]} -eq 0 ]; then
    wanted=("${STEPS[@]}")
  fi
  local step
  for step in "${wanted[@]}"; do
    if [[ ! " ${STEPS[*]} " =~ " $step " ]]; then
      fail "no step called $step (steps: ${STEPS[*]})"
    fi
  done
  step_check
  for step in "${wanted[@]}"; do
    if [ "$step" != check ]; then
      "step_$step"
    fi
  done
}

main "$@"
