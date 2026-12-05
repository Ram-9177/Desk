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

## The new stack (moving over one part at a time)

ONE Desk is moving, one module at a time, to: **server** Node.js + TypeScript, Express 4, PostgreSQL 16 through Knex,
Redis 7, Zod, tested with Vitest + Supertest; **screens** React 19 + TypeScript, Vite, Tailwind CSS 4, TanStack Query,
React Router 7 and our own small component library (no Radix or shadcn), tested with Vitest + Testing Library.
Sign-in and email (Power Automate) stay ONE Desk's own while the parts move.

**On it so far: Accounts and Leads** (`src/modules/<name>/*.ts`, `web/<name>/`). The rest keeps working as it is
and moves in this order, each its own pull request with the end-to-end suite passing before and after: ~~Leads~~ (done) →
Canteen → Food → Mail desk → the ticket desk and admin screens → sign-in last (JWT RS256 and bcrypt: existing
passwords are checked the old way once and saved the new way, so nobody is locked out).

- **Server TypeScript runs as it is** (Node strips the types): no build step on the server. Write only syntax that can
  be stripped (no `enum`, `namespace` or parameter properties) and import with the `.ts` ending. `npm run typecheck`.
- **Screens are built**: `npm run build:web` writes `public/apps/` (`<name>-app.js` per module, React and the
  libraries once in `chunks/vendor.js`), which is committed (the server installs no build tools). CI fails if the
  committed build is out of date. A new module adds its entry in `web/vite.config.ts`, a small loader
  `public/<name>.js` (copy `public/leads.js`) and its files to `public/sw.js`.
- **What ONE Desk hands the screens** (its API helper, toast, icons, the campus) is `web/shared/host.tsx`.
- **Moving a screen keeps its look and its tests**: the React version draws the same ONE Desk classes and ids
  (Leads keeps `22-leads.css`), so the headless-Chrome screen test (`test/e2e/ui-smoke.mjs`) runs unchanged and proves it.
- **Queries** through Knex (one shared pool: `src/lib/knex.ts`), **request bodies** through Zod schemas (`schemas.ts`),
  **caches** through `cache.ts` (Redis when `REDIS_URL` is set, else memory).
- **Tests**: `npm run test:unit` (Vitest; set `TEST_DATABASE_URL` as for `npm test`), plus the end-to-end suites.

## How a change reaches live

1. Work on a branch; open a pull request to `main`. The tests and lint run on it.
2. Push the branch to `staging` and deploy there (`cd ~/one-desk-staging && ./deploy.sh`). Check it at
   https://staging.desk.smru.edu.in with the demo sign-ins (`node tools/demo-seed.mjs` lists them).
3. When it is right on staging: merge to `main`, back up live (`./deploy/backup.sh`), deploy live
   (`cd ~/one-desk && ./deploy.sh`), and keep staging on the same commit.

## Before a commit

```bash
npm run lint:check && npm run format:check          # lint:check also runs the TypeScript check
npm run build:web                                    # after any change in web/
TEST_DATABASE_URL=postgres://postgres:pg@localhost/postgres npm run test:unit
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
