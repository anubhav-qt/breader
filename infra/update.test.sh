#!/bin/sh
# Tests update.sh's follow (the checkout follows the image the API runs), in a throwaway folder: a
# remote repository, a checkout of it standing in for the ThinkPad's, and a fake docker whose
# images are named after the commit they were built from (img-<sha>, or img-dev). $STATE/want is what the
# image's name means here, $STATE/registry (when there) what a pull makes it mean.
#   sh infra/update.test.sh               with sh
#   SHELLS="sh dash bash" sh infra/update.test.sh
set -eu
HERE=$(cd "$(dirname "$0")" && pwd)
WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT

# Git as on a fresh machine: none of this one's settings, no signing, no hooks.
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1
export GIT_AUTHOR_NAME=test GIT_AUTHOR_EMAIL=test@example.invalid
export GIT_COMMITTER_NAME=test GIT_COMMITTER_EMAIL=test@example.invalid

# The fake docker: answers from the files in $STATE, and notes each change it was asked for.
mkdir -p "$WORK/bin"
cat > "$WORK/bin/docker" <<'EOF'
#!/bin/sh
all="$*"
case "$all" in
  info) exit 0 ;;
  *"ps --quiet"*) cat "$STATE/api" 2> /dev/null || true ;;
  "inspect --format {{.Image}} "*) cat "$STATE/have" ;;
  "image inspect --format {{.Id}} "*) cat "$STATE/want" ;;
  "image inspect --format {{range .Config.Env}}{{println .}}{{end}} img-"*)
    echo "PATH=/usr/bin"
    echo "RELEASE=${all##* img-}" ;;
  "image inspect --format {{range .RepoDigests}}{{println .}}{{end}} img-"*) echo "breader-server@sha256:${all##* }" ;;
  "tag img-"*" breader-server:latest") echo "$2" > "$STATE/want" ;;
  *"config --services") printf 'api\n%s' "$(cat "$STATE/down" 2> /dev/null)" ;;
  *"ps --services"*) echo api ;;
  *"pull --quiet api") if [ -f "$STATE/registry" ]; then cp "$STATE/registry" "$STATE/want"; fi ;;
  *"pull --quiet")
    echo pull >> "$STATE/calls"
    if [ -f "$STATE/registry-later" ]; then cp "$STATE/registry-later" "$STATE/want"; fi ;;
  *"up -d --remove-orphans")
    echo up >> "$STATE/calls"
    cp "$STATE/want" "$STATE/have" ;;
  *"up -d")
    echo "up again" >> "$STATE/calls"
    cp "$STATE/want" "$STATE/have" ;;
  "image prune -f") ;;
  *) echo "fake docker: not expected: $all" >&2; exit 1 ;;
esac
EOF
# The fake cosign: an image is signed when $STATE/signed names it, and by the one key there is.
cat > "$WORK/fake-cosign" <<'EOF'
#!/bin/sh
if [ "$1 $2 $(cat "$3" 2> /dev/null)" != "verify --key the owner's" ]; then exit 1; fi
grep -qxF "$4" "$STATE/signed" 2> /dev/null
EOF
chmod +x "$WORK/bin/docker" "$WORK/fake-cosign"
export PATH="$WORK/bin:$PATH"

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

# A remote with two commits on dev (the second changes compose.yml) and a checkout at the first.
setup() {
  rm -rf "$WORK/case"
  mkdir -p "$WORK/case/state"
  export STATE="$WORK/case/state"
  git init -q --bare -b dev "$WORK/case/remote.git"
  git clone -q "$WORK/case/remote.git" "$WORK/case/dev" 2> /dev/null
  cd "$WORK/case/dev"
  git symbolic-ref HEAD refs/heads/dev
  mkdir infra
  cp "$HERE/update.sh" infra/update.sh
  printf '.env\n*.log\n' > .gitignore
  echo "services: { api: { image: old } }" > infra/compose.yml
  git add -A
  git commit -q -m first
  git push -q origin dev
  FIRST=$(git rev-parse HEAD)
  echo "services: { api: { image: new } }" > infra/compose.yml
  git commit -q -am second
  git push -q origin dev
  SECOND=$(git rev-parse HEAD)
  git clone -q -b dev "$WORK/case/remote.git" "$WORK/case/thinkpad"
  cd "$WORK/case/thinkpad"
  git reset -q --hard "$FIRST"
  echo "IMAGE=breader-server:latest" > infra/.env
  echo "api-container" > "$STATE/api"
  echo "img-$FIRST" > "$STATE/have"
  echo "img-$SECOND" > "$STATE/want"
}

# Runs update.sh as the timer does, its output appended to update.log; says whether it exited 0.
run() {
  if "$SH" "$WORK/case/thinkpad/infra/update.sh" >> "$WORK/case/thinkpad/infra/update.log" 2>&1; then
    return 0
  fi
  echo "  update.sh failed; its log:"
  sed 's/^/    /' "$WORK/case/thinkpad/infra/update.log"
  return 1
}

at() { test "$(git -C "$WORK/case/thinkpad" rev-parse HEAD)" = "$1"; }
logged() { grep -qF "$1" "$WORK/case/thinkpad/infra/update.log"; }
unlogged() { ! grep -qF "$1" "$WORK/case/thinkpad/infra/update.log"; }
logged_once() { test "$(grep -cF "$1" "$WORK/case/thinkpad/infra/update.log")" = 1; }
quiet() { ! grep -q "not following" "$WORK/case/thinkpad/infra/update.log"; }
restarted() { grep -qx up "$STATE/calls" 2> /dev/null; }
not_restarted() { ! test -s "$STATE/calls"; }
runs() { test "$(cat "$STATE/have")" = "$1"; }
named() { test "$(cat "$STATE/want")" = "$1"; }
# A server that takes only signed images, with cosign there. $STATE/registry has a newer one.
signed_only() {
  setup
  cp "$WORK/fake-cosign" "$WORK/bin/cosign"
  echo "the owner's" > "$WORK/case/cosign.pub"
  echo "IMAGE_PUBLIC_KEY=$WORK/case/cosign.pub" >> infra/.env
  cp "$STATE/want" "$STATE/registry"
  cp "$STATE/have" "$STATE/want"
}
sign() { echo "breader-server@sha256:$1" >> "$STATE/signed"; }
compose_says() { grep -qF "$1" "$WORK/case/thinkpad/infra/compose.yml"; }
file_says() { test "$(cat "$1")" = "$2"; }

for SH in ${SHELLS:-sh}; do
  echo "$SH:"

  setup
  check "a new image's release: runs" run
  check "the checkout moves to it" at "$SECOND"
  check "compose.yml is the new one" compose_says "image: new"
  check "the stack is brought up on it" restarted
  check "the move is logged" logged "checkout moved to $SECOND"

  setup
  echo "img-$SECOND" > "$STATE/have"
  check "same image, checkout behind: runs" run
  check "the checkout catches up" at "$SECOND"
  check "the stack is brought up for the new compose.yml" restarted

  setup
  git reset -q --hard "$SECOND"
  echo "img-$SECOND" > "$STATE/have"
  git remote set-url origin "$WORK/case/nowhere.git"
  check "already there: runs" run
  check "it doesn't fetch or say anything" quiet
  check "nothing restarts" not_restarted

  setup
  echo "# mine" >> infra/compose.yml
  check "local edits: runs" run
  check "runs again" run
  check "the checkout stays" at "$FIRST"
  check "the edit is kept" compose_says "# mine"
  check "it says why, once" logged_once "this checkout has local edits"

  setup
  echo "mine" > infra/note.txt
  git add infra/note.txt
  git commit -q -m "a local commit"
  LOCAL=$(git rev-parse HEAD)
  check "a local commit: runs" run
  check "runs again" run
  check "the local commit stays" at "$LOCAL"
  check "it says why, once" logged_once "not following $SECOND"

  setup
  cd "$WORK/case/dev"
  git checkout -q -b other
  echo "elsewhere" > infra/other.txt
  git add infra/other.txt
  git commit -q -m other
  git push -q origin other
  OTHER=$(git rev-parse HEAD)
  cd "$WORK/case/thinkpad"
  echo "img-$OTHER" > "$STATE/want"
  check "a release on another branch: runs" run
  check "the checkout stays" at "$FIRST"
  check "it says why" logged "it isn't on origin/dev"

  setup
  echo "img-dev" > "$STATE/want"
  check "an image built by hand: runs" run
  check "the checkout stays" at "$FIRST"
  check "it says nothing of following" quiet

  setup
  rm "$STATE/api"
  git remote set-url origin "$WORK/case/nowhere.git"
  check "the stack stopped: runs" run
  check "the checkout stays" at "$FIRST"
  check "it doesn't fetch" quiet
  check "nothing restarts" not_restarted

  setup
  cd "$WORK/case/dev"
  echo "theirs" > infra/new.txt
  git add infra/new.txt
  git commit -q -m "a new file"
  git push -q origin dev
  THIRD=$(git rev-parse HEAD)
  cd "$WORK/case/thinkpad"
  echo "img-$THIRD" > "$STATE/want"
  echo "mine" > infra/new.txt
  check "an untracked file in the way: runs" run
  check "the checkout stays" at "$FIRST"
  check "the untracked file is kept" file_says infra/new.txt mine
  check "it says why" logged "not following $THIRD"

  setup
  git remote set-url origin "$WORK/case/nowhere.git"
  check "the remote can't be reached: runs" run
  check "runs again" run
  check "the checkout stays" at "$FIRST"
  check "it says why, once" logged_once "git fetch failed"

  setup
  git checkout -q --detach
  check "no branch checked out: runs" run
  check "the checkout stays" at "$FIRST"
  check "it says why" logged "follows no remote branch"

  setup
  cd "$WORK/case/dev"
  echo 'echo "the new update.sh ran"' >> infra/update.sh
  git commit -q -am "a new update.sh"
  git push -q origin dev
  NEWER=$(git rev-parse HEAD)
  cd "$WORK/case/thinkpad"
  echo "img-$NEWER" > "$STATE/want"
  check "update.sh itself changes: runs to its end" run
  check "the checkout moves to it" at "$NEWER"
  check "the old one ran, not a mix of the two" unlogged "the new update.sh ran"
  check "the next check runs the new one" run
  check "and says so" logged "the new update.sh ran"

  signed_only
  sign "img-$SECOND"
  check "only signed ones, a signed image: runs" run
  check "it's the one that runs" runs "img-$SECOND"
  check "the checkout moves to it" at "$SECOND"

  signed_only
  check "one that isn't signed: runs" run
  check "runs again" run
  check "nothing restarts" not_restarted
  check "the name stays with the one that runs" named "img-$FIRST"
  check "the checkout stays" at "$FIRST"
  check "it says why, once" logged_once "not updating to img-$SECOND"
  sign "img-$SECOND"
  check "signed a little later: runs" run
  check "it's taken then" runs "img-$SECOND"

  signed_only
  echo tunnel > "$STATE/down"
  check "one that isn't signed, and a service down: runs" run
  check "the stack is started again" grep -qx "up again" "$STATE/calls"
  check "on the image that ran" runs "img-$FIRST"

  signed_only
  sign "img-$SECOND"
  echo "img-$FIRST-swapped" > "$STATE/registry-later"
  check "another image put there once the first was checked: runs" run
  check "the one that was checked runs" runs "img-$SECOND"

  signed_only
  sign "img-$SECOND"
  echo "someone else's" > "$WORK/case/cosign.pub"
  check "signed with another key: runs" run
  check "it isn't taken" runs "img-$FIRST"

  signed_only
  sign "img-$SECOND"
  rm "$WORK/bin/cosign"
  check "no cosign here: runs" run
  check "nothing new is taken" runs "img-$FIRST"
done

if [ "$failed" -gt 0 ]; then
  echo "$failed failed"
  exit 1
fi
echo "all passed"
