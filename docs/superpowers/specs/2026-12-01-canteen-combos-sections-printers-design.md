# Canteen: combos, kitchen sections with IP printers, photo or emoji

## Intent

A campus canteen runs several kitchen sections (e.g. Biryani, Pizza & Burger, Drinks), each with its own thermal
printer on the campus network. A paid order's KOT must print **split by section**: each section's printer prints only
the items that section makes. Managers also want **combos** (several items at one price) that students and the counter
order like any item, and a per-item choice of **photo or emoji**, with photo upload kept as a permission.

## What exists today

- Printing: a _print station_ is a browser on a counter or kitchen computer that polls `/canteen/print/queue` and prints
  bills and KOTs with the computer's own printer (`kotHtml` / `billHtml`, `window.print`). One KOT per order.
- The server runs in AWS (stmarys-desk.supercxo.ai): it cannot open a connection to a printer's IP on the campus LAN.
- Permissions (`can.*`): `menu_items`, `menu_photos` ("Item photos"), `menu_categories`, `kitchen`, `print_bill` …
- Items have an optional photo (`image_key`) and an emoji (`emoji`, or automatic from the name); a photo always wins.

## Goals

1. **Kitchen sections**: Set up → Printers lists sections (name, printer IP, port, paper 58/80 mm, on/off). Each menu
   category is assigned to a section; uncategorised items and categories without one go to the **default section**.
2. **KOT split by section**: when an order is paid (accepted), one print job per section that has items in it. A combo
   is split into its parts, so a part goes to its own section's printer.
3. **Print helper**: one kitchen computer on the campus network runs `tools/print-agent.mjs` (Node). It fetches the
   campus's print jobs from the desk, sends each as ESC/POS text over TCP to the section printer's IP:port, cuts the
   paper, and reports printed / failed. Setup screen shows whether the helper is online and each section's last result;
   a **Test print** per section; failed jobs can be **reprinted** from the Kitchen screen.
4. **Combos**: Menu → New combo: name, price, category, photo/emoji, and its parts (items and quantities). Shown to
   students and on the counter like an item, with "saves ₹X" against the parts' prices. Sold out when any part is sold
   out. Ordering stores the combo with its parts; KOTs, the kitchen screen and stock (recipes) use the parts; reports
   count the combo as sold (and its parts in the kitchen view).
5. **Photo or emoji**: an item with a photo gets a choice "Show: Photo / Emoji". The photo-and-emoji choice belongs to
   the `menu_photos` permission (renamed "Item photos & emoji"); `menu_items` can also pick the emoji when adding or
   editing an item.

## Non-goals

- Bills keep printing through the counter print station (no IP printer for bills in this round).
- No printer drivers, Bluetooth or USB printing in the helper: network ESC/POS (raw TCP, default port 9100) only.
- No change to how campuses without sections print: with section printers off, KOTs print as today.

## Anti-goals

- A KOT printed twice by two helpers, or lost silently: a job is claimed once; a failure is visible and reprintable.
- The print key leaking: it is shown once, stored hashed, works only for that campus's print jobs, and can be replaced.

## Approaches considered

1. **Print helper on one kitchen computer pulling jobs (chosen by the user).** Works with the server in the cloud: the
   helper connects out to the desk (HTTPS) and in to the printers (LAN).
2. One browser print station per section (each section's computer prints with its own printer). No extra software, but
   one computer per section; the user has one computer for all printers.
3. Server pushes to printer IPs directly: impossible from AWS to a campus LAN without a VPN.

## Design

### Data

- `canteen_sections (id, tenant_id, name, printer_ip, printer_port DEFAULT 9100, paper '58'|'80', is_default INT, active INT,
sort_order, last_status, last_error, last_at, created_at)`; at most one `is_default` per campus.
- `canteen_categories.section_id` (nullable → default section).
- `canteen_combo_parts (combo_id, item_id, qty, PRIMARY KEY (combo_id, item_id))`; `canteen_items.is_combo INT DEFAULT 0`;
  `canteen_items.show_photo INT DEFAULT 1`.
- `canteen_print_jobs (id, tenant_id, order_id, section_id, kind 'kot'|'test', lines JSON, status 'queued'|'sent'|'printed'|'failed',
tries, error, created_at, claimed_at, printed_at)`.
- Print key: `tenants.canteen_print_key_hash` (sha256), set from Set up → Printers ("Create key" / "Replace key").

### Server

- On payment confirmed (`accepted`) — online, counter POS, or later reprint — when the campus has ≥1 active section with
  a printer IP: create one `kot` job per section with that section's lines (token, time, service, table/delivery, note,
  items with combo parts expanded). Otherwise unchanged.
- Helper API (header `x-print-key`, no user session): `GET /api/print-agent/jobs` (claims up to 10 queued jobs, marks the
  helper seen), `POST /api/print-agent/jobs/:id` `{ ok, error }`. A claimed job not reported in 2 minutes is queued again.
- Staff API (`settings_print` permission, new, under Set up): sections CRUD, category → section, key create/replace,
  test print, helper status. Kitchen (`kitchen` / `print_bill`): list failed jobs, reprint a section's KOT.

### Helper (`tools/print-agent.mjs`)

- `DESK_URL=https://… PRINT_KEY=… node tools/print-agent.mjs` on the kitchen computer; no dependencies beyond Node.
- Polls every 3 s; renders lines to ESC/POS (init, centred bold double-size token, 32/48 columns by paper, cut);
  `net.connect(port, ip)` with a 5 s timeout; reports the result. Logs to the console; Ctrl+C stops it.

### Screens

- Set up → **Printers**: helper online/offline + key; sections table (name, IP:port, paper, default, categories, last
  result, Test print, Edit); category assignment per section.
- Menu → **New combo** (and Edit) with the parts picker; combos listed with a "Combo" badge.
- Student menu and Counter: combos like items, "Combo · saves ₹X", parts listed under the name.
- Kitchen: each KOT card shows which sections it went to and a red "Printer failed · Reprint" when one failed.
- Item edit: "Show: Photo / Emoji" when it has a photo.

### Decisions on open points

- **Section slips replace the whole-order KOT (user's decision).** With section printers on (Set up → Printers switch,
  allowed only when the default section has a printer IP), the print stations no longer print KOTs; the Kitchen
  screen's "Print KOT" re-sends that order's section slips. Bills are unchanged.
- **Nothing is dropped (my call):** items of a section without a printer IP, or switched off, print on the default
  section's printer, under a line naming their section.
- **A duplicate beats a lost KOT (my call):** a failed send retries by itself 3 times (about 10 s apart), then the job
  is _failed_: red on the Kitchen screen with Reprint. A claimed job not reported in 2 minutes is queued again. Any
  second print of a job says **REPRINT** at the top.
- **Combos and deals (my call):** a combo's price is its own; it carries no deal, and "Sale on everything" skips
  combos. "Saves ₹X" = the parts' current prices (deals included) × qty − the combo price, shown only when positive.
- **Sold-out combos (my call):** a combo is sold out when any part is; like any sold-out item it can still be booked
  (the canteen confirms), and the KOT marks the out-of-stock part as booked.

## Left to the builder

- Exact ESC/POS layout within the paper width; wording on the screens; polling intervals within reason.
