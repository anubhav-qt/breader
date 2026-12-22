#!/bin/sh
# Tests which commit suwayomi.sh tells Azure to fetch its scripts at, in a throwaway folder: a real
# repository, and a stand-in for az that keeps what it was sent.
#   sh infra/azure/suwayomi.test.sh
set -eu
HERE=$(cd "$(dirname "$0")" && pwd)
WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT
export WORK

export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1
export GIT_AUTHOR_NAME=test GIT_AUTHOR_EMAIL=test@example.invalid
export GIT_COMMITTER_NAME=test GIT_COMMITTER_EMAIL=test@example.invalid

mkdir "$WORK/bin"
cat > "$WORK/bin/az" <<'EOF'
#!/bin/sh
if [ "$1" != rest ]; then
  echo "$2"
  exit 0
fi
for word in "$@"; do
  case "$word" in @*) cp "${word#@}" "$WORK/sent" ;; esac
done
EOF
chmod +x "$WORK/bin/az"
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
run() { sh infra/azure/suwayomi.sh sg "$@" > "$WORK/said" 2>&1; }
refused() { ! run "$@"; }
# Both scripts at this commit, and nothing by a branch's name.
fetches() {
  test "$(grep -o 'breader/[^/]*/infra/a[^ "]*' "$WORK/sent" | sort -u)" = "breader/$1/infra/aws/extensions.sh
breader/$1/infra/azure/suwayomi/start.sh"
}

git init -q --bare -b dev "$WORK/remote.git"
git clone -q "$WORK/remote.git" "$WORK/mac" 2> /dev/null
cd "$WORK/mac"
git symbolic-ref HEAD refs/heads/dev
mkdir -p infra/azure
cp "$HERE/suwayomi.sh" infra/azure/suwayomi.sh
echo "SUWAYOMI_PASSWORD=x" > infra/azure/.env.sg
git add -A
git commit -q -m first
FIRST=$(git rev-parse HEAD)
git commit -q --allow-empty -m second
SECOND=$(git rev-parse HEAD)
git push -q origin dev
git commit -q --allow-empty -m "not pushed"

check "with no commit named: runs" run
check "Azure fetches dev's newest, by its full name" fetches "$SECOND"
check "a short commit: runs" run "$(git rev-parse --short "$FIRST")"
check "Azure fetches that one, by its full name" fetches "$FIRST"
rm "$WORK/sent"
check "one that isn't pushed is refused" refused dev
check "no such commit is refused" refused abcdef0
check "Azure is told nothing" test ! -e "$WORK/sent"

if [ "$failed" -gt 0 ]; then
  echo "$failed failed"
  exit 1
fi
echo "all passed"
