#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PUBLIC_DIR="$ROOT_DIR/public"
ICON_DIR="$PUBLIC_DIR/icons"

if ! command -v rsvg-convert >/dev/null 2>&1; then
  echo "Error: rsvg-convert is required to rasterize SVG icons." >&2
  exit 1
fi
if ! command -v magick >/dev/null 2>&1; then
  echo "Error: magick (ImageMagick) is required to build favicon.ico." >&2
  exit 1
fi

cp "$ICON_DIR/vesper-icon.svg" "$PUBLIC_DIR/favicon.svg"

# Full-color rounded squircle app icons (transparent outer corners)
for size in 16 32 48 64 128 192 256 512 1024; do
  rsvg-convert -w "$size" -h "$size" "$ICON_DIR/vesper-icon.svg" -o "$ICON_DIR/icon-${size}.png"
done

# Full-bleed maskable PWA & Apple Touch icons
rsvg-convert -w 180 -h 180 "$ICON_DIR/vesper-icon-maskable.svg" -o "$PUBLIC_DIR/apple-touch-icon.png"
rsvg-convert -w 192 -h 192 "$ICON_DIR/vesper-icon-maskable.svg" -o "$ICON_DIR/icon-maskable-192.png"
rsvg-convert -w 512 -h 512 "$ICON_DIR/vesper-icon-maskable.svg" -o "$ICON_DIR/icon-maskable-512.png"

# Transparent standalone mark PNGs
for size in 64 256 512; do
  rsvg-convert -w "$size" -h "$size" "$ICON_DIR/vesper-mark.svg" -o "$ICON_DIR/mark-${size}.png"
done

# Monochrome tray / toolbar PNGs
for size in 16 32 64; do
  rsvg-convert -w "$size" -h "$size" "$ICON_DIR/vesper-mono-light.svg" -o "$ICON_DIR/mono-light-${size}.png"
  rsvg-convert -w "$size" -h "$size" "$ICON_DIR/vesper-mono-dark.svg" -o "$ICON_DIR/mono-dark-${size}.png"
done

# Multi-resolution ICO favicon (16, 32, 48, 64)
magick \
  "$ICON_DIR/icon-16.png" \
  "$ICON_DIR/icon-32.png" \
  "$ICON_DIR/icon-48.png" \
  "$ICON_DIR/icon-64.png" \
  "$PUBLIC_DIR/favicon.ico"

echo "Generated Vesper icon bundle in $ICON_DIR and $PUBLIC_DIR."
