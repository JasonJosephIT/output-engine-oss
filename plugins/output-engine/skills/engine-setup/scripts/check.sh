#!/bin/sh
# Output Engine readiness check. Prints no secret: only whether each key name has a value.
# Usage: check.sh [project-dir]   (reads nodetool_url and mirofish_url from engine.json; Open Design is found
# by the bridge script, since its daemon listens on a random port)
dir=${1:-.}
keys="$HOME/.config/output-engine/keys.env"

field() { # field <name> <default>: a string value from engine.json, else the default
  v=""
  [ -f "$dir/engine.json" ] && v=$(sed -n "s/.*\"$1\"[[:space:]]*:[[:space:]]*\"\([^\"]*\)\".*/\1/p" "$dir/engine.json" | head -n 1)
  printf '%s' "${v:-$2}"
}
up() { # any HTTP answer counts as up
  code=$(curl -s -m 3 -o /dev/null -w '%{http_code}' "$1" 2>/dev/null)
  if [ -n "$code" ] && [ "$code" != "000" ]; then echo "up (HTTP $code)"; else echo "down"; fi
}

nodetool=$(field nodetool_url http://127.0.0.1:7777)
od_script="$(cd "$(dirname "$0")/../.." && pwd)/open-design-bridge/scripts/opendesign.mjs"
od=$(cd "$dir" && node "$od_script" health 2>/dev/null | sed -n 's/.*"url": "\([^"]*\)".*/\1/p')
mirofish=$(field mirofish_url http://127.0.0.1:5001)

echo "| Item | State |"
echo "|---|---|"
if [ -f "$keys" ]; then
  mode=$(stat -f %Lp "$keys" 2>/dev/null || stat -c %a "$keys" 2>/dev/null)
  if [ "$mode" = "600" ]; then echo "| keys.env | present, mode 600 |"
  else echo "| keys.env | present, mode $mode (should be 600: chmod 600 $keys) |"; fi
  for k in OPENROUTER_API_KEY ELEVENLABS_API_KEY HIVE_API_KEY TYPESAFE_API_KEY COMFY_CLOUD_API_KEY; do
    if grep -Eq "^[[:space:]]*(export[[:space:]]+)?$k=[\"']?[^\"'[:space:]]" "$keys"; then s=set; else s=missing; fi
    echo "| $k | $s |"
  done
else
  echo "| keys.env | missing ($keys) |"
  for k in OPENROUTER_API_KEY ELEVENLABS_API_KEY HIVE_API_KEY TYPESAFE_API_KEY COMFY_CLOUD_API_KEY; do echo "| $k | missing |"; done
fi
echo "| NodeTool $nodetool | $(up "$nodetool/health") |"
if [ -n "$od" ]; then echo "| Open Design daemon $od | up |"; else echo "| Open Design daemon | down (\`opendesign.mjs start\` opens the app in the background) |"; fi
echo "| MiroFish $mirofish | $(up "$mirofish/health") |"
sculta_bin="${SCULTA:-sculta}"
if command -v "$sculta_bin" >/dev/null 2>&1; then
  echo "| Sculta CLI | $("$sculta_bin" --version 2>/dev/null | head -n 1) |"
else
  echo "| Sculta CLI | missing (\`npm install -g sculta-3d\`) |"
fi
