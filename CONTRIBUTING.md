# Working on ONE Desk

## Where code goes

See **Code layout** in the README. In short: a feature lives in `src/modules/<name>/` (its tables and routes) and
`public/<name>.js` (its screens); shared helpers without routes go in `src/lib/`; the database schema is in `src/db.js`
(or the feature's own file for its own tables). Service-desk routes go in the matching file of `src/desk/` or
`src/admin/`; a helper several of those files use goes in `src/desk/ticket-kit.js` or `src/core/`. A file may import only
from files that `src/server.js` loads before it (the load order is the route order), so a new file is added to that list
in the right place.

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
