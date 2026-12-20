#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
arch="${1:-$(rustc -vV | sed -n 's/^host: //p')}"
case "$arch" in arm64|aarch64-apple-darwin) arch=aarch64-apple-darwin;; x64|x86_64-apple-darwin) arch=x86_64-apple-darwin;; *) exit 2;; esac
rustup target add "$arch"
npm ci --no-audit --no-fund
npm run desktop -- --target "$arch" --bundles app,dmg
