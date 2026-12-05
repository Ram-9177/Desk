# CloudFront in front of desk.smru.edu.in

Every visit to **desk.smru.edu.in** goes to Amazon CloudFront first, and CloudFront passes it on to the server
(`one-desk-mumbai`, Elastic IP `13.205.127.184`). Staging (`staging.desk.smru.edu.in`) keeps going straight to the server.

What this gives:

- Floods and junk traffic hit AWS's edge, not our one server (AWS Shield Standard comes free with CloudFront).
- HTTPS is finished close to the visitor; HTTP/3 for phones on weak networks.
- Once it is switched on, nobody can go around CloudFront to the server: the live site answers 403 to any request
  that does not carry CloudFront's secret header.

What it does **not** do: cache pages. Every request still reaches the app (cache policy `CachingDisabled`), so nobody
can ever be shown someone else's page, and a deploy shows up at once. Caching photos and styles can come later.

## How the server tells visitors apart

Behind CloudFront every request arrives from a CloudFront address. Without a fix, the rate limits on sign-in, canteen
codes, the bot and public forms would count the whole campus as one visitor, and they would lock each other out.

`deploy/cloudfront-origin.sh` writes AWS's list of CloudFront addresses (`CLOUDFRONT_ORIGIN_FACING`, about 90 ranges)
into nginx. When a request comes from one of them, nginx takes the visitor's address from `X-Forwarded-For`, reading from
the right and skipping CloudFront, so a visitor who sends their own made-up `X-Forwarded-For` gets nowhere. A request from
anywhere else keeps its own address. The app needs no change: it already trusts nginx (`TRUST_PROXY=loopback`).
Cron refreshes the list every Monday; if the download fails or looks wrong, the old list stays.

The secret header (`X-Origin-Verify`) is the lock. The server cannot simply block everyone but CloudFront in the AWS
firewall, because staging shares the server and must stay reachable.

## Order of work

Do it in this order. Until step 6, nothing changes for users, and every step can be undone.

### 1. On the server: prepare nginx (no effect yet)

```bash
cd ~/one-desk && ./deploy/backup.sh
```

```bash
sudo ~/one-desk/deploy/cloudfront-origin.sh install
```

Then add these lines to the **HTTPS** server block of the live site in `/etc/nginx/sites-available/one-desk` (the block with
`server_name desk.smru.edu.in` and `listen 443 ssl`), just after `include snippets/one-desk-guard.conf;`:

```nginx
    include snippets/one-desk-cloudfront.conf;
    if ($od_from_cloudfront = 0) {
        return 403;
    }
```

```bash
sudo nginx -t && sudo systemctl reload nginx
```

The lock starts **open**, so the site works exactly as before.

### 2. On the server: make the secret

```bash
sudo ~/one-desk/deploy/cloudfront-origin.sh new-secret
```

It prints a 64-character value. Keep it on screen for step 4. Don't put it in chat, email or the repository. It stays only
in `/etc/nginx/one-desk-origin-secret` (root only) and in CloudFront.

### 3. AWS console: the certificate (region **N. Virginia, us-east-1**, which CloudFront requires)

Certificate Manager → Request → Public certificate → domain `desk.smru.edu.in` → DNS validation → Request.
Add the CNAME record it shows at the DNS provider for smru.edu.in. Wait until it says **Issued** (usually minutes).

While at the DNS provider, lower the TTL of the `desk.smru.edu.in` record to 300 seconds, so step 8 (and an undo) takes
effect quickly.

### 4. AWS console: the distribution

CloudFront → Create distribution:

| Setting                  | Value                                                                                     |
| ------------------------ | ----------------------------------------------------------------------------------------- |
| Origin domain            | `ec2-13-205-127-184.ap-south-1.compute.amazonaws.com` (the server's own AWS name)         |
| Protocol                 | **Match viewer**, HTTP port 80, HTTPS port 443, minimum origin SSL TLSv1.2                |
| Add custom header        | Name `X-Origin-Verify`, value: the secret from step 2                                     |
| Response timeout         | 60 seconds (nginx allows 60; reports and AI summaries can take a while)                   |
| Viewer protocol policy   | **HTTP and HTTPS** (nginx already sends http to https, and certbot renewals need port 80) |
| Allowed HTTP methods     | GET, HEAD, OPTIONS, PUT, POST, PATCH, DELETE                                              |
| Cache policy             | **CachingDisabled**                                                                       |
| Origin request policy    | **AllViewer** (passes on the host name, cookies, headers and query strings)               |
| Response headers policy  | none (the app sets its own)                                                               |
| Web Application Firewall | Do not enable for now (it costs extra; can be added later)                                |
| Price class              | North America, Europe, Asia, Middle East and Africa (includes India)                      |
| Alternate domain name    | `desk.smru.edu.in`                                                                        |
| Custom SSL certificate   | the one from step 3                                                                       |
| Supported HTTP versions  | HTTP/2 and HTTP/3                                                                         |
| IPv6                     | On                                                                                        |

Create it and wait until **Last modified** shows a date instead of "Deploying". Note its address, `dxxxxxxxx.cloudfront.net`.

Also set a billing alarm now (Billing → Budgets → a monthly budget with an email alert), if there isn't one already.

### 5. Test it before anyone uses it

From your own computer, send `desk.smru.edu.in` to CloudFront for one request only, without touching DNS:

```bash
curl -sI --resolve desk.smru.edu.in:443:$(dig +short dxxxxxxxx.cloudfront.net | head -1) https://desk.smru.edu.in/
```

Expect `HTTP/2 200` and a `via: ... CloudFront` line. A 502 or 504 means CloudFront cannot reach the server: check the origin
domain and protocol in step 4.

### 6. DNS: switch desk.smru.edu.in to CloudFront

At the DNS provider for smru.edu.in, replace the `A 13.205.127.184` record for `desk` with
`CNAME dxxxxxxxx.cloudfront.net`. Leave `staging.desk` alone.

### 7. Check it live

- Open https://desk.smru.edu.in, sign in, raise a ticket with a photo, open the canteen menu.
- `curl -sI https://desk.smru.edu.in/ | grep -i via` shows CloudFront.
- On the server, `sudo tail -f /var/log/nginx/access.log`: new lines show visitors' own addresses, not CloudFront ones.

### 8. Lock the server

Once the old DNS answer has run out (wait an hour after step 6):

```bash
sudo ~/one-desk/deploy/cloudfront-origin.sh enforce
```

Check that going around CloudFront is refused:

```bash
curl -sI --resolve desk.smru.edu.in:443:13.205.127.184 https://desk.smru.edu.in/ | head -1
```

Expect `HTTP/2 403`. Staging still opens normally.

## Undo

- Lock only: `sudo ~/one-desk/deploy/cloudfront-origin.sh open`. The server answers everyone again, at once.
- Everything: point the `desk` DNS record back to `A 13.205.127.184`, then run `open` as above. Then disable the
  distribution in CloudFront.

## Later

- **New secret** (if it may have leaked): `sudo ~/one-desk/deploy/cloudfront-origin.sh new-secret --replace`, then paste
  it into the distribution's origin header right away. Until CloudFront has the new one, the live site answers 403.
- **Status**: `sudo ~/one-desk/deploy/cloudfront-origin.sh status`. The weekly refresh logs to
  `/var/log/one-desk-cloudfront.log`.
- **Certificates**: CloudFront's certificate (step 3) renews itself. The server's certbot certificate still renews over
  port 80 through CloudFront and is still needed, because CloudFront checks it when it connects.
- **New server** (see `docs/restore.md`): after the restore, redo step 1, set the same secret
  (`new-secret --replace`, then update CloudFront), point the distribution's origin at the new server's AWS name, and
  run `enforce`.
