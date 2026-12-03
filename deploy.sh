#!/usr/bin/env bash
# Deploy the latest code of this copy's branch (main for live, staging for staging): pull, install packages, restart, wait until it answers.
# Usage (on the server): cd ~/one-desk && ./deploy.sh   (staging: cd ~/one-desk-staging && ./deploy.sh)
set -euo pipefail
cd "$(dirname "$0")"

# The global pm2 runs the daemon; an nvm copy earlier in PATH would warn "In-memory PM2 is out-of-date".
PM2=$(command -v /usr/bin/pm2 || command -v pm2)
PORT=$(sed -n 's/^PORT=//p' .env 2>/dev/null | tail -1); PORT=${PORT:-4300}
# the pm2 process of this copy: one-desk (live) or, for a staging copy on the same server, PM2_NAME in its .env
APP=$(sed -n 's/^PM2_NAME=//p' .env 2>/dev/null | tail -1); APP=${APP:-one-desk}
URL="http://127.0.0.1:$PORT"

before=$(git rev-parse --short HEAD)
branch=$(git rev-parse --abbrev-ref HEAD) # main for live, staging for the staging copy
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

"$PM2" restart "$APP" >/dev/null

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
"$PM2" logs "$APP" --err --lines 30 --nostream >&2 || true
echo "To roll back: git checkout $before && npm ci --omit=dev && $PM2 restart $APP" >&2
echo "(then 'git checkout $branch' before the next ./deploy.sh)" >&2
exit 1
