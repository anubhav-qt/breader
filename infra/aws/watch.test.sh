#!/bin/sh
# Tests watch.sh in a throwaway folder, with a stand-in for curl that notes what each server was sent.
#   sh infra/aws/watch.test.sh
set -eu
HERE=$(cd "$(dirname "$0")" && pwd)
WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT
export WORK

mkdir "$WORK/bin"
cat > "$WORK/bin/curl" <<'EOF'
#!/bin/sh
echo "$*" >> "$WORK/asked"
case "$*" in
  *home.example*) test -f "$WORK/home-is-up" ;;
  *) printf 200 ;;
esac
EOF
chmod +x "$WORK/bin/curl"
export PATH="$WORK/bin:$PATH" WATCH_STATE="$WORK/state"

cp "$HERE/watch.sh" "$WORK/watch.sh"
cat > "$WORK/.env" <<'EOF'
HOME_HEALTH=https://home.example/health
WAKE_URLS="https://azure.example/health"
WATCH_KEY=the-key-of-the-watcher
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
asked() { grep -F "$1" "$WORK/asked" | grep -F -- "-H x-breader-watch: $2" | grep -qF -- "-H x-breader-watch-key: $3 "; }
not_asked() { ! grep -qF "$1" "$WORK/asked"; }

touch "$WORK/home-is-up"
sh "$WORK/watch.sh"
check "home is told the misses, with the key" asked home.example 0 the-key-of-the-watcher
check "Azure is left asleep" not_asked azure.example

rm "$WORK/home-is-up"
for _ in 1 2 3 4 5 6 7 8 9; do sh "$WORK/watch.sh"; done
check "and still after 9 misses" not_asked azure.example
sh "$WORK/watch.sh" > "$WORK/said"
check "the 10th wakes it, with the key" asked azure.example 10 the-key-of-the-watcher
check "and it says so" grep -q "missed 10 minutes" "$WORK/said"

if [ "$failed" -gt 0 ]; then
  echo "$failed failed"
  exit 1
fi
echo "all passed"
