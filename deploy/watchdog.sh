#!/usr/bin/env bash
# ONE Desk watchdog: pm2 restarts the app when it crashes, but not when it hangs (alive, not answering).
# Every minute (cron, /etc/cron.d/one-desk-watchdog) ask each app for /api/version; after 3 failed minutes in a row
# restart it and write a line to /home/ubuntu/backups/watchdog.log. Usage: watchdog.sh <pm2-name> <port>
name=${1:-one-desk}
port=${2:-4300}
state=/tmp/one-desk-watchdog-$name
if curl -fsS -m 10 -o /dev/null "http://127.0.0.1:$port/api/version"; then
  rm -f "$state"
  exit 0
fi
n=$(($(cat "$state" 2>/dev/null || echo 0) + 1))
echo "$n" >"$state"
if [ "$n" -ge 3 ]; then
  echo "$(date -u +'%F %T') $name on port $port not answering for 3 minutes: restarting" >>/home/ubuntu/backups/watchdog.log
  pm2 restart "$name" >/dev/null 2>&1
  rm -f "$state"
fi
