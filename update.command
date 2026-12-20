#!/bin/bash
cd "$(dirname "$0")"

if ! command -v node >/dev/null 2>&1; then
  echo ""
  echo "Node.js is not installed yet. Download it from: https://nodejs.org"
  echo ""
  read -p "Press Enter to close..."
  exit 1
fi

node src/update.mjs
read -p "Press Enter to close..."
