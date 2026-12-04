# ONE Desk: include inside each server block (live and staging), before the locations. Copy to /etc/nginx/snippets/one-desk-guard.conf.
# Slow clients are cut off (slow-loris), the nginx version is not shown, and old or odd paths that only attackers ask for
# never reach the app.
server_tokens off;
client_header_timeout 15s;
client_body_timeout 30s;
send_timeout 30s;
keepalive_timeout 30s;
limit_conn od_conn 300;
location ~ /\.(?!well-known) { return 404; }
location ~* \.(php|asp|aspx|jsp|cgi|env|git|sql|bak)$ { return 404; }
