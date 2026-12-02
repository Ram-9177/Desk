#!/usr/bin/env bash
# Set up ONE Desk on a fresh Ubuntu EC2 server (new AWS account): swap, Node 24, pm2, PostgreSQL, nginx, HTTPS.
# Run once on the server as the default user (ubuntu), not as root:
#
#   curl -fsSL https://raw.githubusercontent.com/Ram-9177/Desk/main/deploy/setup-server.sh -o setup-server.sh
#   DOMAIN=stmarys-desk.supercxo.ai CERT_EMAIL=you@example.com SUPER_ADMIN_EMAIL=you@example.com bash setup-server.sh
#
# DOMAIN must already point (DNS A record) at this server's Elastic IP, or the HTTPS step is skipped
# (run `sudo certbot --nginx -d $DOMAIN --redirect -m $CERT_EMAIL --agree-tos -n` later).
# Safe to run again: each step skips what is already done. It never overwrites an existing .env.
set -euo pipefail

DOMAIN=${DOMAIN:-stmarys-desk.supercxo.ai}
CERT_EMAIL=${CERT_EMAIL:-}
SUPER_ADMIN_EMAIL=${SUPER_ADMIN_EMAIL:-}
REPO=${REPO:-https://github.com/Ram-9177/Desk.git}
APP_DIR=${APP_DIR:-$HOME/one-desk}

if [ "$(id -u)" = 0 ]; then
  echo "Run this as the normal user (ubuntu), not root: it uses sudo where needed." >&2
  exit 1
fi
step() { printf '\n== %s\n' "$*"; }

step "Packages"
sudo apt-get update -y
sudo DEBIAN_FRONTEND=noninteractive apt-get upgrade -y
sudo DEBIAN_FRONTEND=noninteractive apt-get install -y git curl openssl postgresql nginx certbot python3-certbot-nginx

step "Swap (t3.micro has 1 GB RAM)"
if [ -z "$(swapon --show --noheadings)" ]; then
  sudo fallocate -l 2G /swapfile && sudo chmod 600 /swapfile && sudo mkswap /swapfile && sudo swapon /swapfile
  grep -q '^/swapfile ' /etc/fstab || echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab >/dev/null
else
  echo "already on"
fi

step "Node 24 and pm2"
if ! node --version 2>/dev/null | grep -q '^v24\.'; then
  curl -fsSL https://deb.nodesource.com/setup_24.x -o /tmp/nodesource_setup.sh
  sudo bash /tmp/nodesource_setup.sh
  sudo apt-get install -y nodejs
fi
command -v pm2 >/dev/null || sudo npm install -g pm2
node --version

step "Code in $APP_DIR"
if [ -d "$APP_DIR/.git" ]; then
  git -C "$APP_DIR" pull --ff-only
else
  git clone "$REPO" "$APP_DIR"
fi
cd "$APP_DIR"
npm ci --omit=dev
sha256sum package-lock.json | cut -d' ' -f1 > node_modules/.deployed-lock # deploy.sh then skips an unneeded install

step "Database and .env"
if [ -f .env ]; then
  echo ".env already exists: database and .env left as they are"
else
  DBPW=$(openssl rand -hex 24)
  if sudo -u postgres psql -tAc "SELECT 1 FROM pg_roles WHERE rolname='onedesk'" | grep -q 1; then
    sudo -u postgres psql -qc "ALTER ROLE onedesk PASSWORD '$DBPW'"
  else
    sudo -u postgres psql -qc "CREATE ROLE onedesk LOGIN PASSWORD '$DBPW'"
  fi
  sudo -u postgres psql -tAc "SELECT 1 FROM pg_database WHERE datname='onedesk'" | grep -q 1 ||
    sudo -u postgres psql -qc "CREATE DATABASE onedesk OWNER onedesk"
  cp .env.example .env
  sed -i "s/^JWT_SECRET=.*/JWT_SECRET=$(openssl rand -hex 32)/; s/CHANGE_ME/$DBPW/" .env
  sed -i "s#^PUBLIC_BASE_URL=.*#PUBLIC_BASE_URL=https://$DOMAIN#" .env
  [ -n "$SUPER_ADMIN_EMAIL" ] && sed -i "s/^SUPER_ADMIN_EMAIL=.*/SUPER_ADMIN_EMAIL=$SUPER_ADMIN_EMAIL/" .env
  chmod 600 .env
  echo ".env written (database password and JWT secret generated)"
fi

step "pm2"
if pm2 describe one-desk >/dev/null 2>&1; then
  pm2 restart one-desk
else
  pm2 start ecosystem.config.cjs
fi
pm2 save
sudo env PATH="$PATH" "$(command -v pm2)" startup systemd -u "$USER" --hp "$HOME" >/dev/null
pm2 describe pm2-logrotate >/dev/null 2>&1 || pm2 install pm2-logrotate

step "nginx for $DOMAIN"
sed "s/stmarys-desk\.supercxo\.ai/$DOMAIN/g" deploy/nginx.conf | sudo tee /etc/nginx/sites-available/one-desk >/dev/null
sudo ln -sf /etc/nginx/sites-available/one-desk /etc/nginx/sites-enabled/one-desk
sudo rm -f /etc/nginx/sites-enabled/default
sudo nginx -t && sudo systemctl reload nginx

step "HTTPS"
if sudo test -d "/etc/letsencrypt/live/$DOMAIN"; then
  echo "certificate already there"
elif [ -z "$CERT_EMAIL" ]; then
  echo "Skipped: set CERT_EMAIL and run again, or: sudo certbot --nginx -d $DOMAIN --redirect -m you@example.com --agree-tos -n"
else
  sudo certbot --nginx -d "$DOMAIN" --redirect -m "$CERT_EMAIL" --agree-tos -n ||
    echo "certbot failed: check that the DNS A record for $DOMAIN points at this server, then run this script again"
fi

step "Check"
for _ in $(seq 60); do
  if curl -sf -m 2 http://127.0.0.1:4300/api/version; then
    echo
    echo "ONE Desk is running. Open https://$DOMAIN/#/login"
    echo "Temporary super admin password: pm2 logs one-desk --lines 30 --nostream (look for \"Temporary password\")"
    exit 0
  fi
  sleep 1
done
echo "The app did not answer within 60 s:" >&2
pm2 logs one-desk --err --lines 30 --nostream >&2 || true
exit 1
