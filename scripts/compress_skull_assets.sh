#!/bin/bash
set -euo pipefail

# -----------------------------------------------------------------------------
# Asset Compression Script for Abliterated Skull / ASCII-Magic Visuals
# Compresses:
#   1. ascii-magic-2.gif (198 MB -> ~2 MB committable GIF)
#   2. ascii-magic-2.webp (198 MB -> ~650 KB animated WebP)
#   3. Static Skull image -> ascii-magic-skull.webp (~45 KB) & .png (~120 KB)
# -----------------------------------------------------------------------------

FFMPEG="/opt/homebrew/bin/ffmpeg"
if ! command -v "$FFMPEG" &>/dev/null; then
  FFMPEG="ffmpeg"
fi

SRC_GIF="/Users/adminuser/Downloads/ascii-magic-2.gif"
SRC_STATIC="/Users/adminuser/.gemini/antigravity-ide/brain/798e09b5-d409-4d1e-b59f-e525c16db435/.user_uploaded/media_1789184611591.jpg"
DST_DIR="/Users/adminuser/abliterated/public"

mkdir -p "$DST_DIR"

echo "========================================================"
echo "⚡ ABLITERATED SKULL ASSET COMPRESSOR"
echo "========================================================"

# 1. Compress Animated GIF
if [ -f "$SRC_GIF" ]; then
  echo "--> [1/4] Compressing GIF backdrop: $SRC_GIF"
  # Remove symlink if present so we write a real committable file
  if [ -L "$DST_DIR/ascii-magic-2.gif" ]; then
    rm -f "$DST_DIR/ascii-magic-2.gif"
  fi

  "$FFMPEG" -y -i "$SRC_GIF" \
    -vf "fps=16,scale=600:-1:flags=lanczos,split[s0][s1];[s0]palettegen=max_colors=128:reserve_transparent=0[p];[s1][p]paletteuse=dither=bayer:bayer_scale=3" \
    "$DST_DIR/ascii-magic-2.gif"

  GIF_SZ=$(ls -lh "$DST_DIR/ascii-magic-2.gif" | awk '{print $5}')
  echo "    ✓ Generated $DST_DIR/ascii-magic-2.gif ($GIF_SZ)"

  # 2. Generate Animated WebP (even smaller and higher fidelity)
  echo "--> [2/4] Generating Animated WebP: $DST_DIR/ascii-magic-2.webp"
  "$FFMPEG" -y -i "$SRC_GIF" \
    -vf "fps=20,scale=720:-1:flags=lanczos" \
    -vcodec libwebp -lossless 0 -compression_level 6 -q:v 70 -loop 0 \
    "$DST_DIR/ascii-magic-2.webp"

  WEBP_SZ=$(ls -lh "$DST_DIR/ascii-magic-2.webp" | awk '{print $5}')
  echo "    ✓ Generated $DST_DIR/ascii-magic-2.webp ($WEBP_SZ)"
else
  echo "⚠️ Source GIF not found at $SRC_GIF, skipping animation."
fi

# 3. Compress Static Skull Image
if [ -f "$SRC_STATIC" ]; then
  echo "--> [3/4] Compressing Static Skull WebP: $DST_DIR/ascii-magic-skull.webp"
  "$FFMPEG" -y -i "$SRC_STATIC" \
    -vf "scale=800:-1:flags=lanczos" -quality 82 \
    "$DST_DIR/ascii-magic-skull.webp"

  S_WEBP_SZ=$(ls -lh "$DST_DIR/ascii-magic-skull.webp" | awk '{print $5}')
  echo "    ✓ Generated $DST_DIR/ascii-magic-skull.webp ($S_WEBP_SZ)"

  echo "--> [4/4] Compressing Static Skull PNG: $DST_DIR/ascii-magic-skull.png"
  "$FFMPEG" -y -i "$SRC_STATIC" \
    -vf "scale=800:-1:flags=lanczos" \
    "$DST_DIR/ascii-magic-skull.png"

  S_PNG_SZ=$(ls -lh "$DST_DIR/ascii-magic-skull.png" | awk '{print $5}')
  echo "    ✓ Generated $DST_DIR/ascii-magic-skull.png ($S_PNG_SZ)"
else
  echo "⚠️ Static source not found at $SRC_STATIC, skipping static compression."
fi

echo "========================================================"
echo "✅ Done! All assets generated and ready for git commit."
echo "========================================================"
ls -lh "$DST_DIR"/ascii-magic*
