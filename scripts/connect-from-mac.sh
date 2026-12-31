#!/bin/sh
# Drive the Windows PC's engine from the Mac's desktop app, over SSH.
#
#   scripts/connect-from-mac.sh            fetch the PC's token, open the tunnel, run the app;
#                                          closing the app closes the tunnel this script opened
#   scripts/connect-from-mac.sh --no-app   fetch the token and leave the tunnel open
#   scripts/connect-from-mac.sh --close    close a tunnel left open by --no-app
#
# OE_REMOTE_HOST  ssh host of the PC (default engine-pc; any ~/.ssh/config name)
# OE_LOCAL_PORT   Mac side of the tunnel (default 4318, so a Mac engine on 4317 is left alone)
# OE_REMOTE_PORT  the PC engine's port (default 4317)
# OE_APP_CMD      how to start the app (default: npm start in app/)
#
# The tunnel binds 127.0.0.1 on both ends; the engine still wants its bearer token, which is
# copied into a 0600 file and never printed. See docs/remote-mac-access.md.
set -eu

REMOTE_HOST=${OE_REMOTE_HOST:-engine-pc}
LOCAL_PORT=${OE_LOCAL_PORT:-4318}
REMOTE_PORT=${OE_REMOTE_PORT:-4317}
CONF="$HOME/.config/output-engine"
TOKEN_FILE="$CONF/remote-$REMOTE_HOST-token"
SOCK="$CONF/tunnel-$REMOTE_HOST-$LOCAL_PORT.sock"
ROOT=$(cd "$(dirname "$0")/.." && pwd)
MODE=${1:-app}

say() { printf '%s\n' "connect-from-mac: $*" >&2; }
die() { say "$*"; exit 1; }

mkdir -p "$CONF"
chmod 700 "$CONF"
umask 077

if [ "$MODE" = "--close" ]; then
  if ssh -S "$SOCK" -O exit "$REMOTE_HOST" 2>/dev/null; then say "tunnel closed"; else say "no tunnel open on $SOCK"; fi
  exit 0
fi

OPENED=0
READY=0
HDR=$(mktemp "$CONF/.hdr.XXXXXX")
TMP=$(mktemp "$CONF/.token.XXXXXX")
cleanup() {
  rm -f "$HDR" "$TMP"
  # --no-app leaves a healthy tunnel open on purpose; one that failed its health check is always closed
  if [ "$OPENED" = 1 ] && { [ "$MODE" != "--no-app" ] || [ "$READY" != 1 ]; }; then
    ssh -S "$SOCK" -O exit "$REMOTE_HOST" 2>/dev/null && say "tunnel closed"
  fi
  return 0
}
trap cleanup EXIT
trap 'exit 130' INT TERM

# 1. The PC's token, over scp (works whatever the PC's ssh shell is: cmd, PowerShell or bash).
#    The path is relative to the PC user's home: %USERPROFILE%\.config\output-engine\engine-token.
scp -q "$REMOTE_HOST:.config/output-engine/engine-token" "$TMP" \
  || die "could not copy the engine token from $REMOTE_HOST. Is the engine set up there (node server.js --install) and does 'ssh $REMOTE_HOST' work?"
tr -d '\r\n ' < "$TMP" > "$TMP.clean" && mv "$TMP.clean" "$TMP"
grep -Eq '^[0-9a-f]{64}$' "$TMP" || die "the token on $REMOTE_HOST is not a 64-hex engine token; start the engine there once to write it"
chmod 600 "$TMP"
mv "$TMP" "$TOKEN_FILE"
# the header lives in a 0600 file so the token never shows up in ps
printf 'Authorization: Bearer %s\n' "$(cat "$TOKEN_FILE")" > "$HDR"

# HTTP status of an engine route through the tunnel; 000 when nothing answers
probe() { curl -s -o /dev/null -m 5 -w '%{http_code}' -H "@$HDR" "http://127.0.0.1:$LOCAL_PORT/api/orgs" || true; }

# 2. The tunnel: reuse one that already reaches this engine, else open one (a control socket lets
#    us close exactly that ssh later).
code=$(probe)
if [ "$code" = 200 ]; then
  say "reusing the tunnel already on 127.0.0.1:$LOCAL_PORT"
elif [ "$code" != 000 ]; then
  die "127.0.0.1:$LOCAL_PORT answers but not as $REMOTE_HOST's engine (HTTP $code). Close it or pick another OE_LOCAL_PORT."
else
  ssh -f -N -M -S "$SOCK" -o ExitOnForwardFailure=yes -o ServerAliveInterval=30 \
    -L "127.0.0.1:$LOCAL_PORT:127.0.0.1:$REMOTE_PORT" "$REMOTE_HOST" \
    || die "ssh could not forward 127.0.0.1:$LOCAL_PORT to $REMOTE_HOST:$REMOTE_PORT (port in use? host down?)"
  OPENED=1
  pid=$(ssh -S "$SOCK" -O check "$REMOTE_HOST" 2>&1 | sed -n 's/.*pid=\([0-9]*\).*/\1/p')
  say "tunnel open: 127.0.0.1:$LOCAL_PORT -> $REMOTE_HOST 127.0.0.1:$REMOTE_PORT (ssh pid ${pid:-?})"
  i=0
  while [ "$(probe)" = 000 ] && [ $i -lt 10 ]; do sleep 1; i=$((i + 1)); done
  code=$(probe)
  case "$code" in
    200) ;;
    401) die "the engine on $REMOTE_HOST refused the token it gave us (401); restart it there and retry" ;;
    000) die "the tunnel is up but no engine answers on $REMOTE_HOST:$REMOTE_PORT. On the PC: node server.js --status" ;;
    *) die "the engine on $REMOTE_HOST answered HTTP $code" ;;
  esac
fi

if [ "$MODE" = "--no-app" ]; then
  READY=1
  say "ready: OE_PORT=$LOCAL_PORT OE_TOKEN_FILE=$TOKEN_FILE. Close with: $0 --close"
  exit 0
fi

# 3. The app, pointed at the tunnel. It is single-instance: quit a running local app first, or
#    this launch only shows that one's window.
say "starting the app against $REMOTE_HOST (quit it to close the tunnel)"
export OE_PORT="$LOCAL_PORT" OE_TOKEN_FILE="$TOKEN_FILE"
if [ -n "${OE_APP_CMD:-}" ]; then
  sh -c "$OE_APP_CMD"
else
  [ -d "$ROOT/app/node_modules" ] || die "the app is not installed: (cd \"$ROOT/app\" && npm install)"
  (cd "$ROOT/app" && npm start)
fi
