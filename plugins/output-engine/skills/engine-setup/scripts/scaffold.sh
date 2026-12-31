#!/bin/sh
# Scaffold an Output Engine project folder. Never overwrites engine.json or brief.md.
# Usage: scaffold.sh <project-dir> <campaign name>
set -eu
dir=${1:?usage: scaffold.sh <project-dir> <campaign name>}
name=${2:?usage: scaffold.sh <project-dir> <campaign name>}

found=""
for f in engine.json brief.md; do [ -e "$dir/$f" ] && found="$found $f"; done
if [ -n "$found" ]; then
  echo "ALREADY SET UP: $dir has$found; nothing written."
  exit 3
fi

slug=$(printf '%s' "$name" | tr '[:upper:]' '[:lower:]' | sed 's/[^a-z0-9][^a-z0-9]*/-/g; s/^-//; s/-$//')
[ -n "$slug" ] || { echo "cannot make a slug from the name" >&2; exit 2; }
json_name=$(printf '%s' "$name" | sed 's/\\/\\\\/g; s/"/\\"/g')
created=$(date -u +%Y-%m-%dT%H:%M:%SZ)

for d in records characters assets settings uploads generated stress-tests; do
  mkdir -p "$dir/$d"
  [ -e "$dir/$d/.gitkeep" ] || : > "$dir/$d/.gitkeep"
done

cat > "$dir/engine.json" <<JSON
{
  "name": "$json_name",
  "slug": "$slug",
  "created": "$created",
  "nodetool_url": "http://127.0.0.1:7777",
  "open_design_daemon": "",
  "mirofish_url": "http://127.0.0.1:5001",
  "keys_file": "~/.config/output-engine/keys.env"
}
JSON
echo "created $dir/engine.json (slug $slug) and folders: records characters assets settings uploads generated stress-tests"
