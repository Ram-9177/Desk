# Settings → Roles & access

One page in Settings for every app's permissions. It is read from the same rules each app enforces (`access.js`),
so it always matches what people can really do. Admins with **People** see it: the super admin for any campus, a campus
admin for their own.

## People × apps

Each person of the campus, with their role in each app:

| App | What it shows |
|---|---|
| Tickets | Admin (and how many admin features are on), Provider (their teams), or No team |
| Canteen & food | All (admins), their canteen jobs (Manager, Counter, Kitchen, Owner, Store), or their own set |
| Food scores | All (admins) or Food team |
| Leads | Admin or Tele-caller |
| AI Mail | Mail admin, Manager, or their mailbox roles (Nodal, Escalation, Viewer, Replier, HR) and which mailboxes |
| Accounts | User, Admin or Head, with permissions and colleges (only when Accounts is on) |

Hover a role to see the details. Click it to go where it is changed:

- People;
- Canteen → Set up;
- Food scores;
- Leads → Set up;
- Mail → Settings;
- Settings → Accounts access.

An app switched off for the campus is shaded.

## Role matrix (RBAC)

Each app's roles against what they can do:

- **Tickets & admin:** the super admin, a campus admin and a provider. The campus admin features carry a *, because each can be
  turned off per admin in People → Edit → Features.
- **Canteen:** the 5 jobs against its 28 actions.
- **Leads, Food scores and AI Mail.**
- **Accounts:** User, Admin and Head against its 23 permissions.

## Campus apps (ABAC)

Which apps the campus has, and what each needs:

- **Switches:** the super admin switches Canteen, Notice board, Policies and AI Mail here (the same as Tenants → Features).
- **Elsewhere:**
  - Leads is switched in Leads → Set up.
  - Food scores need a service whose form type is Food.
  - Accounts shows which college the campus is.

The page changes no access by itself, apart from those campus switches. Each change is still made in its own place, with its own rules.

## Tests

`npm run test:accounts` checks the page against each app's real rules. That covers: people × apps for canteen jobs, tele-callers,
campus admin features and Accounts; the canteen and Accounts matrices; who may open it (not providers, not a campus admin with People
off, not another campus); and, in Chrome, the three tabs and a campus switch both ways.
