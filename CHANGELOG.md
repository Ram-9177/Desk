# Changelog

What changed for the people using ONE Desk, newest first. Dates are when it went live.

## Unreleased (on staging)

- Ready for CloudFront in front of desk.smru.edu.in: rate limits keep seeing each visitor's own address, and the server
  can refuse anyone who goes around CloudFront (`deploy/cloudfront-origin.sh`, steps in `docs/cloudfront.md`).
- Code reorganised so no file holds a whole feature: the server (`src/core`, `src/desk`, `src/admin`, one folder per
  feature with a file per area), the browser app (`public/ui`, `public/screens`, `public/canteen`, `public/mail`), the
  styles (`public/styles`, 27 files, sent to browsers joined as one `styles.css`) and the tests (`test/e2e`, 34 parts). Nothing changes for users; every test passes.
- Staging: a Demo Campus with a sign-in for every role, and a one-command refresh from live.

## 2026-12-03

- Canteen: an **Available / Unavailable** switch for each menu item (Menu, and Stock on the counter and kitchen). An
  unavailable item stays on the menu, greyed, and cannot be ordered online or at the counter until switched back.
- Staging site at https://staging.desk.smru.edu.in, with a cleaned copy of live data.
- Canteen: online orders (pickup or delivery) are paid by UPI; cash is only at the counter.
- Nightly backups to S3 and a weekly disk snapshot.
- Security: admin-typed addresses can no longer reach the server's own network; iPhone photo conversion runs in a
  separate worker with a time limit.
