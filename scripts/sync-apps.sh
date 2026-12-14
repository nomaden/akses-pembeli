#!/usr/bin/env bash
# Salin file aplikasi produk (sumber kebenaran) ke ./apps/ untuk dibundel
# ke dalam serverless function saat deploy ke Vercel.
# File di ./apps/ adalah SALINAN build-time — JANGAN diedit langsung;
# edit selalu file aslinya di folder produk.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SRC_BADAI="$HOME/workspace/studio-prompt-badai-produk/studio-prompt-badai.html"
SRC_SKY="$HOME/workspace/sky-ladder-studio-produk/sky-ladder-studio.html"
mkdir -p "$ROOT/apps"
cp "$SRC_BADAI" "$ROOT/apps/badai.html"
cp "$SRC_SKY" "$ROOT/apps/sky.html"
# Studio Foto Produk = app gratis publik, disalin ke public/ (tanpa gate).
cp "$HOME/workspace/studio-prompt-foto-produk/app-gratis/foto-produk.html" "$ROOT/public/foto-produk.html"
echo "synced:"
ls -la "$ROOT/apps/"
