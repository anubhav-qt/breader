#!/bin/bash
# Tests ship.sh's rollback, live, release and image in a throwaway folder: a real repository, and stand-ins for
# docker, gh, npx (wrangler), cosign and curl that answer from files and note each change asked for.
#   bash infra/ship.test.sh
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT

# Git as on a fresh machine: none of this one's settings, no signing, no hooks.
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1
export GIT_AUTHOR_NAME=test GIT_AUTHOR_EMAIL=test@example.invalid
export GIT_COMMITTER_NAME=test GIT_COMMITTER_EMAIL=test@example.invalid
export ASK_EVERY=0 ASK_TIMES=3

mkdir -p "$WORK/bin"
cat > "$WORK/bin/docker" <<'EOF2'
#!/bin/bash
case "$*" in
  "buildx imagetools inspect "*) test -e "$STATE/image-${4##*:}" ;;
  "buildx build "*)
    echo "build" >> "$STATE/calls"
    while [ "$1" != --metadata-file ]; do shift; done
    echo '{ "containerimage.digest": "sha256:made" }' > "$2" ;;
  "buildx imagetools create -t "*) echo "latest ${6##*:}" >> "$STATE/calls"; echo "${6##*:}" > "$STATE/latest" ;;
  *) echo "fake docker: not expected: $*" >&2; exit 1 ;;
esac
EOF2
cat > "$WORK/fake-cosign" <<'EOF2'
#!/bin/bash
case "$*" in
  "sign --yes --key "*) echo "sign $(basename "$4") ${*: -1}" >> "$STATE/calls" ;;
  "verify --key "*) test -f "$3" && test -e "$STATE/signed-${4##*:}" ;;
  *) echo "fake cosign: not expected: $*" >&2; exit 1 ;;
esac
EOF2
cat > "$WORK/bin/gh" <<'EOF2'
#!/bin/bash
case "$*" in
  "auth status") ;;
  # The tag is made on GitHub, as the real one does.
  "release create "*)
    echo "$*" >> "$STATE/calls"
    cat > "$STATE/notes"
    git --git-dir "$STATE/../remote.git" tag "$3" "$5" ;;
  *) echo "fake gh: not expected: $*" >&2; exit 1 ;;
esac
EOF2
cat > "$WORK/bin/npx" <<'EOF2'
#!/bin/bash
case "$*" in
  "--yes wrangler@4 whoami") echo "associated with the account" ;;
  "--yes wrangler@4 auth token --json") echo '{ "type": "oauth", "token": "pages-token" }' ;;
  *) echo "fake npx: not expected: $*" >&2; exit 1 ;;
esac
EOF2
# Its last argument is the address. Pages' API answers only who shows the token, on stdin alone.
cat > "$WORK/bin/curl" <<'EOF2'
#!/bin/bash
url=${!#}
case "$*" in *pages-token*) echo "the token shows" >> "$STATE/calls" ;; esac
case "$url" in
  https://api.cloudflare.com/*)
    grep -q 'Bearer pages-token' || exit 22
    case "$url" in
      */rollback)
        case "$*" in
          *"-X POST"*) echo "app ${url##*deployments/}" >> "$STATE/calls"; cp "$STATE/old-page" "$STATE/page" ;;
        esac ;;
      *) cat "$STATE/builds-${url##*page=}" 2> /dev/null || echo '{ "result": [] }' ;;
    esac ;;
  https://hook.example/*) echo "hook" >> "$STATE/calls" ;;
  https://old.pages.example) cat "$STATE/old-page" ;;
  https://breader.site/) cat "$STATE/page" ;;
  https://home.example/health) echo "{\"ok\":true,\"release\":\"$(cat "$STATE/latest")\"}" ;;
  https://standby.example/health)
    test -s "$STATE/standby" || exit 22
    echo "{\"ok\":true,\"release\":\"$(cat "$STATE/standby")\"}" ;;
  *) echo "fake curl: not expected: $url" >&2; exit 1 ;;
esac
EOF2
chmod +x "$WORK"/bin/* "$WORK/fake-cosign"
export PATH="$WORK/bin:$PATH"

failed=0
check() {
  local what=$1
  shift
  if "$@"; then
    echo "  ok    $what"
  else
    echo "  FAIL  $what"
    failed=$((failed + 1))
  fi
}

# Two shipped commits on dev, the second with a migration, and one from between them never shipped.
commit() {
  GIT_COMMITTER_DATE="$1T00:00:00Z" git commit -q --allow-empty --date "$1T00:00:00Z" -m "$2"
  git rev-parse HEAD
}
setup() {
  rm -rf "$WORK/case"
  mkdir -p "$WORK/case/state"
  export STATE="$WORK/case/state"
  git init -q --bare -b dev "$WORK/case/remote.git"
  git clone -q "$WORK/case/remote.git" "$WORK/case/mac" 2> /dev/null
  cd "$WORK/case/mac"
  git symbolic-ref HEAD refs/heads/dev
  mkdir -p infra server/drizzle frontend/dist
  cp "$HERE/ship.sh" infra/ship.sh
  printf 'infra/.env.ship\nfrontend/dist\n' > .gitignore
  cat > infra/.env.ship <<'EOF2'
PRIMARY_MIGRATE_URL=postgres://x
VITE_API_SERVERS=https://home.example
VITE_API_STANDBY=https://standby.example
VITE_SENTRY_DSN=https://sentry.example
DEPLOY_HOOKS=https://hook.example/1
EOF2
  echo one > server/drizzle/0001_one.sql
  git add -A
  OLD=$(commit 2026-01-01 "an old one")
  BETWEEN=$(commit 2026-01-05 "never shipped")
  echo two > server/drizzle/0002_two.sql
  git add -A
  NEW=$(commit 2026-01-20 "the bad one")
  git push -q origin dev
  touch "$STATE/image-$OLD" "$STATE/image-$NEW"
  echo "$NEW" > "$STATE/latest"
  echo "$OLD" > "$STATE/standby"
  echo '<script src="/assets/main-old.js"></script>' > "$STATE/old-page"
  echo '<script src="/assets/main-new.js"></script>' > "$STATE/page"
  cp "$STATE/page" frontend/dist/index.html
  # On the second lot of builds: one that failed, then the one that went well.
  builds "$NEW new success" > "$STATE/builds-1"
  builds "$OLD broken failure" "$OLD old success" > "$STATE/builds-2"
}
builds() {
  local list=""
  local build
  for build in "$@"; do
    # shellcheck disable=SC2086
    set -- $build
    list="$list{\"id\":\"$2\",\"url\":\"https://$2.pages.example\",\"latest_stage\":{\"status\":\"$3\"},\"deployment_trigger\":{\"metadata\":{\"commit_hash\":\"$1\"}}},"
  done
  echo "{\"result\":[${list%,}]}"
}
run() { bash infra/ship.sh "$@" > "$WORK/said" 2>&1; }
refused() { ! run "$@"; }
said() { grep -qF "$1" "$WORK/said"; }
not_said() { ! said "$1"; }
calls() {
  local want
  want=$(printf '%b' "$1")
  if [ "$(cat "$STATE/calls" 2> /dev/null)" = "$want" ]; then return 0; fi
  sed 's/^/        /' "$STATE/calls"
  return 1
}
said_call() { grep -qF "$1" "$STATE/calls"; }
branch_stays() { test "$(git rev-parse HEAD)" = "$NEW"; }

# live alone, with check's look at Docker, Node and git left out: they aren't what is tested.
live() {
  sed 's/^  step_check$/  settings/' infra/ship.sh > infra/live-only.sh
  bash infra/live-only.sh live > "$WORK/said" 2>&1
}
live_fails() { ! live; }
# release alone, the same way.
release() {
  sed 's/^  step_check$/  settings/' infra/ship.sh > infra/release-only.sh
  bash infra/release-only.sh release > "$WORK/said" 2>&1
}
# image alone, the same way.
image() {
  sed 's/^  step_check$/  settings/' infra/ship.sh > infra/image-only.sh
  bash infra/image-only.sh image > "$WORK/said" 2>&1
}
image_fails() { ! image; }
# The owner's pair of keys, as cosign makes it.
with_key() {
  touch "$WORK/case/cosign.key" "$WORK/case/cosign.pub"
  echo "IMAGE_SIGN_KEY=$WORK/case/cosign.key" >> infra/.env.ship
}
notes() { [ "$(cat "$STATE/notes")" = "$(printf '%b' "$1")" ]; }

echo "rollback:"
setup
check "a dry run works" run rollback "$OLD" --dry
check "it changes nothing" calls ""
check "it names the build" said "https://old.pages.example"
check "it names the image" said "breader-server:latest at ghcr.io/anubhav-qt/breader-server:$OLD"
check "it says what the database keeps" said "server/drizzle/0002_two.sql"
check "and not what the old one had" not_said "0001_one.sql"

check "a short commit works" run rollback "${OLD:0:8}"
check "the app goes first, then the image, then the hooks" calls "app old/rollback\nlatest $OLD\nhook"
check "it waits for the server and the app" said "https://breader.site is on ${OLD:0:7}"
check "the checkout is left alone" branch_stays

setup
check "one never shipped is refused" refused rollback "$BETWEEN"
check "it says so" said "was never shipped"
check "no such commit is refused" refused rollback abcdef0
check "it says so" said "there's no commit abcdef0"
check "no commit is refused" refused rollback
check "an odd second word is refused" refused rollback "$OLD" --now
rm "$STATE/image-$OLD"
check "a build of the app with no server image is refused" refused rollback "$OLD"
check "it says so" said "there's no server image of it"
touch "$STATE/image-$OLD"
rm "$STATE/builds-2"
check "an image with no build of the app is refused" refused rollback "$OLD"
check "it says so" said "Pages has no build of it"
check "none of them changed anything" calls ""

echo "live:"
setup
check "a standby 19 days behind fails" live_fails
check "it says how far" said "standby.example is on ${OLD:0:7}, 19 day(s) older"
check "after the rest is checked" said "https://breader.site is on ${NEW:0:7}"
echo "$BETWEEN" > "$STATE/standby"
check "15 days behind fails" live_fails
echo "$NEW" > "$STATE/standby"
check "a standby on it passes" live
check "it says so" said "https://standby.example is on ${NEW:0:7}"
git checkout -q --detach "$OLD"
LATER=$(commit 2026-01-06 "14 days before")
git checkout -q dev
echo "$LATER" > "$STATE/standby"
check "14 days behind passes, and is said" live
check "it says so" said "14 day(s) older"
: > "$STATE/standby"
check "one that doesn't answer fails" live_fails
echo "dev" > "$STATE/standby"
check "one on no known release fails" live_fails
echo "$NEW" > "$STATE/standby"
echo "$OLD" > "$STATE/latest"
check "a server that stays behind fails" live_fails
echo "$NEW" > "$STATE/latest"
echo "nothing" > frontend/dist/index.html
check "a build with no main file fails" live_fails
check "it says so" said "names no main file"

echo "release:"
setup
check "off, nothing is made" release
check "it says so" said "SHIP_RELEASES is off"
check "and GitHub isn't told" calls ""
echo "SHIP_RELEASES=on" >> infra/.env.ship
today=$(date +%Y.%m.%d)
check "on, one is made" release
check "named by its day, at this commit" calls "release create $today --target $NEW --title $today --latest --notes-file -"
check "the first tells of its own commit" notes "- the bad one"
check "the same ship again makes no other" release
check "it says so" said "$today is out already"
check "nothing more was asked" calls "release create $today --target $NEW --title $today --latest --notes-file -"
git tag panels-abc
commit 2026-01-21 "fix: one" > /dev/null
commit 2026-01-22 "feat: two" > /dev/null
git tag panels-def
git push -q origin dev
check "a second one that day" release
check "has a number" said_call "release create $today.2 "
check "and tells what came since the first" notes "- feat: two\n- fix: one"

echo "image:"
setup
check "with no key, it's made" image
check "and it says it isn't signed" said "not signed: IMAGE_SIGN_KEY is empty"
check "and nothing is" calls "build"
setup
with_key
# Only where this machine has no real one.
if ! command -v cosign > /dev/null; then
  check "a key with no cosign is refused" image_fails
  check "it says so" said "brew install cosign"
  check "before anything is made" calls ""
fi
cp "$WORK/fake-cosign" "$WORK/bin/cosign"
check "with both, it's made" image
check "and the one that was made is signed" calls "build\nsign cosign.key ghcr.io/anubhav-qt/breader-server@sha256:made"
rm "$WORK/case/cosign.key"
check "a key that isn't there is refused" image_fails
check "it says so" said "names no file"
setup
with_key
check "going back to an image that isn't signed is refused" refused rollback "$OLD"
check "it says so" said "isn't signed"
check "it changed nothing" calls ""
touch "$STATE/signed-$OLD"
check "to a signed one it works" run rollback "$OLD"
check "with all it does" said_call "latest $OLD"
rm "$WORK/bin/cosign"

if [ "$failed" -gt 0 ]; then
  echo "$failed failed"
  exit 1
fi
echo "all passed"
