# Tenants and campuses

## Intent

Today every row in `tenants` is really a campus (St.Mary's – Hyderabad, – Chebrolu, – Budampadu …), each with its own
forms, teams, canteen, people and reports, and every person belongs to exactly one of them. St.Mary's is one
organisation with several campuses, and other organisations may come later.

We want a real **tenant** (the organisation, e.g. St.Mary's) with **campuses** under it, so that:

- the super admin manages everything: tenants, their campuses, departments, people;
- each campus keeps its own campus admin(s) and its own nodal officers / service providers;
- a department made on one campus can be **reused** on another campus of the same tenant (same form, SLA,
  sub-teams), but the people who work it are chosen per campus;
- people belong to the **tenant**, not to a campus: one login, and they can be put on any department of any campus
  of their tenant (department teams, mail desk, leads, canteen staff, escalation person);
- a service provider sees all their tickets, across the campuses where they are on a team, on one Home, with a
  campus filter; on each campus they only see the departments they are assigned to there;
- reports add up per campus, per tenant, and per department across campuses.

**Anti-goal:** breaking anything that works today. Every campus, ticket, form, canteen, mail desk, leads, food and
notice must keep working, with the same URLs (`/d/<slug>`), unchanged for students and requestors.

## Non-goals

- No organisation admin role. Super admin (platform-wide) and campus admin (one campus) only.
- No change to the public side: a campus portal is still `/d/<slug>`; requestors never log in.
- No renaming of the `tenants` table or the `tenant_id` columns (≈550 uses). In code `tenant_id` keeps meaning
  "campus"; the new level is called `org` in code and "Tenant" on screen.

## Approaches considered

1. **Add the tenant (org) layer on top, keep campuses as they are — chosen.** New `orgs` table; each campus row
   gets `org_id`. People get a list of campuses they belong to. Reused departments are copies linked by a shared key.
   Nothing that reads `tenant_id` today changes meaning.
2. One shared department definition used by many campuses (edits apply everywhere). Every department query, form
   and team screen would change: too risky for "nothing breaks".
3. Rename tenants → campuses throughout and add a new tenants table. Cleanest names, touches every file, no gain.

## Design

### Data

- `orgs (id, code UNIQUE, name, is_active, created_at)`.
- `tenants.org_id → orgs.id` (a campus belongs to one tenant). Migration: one org "St. Mary's Rehabilitation
  University" (code SMRU) is created and every existing campus is put in it. New campuses must name an org.
- `users.org_id → orgs.id` (null for super admin). Email stays unique platform-wide. Migration: from the user's
  current campus. **A person is "in" every campus of their tenant**: there is no per-campus membership list.
- `users.tenant_id` stays, as the **home campus**: for a campus admin, the campus they administer (a campus admin
  administers exactly one campus); for a provider, the default campus their screens open on. Kept for every existing
  query that reads it.
- Where a provider _works_ is decided by what they are put on, all of which is already stored per campus:
  `service_members` (department teams), mail desk officers / managers, lead callers, canteen jobs, escalation person.
- `services.dept_key TEXT`: the same department on different campuses shares a key. Migration: each existing service
  gets its own key (a fresh id); copies made by "reuse" get the source's key. Used only for "per department across
  campuses" reports and for "update the linked copies".

### Who sees what (auth)

- The `x-tenant-id` header picks the campus for a request, as it already does for the super admin. For a provider
  it is accepted for any active campus of their own tenant (no header: the home campus); a campus of another tenant
  is refused. A campus admin stays on their own campus (another header is refused, as today). `req.tenantId` keeps meaning "the campus of this request".
- The JWT keeps `tid` = home campus; nothing else depends on it.
- The ~23 places that read `req.user.tenant_id` / `u.tenant_id` (server.js, mail.js, leads.js) are checked one by
  one: where they mean "the campus of this request" they switch to `req.tenantId`; where they mean "the person's
  home" they stay.
- Team membership (`service_members`) is already per campus and per department, so "only the departments assigned
  to me on that campus" needs no change.
- **"The people of this campus" becomes "the people of this campus's tenant".** Every query that lists or checks
  people by `users.tenant_id = <campus>` (People list, team / escalation / mail-desk / lead-caller / canteen-staff
  pickers and their checks, the email lookup, mail desk roles, morning-brief recipients) is changed to
  `users.org_id = <campus's org>` (plus super admins where they are included today). The rows these pickers save are
  still per campus, so a person's work on campus A never shows on campus B.

### Provider Home: all my campuses

- A provider's campuses are the campuses where they are on at least one department team (or another campus job).
  When that is more than one, the campus dropdown at the top (today super admin only) shows those campuses, plus
  **All my campuses** on Home. (They may still open any campus of their tenant by link; they just see nothing to do
  there.)
- **All my campuses** (Home ticket list, counts, CSV): tickets from every campus they are in, limited per campus to
  the departments they are on there. Each ticket card shows the campus code. A campus filter chip row narrows it.
  Opening a ticket switches the request to that ticket's campus (the ticket's own `tenant_id`), so the ticket page,
  actions and notes work exactly as today.
- Every other screen (canteen, mail, leads, food, settings) works on one campus at a time; picking one of those
  screens while on "All" uses the home campus (or last single campus picked).
- A person in a single campus sees no dropdown and nothing changes for them.

### Super admin screens

- **Settings → Tenants** becomes **Tenants & campuses**: tenants listed, each with its campuses (the current table:
  code, name, portal, reopen days, features, Features / Deactivate). "New tenant" creates an org; "New campus"
  (inside a tenant) creates a campus as today plus:
  - **Departments: start empty / reuse from another campus of this tenant** — pick a campus and tick departments;
    each is copied (form, SLA policies, sub-teams, escalation settings, sort order; **not** its members or
    escalation person) with the same `dept_key`.
- **Services** on any campus gets **Reuse a department from another campus** (same copy) and, when a department has
  linked copies, a choice on save: "this campus only" / "also update the form on the linked copies" (form schema and
  name only; members, SLA and hours stay per campus).
- **People** lists everyone in the tenant (for a campus admin: their campus's tenant), with a column showing the
  campuses each person works in. Add person: the super admin picks the tenant; a campus admin adds to their own
  tenant. Team picks on People → Edit are per campus: the current campus's departments, as today, with a line listing
  their teams on other campuses.
- **Who may change a shared person** (my call): a campus admin edits a provider's name, phone and their teams on
  _their_ campus. Deactivating, password reset, changing role or email are allowed to a campus admin only when the
  person works on no other campus; otherwise only the super admin (the campus admin can take them off their own
  campus's teams instead). Making someone a campus admin is super admin only, as today.
- The campus dropdown for the super admin groups campuses by tenant.

### Reports

- Campus admin: unchanged, their campus.
- Super admin: the existing all-campus group report gains a tenant filter and a **By department** view: open / on
  hold / closed / overdue per `dept_key` across the tenant's campuses, with a per-campus breakdown.
- Provider on "All my campuses": the Home counts add up their campuses.

#### Removing someone from a campus, emails, existing accounts (my calls)

- Taking a provider off a campus = removing them from its teams/jobs, as today; existing rules for open tickets
  escalated to them apply unchanged. If it was their home campus, the home campus moves to another campus where
  they still work (or stays, if none).
- Emails: per-campus emails (morning brief, ticket mails) are sent per campus as today, so a provider on two campuses
  gets each campus's brief. A ticket link opens that ticket and switches the screen to the ticket's campus.
- Existing staff with separate accounts on different campuses are left as they are (no merge); one account can now
  simply be put on teams in any campus.
- Campus admins have one campus; "All my campuses" is for providers only.

## Words on screen

"Tenant" = the organisation; "Campus" = what the Tenants page lists today. Places that say "tenant" when they mean a
campus (e.g. "No tenant yet. Create one", "Pick a tenant first") are reworded to "campus".

## Constraints

- PostgreSQL migrations are additive (`ADD COLUMN IF NOT EXISTS`, new tables) and idempotent, like the existing ones.
- The e2e suite (`npm test`, ~2090 checks) must stay green; new checks are added for: org/campus creation with
  department reuse, a provider in two campuses (Home "All", filter, opening a ticket from the other campus, refused
  header for a campus they are not in), the department report.

## Left to the builder

- Exact UI layout of the Tenants & campuses page and the People campus picker, following the existing styles.
- How the provider's last chosen campus is remembered (localStorage `tid`, as the super admin's is today).
