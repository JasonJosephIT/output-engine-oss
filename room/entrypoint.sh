#!/bin/bash
# A job room's start command (#39). Runs as root on every boot:
# the container disk is wiped on stop, so everything here is set up again. The job folder lives on the
# campaign volume; Core's state, the agent's home and the keys stay on the container disk, because Core
# refuses agent paths (state, home, /code, /tmp, its cache) that are not all on one filesystem ("agent paths
# must share the monitored filesystem"), /code may not be a symlink, and the volume is a separate FUSE mount.
# So Core's history and the Claude sign-in go with each stop: every run signs in and opens its own session.
# Pod env (rooms.js): CLOUDROOM_TOKEN, OE_JOB, OE_ROOM_TIMEOUT_S, OE_SPEND_LEDGER, OE_VOLUME_ID, OE_DATA_CENTER and the keys as Runpod
# secret refs. Runpod sets RUNPOD_POD_ID and injects runpodctl.
set -euo pipefail
# armed first: a boot step that fails stops this pod (or removes it) instead of a restart loop that
# bills. exec below hands the stop over to watch.mjs.
trap 'runpodctl stop pod "${RUNPOD_POD_ID:-}" || runpodctl remove pod "${RUNPOD_POD_ID:-}"' EXIT
: "${CLOUDROOM_TOKEN:?}" "${OE_JOB:?}" "${RUNPOD_POD_ID:?}"
job=/workspace/jobs/$OE_JOB
home=/home/cloudroom-agent state=/var/lib/cloudroom-state
install -d -o cloudroom-agent -g cloudroom-agent -m 0755 "$job" "$job/runs"
install -d -o cloudroom-agent -g cloudroom-agent -m 0700 "$state" "$home/.claude" "$home/.claude/skills"

# the output-engine skills as the agent's own (each script's ../../../lib resolves through the link)
for d in /opt/oe/plugins/output-engine/skills/*/; do ln -sfn "${d%/}" "$home/.claude/skills/"; done
# Core runs agents with a clean env: what they need comes through Claude's settings instead. A render
# run's one Bash command (room/render-job.mjs) may take the whole run timeout, and needs the volume.
cat > "$home/.claude/settings.json" <<EOF
{ "env": { "OE_KEYS_FILE": "/run/oe/keys.env", "OE_JOB": "$OE_JOB", "OE_SPEND_LEDGER": "${OE_SPEND_LEDGER:-$job/spend.jsonl}",
  "OE_BLENDER_PROFILE": "/opt/blender-mpfb", "BLENDER": "/usr/local/bin/blender",
  "OE_VOLUME_ID": "${OE_VOLUME_ID:-}", "OE_DATA_CENTER": "${OE_DATA_CENTER:-EU-RO-1}",
  "BASH_MAX_TIMEOUT_MS": "$(( ${OE_ROOM_TIMEOUT_S:-10800} * 1000 ))" } }
EOF
chown -h -R cloudroom-agent:cloudroom-agent "$home/.claude"

# the keys the pod got as secrets, for the plugin's scripts (lib/common.mjs reads OE_KEYS_FILE)
install -d -o cloudroom-agent -g cloudroom-agent -m 0700 /run/oe
(umask 077
 for k in OPENROUTER_API_KEY OE_RUNPOD_API_KEY KLING_API_KEY TYPESAFE_API_KEY HIVE_API_KEY ELEVENLABS_API_KEY; do
   if [ -n "${!k:-}" ]; then printf '%s=%s\n' "$k" "${!k}"; fi
 done > /run/oe/keys.env)
chown cloudroom-agent:cloudroom-agent /run/oe/keys.env

# Core in container mode (storage.json from the image), reachable through Runpod's proxy on 9840;
# core.env stays root's 0600 (sandbox-start.sh reads it as root)
(umask 077; cat > /etc/cloudroom/core.env <<EOF
CLOUDROOM_TOKEN=$CLOUDROOM_TOKEN
CLOUDROOM_LISTEN=0.0.0.0:9840
CLOUDROOM_ALLOW_NON_LOOPBACK_HTTP=1
CLOUDROOM_LOCAL_HISTORY=1
CLOUDROOM_STORE=self-hosted
CLOUDROOM_STATE_DIR=$state
CLOUDROOM_ACCOUNT_HOME=$home
EOF
)
/usr/local/lib/cloudroom/sandbox-start.sh &

# stops this pod once the run is done (or idle, or out of time)
OE_JOB_DIR=$job exec node /opt/oe/room/watch.mjs
