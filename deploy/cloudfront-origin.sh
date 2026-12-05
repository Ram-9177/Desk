#!/usr/bin/env bash
# The live site behind Amazon CloudFront: nginx learns which addresses are CloudFront, so the rate limits see the real
# visitor, and (once switched on) answers 403 to anyone who goes around CloudFront straight to this server.
# Runs as root on the server. Steps and the AWS console side: docs/cloudfront.md.
#
#   sudo deploy/cloudfront-origin.sh install     first time: write the files (open) and add the weekly cron job
#   sudo deploy/cloudfront-origin.sh update      write CloudFront's address list for nginx and reload (cron runs this weekly)
#   sudo deploy/cloudfront-origin.sh new-secret  make the secret CloudFront sends with every request; prints it once
#   sudo deploy/cloudfront-origin.sh enforce     from now on, the live site answers only requests that carry the secret
#   sudo deploy/cloudfront-origin.sh open        undo enforce: the server answers everyone again (rollback)
#   sudo deploy/cloudfront-origin.sh status
#
# Files it writes:
#   /etc/nginx/snippets/one-desk-cloudfront.conf  set_real_ip_from for each CloudFront range (include in the live server block)
#   /etc/nginx/conf.d/one-desk-origin.conf        map: $od_from_cloudfront is 1 for a request nginx should answer
#   /etc/nginx/one-desk-origin-secret             the secret (root only); /etc/nginx/one-desk-origin-enforce marks enforce on
set -euo pipefail
[ "$(id -u)" = 0 ] || { echo "Run as root (sudo)" >&2; exit 1; }

SNIPPET=/etc/nginx/snippets/one-desk-cloudfront.conf
MAP=/etc/nginx/conf.d/one-desk-origin.conf
SECRET=/etc/nginx/one-desk-origin-secret
ENFORCE=/etc/nginx/one-desk-origin-enforce
RANGES_URL=https://ip-ranges.amazonaws.com/ip-ranges.json

# apply <new file> <target> [<new file> <target> ...]: swap all in, test nginx once, put every old file back if it fails
apply() {
  local -a news=() targets=() olds=()
  while [ $# -gt 0 ]; do news+=("$1"); targets+=("$2"); shift 2; done
  local i
  for i in "${!targets[@]}"; do
    olds[i]=''
    [ -f "${targets[i]}" ] && { olds[i]=$(mktemp); cp -p "${targets[i]}" "${olds[i]}"; }
    install -m 644 "${news[i]}" "${targets[i]}"
  done
  chmod 600 "$MAP" 2>/dev/null || true # holds the secret
  if ! nginx -t -q 2>/dev/null; then
    for i in "${!targets[@]}"; do
      if [ -n "${olds[i]}" ]; then cp -p "${olds[i]}" "${targets[i]}"; else rm -f "${targets[i]}"; fi
    done
    nginx -t || true
    echo "nginx refused the change: the old files are back, nothing changed" >&2
    exit 1
  fi
  for i in "${!olds[@]}"; do [ -n "${olds[i]}" ] && rm -f "${olds[i]}"; done
  return 0
}

ranges_file() { # prints a temp file holding the nginx lines for CloudFront's current ranges
  local json tmp
  json=$(curl -sf -m 30 "$RANGES_URL") || { echo "Could not download $RANGES_URL: kept the current list" >&2; exit 1; }
  tmp=$(mktemp)
  # Only CLOUDFRONT_ORIGIN_FACING: the addresses CloudFront uses to reach this server.
  printf '%s' "$json" | python3 -c '
import json, sys, ipaddress
d = json.load(sys.stdin)
nets = [p["ip_prefix"] for p in d["prefixes"] if p["service"] == "CLOUDFRONT_ORIGIN_FACING"]
nets += [p["ipv6_prefix"] for p in d["ipv6_prefixes"] if p["service"] == "CLOUDFRONT_ORIGIN_FACING"]
for n in nets: ipaddress.ip_network(n)  # refuse anything that is not an address range
if len(nets) < 20: sys.exit("only %d CloudFront ranges in the download: not trusting it" % len(nets))
print("# Written by deploy/cloudfront-origin.sh from ip-ranges.amazonaws.com (CLOUDFRONT_ORIGIN_FACING). Do not edit.")
print("# A request from one of these addresses is CloudFront: the visitor is the last address in X-Forwarded-For")
print("# that is not CloudFront, so a visitor cannot fake their address by sending their own X-Forwarded-For.")
for n in sorted(set(nets)): print("set_real_ip_from %s;" % n)
print("real_ip_header X-Forwarded-For;")
print("real_ip_recursive on;")
' > "$tmp" || { rm -f "$tmp"; exit 1; }
  echo "$tmp"
}

map_file() { # prints a temp file holding the map for the current enforce state
  local tmp
  tmp=$(mktemp)
  {
    echo "# Written by deploy/cloudfront-origin.sh. Do not edit: run it with enforce or open instead."
    if [ -f "$ENFORCE" ] && [ -s "$SECRET" ]; then
      echo "# Enforce on: only requests carrying CloudFront's secret header are answered on the live site."
      echo "map \$http_x_origin_verify \$od_from_cloudfront { default 0; \"~^$(cat "$SECRET")\$\" 1; }" # a pattern: the map table only fits short keys
    else
      echo "# Open: every request is answered (enforce is off)."
      echo "map \$http_x_origin_verify \$od_from_cloudfront { default 1; }"
    fi
  } > "$tmp"
  chmod 600 "$tmp"
  echo "$tmp"
}

# write_map: apply the map (and the ranges too if they were never written), then reload
write_map() {
  local m r
  m=$(map_file)
  if [ -s "$SNIPPET" ]; then apply "$m" "$MAP"; else r=$(ranges_file); apply "$r" "$SNIPPET" "$m" "$MAP"; rm -f "$r"; fi
  rm -f "$m"
  systemctl reload nginx
}

case "${1:-update}" in
  install)
    "$0" update
    echo "17 3 * * 1 root $(realpath "$0") update >> /var/log/one-desk-cloudfront.log 2>&1" > /etc/cron.d/one-desk-cloudfront
    echo "Weekly refresh: /etc/cron.d/one-desk-cloudfront (Mondays 03:17 server time; log /var/log/one-desk-cloudfront.log)"
    ;;
  update)
    r=$(ranges_file)
    m=$(map_file)
    if cmp -s "$r" "$SNIPPET" && cmp -s "$m" "$MAP"; then
      echo "CloudFront ranges: unchanged"
    else
      apply "$r" "$SNIPPET" "$m" "$MAP"
      systemctl reload nginx
      echo "CloudFront ranges: $(grep -c '^set_real_ip_from' "$SNIPPET") written; nginx reloaded"
    fi
    rm -f "$r" "$m"
    ;;
  new-secret)
    [ -s "$SECRET" ] && [ "${2:-}" != --replace ] && {
      echo "A secret already exists. To make a new one (CloudFront must then get the new one too): $0 new-secret --replace" >&2
      exit 1
    }
    umask 077
    openssl rand -hex 32 > "$SECRET"
    echo "Paste this into CloudFront as the value of the origin custom header X-Origin-Verify (docs/cloudfront.md):"
    echo
    cat "$SECRET"
    echo
    if [ -f "$ENFORCE" ]; then write_map; echo "Enforce is on and now expects the new secret."; fi
    ;;
  enforce)
    [ -s "$SECRET" ] || { echo "No secret yet: run $0 new-secret first" >&2; exit 1; }
    [ -s "$SNIPPET" ] || { echo "No CloudFront ranges yet: run $0 update first" >&2; exit 1; }
    touch "$ENFORCE"
    trap 'rm -f "$ENFORCE"' EXIT # nginx refused it: enforce stays off
    write_map
    trap - EXIT
    echo "Enforce on: the live site now answers only through CloudFront. Undo with: $0 open"
    ;;
  open)
    rm -f "$ENFORCE"
    write_map
    echo "Open: the server answers everyone again."
    ;;
  status)
    echo "CloudFront ranges: $(grep -c '^set_real_ip_from' "$SNIPPET" 2>/dev/null || echo none)"
    echo "Secret: $([ -s "$SECRET" ] && echo set || echo none)"
    echo "Enforce: $([ -f "$ENFORCE" ] && echo on || echo off)"
    ;;
  *)
    sed -n '2,16p' "$0" >&2
    exit 1
    ;;
esac
