# Tenants and Campuses Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Put campuses under tenants (organisations), share people across a tenant's campuses, let departments be reused between campuses, and give providers an "All my campuses" Home and the super admin tenant / department reports.

**Architecture:** A new `orgs` table above the existing `tenants` rows (which stay "campuses" in code; `tenant_id` keeps meaning campus). A person's tenant is the org of their home campus (`users.tenant_id`), so no second copy of it is stored. "People of this campus" becomes "people of this campus's org" through one SQL helper. Reused departments are copies linked by `services.dept_key`.

**Tech Stack:** Node 20 + Express, PostgreSQL (`pg`), vanilla JS front end (`public/app.js`), e2e harness `test/e2e.mjs` (`npm test`, needs `TEST_DATABASE_URL`).

**Spec:** `docs/superpowers/specs/2026-11-30-tenants-and-campuses-design.md`

## Global Constraints

- Migrations additive and idempotent (`CREATE TABLE IF NOT EXISTS`, `ADD COLUMN IF NOT EXISTS`), in `db.js` SCHEMA / the start-up migrations in `server.js`.
- No renaming of `tenants` / `tenant_id`. In code the new level is `org`; on screen "Tenant"; a `tenants` row is a "Campus".
- Public URLs `/d/<slug>` and the requestor side unchanged.
- Existing data: if any campus has no org, create org "St. Mary's Rehabilitation University" (code `SMRU`) once and put every org-less campus in it.
- A campus created through the API without `org_id` gets a new org of its own (same code and name as the campus), so separately created campuses stay separate unless put in one tenant on purpose.
- `npm test` stays green (≈2090 checks).

## Review Focus

- A provider sending `x-tenant-id` of a campus in **another tenant** → 403 (test in Task 2).
- A campus admin sending another campus's id, even in the same tenant → 403, as today (Task 2).
- Opening a ticket from "All my campuses" that lives on another campus → page loads in that campus's context, actions work (Task 4).
- Reusing a department into a campus that already has that department code → clear 409, nothing half-copied (Task 5).
- Campus admin of campus B deactivating a person who also works on campus A → refused with a message naming the super admin (Task 3).

---

### Task 1: Schema, migration and the org helper

**Files:** Modify `db.js` (SCHEMA + exports), `server.js` (start-up migration, `POST/PATCH /tenants`). Test: `test/e2e.mjs` section B.

**Interfaces — Produces:**
- Tables: `orgs (id TEXT PK, code TEXT UNIQUE NOT NULL, name TEXT NOT NULL, is_active INT DEFAULT 1, created_at TEXT)`; `tenants.org_id TEXT REFERENCES orgs(id)`; `services.dept_key TEXT`.
- `db.js`: `export const SAME_ORG = col => \`${col} IN (SELECT o2.id FROM tenants o2 WHERE o2.org_id=(SELECT o3.org_id FROM tenants o3 WHERE o3.id=?))\`` — one `?` = a campus id; true for every campus of that campus's tenant.
- `db.js`: `orgOf(tenantId) -> Promise<string|null>`.

- [ ] Tests: after creating ALPHA and BETA without org, each has its own `org_id` and they differ; `POST /orgs` `{code:'SMR', name:'St Marys'}` returns an org; `POST /tenants {…, org_id}` puts the campus in it; `PATCH /tenants/:id {org_id}` moves it; existing services have a `dept_key`.
- [ ] Implement; start-up migration backfills `org_id` (rule above) and `dept_key = id` where null.
- [ ] `npm test` green; commit.

### Task 2: Who may use which campus (auth, /me, ticket access)

**Files:** `server.js` (`auth`, `/me`, `canOpen`, notifications scope ~2477/2487), `public/app.js` (`api()` header, campus picker `#tsw`).

**Interfaces — Produces:** `/api/me` → `{ user, tenants, org, work }`: `tenants` = all active campuses of the person's tenant (super admin: all campuses, each with `org_id`, `org_name`); `work` = ids of campuses where the person is on a team or other campus job (service_members, mail roles/officers, lead_callers, canteen_managers), home campus first.

- [ ] Tests: provider in ALPHA's tenant with `x-tenant-id` = another campus of the same tenant → 200; = BETA (other tenant) → 403; campus admin with another campus of the same tenant → 403.
- [ ] `auth`: provider header accepted when `SAME_ORG` holds for (home campus, header) and the campus is active; campus admin unchanged.
- [ ] `canOpen`: `u.tenant_id === t.tenant_id` → same org.
- [ ] Front end: `api()` sends `x-tenant-id` for providers too; picker shown when `work.length > 1` (providers) with their work campuses; super admin picker grouped by tenant (`<optgroup>`).
- [ ] `npm test` green; commit.

### Task 3: People are the tenant's

**Files:** `server.js` lines listing/checking users by campus (165, 479, 483, 526, 943 stay campus-admin-of-this-campus; 1218, 1224, 1293, 1397, 1537, 1608, 1707/1710, 2612 → `SAME_ORG`), `mail.js` (266, 921, 923, 927, 986, 987, 1007, 1044, 1049, 1085), `leads.js` (149, 275, 280, 423), `canteen.js` (693, 700, 706), `public/app.js` People screen.

Rule: lookups of **campus admins** of a campus stay `tenant_id=?` + `role='tenant_admin'`; lookups of **people who may be picked / are listed** become `SAME_ORG('u.tenant_id')`. Leaderboard / team-load lists (1537, 1707) list people on this campus's teams (service_members m.tenant_id=campus) or whose home is this campus.

- [ ] Tests: a provider whose home is campus C1 can be added to a service on C2 (same tenant) and gets C2's tickets; appears in C2's `GET /users` with `campuses` listing both; cannot be added to BETA's service (other tenant) → 400/404; campus admin of C2 `PATCH /users/:id {is_active:0}` on that provider → 403 with "super admin"; same admin can still edit their own campus's teams for them.
- [ ] `GET /users` returns `campuses: [code…]` per person (home + work); People screen shows it.
- [ ] Guard in user edit: campus admin may change `is_active`, password reset, role, email only when the person works on no campus other than the admin's.
- [ ] `npm test` green; commit.

### Task 4: "All my campuses" on Home

**Files:** `server.js` (`ticketQuery`, `LIST_SQL`, Home counts), `public/app.js` (Home list, campus chip row, ticket open).

**Interfaces:** `GET /tickets?campus=all` (providers): `t.tenant_id IN work campuses` and `t.service_id IN` the person's services on every campus (+ sub-teams) OR escalated to them. `LIST_SQL` adds `t.tenant_id, tn.code campus_code`.

- [ ] Tests: provider on teams in two campuses: `/tickets?campus=all` returns tickets of both; plain `/tickets` with header C2 only C2's; ticket from C2 opens with header C2.
- [ ] Front end: picker option "All my campuses" (stored as `tid='all'`, header not sent, `campus=all` added on Home calls); cards show the campus code; chips filter by campus; opening a ticket sets `S.tenant` to its campus first. Non-Home screens on "all" use the home campus.
- [ ] `npm test` green; commit.

### Task 5: Tenants & campuses page, department reuse

**Files:** `server.js` (`/orgs` CRUD, `POST /services/copy`, service save with `sync_linked`), `public/app.js` (Tenants page, Services page).

**Interfaces:** `POST /services/copy {from_tenant, service_ids[]}` (header = target campus; super admin): copies each service with its sub-teams, form, SLA policies, problem lists, sort order — not members or escalation person — same `dept_key`; 409 if a code exists on the target; one transaction. `PUT /services/:id` accepts `sync_linked: true` → also writes `name`, `description`, `form_schema` to services with the same `dept_key` in the same tenant. `POST /tenants` accepts `copy_from` + `service_ids`.

- [ ] Tests: copy ELEC from C1 to C2 → C2 has ELEC with same form and `dept_key`, no members; copying again → 409 and nothing changes; save with `sync_linked` updates the copy's form; copying from another tenant's campus → 400.
- [ ] Tenants page: tenants (New tenant, rename), each with its campuses table (existing columns) and "New campus" (with "Reuse departments from"); Services page "Reuse a department from another campus" (super admin).
- [ ] `npm test` green; commit.

### Task 6: Reports by tenant and department, wording

**Files:** `server.js` (`/group/report` + `?org=`, new `/group/report/departments?org=`), `public/app.js` (Reports for super admin; "tenant" → "campus" strings where a campus is meant).

- [ ] Tests: department report for the tenant sums ELEC across C1 and C2 with per-campus rows.
- [ ] Wording: "No tenant yet. Create one" → "No campus yet. Create one"; "Pick a tenant first" → "Pick a campus first" (tests updated).
- [ ] Full `npm test` green; UI smoke for Tenants & campuses page and provider Home on "All"; commit and push.
