# Canteen combos, section printers, photo or emoji — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Kitchen sections with network (IP) printers that each print only their own items of a paid order, printed by a
print helper on one kitchen computer; combos students and the counter can order; a per-item photo-or-emoji choice.

**Architecture:** New tables in `canteen.js` SCHEMA. Paid orders create one print job per section; a helper
(`tools/print-agent.mjs`) on the campus LAN pulls jobs with a campus print key and writes ESC/POS to `ip:port` over TCP.
Combos are items (`is_combo`) with parts; order lines carry `parts`, which the KOT split, stock and kitchen use.

**Tech Stack:** Node 24 + Express + PostgreSQL; vanilla JS (`public/canteen.js`, `public/app.js`); Node `net` in the helper.

**Spec:** `docs/superpowers/specs/2026-12-01-canteen-combos-sections-printers-design.md`

## Global Constraints

- Counter bills unchanged (full bill at the counter print station). KOTs: section slips only once section printers are on.
- Section printers can be switched on only when the default section has a printer IP.
- Items of a section without IP / switched off print on the default section's printer under a line naming their section.
- Failed send: 3 automatic retries ~10 s apart, then `failed` (Kitchen: red, Reprint). Claimed > 2 min unreported → queued again. A job's second print says `REPRINT`.
- Combo: own price, no deal; "Sale on everything" skips combos; saves = Σ parts' price_now × qty − combo price (shown when > 0); sold out when any part is; bookable like items.
- Print key: shown once, stored as sha256 in `tenants.canteen_print_key_hash`, only this campus's jobs.
- Helper: no npm dependencies; ESC/POS raw TCP, default port 9100; 32 columns for 58 mm, 48 for 80 mm.
- Migrations additive/idempotent. `npm test`, `npm run test:campuses`, `npm run test:mail` stay green; `eslint .` 0 problems.

## Review Focus

- Printer unreachable (connection refused / timeout) → retries, then failed and visible, never lost (Task 2 test).
- Two helpers running with the same key → each job printed once (claim is atomic) (Task 2 test).
- Wrong or replaced print key → 401, no jobs leak (Task 1 test).
- Combo whose part is deleted / deactivated → combo shows sold out, cannot be ordered unbooked (Task 3 test).
- Category moved to another section after an order → already-created jobs keep their section (jobs store their lines) (Task 2 test).

---

### Task 1: Sections, print key, helper API and the helper

**Files:** Modify `canteen.js` (SCHEMA, routes, `PERMS` add `settings_print` "Kitchen printers"), Create `tools/print-agent.mjs`, Create `test/canteen-print.mjs`, `package.json` script `test:print`.

**Interfaces — Produces:**

- Tables `canteen_sections`, `canteen_print_jobs` (spec columns); `canteen_categories.section_id`; `tenants.canteen_print_key_hash`; `payOf(tn).sections_on` (bool, default false).
- Staff (`settings_print`): `GET /canteen/printers` → `{ on, helper: { seen_at, online }, has_key, sections: [...], categories: [{ id, name, section_id }] }`; `POST /canteen/sections`, `PATCH /canteen/sections/:id`, `DELETE /canteen/sections/:id`; `PUT /canteen/categories/:id/section {section_id}`; `POST /canteen/printers/key` → `{ key }`; `PUT /canteen/printers {on}`; `POST /canteen/sections/:id/test`.
- Helper (`x-print-key`): `GET /api/canteen-print/jobs` → `[{ id, ip, port, paper, lines, reprint }]` (claims); `POST /api/canteen-print/jobs/:id {ok, error}`.
- `tools/print-agent.mjs`: env `DESK_URL`, `PRINT_KEY`, `POLL_MS` (default 3000); exports `escpos(lines, paper, reprint) -> Buffer` for tests.

- [ ] Tests (test/canteen-print.mjs, fake printers = `net.createServer` on random ports): create sections HYD "Tea" (printer A), "Biryani" (printer B, default); assign categories; key create → helper with wrong key 401; `PUT /canteen/printers {on:true}` refused while default has no IP, accepted after; test print reaches printer A only; `escpos` output starts with `ESC @` and ends with a cut (`GS V`).
- [ ] Implement; run `npm run test:print`, then full suites; commit.

### Task 2: KOT split by section on payment

**Files:** Modify `canteen.js` (`queueKots(tid, o, { reprint })` called after `stockOut` in accept (≈1034) and POS (≈1095); print-queue station skips KOTs when `sections_on`; `POST /canteen/orders/:id/kot` re-sends; kitchen list returns `print: { sections:[{name,status}] }` and failed jobs).

**Interfaces — Consumes** Task 1 tables. **Produces** `queueKots`, job retry rules (`tries`, `next_at`).

- [ ] Tests: POS sale of 2 Tea + 1 Biryani → printer A gets only "2 x Tea", printer B only "1 x Biryani"; item in a section without IP prints on default under "[Tea]" heading; printer A down → 3 retries then `failed`, kitchen lists it, `POST /kot` re-sends and the slip says REPRINT; two helpers polling at once → each job printed once; moving a category after the order doesn't change the job; with sections off the station still gets the KOT and no jobs are made.
- [ ] Implement; tests; commit.

### Task 3: Combos

**Files:** `canteen.js` (`canteen_combo_parts`, `canteen_items.is_combo`, `POST/PATCH /canteen/combos[/:id]` {name, price, category_id, emoji, parts:[{item_id, qty}]} under `menu_items`; `menuOf` adds `is_combo`, `parts`, `saves_paise`, derived `sold_out`; order lines (≈603, ≈1074) add `parts:[{id,name,qty}]`; `needsOf` expands parts; deals/all skips `is_combo`; itemRules refuses deals on combos), `queueKots` expands parts.

- [ ] Tests: combo "Tea & Biryani" ₹100 of 1 Tea (₹15) + 1 Biryani (₹90) → saves 5; ordered at POS → A prints "1 x Tea (Tea & Biryani)", B "1 x Biryani (Tea & Biryani)"; part sold out → combo sold out; part deactivated → combo sold out; sale on everything leaves combo price; combo with no parts / a combo as part → 400.
- [ ] Implement; tests; commit.

### Task 4: Photo or emoji

**Files:** `canteen.js` (`canteen_items.show_photo`, itemRules `show_photo`, permission label "Item photos & emoji", `PATCH /canteen/items/:id {emoji, show_photo}` allowed with `menu_photos`), `public/shared.js` `itemEmoji` unchanged; screens use `it.img && it.show_photo !== 0`.

- [ ] Tests: `menu_photos`-only staff can set emoji and show_photo but not price (403); menu returns `show_photo`.
- [ ] Implement; tests; commit.

### Task 5: Screens

**Files:** `public/canteen.js`, `public/style.css`.

- Set up → **Printers** tab panel: on/off switch, helper status + key (Create / Replace, shown once with the run command), sections table (name, IP:port, paper, default, last result, Test print, Edit, Delete), category → section selects.
- Menu: **New combo** dialog (name, price, category, emoji, parts picker with qty, live "saves ₹X"); combo badge in lists.
- Student menu + Counter: combos with "Combo · saves ₹X" and parts under the name; sold out as items.
- Kitchen: per KOT card the section slips' status; failed → red "Printer failed · Reprint".
- Item edit: "Show: Photo / Emoji" when it has a photo.
- [ ] Browser check (Playwright script) of each screen; full suites; commit.

### Task 6: Finish

- [ ] Full review (fresh reviewer), fixes with failing tests first, all suites + lint, push branch and main, confirm CI.
