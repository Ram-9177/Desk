# Restore ONE Desk when the server is gone

What to do if the live server stops working, can't be reached, or is deleted.
Target: the site is back within about an hour and loses at most the hours since the last backup at 2:15 am IST.

## What protects the live site

| Protection                                                                                         | What it holds                                                                                          | Where                                                                                                       | How long it is kept                                           |
| -------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| Nightly backup, 2:15 am IST (`deploy/backup.sh`, cron `/etc/cron.d/one-desk-backup`)               | The live database (`onedesk-YYYY-MM-DD.dump`) and uploaded photos and files (`uploads-YYYY-MM-DD.tgz`) | S3 bucket `one-desk-backups-973122996770`, under `ip-172-31-23-83/database/` and `ip-172-31-23-83/uploads/` | 15 days. A copy replaced on the same day is kept 7 more days. |
| The same files on the server                                                                       | Same as above                                                                                          | `/home/ubuntu/backups/`                                                                                     | 7 days, but lost if the server is lost                        |
| Weekly disk snapshot (Data Lifecycle Manager policy "ONE Desk server disk weekly snapshot keep 2") | The whole server disk: code, `.env`, database, nginx, HTTPS certificates                               | EBS snapshots, Mumbai (ap-south-1)                                                                          | The last 2 snapshots                                          |
| The code                                                                                           | Everything except `.env` and data                                                                      | GitHub `Ram-9177/Desk`, branch `main`                                                                       | Always                                                        |

The server can add files to the S3 bucket but cannot read or delete them, so someone who breaks into the server can't wipe the backups.
Reading the backups needs the AWS account itself, through the console or the `one-desk` CLI profile.

**Not in the nightly backup: the server's `.env` file.** The weekly snapshot holds it, and so does this guide's list in step 4.
If `.env` is lost, keep a copy of `JWT_SECRET` and `FOOD_REPORT_KEY` somewhere safe beforehand (step 4 explains why).

## First: is the server really gone?

1. Open the AWS console, choose the **Mumbai (ap-south-1)** region, then EC2 → Instances → `one-desk-mumbai` (`i-0f428ff538cd9c74f`).
2. If it is **Stopped**: Start it. The Elastic IP stays attached, so the site comes back on its own in a few minutes. Done.
3. If it is **Running** but the site is down: Actions → Reboot. Wait 3 minutes and open https://desk.smru.edu.in.
4. If **Status checks** show a failure after a reboot, or the instance is terminated, go on to Path A or Path B.

## Path A (fastest): rebuild from the weekly disk snapshot, then add the latest database

Use this when a snapshot exists. It brings back the whole server as it was on that day: settings, HTTPS and both sites.

1. EC2 → Snapshots: pick the newest snapshot of `vol-0b06e71852a18ef1a`.
2. Actions → **Create image from snapshot**: architecture **arm64**, root device `/dev/sda1`, virtualization hvm.
3. AMIs → that image → **Launch instance**:
   - type `t4g.small`
   - security group `one-desk-web`
   - IAM instance profile `one-desk-ec2`
   - no key pair is needed, because access is through Session Manager
4. EC2 → Elastic IPs → `13.205.127.184` → **Associate** with the new instance.
   DNS for `desk.smru.edu.in` and `staging.desk.smru.edu.in` already points at that IP, so nothing changes in DNS.
5. The server now has the database as of the snapshot day. Bring it up to last night's backup with steps 5–7 of Path B.

## Path B: a fresh server from nothing

1. EC2 → Launch instance:
   - Ubuntu 24.04 LTS, **arm64**
   - type `t4g.small`
   - disk 20 GB gp3
   - security group `one-desk-web`
   - IAM instance profile `one-desk-ec2`
2. Associate Elastic IP `13.205.127.184` with it (as in Path A step 4).
3. Connect with EC2 → the instance → **Connect → Session Manager**, then run `sudo -iu ubuntu`.
4. Set up the server:
   ```bash
   curl -fsSL https://raw.githubusercontent.com/Ram-9177/Desk/main/deploy/setup-server.sh -o setup-server.sh
   ```
   ```bash
   DOMAIN=desk.smru.edu.in CERT_EMAIL=sriram@smru.edu.in SUPER_ADMIN_EMAIL=sriram@smru.edu.in bash setup-server.sh
   ```
   This installs Node, pm2, PostgreSQL, nginx and HTTPS, and creates `~/one-desk/.env` with a new database password and `JWT_SECRET`.
   Then open `~/one-desk/.env` and set the values the old server had:
   - `JWT_SECRET`: if you kept the old one, put it back so nobody is signed out. A new one only means everyone signs in again.
   - `FOOD_REPORT_KEY`: if this is new, also change it in the Power Automate flow that sends the food reports.
   - `BACKUP_BUCKET=one-desk-backups-973122996770` and `BACKUP_REGION=ap-south-1`, so the nightly backup to S3 keeps working.
   - Email and AI settings are kept in the database, so they come back with step 6.
5. Download last night's backup from S3. Run this from your own computer or AWS CloudShell, because the server cannot read the bucket:
   ```bash
   aws s3 ls s3://one-desk-backups-973122996770/ip-172-31-23-83/database/
   ```
   Download the newest `onedesk-YYYY-MM-DD.dump` and `uploads-YYYY-MM-DD.tgz` (S3 console → Download).
   Then create a link the server can use for a few minutes: S3 console → the file → Object actions → **Share with a presigned URL**, valid 10 minutes.
   On the server:
   ```bash
   cd ~/one-desk && curl -fsSL -o /tmp/db.dump "PRESIGNED-URL-OF-THE-DUMP"
   ```
   ```bash
   cd ~/one-desk && curl -fsSL -o /tmp/up.tgz "PRESIGNED-URL-OF-THE-UPLOADS"
   ```
6. Put the data back. Stop the app, restore the database and the files, then start it again:
   ```bash
   cd ~/one-desk && pm2 stop one-desk
   ```
   ```bash
   cd ~/one-desk && pg_restore --clean --if-exists --no-owner -d "$(sed -n 's/^DATABASE_URL=//p' .env | tr -d \"\'\")" /tmp/db.dump
   ```
   ```bash
   cd ~/one-desk && mkdir -p data && tar xzf /tmp/up.tgz -C data
   ```
   ```bash
   cd ~/one-desk && pm2 start one-desk && pm2 save
   ```
7. Check that it is back:
   - https://desk.smru.edu.in opens and you can sign in.
   - `curl -s localhost:4300/api/version` shows the expected commit.
   - Yesterday's tickets and canteen orders are there.
   - The nightly backup is scheduled: `cat /etc/cron.d/one-desk-backup`. If the file is missing, add it again:
     ```bash
     echo '45 20 * * * ubuntu /home/ubuntu/one-desk/deploy/backup.sh >> /home/ubuntu/backups/backup.log 2>&1' | sudo tee /etc/cron.d/one-desk-backup
     ```
8. **Staging** is optional and holds no live data. Set it up again later with `deploy/staging-refresh.sh` and `deploy/nginx-staging.conf`. Never use the live `.env` for staging.

## Restore only the database (the server is fine, the data is wrong)

For example after a bad import or a mistaken delete. The server's own copies are in `/home/ubuntu/backups/`.

```bash
cd ~/one-desk && pm2 stop one-desk
```

```bash
cd ~/one-desk && sudo -u postgres pg_dump -Fc onedesk > /home/ubuntu/backups/before-restore-$(date +%F-%H%M).dump
```

```bash
cd ~/one-desk && pg_restore --clean --if-exists --no-owner -d "$(sed -n 's/^DATABASE_URL=//p' .env | tr -d \"\'\")" /home/ubuntu/backups/onedesk-YYYY-MM-DD.dump
```

```bash
cd ~/one-desk && pm2 start one-desk
```

The second command saves the current state first, so a restore can itself be undone.

## Practise once

A restore that has never been tried is a guess. Once a quarter, restore last night's dump into the **staging** database and open staging to check the data looks right.
Never restore into live to test.
