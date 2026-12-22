#!/bin/sh
# Keeps the laptop on the latest server image, checking every 5 minutes: a LaunchAgent on a Mac,
# a systemd user timer on Linux.
#   infra/update.sh --install     start checking
#   infra/update.sh --uninstall   stop checking
#   infra/update.sh               check once now
# It pulls the image and restarts the stack only when the running API is on an older one, so a
# stack you stopped yourself stays stopped. Migrations run first (the migrate service); if they
# fail, the next check tries again. While the API is meant to run, it also starts whatever in the
# stack isn't running, and this checkout follows the image (follow, below), so a change to
# compose.yml or to this script arrives with the release it came in.
# With IMAGE_PUBLIC_KEY in .env (README.md › Signed images), only an image signed with the owner's key runs.
set -eu
cd "$(dirname "$0")"
DIR=$(pwd)
LABEL=example.breader.update
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
UNITS="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"
UNIT=breader-update

launchd() {
  case "$1" in
    --install)
      mkdir -p "$HOME/Library/LaunchAgents"
      cat > "$PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key><array><string>/bin/sh</string><string>$DIR/update.sh</string></array>
  <key>StartInterval</key><integer>300</integer>
  <key>RunAtLoad</key><true/>
  <key>EnvironmentVariables</key><dict>
    <key>PATH</key><string>$HOME/.docker/bin:/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin</string>
  </dict>
  <key>StandardOutPath</key><string>$DIR/update.log</string>
  <key>StandardErrorPath</key><string>$DIR/update.log</string>
</dict></plist>
EOF
      launchctl bootout "gui/$(id -u)" "$PLIST" 2>/dev/null || true
      launchctl bootstrap "gui/$(id -u)" "$PLIST" ;;
    --uninstall)
      launchctl bootout "gui/$(id -u)" "$PLIST" 2>/dev/null || true
      rm -f "$PLIST" ;;
  esac
}

systemd() {
  case "$1" in
    --install)
      mkdir -p "$UNITS"
      cat > "$UNITS/$UNIT.service" <<EOF
[Unit]
Description=Update the Breader stack to the latest server image

[Service]
Type=oneshot
Environment=PATH=/usr/local/bin:/usr/bin:/bin
ExecStart=/bin/sh "$DIR/update.sh"
StandardOutput=append:$DIR/update.log
StandardError=append:$DIR/update.log
EOF
      cat > "$UNITS/$UNIT.timer" <<EOF
[Unit]
Description=Check for a new Breader server image every 5 minutes

[Timer]
OnBootSec=1min
OnUnitActiveSec=5min

[Install]
WantedBy=timers.target
EOF
      systemctl --user daemon-reload
      systemctl --user enable --now "$UNIT.timer"
      # Without lingering, a user's timers only run while they're logged in.
      loginctl enable-linger "$(id -un)" 2>/dev/null ||
        echo "Also run: sudo loginctl enable-linger $(id -un)   (so checks run before you log in)" ;;
    --uninstall)
      systemctl --user disable --now "$UNIT.timer" 2>/dev/null || true
      rm -f "$UNITS/$UNIT.service" "$UNITS/$UNIT.timer"
      systemctl --user daemon-reload ;;
  esac
}

case "${1:-}" in
  --install|--uninstall)
    case "$(uname -s)" in
      Darwin) launchd "$1" ;;
      Linux) systemd "$1" ;;
      *) echo "update.sh: no scheduler for $(uname -s); run it from cron every 5 minutes." >&2; exit 1 ;;
    esac
    if [ "$1" = --install ]; then echo "Checking for new images every 5 minutes. Log: $DIR/update.log"
    else echo "Stopped checking for new images."; fi
    exit 0 ;;
esac

compose() { docker compose -f compose.yml "$@"; }
docker info >/dev/null 2>&1 || exit 0 # Docker isn't running yet
setting() { sed -n "s/^$1=//p" .env; }
IMAGE=$(setting IMAGE)

# The API is meant to run while its container runs, restarts, or was created and never started (an
# update whose start failed part way). One you stopped has exited, and `compose down` leaves none.
api=$(compose ps --quiet --status running --status restarting --status created api)
have=$(test -n "$api" && docker inspect --format '{{.Image}}' "$api" || true)

# Where WARP carries IPv4 only while pulling (GCP, gcp/setup.sh: every byte sent there counts), the
# image is pulled only when LATEST_FROM's /health names a release other than this API's, or names
# none. WARP is connected for the pull and off again after, whatever happens.
WARP=$(setting WARP_WHILE_PULLING)
if [ "$WARP" = true ]; then
  trap 'warp-cli --accept-tos disconnect > /dev/null 2>&1 || true' EXIT
fi

release() { curl -fsS --max-time 10 "$1" 2> /dev/null | sed -n 's/.*"release":"\([^"]*\)".*/\1/p'; }

# Whether to pull now, with WARP connected first where it's needed.
pulling() {
  if [ "$WARP" != true ]; then return 0; fi
  if [ -z "$api" ]; then return 1; fi
  latest=$(release "$(setting LATEST_FROM)")
  if [ -n "$latest" ] && [ "$latest" = "$(release http://127.0.0.1:8787/health)" ]; then return 1; fi
  warp-cli --accept-tos connect > /dev/null
  for _ in 1 2 3 4 5 6 7 8 9 10; do
    if warp-cli --accept-tos status | grep -q Connected; then return 0; fi
    sleep 2
  done
  return 0
}

want=$have
if pulling; then
  compose pull --quiet api
  want=$(docker image inspect --format '{{.Id}}' "$IMAGE")
fi
PUBLIC_KEY=$(setting IMAGE_PUBLIC_KEY)

# Says why, once: not again while it's still the log's last line, unless run by hand.
once() {
  if [ ! -t 1 ] && tail -n 1 update.log 2> /dev/null | grep -qF "$1"; then return 0; fi
  echo "$(date '+%F %T') $1"
}

# The commit an image was built from (ship.sh's RELEASE), or "dev" for one built by hand.
built_from() { docker image inspect --format '{{range .Config.Env}}{{println .}}{{end}}' "$1" | sed -n 's/^RELEASE=//p'; }

# This checkout follows the image the API runs: it moves to the commit the image was built from,
# by a fast-forward of the branch checked out here, and only to a commit on that branch's remote.
# Local edits, local commits or another line of history stop it, so nothing here is ever lost:
# it says why once, and the next check tries again. Git asks nothing (no password prompt).
moved=no
follow() {
  target=$1
  if ! git rev-parse --is-inside-work-tree > /dev/null 2>&1; then return 0; fi
  if ! echo "$target" | grep -Eqx '[0-9a-f]{40}'; then return 0; fi
  # Here already, or further on.
  if git merge-base --is-ancestor "$target" HEAD 2> /dev/null; then return 0; fi
  if ! git diff --quiet HEAD; then
    once "not following $target: this checkout has local edits"
    return 0
  fi
  if ! upstream=$(git rev-parse --abbrev-ref --symbolic-full-name '@{upstream}' 2> /dev/null); then
    once "not following $target: the branch here follows no remote branch"
    return 0
  fi
  if ! said=$(GIT_TERMINAL_PROMPT=0 git fetch --quiet 2>&1); then
    once "not following $target: git fetch failed: $(echo "$said" | head -n 1)"
    return 0
  fi
  if ! git merge-base --is-ancestor "$target" "$upstream" 2> /dev/null; then
    once "not following $target: it isn't on $upstream"
    return 0
  fi
  if ! said=$(git merge --ff-only --quiet "$target" 2>&1); then
    once "not following $target: $(echo "$said" | head -n 1)"
    return 0
  fi
  echo "$(date '+%F %T') checkout moved to $target"
  moved=yes
}

# Whether an image is one ship.sh signed: cosign asks the registry for its signature, by the digest
# it was pulled as.
signed() {
  for name in $(docker image inspect --format '{{range .RepoDigests}}{{println .}}{{end}}' "$1"); do
    if cosign verify --key "$PUBLIC_KEY" "$name" > /dev/null 2>&1; then return 0; fi
  done
  return 1
}

# Compose runs whatever IMAGE names here, and a pull has it name the newest: this has it name the
# image that may run again.
name_wanted() {
  if [ -n "$PUBLIC_KEY" ]; then docker tag "$want" "$IMAGE"; fi
}

if [ -n "$PUBLIC_KEY" ] && [ -n "$api" ]; then
  if [ "$want" != "$have" ] && ! signed "$want"; then
    once "not updating to $want: cosign isn't installed, or finds no signature of the owner's on it"
    want=$have
  fi
  name_wanted
fi

restart=no
if [ -n "$api" ] && [ "$want" != "$have" ]; then
  echo "$(date '+%F %T') updating to $want"
  restart=yes
fi
# Only while the API is meant to run: a stack you stopped is left as it is, checkout and all.
if [ -n "$api" ]; then
  follow "$(built_from "$want")"
fi
# compose.yml or what it reads may have changed: up -d recreates only the services that did.
if [ "$moved" = yes ]; then restart=yes; fi
if [ "$restart" = yes ]; then
  compose pull --quiet
  name_wanted
  compose up -d --remove-orphans
  docker image prune -f >/dev/null
fi

# While the API is meant to run, the whole stack runs: a service left stopped or never started (the
# tunnel after a slow API, everything after a failed migration) is started again, every check until
# it stays up. migrate exits once it's done, and Docker itself restarts a service that keeps crashing.
if [ -n "$api" ]; then
  up=$(compose ps --services --status running --status restarting)
  for service in $(compose config --services); do
    if [ "$service" = migrate ]; then continue; fi
    if echo "$up" | grep -qx "$service"; then continue; fi
    echo "$(date '+%F %T') $service isn't running, starting the stack again"
    compose up -d
    break
  done
fi
