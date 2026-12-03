#!/usr/bin/env bash
# Refresh STAGING from LIVE, then add the demo campus (tools/demo-seed.mjs). Live is only read, never changed.
# On the server, as root:  sudo /home/ubuntu/one-desk-staging/deploy/staging-refresh.sh
#
# The copy is cut off from the outside world: no email flow (mail off), no AI / OneDrive / webhook keys, no mailbox
# reading or replying, nothing queued to send, print stations unpaired. Staging's own super admin (its .env) is set up
# again on start; everyone else keeps their live password on staging.
set -euo pipefail
LIVE=${LIVE:-/home/ubuntu/one-desk}
STG=${STG:-/home/ubuntu/one-desk-staging}
[ "$(id -u)" = 0 ] || { echo "Run as root (sudo)" >&2; exit 1; }
grep -q '^PM2_NAME=one-desk-staging' "$STG/.env" || { echo "$STG/.env is not the staging one: stopping" >&2; exit 1; }
cd /tmp

sudo -u ubuntu -H pm2 stop one-desk-staging > /dev/null
sudo -u postgres dropdb --if-exists onedesk_staging
sudo -u postgres createdb -O onedesk_staging onedesk_staging
sudo -u postgres pg_dump -Fc onedesk | sudo -u postgres pg_restore --no-owner --no-acl --role=onedesk_staging -d onedesk_staging
sudo -u postgres psql -q -v ON_ERROR_STOP=1 -d onedesk_staging << 'SQL'
BEGIN;
DELETE FROM app_settings WHERE key IN ('pa_url','pa_key','mail_last_ok_at');           -- the Power Automate email flow
INSERT INTO app_settings(key, value) VALUES ('mail_enabled','0') ON CONFLICT (key) DO UPDATE SET value='0';
UPDATE app_settings SET value='https://staging.desk.smru.edu.in' WHERE key='public_base_url';
UPDATE notifications SET status='staging-copy' WHERE status NOT IN ('sent','logged'); -- nothing waiting goes out
UPDATE mail.integrations SET active=0, secret_enc=NULL;                                 -- AI, OneDrive, webhooks, lead sinks
UPDATE mail.channels SET mode='off', graph_sub_id=NULL, sub_expires_at=NULL;            -- no mailbox reading or replying
DELETE FROM mail.settings WHERE key IN ('graph_client_state','subs_made_with');
DELETE FROM mail.jobs WHERE state IN ('queued','running');
UPDATE tenants SET canteen_print_key_hash=NULL;                                         -- print stations pair with staging afresh
COMMIT;
SQL
mkdir -p "$STG/data/uploads"
rsync -a --delete "$LIVE/data/uploads/" "$STG/data/uploads/"
chown -R ubuntu:ubuntu "$STG/data"

sudo -u ubuntu -H pm2 start one-desk-staging > /dev/null
for _ in $(seq 60); do curl -sf -m 2 http://127.0.0.1:4310/api/health > /dev/null && break; sleep 1; done
q() { sudo -u postgres psql -d "$1" -Atc "$2"; }
echo "copied: $(q onedesk_staging 'select count(*) from users') users, $(q onedesk_staging 'select count(*) from tenants') campuses; email flow keys left on staging: $(q onedesk_staging "select count(*) from app_settings where key in ('pa_url','pa_key')")"
cd "$STG" && sudo -u ubuntu -H node tools/demo-seed.mjs
