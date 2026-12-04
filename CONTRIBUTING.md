# Working on ONE Desk

## Where code goes

See **Code layout** in the README. In short:

- **Service desk routes**: the matching file of `src/desk/` or `src/admin/`. A helper several of them use goes in
  `src/desk/ticket-kit.js` or `src/core/`. A file may import only from files that `src/server.js` loads before it (the
  load order is the route order), so a new file is added to that list in the right place.
- **A feature** (canteen, mail, leads, food): `src/modules/<name>/`. Tables and rules in `core.js`; routes in the file
  for their area, inside `register()` (or `steps()`), which `<name>.js` calls in order. What the app hands in (routers,
  `wrap`, `bad` …) is imported from `ctx.js`. A value one area changes and another reads gets a setter beside it, as
  ES modules cannot assign another file's variable.
- **Screens**: `public/screens/` (desk), `public/canteen/` and `public/canteen/tabs/`, `public/mail/`. Shared UI in
  `public/ui/`. A screen file calls other files only from inside functions, never while it loads.
- **Styles**: the `public/styles/` file for that area. Later files refine earlier ones; a new file only needs its number
  (the server joins `public/styles/*.css` in that order into `/styles.css`).
- **Tests**: the `test/e2e/` part for that area; it exports `steps()`. Something a later part needs is exported.
- Shared helpers without routes go in `src/lib/`; the main schema is in `src/db.js`.

## How a change reaches live

1. Work on a branch; open a pull request to `main`. The tests and lint run on it.
2. Push the branch to `staging` and deploy there (`cd ~/one-desk-staging && ./deploy.sh`). Check it at
   https://staging.desk.smru.edu.in with the demo sign-ins (`node tools/demo-seed.mjs` lists them).
3. When it is right on staging: merge to `main`, back up live (`./deploy/backup.sh`), deploy live
   (`cd ~/one-desk && ./deploy.sh`), and keep staging on the same commit.

## Before a commit

```bash
npm run lint:check && npm run format:check
TEST_DATABASE_URL=postgres://postgres:pg@localhost/postgres npm test
```

Run the suite of the part you touched too: `test:mail`, `test:campuses`, `test:print`, `test:net`, `test:load`.
Each suite makes and drops its own database; run them one after another.

## Rules of the house

- Behaviour changes come with a test in the suite of that area.
- Moving code is its own commit, with no other change in it (so `git log --follow` and review stay easy).
- No new dependency without a good reason: the server runs on a small machine and has no build step.
- Anything a person types that the server fetches goes through `src/lib/netguard.js`.
- Write user-facing text in plain words; errors say what to do next.
- Add a line to `CHANGELOG.md` for anything a user would notice.
