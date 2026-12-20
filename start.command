#!/bin/bash
cd "$(dirname "$0")"

if ! command -v node >/dev/null 2>&1; then
  echo ""
  echo "Node.js is not installed yet."
  echo "Download the free LTS installer from: https://nodejs.org"
  echo ""
  read -p "Press Enter to close..."
  exit 1
fi

ROOM_PORT=3456
if [ -f ".env" ]; then
  P=$(grep -E '^PORT=' .env | head -n 1 | cut -d'=' -f2 | tr -d '[:space:]')
  if [ -n "$P" ]; then ROOM_PORT="$P"; fi
fi

echo ""
echo "Starting your private CodedAI Room on http://localhost:$ROOM_PORT ..."
echo "Keep this window open while chatting. Close it when you're done."
echo ""

node src/server.mjs --open
