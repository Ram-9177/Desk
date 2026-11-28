#!/usr/bin/env bash
# Deploy the latest main on the server: pull, install packages, restart, wait until the new code answers.
# Usage (on the server): cd ~/Desk && ./deploy.sh
set -euo pipefail
cd "$(dirname "$0")"

# The global pm2 runs the daemon; an nvm copy earlier in PATH would warn "In-memory PM2 is out-of-date".
PM2=$(command -v /usr/bin/pm2 || command -v pm2)
PORT=$(sed -n 's/^PORT=//p' .env 2>/dev/null | tail -1); PORT=${PORT:-4300}
URL="http://127.0.0.1:$PORT"

before=$(git rev-parse --short HEAD)
git pull --ff-only
after=$(git rev-parse --short HEAD)
echo "Code: $before -> $after"

# Install packages when package-lock.json differs from the last install (a pull alone does not install them,
# and a missing package stops the app from starting: nginx then answers 502).
# The stamp lives in node_modules, so deleting node_modules also forces an install.
lock=$(sha256sum package-lock.json | cut -d' ' -f1)
if [ "$(cat node_modules/.deployed-lock 2>/dev/null)" != "$lock" ]; then
  npm ci --omit=dev
  echo "$lock" > node_modules/.deployed-lock
else
  echo "Packages: unchanged"
fi

"$PM2" restart one-desk >/dev/null

# Wait for the restarted app to report the new commit (database migrations run on start-up).
for _ in $(seq 60); do
  running=$(curl -sf -m 2 "$URL/api/version" | sed -n 's/.*"commit":"\([^"]*\)".*/\1/p' || true)
  if [ "$running" = "$after" ]; then
    echo "Deployed $after: $(git log -1 --format=%s)"
    exit 0
  fi
  sleep 1
done

echo "The app did not come up on $after within 60 s. Recent errors:" >&2
"$PM2" logs one-desk --err --lines 30 --nostream >&2 || true
echo "To roll back: git checkout $before && npm ci --omit=dev && $PM2 restart one-desk" >&2
echo "(then 'git checkout main' before the next ./deploy.sh)" >&2
exit 1
