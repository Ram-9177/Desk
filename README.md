# ONE Desk

Service desk for the St. Mary's Group campuses. Requestors raise and track tickets without logging in; service providers work the tickets within a working-hours SLA; admins set up campuses, services, people and emails.

- **Requestors**: raise a ticket (email required), service-specific questions (Location: Block · Floor · Room; Student: Branch · Student ID · Department), photos, track with the link in any email about the ticket (or by ticket number), add notes, ask to reopen within 7 days.
- **Service providers**: ticket cards, hold / resume / close / reject / transfer with notes, SLA clock on working hours (09:00–17:00, Mon–Sat by default), hold reasons with their own limits, points.
- **Admins**: campuses, services with form types and question builder, people (add, reset password, deactivate), SLA & points, attention list, reports, audit log.
- **Tele-callers (Leads)**: enquiries from the campus WhatsApp bot (and old ones from a CSV export) on a To call list. Call, WhatsApp, log how it went and the next call; reports per tele-caller. See [Leads from the WhatsApp bot](#leads-from-the-whatsapp-bot-tele-callers).
- **Appointments (OAMS)**: the Executive appointments app ([stmarys-oams.supercxo.ai](https://stmarys-oams.supercxo.ai)) as an item in the desk navbar. Off for every campus until the super admin turns it on (Tenants → Features); then shown to the super admin and to campus admins whose _Appointments_ feature is on (People → Edit → Features), never to providers. It opens OAMS in a new tab, where people sign in with their OAMS account; what they can do there is set on each Executive's desk in OAMS (Access page). The address is `OAMS_URL` in `public/shared.js`.
- **Email**: sent through a Power Automate HTTP flow from the Digital Services mailbox, with an editable template for each step (progress tracker, ticket details, the latest updates as one joined timeline).

Stack: Node.js 24, Express, PostgreSQL (`pg`), plain JavaScript front end. The database holds everything except uploaded photos, which live in `data/uploads/`. Photos are kept as JPEG, PNG, GIF or WebP so every browser and email app shows them: the app shrinks photos to JPEG (at most 1920 px) on the phone before upload, and the server turns HEIC photos (iPhone and many Android cameras) into JPEG with `heic-decode`, which needs nothing installed on the server. The schema is created automatically on start.

## Code layout

```
server.js                 start here: one line that loads src/server.ts (pm2, npm start, deploy.sh and the tests all run it)
src/                      TypeScript, run as it is by Node (no build step); `npm run typecheck` checks it
  server.ts               loads the parts below in order, mounts the API, runs start-up and shutdown
  core/                   what every route needs
    app.ts                  settings, the Express app, security headers, uploads
    http.ts, auth.ts        errors and the every-minute job runner; sessions, roles, tenant scope, rate limits
    notify.ts, sign-in.ts   the email/notification outbox; sign-in and the staff router (S)
    version.ts              the running and checked-out commit
  desk/                   the service desk: ticket-kit.ts (shared ticket helpers), create-ticket, duplicates,
                          tickets, ticket-actions, reminders, reply-phrases, public (portal), notices, reports,
                          fair (Fair Score), brief (morning brief), escalation, intake, bot-public, bot-staff
  admin/                  tenants, users, services (teams), sla, email page, group report, provision (campus files)
  db.ts                   the PostgreSQL connection and the whole schema (created and updated on start)
  lib/                    shared helpers, no routes of their own
    netguard.ts             outbound requests only to the internet (never this server or the cloud metadata)
    images.ts               photo checks and shrinking; heic-worker.ts turns iPhone HEIC into JPEG in a worker
    xlsx-worker.ts          reads uploaded spreadsheets in a small, time-limited worker
    mailer.ts               email out through the Power Automate flow; templates; delivery log
    polish.ts, typos.json   tidies public replies (prepared corrections only, nothing leaves the server)
    merge.ts                same-day duplicate reports;  sla.ts  working hours and due times;  chart.ts  report charts
  modules/                each feature, wired from src/server.ts with one call. Every feature folder has the same shape:
                          <name>.js (entry: registers the parts in order), core.ts (its tables and rules), ctx.ts (the
                          app's routers and helpers, handed in once), then one file per area of routes
    canteen/                receipts, access, kit, student, setup, menu, menu-upload, day, orders, counter, printers,
                            kitchen, inventory (+ categories, sheets, upload), reports
    mail/                   the shared-mailbox desk: graph, access, sla, ai-call, ai-spend, ingest, send, jobs, threads,
                            settings, hr, attachments, backup, apps, onedrive …; its pure rules in mail-logic.ts
    leads/                  WhatsApp-bot enquiries for tele-callers, on the new stack (TypeScript, Knex, Zod): core,
                            reading (what bots send), schemas, access, intake-link, setup, lists, reports
    accounts/               the voucher book (the old St. Mary's Voucher System), the first part on the new stack
                            (TypeScript, Knex, Zod, Redis; see CONTRIBUTING): db, cache, schemas, access, setup,
                            vouchers, vendors, reports
    food/                   mess feedback and complaints: student, kitchen, scheduled
public/                   the browser app: plain JavaScript modules, no build step
  app.js                  start file: loads the parts below in order, then starts the router
  ui/                     base.js (esc, toast, the page), components.js (pills, dialogs, forms), nav.js (rail, tabs)
  screens/                the screens still in plain JS: services, users, reports, tenants, sla, email, notices, bot,
                          staff (the shell), public pages, food (public) …
  router.js               which screen a #/ address opens
  (canteen)               React: the desk is web/canteen/, the student side web/cafeteria/
  (mail)                  React: the Mail desk is web/mail/
  (desk)                  React: the ticket desk (Home, a ticket, new ticket, Attention) is web/desk/
  react.js                mounts a React screen set (apps/<name>-app.js) inside the page; takes it down on the next page
  shared.js               rules shared with the server (features, statuses, meals, emoji)
  accounts.js, leads.js   load the Accounts and Leads screens (React, built from web/ into apps/)
web/                      screens on the new stack (React 19, Vite, Tailwind 4, TanStack Query, React Router 7)
  styles/                 the CSS, one file per area, numbered in load order; the server sends them joined as /styles.css
test/                     end-to-end suites (each starts the app on a throwaway database): npm test, test:mail, test:campuses, test:print, test:net
  e2e.mjs, e2e/           npm test: core.mjs (database, server, harness), then the numbered parts, run in order
tools/                    add-super-admin.js, print-agent.mjs (canteen printers), demo-seed.mjs (staging), build-typos.mjs, formatting
deploy/                   server set-up, nginx (live and staging), backups, staging refresh
provision/, samples/      campus data applied on start; the sample canteen menu
docs/                     longer write-ups (mail desk)
```

A new feature goes in `src/modules/<name>/` (same shape as the others) and its screens in `public/<name>.js` (or a
folder of the same name). Shared code that has no routes goes in `src/lib/`. See CONTRIBUTING.md for where a change goes.

## Run locally

Needs Node 24 and a local Postgres (e.g. `brew install postgresql@17 && brew services start postgresql@17`).

```bash
npm install
createdb onedesk
cp .env.example .env      # DATABASE_URL=postgres://localhost/onedesk, SUPER_ADMIN_EMAIL / SUPER_ADMIN_PASSWORD; leave NODE_ENV and HOST empty locally
npm start                 # http://localhost:4300
```

On the first start the server creates the super admin from `SUPER_ADMIN_EMAIL` (and, if given, `SUPER_ADMIN_PASSWORD` as its temporary password; otherwise one is generated, emailed and written to the log). The first sign-in chooses the real password. Remove those two lines from `.env` afterwards. (`npm run add-super-admin` does the same without starting the server, and prints the temporary password; the older `npm run create-admin` runs it too.)

## Deploy (https://stmarys-desk.supercxo.ai)

AWS EC2 t3.micro, Ubuntu 26.04: **nginx** (HTTPS via Let's Encrypt) → **pm2** (one Node process) → **PostgreSQL** on the same box.

### Quick setup on a new AWS account

1. In the new account, launch the EC2 instance as in step 1 below (Ubuntu, 20 GB disk, Elastic IP, security group, DNS `A` record).
2. SSH in as `ubuntu` and run the setup script. It does steps 2–5 for you and can be run again safely:

   ```bash
   curl -fsSL https://raw.githubusercontent.com/Ram-9177/Desk/main/deploy/setup-server.sh -o setup-server.sh
   DOMAIN=stmarys-desk.supercxo.ai CERT_EMAIL=you@example.com SUPER_ADMIN_EMAIL=you@example.com bash setup-server.sh
   ```

3. **Deploy on every push to `main`** (optional): in GitHub → Settings → Secrets and variables → Actions, add `AWS_HOST` (the Elastic IP) and `AWS_SSH_KEY` (the whole `.pem` file of the instance's key pair). The _Deploy to AWS_ workflow then runs `./deploy.sh` on the server after each push (or by hand from the Actions tab). Port 22 must be reachable from GitHub Actions for this. Without the secrets the workflow skips itself.
4. Moving data from the old account: on the old server `sudo -u postgres pg_dump -Fc onedesk > onedesk.dump` and copy `data/uploads/`; on the new one, in the app folder, `pg_restore --clean --if-exists --no-owner -d "$(sed -n 's/^DATABASE_URL=//p' .env)" onedesk.dump` and put the photos back in `data/uploads/`. Then `pm2 restart one-desk`.

### 1. AWS

- **Disk**: 20 GB gp3 (the default 8 GB fills up quickly).
- **Elastic IP** attached, so the address survives stop/start.
- **Security group**: inbound 22 (your IP only), 80 and 443 (anywhere). Do **not** open 4300 or 5432.
- **DNS**: an `A` record for `stmarys-desk.supercxo.ai` → the Elastic IP (certbot needs it).

### 2. Server packages

```bash
sudo apt update && sudo apt upgrade -y

# swap: t3.micro has 1 GB RAM shared by Node, Postgres and nginx (skip if `swapon --show` already lists one)
sudo fallocate -l 2G /swapfile && sudo chmod 600 /swapfile && sudo mkswap /swapfile && sudo swapon /swapfile
echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab

# Node 24 (Ubuntu's own package is Node 22)
curl -fsSL https://deb.nodesource.com/setup_24.x -o /tmp/nodesource_setup.sh && sudo bash /tmp/nodesource_setup.sh
sudo apt install -y nodejs
sudo npm install -g pm2

# PostgreSQL (Ubuntu 26.04 ships 18), nginx, certbot
sudo apt install -y postgresql nginx certbot python3-certbot-nginx
```

### 3. Database

Postgres listens on localhost only by default; keep it that way.

```bash
DBPW=$(openssl rand -hex 24); echo "Postgres password: $DBPW"   # goes into DATABASE_URL below
sudo -u postgres psql -c "CREATE ROLE onedesk LOGIN PASSWORD '$DBPW'" -c "CREATE DATABASE onedesk OWNER onedesk"
```

### 4. App

```bash
git clone git@github.com:Ram-9177/Desk.git one-desk && cd one-desk
npm ci --omit=dev
cp .env.example .env
sed -i "s/^JWT_SECRET=.*/JWT_SECRET=$(openssl rand -hex 32)/; s/CHANGE_ME/$DBPW/" .env
nano .env                 # set SUPER_ADMIN_EMAIL / SUPER_ADMIN_PASSWORD
chmod 600 .env

pm2 start ecosystem.config.cjs && pm2 logs one-desk --lines 20   # expect "Super admin … created"
pm2 save && pm2 startup   # then run the sudo command it prints, so the app starts on boot
pm2 install pm2-logrotate
```

### 5. nginx + HTTPS

```bash
sudo cp deploy/nginx.conf /etc/nginx/sites-available/one-desk
sudo ln -s /etc/nginx/sites-available/one-desk /etc/nginx/sites-enabled/ && sudo rm -f /etc/nginx/sites-enabled/default
sudo nginx -t && sudo systemctl reload nginx
sudo certbot --nginx -d stmarys-desk.supercxo.ai --redirect -m you@example.com --agree-tos -n
```

Certbot renews automatically (systemd timer).

### 6. First sign-in

Sign in at `https://stmarys-desk.supercxo.ai/#/login`, then remove the two `SUPER_ADMIN_*` lines from `.env` and `pm2 restart one-desk`. Never change `JWT_SECRET` (it signs everyone out).

**Sign-in.** Sessions are JWT tokens signed with **RS256**: the private key is made on the first start as
`data/jwt-rs256.pem` (owner-only; or give it as `JWT_PRIVATE_KEY` in `.env`, or point `JWT_KEY_FILE` at it). Keep it with
the backups; losing it only signs everyone out. Passwords are kept as **bcrypt** hashes (cost `BCRYPT_COST`, 12). Accounts
from before keep working: their old hash is checked once and saved again as bcrypt at the next sign-in, and sessions
signed the old way (HS256 with `JWT_SECRET`) stay valid for 13 hours after the upgrade. `JWT_SECRET` is still needed: it
signs other short-lived links (receipts, report charts).

**Update**: `cd ~/Desk && ./deploy.sh`. It pulls, runs `npm ci --omit=dev` when `package-lock.json` changed (a pull alone does not install new packages, and the app then fails to start: nginx shows 502), restarts pm2, and waits until `/api/version` reports the new commit; if the app does not come up it prints the error log and the rollback command. New entries in `provision/` are added on that restart (see below).

**Is it deployed?** Open `https://stmarys-desk.supercxo.ai/api/version`. `commit` is what the running app started from, `on_disk` is what is checked out; `restart_needed: true` means you pulled but have not restarted yet. Compare `commit` with the latest commit on GitHub.

The server refuses to start with `NODE_ENV=production` unless `JWT_SECRET` is set (32+ characters). It listens on `HOST` (127.0.0.1) and trusts `X-Forwarded-For` only from loopback, i.e. nginx, so per-IP rate limits see the real client. Behind a hosting proxy on another machine (Railway, Render), set `TRUST_PROXY=1` (one hop) and leave `HOST` empty. Run exactly **one** process (the pm2 file does): the email queue, rate limits and settings cache are in memory.

### Add a super admin, or reset a forgotten super admin password

**Built-in owner:** `sriram@smru.edu.in` is always kept an active super admin. On a deploy where that account is missing (or not a super admin), it is created and its temporary password is emailed **and written to the log**; an existing account (e.g. a campus admin) whose owner chose its password is simply made super admin and keeps that password; an account still on a password somebody else issued (new or reset, never signed in) gets a fresh temporary one by email instead (`pm2 logs one-desk --lines 30 --nostream`, look for "Temporary password"). An account made super admin leaves its teams. It always signs in as super admin. (`OWNER_EMAIL` in `.env` changes or, left empty, turns this off.)

**Quickest, and works even when email doesn't:** on the server,

```bash
cd ~/one-desk && npm run add-super-admin
```

It uses the address you give (`npm run add-super-admin -- you@example.com`), else `SUPER_ADMIN_EMAIL` from `.env`, else the built-in owner (not when `OWNER_EMAIL=` is set empty: then it asks for an address). It makes that account an active super admin with a fresh temporary password, **prints the password on the screen**, emails it, says whether the email went out (and why not), and lists the last emails sent to that address. Sign in, choose your own password, done.

Or let the app do it on restart:

On the server, put the account in `.env` (never in the repo, which is public) and restart:

```bash
cd ~/one-desk && nano .env      # add:  SUPER_ADMIN_EMAIL=you@example.com   (SUPER_ADMIN_PASSWORD is optional)
pm2 restart one-desk && pm2 logs one-desk --lines 5 --nostream    # expect "Super admin you@example.com: created; the sign-in details were emailed"
```

With only the email, a temporary password is generated and emailed (once; later restarts say "already set up"). Forgot it later? Use **Forgot password?** on the sign-in page: a temporary password, valid 1 hour, is emailed (this works for every staff account; one an hour, and asking again does not cancel the one already sent). With `SUPER_ADMIN_PASSWORD` too, that account becomes a super admin with that password as a **temporary** one: the sign-in details are emailed to it, and the first sign-in must choose a new password (which is emailed too). Nobody else is changed. Each email + password pair is applied once, so later restarts keep the chosen password; change the line to reset it again. (`npm run add-super-admin` with the same two variables does it without a restart.)

## Add a new campus (tenant)

Super admin → **Tenants → Add**: code (e.g. `VJA`), name, slug (e.g. `vijayawada`). The campus gets its own link `/#/d/<slug>`, its own ticket numbers from 0001, its own people, teams, sub-teams, limits, queue and escalation. A code or slug already in use is refused, so existing campus links never change. Then switch to it (top right) and add People, Services and SLA as below.

## First-time setup in the app

1. Sign in as the super admin (Staff login).
2. **Tenants**: add each campus (code, name, URL slug).
3. Switch to the campus (top right) → **People**: add the campus admin and service providers.
4. **Services**: create each service, pick its form type, set blocks/floors, assign one or two providers, add extra questions.
5. **SLA & points**: confirm working hours, targets per priority and hold reasons.
6. **Email → Connection**: paste the Power Automate flow URL and secret key, set the public address to `https://stmarys-desk.supercxo.ai`, Save, Send test. The **Setup guide** tab has the flow steps and the SPF / DKIM / DMARC records.
7. Put up QR codes: `https://stmarys-desk.supercxo.ai/#/d/<campus-slug>` (or `…?service=CODE` for one service).

## Food & catering: feedback or complaint

Set a service's **form type to Food** (Services → Edit). Tapping it then shows two stacked choices on one screen: **Share feedback** (open by default: the day, the meal, stars, quick tags, a review; no ticket, one rating per meal per device a day) and **Report a problem** (a normal ticket; photos optional; the same category at the same mess on the same day joins one ticket). Meals, serving times, feedback tags (and which of them are praise) and messes / canteens are set per campus under Food scores → Meals, places & tags (Breakfast, Lunch, Dinner until then; a campus that used Snacks before keeps it). A meal can be rated from the time it is served. One Food team per campus.

- **Food scores** (staff menu; the food team and admins): today's score per meal, trends, top issues, comments, CSV export, the complaints queue, and for admins the messes / canteens and meal times.
- **Reports** (feedback only) go to the food service's providers at 10:00 PM campus time: daily, weekly on Sunday, monthly on the last day. Charts are PNG images so Outlook shows them. ONE Desk sends them itself through the email connection; set `FOOD_REPORT_AUTOSEND=0` to send them from Power Automate instead.
- **Report endpoints** for Power Automate: `GET /api/reports/food/daily|weekly|monthly?tenant=<slug>&format=json` with the header `X-Report-Key: <FOOD_REPORT_KEY>` return `{ to, subject, html }` (without `format=json`: the HTML itself). Set `FOOD_REPORT_KEY` (a long random value) in `.env`; without it the endpoints answer 503.

## Canteen menu from a file

In the Canteen desk, Menu → **Upload menu**: download the template or your current menu (CSV, the same columns: category, name, price, description, is_veg, sold_out, active, sort_order, deal_pct, deal_kind, deal_minutes), edit it in Excel or Google Sheets, and upload it back (.csv or .xlsx); the preview shows what will be added, updated and moved before anything is saved. An item name is unique across the whole menu (capitals and extra spaces ignored): a name that is already on the menu updates that item, and moves it when the file gives another category, instead of adding a second one. Add item and Edit item refuse a name that is already on the menu. A deal in the file with the item's current % and type keeps its end time (a re-uploaded file never restarts or extends a sale); to change how long a deal runs, change its % or type in the file or use the deal buttons on the Menu tab.

## Notice board

Teams post notices for students (Notices in the staff menu): a title, a message, up to 3 files (photos, PDF, Word, Excel; 10 MB each), who it is for, an optional start and end, and an **Important** switch. Campus admins post for any team or the whole campus; a team's providers post for their own team (and its sub-teams). New teams appear in the team list as soon as they are created. Word and Excel files are checked (plain documents only, nothing with macros); start and end times are India time; a notice shows only while it is published, inside its dates and its team is active.

- **Campus page**: a Notice board card (important first, then the latest three; "See all" for the rest; an "I'm" filter).
- **Before a ticket**: when a student picks a team that has a live notice, the notice pops up first with **This answers my question** (no ticket) and **I still need to raise a ticket** (the form). A ticket raised after that carries an internal line "The requester read the notice …".
- Each notice counts how often it was seen, how many found their answer, and how many raised a ticket anyway.

## Same-day duplicate reports

When several students report the same problem on the same day (same campus, service, room and dropdown answer), their reports join one ticket automatically; a typed "Other" answer joins only when it is nearly identical to an earlier one (filler words ignored, about 85% alike). Every student still gets their own ticket number and tracking link, and sees only their own notes. The provider sees one ticket listing every student with their number, complaint and photos. A provider can **Join** a ticket into another of the same service and room (any day) and **Split out** a student, who keeps their number; a student whose own ticket had been joined gets it back. Two emails go to students, **Handled with others** and **Handled separately** (both on the Desk emails page), and each names only that student's own number. Whether duplicates join silently or ask first is still the super-admin setting on the Tenants page (silent / confirm).

## Leads from the WhatsApp bot (tele-callers)

Enquiries that come in on the campus WhatsApp bot land in **Leads** (staff menu). Tele-callers call each one back, write down how the call went and when to call next. Campus admins see the whole team. It is kept apart from the ticket desk, with its own tables (`src/modules/leads/`, screens in `web/leads/`).

**Turn it on** (campus admin or super admin): Leads → **Set up**. Tick the tele-callers (desk service providers), tick **Leads on** and save. The defaults are a first call within 60 minutes and, after no answer, another try 2 hours later. Both count working time only (the campus working hours), so a lead that comes in at night is due the next morning. A new lead goes to the tele-caller with the fewest open leads. Tele-callers who are in no ticket team open straight on Leads and are left out of the desk's points and Fair Score.

**Connect the bot.** Set up shows the campus's **leads link** (`https://<site>/api/leads/in/<campus>`) and its **leads key**. In the bot's settings (WATI, Interakt, AiSensy, Gupshup, Twilio or any other), add a webhook that POSTs each new lead or message to the link. Send the key in one of three ways:

- the header `X-Leads-Key: <key>`
- `Authorization: Bearer <key>`
- `?key=<key>` at the end of the link, if the bot cannot add headers

**What the bot must send.** JSON (or a form post) with the person's **phone number**. Common names all work: `phone`, `mobile`, `waId`, `wa_id`, `from`, `phone_number`, and nested ones such as `customer.phone_number`. Also read when present:

- `name`
- `message` or `text`
- `course`
- `city`
- `email`
- the message `id`, so a delivery sent twice is saved once
- a time

Any other answer the bot collected is kept and shown on the lead under "What they told the bot". A 10-digit number gets the country code from Set up (91). One delivery can carry a single lead, a list of leads, or `{ "leads": [...] }` (at most 500).

```bash
curl -X POST 'https://stmarys-desk.supercxo.ai/api/leads/in/<campus>' -H 'Content-Type: application/json' -H 'X-Leads-Key: <key>' \
  -d '{"phone":"9876543210","name":"Ravi Kumar","message":"Fees for BPT?","course":"BPT","city":"Guntur","id":"msg-123"}'
```

The answer looks like `{ "data": { "received": 1, "created": 1, "added": 0, "duplicate": 0, "skipped": 0, "results": [{ "result": "created", "lead": "L0001" }] } }`.

Other answers from the link:

- **401**: the key is wrong.
- **403**: Leads are off for that campus.
- `?dry=1`: shows what would be read and saves nothing.
- **Check a sample from your bot** (in Set up): paste one delivery to see the same reading.

**One number, one lead.** The same phone number is the same person, so their next messages join their open lead and show as "New message". If someone closed as "Not interested" or "Wrong number" writes again, the lead opens again as new.

**Meta's WhatsApp Cloud API directly** (no bot company):

1. In Meta for Developers → WhatsApp → Configuration → Webhook, set the **Callback URL** to the leads link with `?key=<key>`.
2. Set the **Verify token** to the key.
3. Subscribe to **messages**.
4. Optional: put the app's **App secret** in Set up. ONE Desk then checks Meta's `X-Hub-Signature-256` on every delivery.

Button and list replies and WhatsApp Flows answers are read. Deliveries that only carry statuses (sent, read) add nothing.

**What WhatsApp itself cannot do.** No WhatsApp API lets the desk pull chat history that is already on a phone or in a bot. Leads arrive from the moment the webhook is on. For older leads, export them from the bot's dashboard as a spreadsheet, save it as **CSV**, and use **Bring in old leads** in Set up:

- The first row must be headings, including a Phone (or Mobile / WhatsApp / Number) column. Name, Course, City, Email, Message and Date are read when present.
- Day-first dates like 15/10/2026 2:05 pm work.
- At most 5,000 rows per file.
- A number that is already a lead joins that lead. Importing the same file twice adds nothing.
- Nothing is saved if anything fails.
- You choose to share the leads among the tele-callers now or keep them in a pool that tele-callers take from.

**The tele-caller's day** (Leads → To call):

- **Order of the list:** late leads first, then new ones, then call-backs that are due.
- **On each lead:** Call (opens the phone dialler) and WhatsApp (opens the chat). Coming back from a call asks how it went.
- **How the call went:** No answer (try again later by itself), Asked to call back (pick a time), Interested (pick a follow-up), Converted, Not interested (with a reason) or Wrong number. Details learnt on the call (name, course, email, city) can be corrected.
- **Other screens:** All leads searches by name, phone, course or lead number. Add lead covers someone who phoned or walked in.

**Admins** see every tele-caller's leads and can move a lead between tele-callers or back to the pool. When a tele-caller is removed from Leads, deactivated or stops being a provider, their open leads go to the others.

**Reports** cover:

- leads in, and how many converted
- how many first calls were on time, and the usual time to a first call
- calls made, and how they went
- leads open and late now
- a row per tele-caller
- courses asked about, and why people said no

A tele-caller sees only their own numbers. **Download leads (CSV)** gives one row per lead.

## Accounts (vouchers, vendors, cash book)

**Accounts** (staff menu) is the campus voucher book that used to be the separate St. Mary's Voucher System on
Cloudflare (`stmarys-accounts`): debit, credit and on-account vouchers, account heads and blocks, vendors with their
agreement files and ledger, the dashboard, the cash book and the Excel download. Vouchers are written on a copy of the
paper voucher and print on the same layout (A5, one on A4, or two on A4). Its own tables (`accounts_*`), its own code
(`src/modules/accounts/`, `web/accounts/`; built into `public/apps/`). Optional `REDIS_URL` in `.env` shares
its cache (dashboard, vendor ledger) through Redis; without it the cache is in memory.

**Turn it on.** It is off for every campus until the super admin turns it on: Tenants → the campus → Features →
Accounts. The super admin is an Accounts admin on every campus that has it.

**Who sees what.** Accounts → People gives each person a role on the campus: **Admin** (everything), **Accountant**
(write, edit and see all vouchers, cash book, vendors, heads), **Clerk** (write and print vouchers, edit their own) or
**Viewer** (see and download, no changes). Any single permission can be added to or taken from one person (the matrix
on the People tab). A campus admin sees Accounts only if given a role: vouchers are money. Someone whose only work is
Accounts (a provider in no ticket team) opens straight on it. A role on one campus opens nothing on another.

**Voucher numbers** keep the old form, `SMGG-DV-2026-00042` (campus code, type, year, a running count per campus).
Deleted vouchers are kept hidden with the reason, so a number is never used twice. Set up changes the code and the
print header.

**Bringing in the old system.** From the Cloudflare backup, take `d1/st-marys-vouchers.sql` and run on the server:

```bash
node --env-file=.env tools/import-accounts.ts st-marys-vouchers.sql map.json            # dry run: what would come in, what is missing
node --env-file=.env tools/import-accounts.ts st-marys-vouchers.sql map.json --apply    # all or nothing
```

`map.json` says which campus each old college is (default `smgg` → CHEBROLU, `smwec` → BUDAMPADU, `smhyd` →
HYDERABAD) and which ONE Desk person each old username is: `{ "colleges": {…}, "users": { "user2": "clerk@smru.edu.in" } }`.
Mapped people get the nearest role with their old permissions; vouchers keep their old numbers and who entered them;
vendors come with their agreement files; the old history is kept. Run it again later and only what is new comes in.
The tool ends by comparing the count and total of vouchers per campus with the old database.

## Replies to requesters

Every public reply (a note, work started, on hold, resumed, closed, rejected, moved, reopened) is tidied on this server before the requester sees it (`src/lib/polish.ts`: only prepared corrections, a hand-written list of short forms and misspellings plus `src/lib/typos.json`, everyday typing slips built by `npm run build-typos` from `tools/never-touch.txt` and the dev-only dictionary; no API, nothing leaves the machine; names, places, brands, anything in capitals, codes, passwords, emails and links stay as typed), shown to the provider in **Check before sending** with the exact email and how many people get it, and sent inside a Hi / note / Thank you template signed with the provider's name and team. Ready-made sentences per step are edited on the Desk emails page (whole campus or one team). Brand lines (logo, Learn · Live · Grow, the ONE strip, the welcome message) are edited there too. (`npm run build-typos` needs the dev dependencies; the server does not.)

## Morning brief and Fair Score

- **Morning brief** (between 08:30 and 11:00 campus time, working days, once a day): campus admins get the whole campus's counts and open tickets; each provider gets their own team's. After a day off it counts "Since Saturday" instead of "Yesterday". "Send this campus's brief now" is on the Desk emails page (campus admins: above their delivery log).
- **Fair Score** (SLA & points): providers are ranked against their own team's usual pace, on-time rate, reopens and load, so busy and quiet teams compare fairly. A ticket's work time starts when it reached the team that has it (moved in from another team or reopened: the time before is nobody's); evening work counts the minutes it took; a ticket someone raised and closed themselves is left out of Pace. Weights, the minimum number of tickets and the windows are set per campus.

## Emails, privacy and sign-in

- **Joined tickets**: when several people report the same problem at the same place on the same day, it is one ticket. Each person gets emails and a ticket page with their own words and photos; nobody is sent another reporter's student ID, description or photos.
- **Opening a ticket**: the link in any email about it, or Track ticket with its number (each reporter's own number opens their own page of a shared ticket).
- **Passwords in emails**: the stored copy of a sign-in email shows dots once the email has been handed over. A temporary password an admin issues works 14 days; "Forgot password?" gives one that works 1 hour.
- **Sessions** end when the password is changed or reset or the account is switched off. Ten wrong passwords for one account stop that account for 15 minutes.
- **Email links** use `PUBLIC_BASE_URL` (or the public address saved on the Desk emails page). It is not guessed from visits: set it.
- Pages are served with a Content-Security-Policy (the app's own scripts only).
- **Start-up**: after a reboot the server waits about a minute for Postgres instead of exiting (pm2 retries with growing pauses); a restart waits for the running minute job, so no email is lost.

## Mail desk (shared mailboxes: reach@, apply@, hr@ …)

Switched on per campus from the app: super admin → **Tenants → Features → Mail desk**. It is off for every campus (old and new) until a super admin turns it on, and turning it on or off takes effect at once, with no restart. While a campus has it off, that campus has no Mail tab, its `/maildesk` routes answer 404, and the background rounds skip its mailboxes. `MAIL_ENABLED=false` in `.env` is the emergency off for the whole server: `src/modules/mail/mail.ts` is not even loaded and ONE Desk is exactly as before. Turned on, it adds:

- **Mail** in the header (`#/c/mail`) for nodal officers, mail managers and admins. Each mail gets a number per campus, like `SMRU-0001`. Every mail the sender gets carries it in the subject (`RE: [SMRU-0001] …`), so both sides quote the same number, and a mail quoting it joins the same thread. Mail is sorted into a lane (Important, Needs reply, Review, Auto-handled, Noise) by your rules first, then the AI. It has a reply target, and replies are sent from the mailbox itself, with 10 seconds to undo.
- **The same Home**: a nodal officer's open mail sits in the same table and counts as their tickets, marked **Mail**.
- **Mailboxes per campus** (5–6 is typical): a super admin adds, re-addresses and deletes them; a campus admin sets each one up. Each mailbox has **any number of nodal officers** (all of them get its mail on their Home and its reminders) and any number of escalation officers, each with an optional backup for leave.
- **Reply targets**: at 75 % the nodal officers get a reminder, at 100 % the escalation officers are told, at 200 % the campus mail managers (or the campus admins). Targets count office hours only and pause on hold.
- **"We received it" replies**: these wait in **Confirm** until someone clicks, unless a mailbox is set to send them by itself. They never go to no-reply senders, auto-responders or mailing lists, and at most one goes to each sender a day.
- **Forward to service**: makes a normal desk ticket with the desk's own form and rules (channel "mail"). The desk sends its usual mails, and the thread shows the ticket's status.

Kept apart from the desk: every mail table is in its own Postgres schema `mail`, and no desk table is changed. The jobs (reading mail, sending, the reply-target tick, renewing the Graph subscription, catch-up every 5 min) run inside the same single process, from a job table in Postgres. There is no Redis and no second process.

`.env` (optional; then `pm2 restart one-desk`). `MAIL_ENABLED` is no longer needed to switch it on:

```bash
INTEGRATIONS_KEY=<64 hex characters: encrypts the saved Microsoft secret and AI keys; openssl rand -hex 32; keep it, or they must be entered again>
```

**Connections are made on screen** (super admin, Mail → Settings):

- **Microsoft 365 (the mailboxes)**: the Directory (tenant) ID, Application (client) ID and client secret of an Entra app with the Application permissions Mail.ReadWrite and Mail.Send, plus admin consent. **Save and test** signs in and reads a mailbox's inbox, showing each step. The secret is stored encrypted and never shown again. `MS_TENANT_ID`, `MS_CLIENT_ID` and `MS_CLIENT_SECRET` in `.env` still work; details saved on screen take their place.
- **OneDrive (resumes and CVs)**: the account whose OneDrive keeps the files (a shared one such as hr@) and a folder (default `Resumes`). It uses the same app, which also needs Files.ReadWrite.All. **Save and test** opens the drive, makes the folder, and saves and removes a test file.

Microsoft posts new-mail notices to `https://<site>/api/inbound/graph`, which must be reachable over HTTPS (nginx already passes `/api`). The check value for those notices is made automatically (or set `GRAPH_CLIENT_STATE`). AI keys are entered in Mail → Settings → AI providers (super admin) and stored encrypted. Names, phone numbers and emails are masked before any text goes to an AI.

Step-by-step connection (Entra app, permissions, limiting it to the shared mailboxes, first mailbox live) and the full API: [docs/mail-desk.md](docs/mail-desk.md).

Rollout per mailbox: add it (it starts **Off**) → pick the officers → **Shadow** for a week (mail is read and sorted, nothing is sent, officers do not see it yet) → **Live**. On going live, the shadow week's mail is closed, since it was answered in Outlook.

Rollback: switch **Mail desk** off for the campus (Tenants → Features). For the whole server at once (emergency off): set `MAIL_ENABLED=false` and restart. To remove the data too: `psql onedesk -c 'DROP SCHEMA mail CASCADE'`. Desk tickets already made by Forward stay as normal tickets.

## Tests

```bash
npm test
npm run test:mail   # the mail desk, with stand-ins for Microsoft 365 and an AI provider
```

Needs a local Postgres where you can create databases (default `postgres://localhost/postgres`; override with `TEST_DATABASE_URL`). Starts ONE Desk on a throwaway database, dropped afterwards (no email flow connected, so nothing is sent), runs every role's flow through the API — first-run setup, campuses, services and form types, raising and tracking tickets, hold / close / reject / transfer / reopen, points, escalation, emails and templates, people and password resets, campus isolation, the canteen, and Leads (every bot format, the tele-callers' calls, imports, reports), notices, food, replies, the morning brief, Fair Score, sign-in rules — and, when Chrome is installed, loads each screen in headless Chrome and checks for script errors.

## Campus data from files (provision/)

On every start the server reads `provision/*.json` and adds anything missing, then remembers it, so later changes made in the app (renames, removed providers, deleted items) are never undone.

- `provision/hyderabad.json` (in the repo): the St.Mary's University - Hyderabad campus and its 12 services.
- `provision/budampadu.json`, `provision/chebrolu.json` (in the repo): the other two campuses (no services yet).
- `provision/hyderabad.private.json` (**git-ignored**, the repo is public): staff from the nodal officer sheet, who serves which service, each service's escalation person, and the Power Automate email connection (used only if the server has none yet; the Desk emails page stays in charge). Copy it to the server once:

```bash
scp provision/hyderabad.private.json ubuntu@SERVER:~/one-desk/provision/
```

Staff are added as providers who must set their own password; their invite emails are **held**, not sent. Send them from **Email → Delivery log → Send held or failed** (or per person with People → Reset password). Every addition is listed in the Audit log as `provision`.

## Staging

A test copy of the desk runs on the same server at **https://staging.desk.smru.edu.in**: its own folder (`~/one-desk-staging`, the `staging` branch), port 4310, its own database (`onedesk_staging`) and its own pm2 process (`one-desk-staging`). It has no email connection and no AI keys, so nothing done there reaches real people. Every page carries a STAGING label and search engines are told to skip it (`deploy/nginx-staging.conf`).

Changes go to staging first, then live:

```bash
git push origin HEAD:staging                      # 1. the change goes to the staging branch
cd ~/one-desk-staging && ./deploy.sh              # 2. on the server: staging runs it; check it in the browser
git push origin staging:main                      # 3. when it is right: the same commit goes to main
cd ~/one-desk && ./deploy.sh                      # 4. on the server: live runs it
```

Its `.env` holds `PORT=4310`, `PM2_NAME=one-desk-staging`, `PUBLIC_BASE_URL=https://staging.desk.smru.edu.in`, its own `DATABASE_URL`, `JWT_SECRET` and super admin. Never copy the live `.env` there: it would give staging the live database.

**Live data and demo accounts on staging.** `sudo ~/one-desk-staging/deploy/staging-refresh.sh` copies the live database and photos into staging (live is only read), cuts the copy off from email, AI keys and mailboxes, and then runs `tools/demo-seed.mjs`. That adds a **Demo Campus** (`/#/d/demo`) with a sign-in for every role (super admin `ram@tech.in`, campus admin `admin@tech.in`, service providers `it@`, `maintenance@`, `hostel@`, tele-caller `leads@`, canteen `canteen@`, `counter@`, `kitchen@tech.in`; password `Demo@12345` for all), tickets in every state, notices, leads, a canteen menu with a combo, one unavailable and one sold-out item, counter sales and online orders. Run `node tools/demo-seed.mjs` on its own (in the staging folder) to reset just the demo passwords. It refuses to run unless `PUBLIC_BASE_URL` is a staging or local address. Staging sends no email: a canteen sign-in code shows in Email → Delivery log.

## Backups

Two things to back up: the **database** and **`data/uploads/`** (photos). The email connection settings and templates are in the database. There are two layers:

1. **Nightly copy** (`deploy/backup.sh`): a database dump and a tarball of `data/uploads`, kept 7 days in `~/backups` on the server and, when `BACKUP_BUCKET` is set in `.env`, sent to S3. Install once on the server: `sudo ./deploy/backup.sh --install` (runs daily at 02:15 IST; log in `~/backups/backup.log`, time of the last good run in `~/backups/last-ok`). Run it by hand any time: `./deploy/backup.sh`.
2. **Disk snapshots**: a Data Lifecycle Manager policy snapshots the server's disk weekly (Sunday 02:30 IST) and keeps the last 2 (the volume is tagged `Backup=one-desk-weekly`). A snapshot brings back the whole server (system, app, `.env`, database) as a new disk.

For S3 the server needs no AWS CLI: curl signs the upload with the instance role. Give the role **only** `s3:PutObject` on the bucket, so the server can add backups but never read or delete them. Turn on versioning and a lifecycle rule (expire after 35 days) on the bucket.

Restore:

```bash
pg_restore --clean --if-exists --no-owner -d "$DATABASE_URL" onedesk-YYYY-MM-DD.dump   # the database
tar xzf uploads-YYYY-MM-DD.tgz -C data                                                 # the photos, from the app folder (it holds uploads/...)
```

Test a restore now and then into a scratch database (`createdb restore_test && pg_restore --no-owner -d restore_test …`).
