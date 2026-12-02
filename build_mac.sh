#!/usr/bin/env bash
# Builds the macOS app + DMG for Apple silicon and Intel. Run this on a Mac with Node.js 20+.
set -e
npm install
npm run dist:mac
echo "Done. See the dist folder (.dmg and .zip)."
