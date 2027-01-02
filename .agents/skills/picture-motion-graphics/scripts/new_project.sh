#!/usr/bin/env bash
# Scaffold a new picture-motion-graphics project and copy supplied pictures into assets/.
# Usage: bash new_project.sh <target-dir> [img1 img2 ...]
set -euo pipefail

if [ $# -lt 1 ]; then
  echo "Usage: bash new_project.sh <target-dir> [image1 image2 ...]" >&2
  exit 1
fi

DEST="$1"
shift

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
SKILL_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
TPL="$SKILL_DIR/templates/motion-scene"

if [ ! -d "$TPL" ]; then
  echo "Template not found: $TPL" >&2
  exit 1
fi

mkdir -p "$DEST/assets" "$DEST/review" "$DEST/renders"
cp -f "$TPL/index.html" "$DEST/index.html"
cp -f "$TPL/engine.js" "$DEST/engine.js"
if [ ! -f "$DEST/scenes.json" ]; then
  cp -f "$TPL/scenes.json" "$DEST/scenes.json"
fi

idx=1
for img in "$@"; do
  if [ -f "$img" ]; then
    base="$(basename "$img")"
    # Keep original basename (sanitizing spaces) for clarity
    clean="$(echo "$base" | tr ' ' '_')"
    cp -f "$img" "$DEST/assets/$clean"
    echo "staged: assets/$clean"
    idx=$((idx + 1))
  else
    echo "warning: image not found: $img" >&2
  fi
done

echo "Project created at: $DEST"
