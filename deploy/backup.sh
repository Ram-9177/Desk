#!/usr/bin/env bash
# Nightly backup of ONE Desk: the database (pg_dump) and the uploaded files (data/uploads).
# Each run keeps a copy on this server for 7 days and, when BACKUP_BUCKET is set in .env, sends one to S3.
#
# Usage (on the server, as the app's user): ./deploy/backup.sh
# Install the nightly run once:              sudo ./deploy/backup.sh --install
#
# .env settings:
#   BACKUP_BUCKET  S3 bucket for the off-server copy (leave out to keep copies on this server only)
#   BACKUP_REGION  its region (default ap-south-1)
#   BACKUP_DIR     where the copies on this server go (default ~/backups)
#
# S3 needs no AWS CLI: curl signs the upload with the server's own role (IMDSv2). The role only needs
# s3:PutObject on the bucket, so the server can add backups but can never read or delete old ones.
#
# Restore the database: pg_restore --clean --if-exists --no-owner -d "$DATABASE_URL" onedesk-YYYY-MM-DD.dump
# Restore the photos:   tar xzf uploads-YYYY-MM-DD.tgz -C data   (from the app folder; it holds uploads/...)
set -euo pipefail
cd "$(dirname "$0")/.."
APP=$(pwd)

if [ "${1:-}" = "--install" ]; then
  owner=$(stat -c %U "$APP")
  home=$(getent passwd "$owner" | cut -d: -f6)
  install -d -m 700 -o "$owner" "$home/backups"
  # 02:15 India time (20:45 UTC), a quiet hour. cron runs in the server's own time zone (Ubuntu's cron has
  # no CRON_TZ), so turn 20:45 UTC into that zone's minute and hour.
  at=$(date -d '20:45 UTC' '+%-M %-H')
  cat > /etc/cron.d/one-desk-backup <<EOF
# ONE Desk nightly backup (deploy/backup.sh), 02:15 IST. Log: $home/backups/backup.log
$at * * * $owner $APP/deploy/backup.sh >> $home/backups/backup.log 2>&1
EOF
  chmod 644 /etc/cron.d/one-desk-backup
  echo "Installed /etc/cron.d/one-desk-backup: daily at 02:15 IST (cron: $at * * *) as $owner"
  exit 0
fi

env_get() { # a setting from .env (quotes taken off); empty when .env or the line is missing
  [ -f .env ] || return 0
  sed -n "s/^$1=//p" .env | tail -1 | sed -e 's/^"\(.*\)"$/\1/' -e "s/^'\(.*\)'$/\1/"
}
DB=${DATABASE_URL:-$(env_get DATABASE_URL)}
BUCKET=${BACKUP_BUCKET:-$(env_get BACKUP_BUCKET)}
REGION=${BACKUP_REGION:-$(env_get BACKUP_REGION)}
REGION=${REGION:-ap-south-1}
DIR=${BACKUP_DIR:-$(env_get BACKUP_DIR)}
DIR=${DIR:-$HOME/backups}
UP=${UPLOAD_DIR:-$(env_get UPLOAD_DIR)}
UP=${UP:-data/uploads}
[ -n "$DB" ] || { echo "No DATABASE_URL in .env" >&2; exit 1; }

umask 077 # the copies hold personal data: only the app's user can read them
mkdir -p "$DIR"
day=$(date -u +%F)
host=$(hostname -s)
dump="$DIR/onedesk-$day.dump"
tgz="$DIR/uploads-$day.tgz"

echo "== $(date -u '+%F %T') backup $day"
pg_dump -Fc --no-owner -f "$dump.part" "$DB"
mv "$dump.part" "$dump"
# a dump that pg_restore cannot list is no backup: fail loudly
pg_restore -l "$dump" > /dev/null
tar czf "$tgz.part" -C "$(dirname "$UP")" "$(basename "$UP")"
mv "$tgz.part" "$tgz"
echo "database $(du -h "$dump" | cut -f1), uploads $(du -h "$tgz" | cut -f1)"

put() { # put <file> <key>: upload to S3, signed with the instance role's temporary keys
  local f=$1 key=$2 tok role creds
  tok=$(curl -sf -m 5 -X PUT -H 'X-aws-ec2-metadata-token-ttl-seconds: 300' http://169.254.169.254/latest/api/token)
  role=$(curl -sf -m 5 -H "X-aws-ec2-metadata-token: $tok" http://169.254.169.254/latest/meta-data/iam/security-credentials/)
  creds=$(curl -sf -m 5 -H "X-aws-ec2-metadata-token: $tok" "http://169.254.169.254/latest/meta-data/iam/security-credentials/$role")
  # keys go to curl on stdin (a config file), never on the command line where ps would show them
  python3 -I -c '
import json, sys
c = json.loads(sys.argv[1])
print("user = \"%s:%s\"" % (c["AccessKeyId"], c["SecretAccessKey"]))
print("header = \"x-amz-security-token: %s\"" % c["Token"])' "$creds" |
    curl -sS -f -m 600 -K - --aws-sigv4 "aws:amz:$REGION:s3" \
      -H "x-amz-content-sha256: $(sha256sum "$f" | cut -d' ' -f1)" \
      -T "$f" "https://$BUCKET.s3.$REGION.amazonaws.com/$key" -o /dev/null
}

if [ -n "$BUCKET" ]; then
  put "$dump" "$host/database/onedesk-$day.dump"
  put "$tgz" "$host/uploads/uploads-$day.tgz"
  echo "sent to s3://$BUCKET/$host/"
else
  echo "BACKUP_BUCKET not set: kept on this server only"
fi

find "$DIR" -maxdepth 1 \( -name 'onedesk-*.dump' -o -name 'uploads-*.tgz' \) -mtime +6 -delete
date -u '+%F %T' > "$DIR/last-ok"
echo "ok"
