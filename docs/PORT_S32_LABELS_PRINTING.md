# Port slice 32: Labels & Printing

1.0's print service (`legacy/forge-platform`: `industrial_label_templates*`, `industrial_printer*`, `industrial_print_*`, `industrial_bridge_pairing_codes`, `/modules/print-manager`, and the Windows `forge-printer-bridge`) designs labels, renders them and sends them to label printers. Companies print asset, LOTO, supply, inspection, training, DOT, sanitation, OSHA and emergency labels from those modules.

It comes to 2.0 in five parts:

- **32a:** media profiles, label templates with draft and published versions, a designer with a live preview, ZPL export, and printing a label from the browser at its real size.
- **32b:** printers, printer bridges and print jobs, printing to a printer through the Windows Forge Printer Bridge, the print queue, cancel and reprint (below).
- **32c:** the Print label button and dialog in the modules that print labels, with each module's label fields, plus print batches (below).
- **32d:** printer groups and routing rules (with failover), print supplies (ribbons and label stock), print analytics, direct Bluetooth printing to Brady printers from the browser, and HTML label templates (below).
- **32e:** the 1.0 copy (module `printing`): media, templates, bridges, printers, groups, routing rules, supplies and print history (below). Bridges stay paired: 1.0 kept each token as its plain SHA-256, as 2.0 does, so the copied hash still matches. Each bridge's server address still has to be changed to 2.0's.

Menu: **System Tools** → Labels & Printing (`/printing`).

## Permissions

| Permission | 1.0 | Allows |
| --- | --- | --- |
| `printing.view` | `industrial.printer.view`, `view_logs` | See templates, media, printers, bridges and print jobs. |
| `printing.print` | `print`, `quick_print`, `reprint`, `cancel` | Print labels to printers at their locations, and reprint or cancel their own jobs. |
| `printing.templates` | `manage_templates`, `manage_media` | Write label templates and media profiles. |
| `printing.manage` | `manage`, `manage_defaults`, `manage_bridge`, `pair_bluetooth`, `run_diagnostics` | Printers, bridges and pairing (routing and supplies in 32d), and every job at their locations. |

Templates and media profiles are company-wide. Printers and bridges belong to a location; `printing.print` and `printing.manage` are scoped by location. A printer or bridge with no location needs a company-wide grant.

## 32a: templates, media and the renderer

### Media profiles

Media profiles are label stock: manufacturer, printer model, part number, size, continuous or die-cut, printable area and orientation. A company starts with 1.0's four Brady i4311 profiles: Asset Label 4×4, 4×2 and 2×1, and Supply Label 3×2.

### Label templates

- **Fields.** A template has a code (unique in the company), a name, a category, a description and an on/off switch.
- **Versions.** Each version holds the size, DPI (300 for the Brady i4311), the layout and the template's fields. A template has at most one draft and one published version.
  - Publishing the draft archives the version that was published before.
  - A published or archived version never changes.
  - A new draft starts as a copy of the latest version.
- **Layouts.** There are two:
  - **Elements:** text, field text, QR code, Code 128 barcode, rectangle and line, placed in inches.
  - **Standard:** brand, title, subtitle, lines, QR code, caption and footer lines. Text shrinks and lines drop until everything fits, as in 1.0.

  Content can hold `{{field}}` placeholders, filled from the template's fields or from the record being printed.
- **ZPL.** Export writes ZPL II for Zebra printers, as 1.0 did.

### Rendering

- Labels render to SVG on the server at the label's DPI, in plain TypeScript.
- QR codes and barcodes are drawn as shapes, not embedded images, so the preview is sharp at any zoom. The SVG prints at the label's exact size in inches.
- **Browser printing.** It prints one label per page, at the label's size. 32a prints a template with values typed in. 32c prints from records.

### What changed from 1.0

- **HTML layouts.** 1.0 also had HTML templates. 32a kept them without printing them; 32d prints them as 1.0's production server did (see 32d).
- **Rules in the database.** Publishing and archiving are checked by the database, not only by the server code that calls it.
- **Tested barcodes.** Code 128 switches between code sets B and C, and its check digit is tested against known encodings.

### Where it lives

- Migration: `apps/web/supabase/migrations/20270120100000_s32a_label_templates.sql`. It adds the tables, the version rules, `forge_label_new_draft`, `forge_label_publish`, `forge_label_media_defaults`, the permissions and the menu entry.
- Renderer (pure): `apps/web/src/lib/forgeLabelRender.ts`. Input checks: `forgeLabelRules.ts`. Data: `forgeLabels.ts`.
- Pages: `apps/web/src/app/(back)/printing`. That covers the template list, new template, template, designer (`/design`), print (`/print`), the ZPL download (`/zpl`), and media. Components are in `apps/web/src/components/printing`.

### Tests

- `node --experimental-strip-types --test apps/web/tests/port-s32-labels-rules.test.cjs`: placeholders, Code 128, wrapping, both layouts, ZPL and input checks.
- `node apps/web/tests/port-s32-labels-db.cjs`: template codes, the version rules, media defaults, closed tables and functions, permissions and the menu.
- `SMOKE_BASE_URL=http://localhost:3000 npx playwright test tests/port-s32-labels.spec.cjs --reporter=line --workers=1` (from `apps/web`): designing, publishing, ZPL, printing, the next draft, media, and access.

## 32b: printers, bridges and print jobs

### The Forge Printer Bridge

The bridge is 1.0's Windows service (`legacy/forge-platform/forge-printer-bridge`). It finds the label printers on its computer, collects jobs, downloads each label as a PNG, checks it, and prints it. 2.0 serves the same API as 1.0, so the same bridge works unchanged:

- **Address.** Paths are under `/api/v1/printer-bridge/v1`. Set the bridge's server address (`ApiBaseUrl`) to 2.0's address, including `/v2` (for example `https://app.example.com/v2`).
- **Answers.** 1.0's envelope: `{ data, meta: { requestId, correlationId } }`, and errors as `{ error: { code, message } }`.
- **Pairing.** On the Bridges page, someone with `printing.manage` makes a code such as `FPB-123-456` for a location. The code is shown once and works once, for 10 minutes; only its SHA-256 is kept. The bridge sends it to `POST pair` and gets its access token, kept only as its SHA-256. Wrong codes are limited to 10 per address per 10 minutes.
- **Calls.** Every other call carries `X-Bridge-Device-Id` and `X-Bridge-Access-Token`; a device id in the path must match the header.
  - `POST bridges/{deviceId}/heartbeat` every 30 seconds. A bridge counts as online if it was heard from in the last 2 minutes.
  - `POST bridges/{deviceId}/printers` with the printers it sees. New printers arrive unpublished, at the bridge's location; known ones get their status and health.
  - `GET bridges/{deviceId}/jobs?limit=` hands out waiting jobs, highest priority and oldest first, at most 25. Each job goes to one poll, even when two arrive at once. Jobs past their 24 hours expire instead. Jobs for unpublished printers wait.
  - `POST jobs/{jobId}/status` reports progress. Only the job's own bridge can. A repeated success is acknowledged; anything else after a job is finished is refused.
  - `GET bridges/{deviceId}/connect-info` describes polling. 2.0 has no WebSocket push: the bridge polls.
- **Labels.** Each job comes with a link to its PNG and the PNG's SHA-256. As with 1.0's signed S3 link, the bridge downloads it without headers. The link opens that one label and works for 15 minutes. A job handed out again keeps its link while it's good.

### Printers

The Printers page lists a location's printers. Someone with `printing.manage` sets each printer's display name, location and loaded media, and publishes it so people can print to it. One printer per location can be the default. A test print (1.0's) works on unpublished printers too: it waits until the printer is published.

### Printing and the queue

- **Printing.** The print page now offers the published printers at the person's locations, default first, next to "This computer's print dialog". The label is rendered once, as a PNG at the label's DPI (@resvg/resvg-js, with the DejaVu fonts in the Docker image), and stored with the job and its SHA-256.
- **Print jobs.** The Print jobs page lists the person's own jobs, plus every job at the locations where they have `printing.manage`. A job's page shows the label sent, its values, and what happened: queued, sent to the bridge, printing, printed or failed, with who or what did it.
- **Cancel.** A job that isn't finished can be cancelled; the bridge isn't handed it. If the bridge already had it, the label may still print.
- **Reprint.** Reprinting sends the same PNG again, to the same printer or another. A printed label needs a reason.
- **Removing a bridge.** Its token stops working, its printers are removed and its waiting jobs cancelled.
- **Finished jobs.** Printed, failed, cancelled and expired jobs never change; the database refuses it. Job events are append-only.

### What changed from 1.0

- **Polling only.** 1.0 could also push jobs over a WebSocket. The bridge already falls back to polling, which 2.0 serves.
- **Labels in the database.** 1.0 kept label PNGs in S3. 2.0 keeps them with the job (a few KB each) and serves them through the bridge's link, so there's no bucket to set up.
- **Rules in the database.** Claiming, finished jobs and append-only events are enforced by the database.

### Where it lives

- Migration: `apps/web/supabase/migrations/20270121100000_s32b_printers.sql`. It adds the tables, the job rules, `forge_bridge_pair`, `forge_bridge_claim_jobs`, and `printing.manage` with its grants.
- Bridge API: `apps/web/src/app/api/v1/printer-bridge/v1`. Helpers: `apps/web/src/lib/forgePrinterBridgeApi.ts`.
- Rules (pure): `apps/web/src/lib/forgePrintingRules.ts`. Data and rendering: `forgePrinting.ts`. Actions: `apps/web/src/app/(back)/printing/printer-actions.ts`.
- Pages: `/printing/bridges`, `/printing/printers`, `/printing/jobs` and `/printing/jobs/[id]` (with `/label`, the PNG).

### Tests

- `node --experimental-strip-types --test apps/web/tests/port-s32-printers-rules.test.cjs`: pairing codes, status reports, online and available, the printer list, and the claim payload.
- `node apps/web/tests/port-s32-printers-db.cjs`: pairing, claiming, expiry, finished jobs, append-only events, deletes, closed tables and the permission.
- `SMOKE_BASE_URL=http://localhost:3000 npx playwright test tests/port-s32-printers.spec.cjs --reporter=line --workers=1` (from `apps/web`): a stand-in bridge pairs, reports printers and prints a label sent from the print page; reprint, cancel, removing a bridge, and access.

## 32c: printing from records, and batches

### The Print label dialog

The modules' record pages have 1.0's **Print label** button, for people with `printing.print` (or `printing.manage`). Its dialog sets:

- **Printer:** the person's published printers, default first, or this computer's print dialog. The last printer, label stock and copies are remembered in the browser, as in 1.0.
- **Label:** the standard label at a label stock size (the company's media profiles, then 1.0's four built-in sizes), or a published template at its own size.
- **Copies.** For several records, also which label to start at and, for a printer, whether to stop at the first failed label.
- **Content:** the title and QR code always print. Each other detail is ticked on or off, and a few start ticked for each module.
- **QR size and text size**, from 50% to 150%, for the standard label.

A live preview shows the first label. The standard label follows 1.0's layout: title, a "Name: value" line for each ticked detail (up to 12), the QR code, caption and footer. A record's text is printed as written; it never fills a `{{placeholder}}`. A template fills its fields and placeholders from the record's values, and says which ones the records are missing.

### Where it prints from

| Module | 2.0 page | QR code on the label |
| --- | --- | --- |
| Equipment | `/assets/[id]`; the asset list prints the assets shown | The asset's QR code, for people who can see QR codes |
| LOTO | `/loto/[id]`; the procedure list prints the page shown | The equipment's LOTO QR code (made when the procedure is printed) |
| Personnel | `/personnel/[id]` | A link to the person's page |
| Inspections | `/inspections/[id]` | A link to the inspection |
| OSHA | `/osha/cases/[id]` | None; the employee's name is never printed |
| Emergency | `/emergency/[id]` | None |
| Sanitation | `/sanitation/areas/[id]`, `/sanitation/pests/[id]` | The area's or device's QR code |
| Safety Supplies | `/supplies/items/[id]`, `/supplies/stations/[id]` | The station's QR code (items have none) |
| Fleet (1.0's DOT vehicles) | `/fleet/vehicles/[id]` | The vehicle's QR code |
| Training | `/training/portal`, when a kiosk link is made | The kiosk link. 2.0 keeps only its hash, so the label prints when the link is made. |

A record with no QR code yet says so in the dialog.

### Batches

Several records sent to a printer make a batch: one job per label, in list order, up to 200. The database counts a batch's jobs as they finish, and its status follows: waiting, printing, then printed, partly printed, failed or cancelled. With **stop at the first failed label**, a failure cancels the labels the bridge hasn't collected. `/printing/batches/[id]` shows each label's status and problem, and cancels the rest. The jobs page lists recent batches, and a job links to its batch.

### What changed from 1.0

- **Pages, not workspaces.** 1.0 opened the dialog from module workspaces. 2.0 puts it on each record's page, and on the equipment and LOTO lists for batches.
- **Printing through the browser too.** Any record's label can go to this computer's print dialog, one label per page at the label's size.
- **No new QR codes on view.** 1.0 could make an asset's QR code while opening the dialog. 2.0 makes them where QR codes are managed. LOTO still makes its QR code when a procedure is printed.
- **Re-delivery.** As in 1.0, a job stays claimable by its bridge until the bridge reports on it, and the bridge skips job ids it already has. 32b's database check expected two overlapping polls never to get the same job. They can, so the check now tests what 1.0 promises.

### Where it lives

- Migration: `apps/web/supabase/migrations/20270130100000_s32c_print_batches.sql`. It adds batches, a job's batch, place and record type, the counting triggers, and stop on failure.
- Rules (pure): `apps/web/src/lib/forgeRecordLabels.ts` (values, content choices, the standard label, stock) and `forgeModuleLabels.ts` (each module's label fields).
- Actions: `apps/web/src/app/(back)/printing/record-label-actions.ts`. Components: `PrintLabelButton.tsx` (the dialog), `RecordLabelButton.tsx` (shown only to people who print labels), `BatchCancelButton.tsx`, `printLabelSvgs.ts`.
- Pages: `/printing/batches/[id]`.

### Tests

- `node --experimental-strip-types --test apps/web/tests/port-s32-record-labels-rules.test.cjs`: values, content choices, the standard label and its sizes, and each module's fields.
- `node apps/web/tests/port-s32-record-labels-db.cjs`: batch counts and status, stop on failure, a job keeping its batch, deleting a batch, and closed tables.


## 32d: routing, supplies, analytics, Bluetooth and HTML labels

### Routing and failover

When the company has routing rules, the Print label dialog and the template print page start on **Choose for me (routing rules)**. It picks the printer the way 1.0's Print Manager did:

1. The enabled routing rule with the highest priority (then by name) whose conditions all fit the label: module, kind of record, location and division. A rule with no conditions fits every label.
2. With no rule that fits, the default printer at the record's location, then the company's default printer (no location). A company with one default printer anywhere uses it for records with no location.

A rule sends labels to a printer or to a **printer group**. A group tries its printers in order and uses the first that can print now. If none can, the job waits at the first. If a rule's printer can't be used (not published, removed, or another company's), the dialog says so: it doesn't go on to the defaults, because the rule says where those labels belong.

Without rules, the dialogs start on the default printer, as before. The person can still pick a printer, a group or this computer's print dialog. The dialog says where the label goes and why. A batch is routed by its records' location and division only when every record shares them.

**Fallback printer.** A printer can name another printer as its fallback (1.0's printer profile). When the chosen printer's bridge is offline or the printer isn't ready, the dialog offers the fallback, and uses it only if the person ticks **Print to … instead**. The server works the route out again when printing; if the printer it would use is no longer the one the person saw, it asks them to look again instead of printing somewhere else.

**Print routing** (`/printing/routing`, for people with `printing.manage`) lists rules and groups with their forms, and **Check where a label goes** shows the route for a module, location and kind of record. People with the grant at some locations set up rules, groups and printers at those locations.

### Print supplies

**Print supplies** (`/printing/supplies`) keeps an estimate of what is left of each printer's labels, ribbon, paper, cards, specialty media, toner, ink or other supply, with a low and a critically low mark. A supply belongs to one printer or, for people with the grant for the whole company, to all printers together.

When a job finishes (completed, or sent to a printer that doesn't report back), the database takes its copies off the printer's labels, paper, specialty media, cards and ribbon (1.0's list; toner, ink and other supplies are corrected by hand). The level follows: OK, low, critically low, empty, with each mark included. When it gets worse, the people chosen for the supply get an in-app notification that links to the page (only active members of the company). **Replaced** starts a new roll; **Correct** sets what is really left.

Managers see the supplies of printers at their locations. Anyone who gets a supply's alerts can see that supply.

### Print analytics

**Print analytics** (`/printing/analytics`, for people with `printing.manage`) covers the last 30 days by default, or any range up to a year, in company dates. It counts jobs, labels printed, reprints and cancellations, the share that failed, the average wait and print time, jobs by module, why jobs failed, labels by day, each printer's jobs, labels, failures and print time, and the latest failed jobs. It can be narrowed to a module or a printer. People with the grant at some locations see only the jobs at those locations.

### Bluetooth printing to Brady printers

A Brady label printer (for example the i4311) can print straight from the browser over Bluetooth, with no bridge computer, as in 1.0's Direct Bluetooth. It works in Chrome and Edge on a computer or Android device with Bluetooth, not in Safari, Firefox or on iPhones.

- **Pairing.** On the printers page, **Pair a Brady over Bluetooth** opens the browser's Bluetooth chooser. The printer is published at once with the location chosen. A printer is paired once per company.
- **Printing.** A label sent to a Bluetooth printer becomes print jobs as usual. The browser then connects to the printer (the person picks it in the chooser the first time each visit), draws each label, and sends them in groups of ten, checking the printer between groups. The jobs are marked printing, then printed or failed, like a bridge's.
- **Faults.** When the printer reports a new fault, runs out of labels, or runs out of ribbon on labels that need it, the run pauses and says which label is next. **Resume** carries on from there; **Leave the rest waiting** keeps them in the queue. A waiting job's page has **Print over Bluetooth**, so it can be printed later from any computer next to the printer.
- **Test prints and reprints** of a Bluetooth printer print over Bluetooth too.

2.0 uses Brady's own Web SDK (`@bradycorporation/brady-web-sdk` 3.3.3, the version 1.0 used, under Brady's licence). **Its analytics are turned off**: with them on, the SDK looks up the computer's public IP address and sends usage to Brady through Google Analytics. 2.0 turns this off as it starts the SDK, so nothing goes to Brady or Google. The SDK keeps a printer's Bluetooth ownership id in the browser's local storage, as it did in 1.0.

### HTML label templates

1.0's HTML templates rendered with a headless browser when one was installed on the server. 1.0's production image had none, so they always printed through its fallback: tags removed, the first line as the label's title and up to twelve more lines, on the standard label. 2.0 prints them the same way, on purpose, with no browser on the server. Placeholders are filled after the tags are removed, so a value is printed as written. The designer has an HTML box for these templates, and says that colors, sizes and pictures don't print. For control over where things go, make an elements template.

### What changed from 1.0

- **Fallbacks are still never silent.** As in 1.0, a fallback printer is used only when the person accepts it. 2.0 also checks, when printing, that the route hasn't changed since the person saw it.
- **Rules can't print across companies.** The database refuses a rule, group, group printer, supply or fallback from another company.
- **Supply alerts are in-app notifications** to the people chosen, sent only when the level gets worse (1.0's rule), and say which printer.
- **Bluetooth from the usual places.** 2.0 prints over Bluetooth from the Print label dialog, the template print page, the job page and the printer page.

### Where it lives

- Migration: `apps/web/supabase/migrations/20270205100000_s32d_print_routing.sql`. It adds fallback printers, Bluetooth pairing, groups and their printers, routing rules, supplies with their level, counting and alerts, and the analytics function.
- Rules (pure): `apps/web/src/lib/forgePrintRoutingRules.ts` (routing, supplies, report dates), `directBatch.ts` (a Bluetooth run, its pauses and resume), `htmlLines` and `htmlAsFields` in `forgeLabelRender.ts`.
- Server: `apps/web/src/lib/forgePrintRouting.ts` (destinations and resolving a route). Actions: `apps/web/src/app/(back)/printing/routing-actions.ts`, and routing in `record-label-actions.ts` and `printer-actions.ts`.
- Browser: `apps/web/src/lib/bradyBluetooth.ts` (the Brady SDK), `components/printing/useDirectPrint.tsx`, `useDestination.tsx` (the printer picker), `BluetoothPair.tsx`, `RoutingPanel.tsx`, `SupplyPanel.tsx`.
- Pages: `/printing/routing`, `/printing/supplies`, `/printing/analytics`.

### Tests

- `node --experimental-strip-types --test apps/web/tests/port-s32-routing-rules.test.cjs`: rule matching and order, defaults, groups, shared places, records' locations, Bluetooth printers, supply forms and percent, report dates, HTML labels, and Bluetooth runs with a fake printer (groups of ten, pauses, resume, faults, ribbon, failed labels, unrecorded labels).
- `node apps/web/tests/port-s32-routing-db.cjs`: saving groups in order, same-company checks, fallbacks, Bluetooth pairing once, supply counting, levels and alerts, analytics by company date, location, module and printer, and closed tables.
- `SMOKE_BASE_URL=http://localhost:3000 npx playwright test tests/port-s32-routing.spec.cjs --reporter=line --workers=1` (from `apps/web`): a group and two rules made on the routing page, the route check, the fallback offered and used on a print page, a supply counted down to low with its notification and replaced, analytics, the Bluetooth pairing box, the HTML editor, and no routing changes without `printing.manage`. Run it on its own: its rules change where other specs' labels go.

## 32e: the 1.0 copy

Labels & Printing joins the 1.0 → 2.0 copy as module `printing` (`scripts/legacy-migration/migrate-tenant.cjs`; the procedure is [DATA_MIGRATION_1X.md](DATA_MIGRATION_1X.md)). What each 1.0 record becomes, and what is noted, is listed there under **Labels & Printing**. In short:

- **Set-up comes across as it was:** media, templates with their versions and fields, bridges, printers (with their 1.0 printer profile), printer groups, routing rules and supplies.
- **Bridges stay paired.** 1.0 kept each bridge's token as its plain SHA-256, as 2.0 does, so the copied hash still matches. A bridge comes across offline; it is online once it reaches 2.0, which needs its server address changed to 2.0's (the bridge's settings, or 1.0's install configuration). Its printers come across offline and not ready until the bridge reports them.
- **Print history is history.** Batches, jobs and their events keep 1.0's statuses and times. A job 1.0 hadn't finished (queued, printing, result unknown) comes across expired, saying what it was, so 2.0 never prints it.
- **A copied job's label stays where 1.0 stored it.** 1.0 rendered each label once and kept the PNG in its document storage. 2.0 keeps that object key on the job (`legacy_artifact_key`) and reads it from `forge-1x-documents` for the job page and for reprinting, when the job has no label of 2.0's own. 1.0 didn't keep the values a label was printed with, so a copied job has none.

### Where it lives

- Migration: `apps/web/supabase/migrations/20270206100000_s32e_print_1x_copy.sql` (the module for the cutover record, and `forge_print_jobs.legacy_artifact_key`).
- The copy: `PRINT_SOURCE` and the printing section of `scripts/legacy-migration/migrate-tenant.cjs`; the mapping in `scripts/legacy-migration/forge1xMap.ts` (`mapLabelVersion`, `mapPrintBridge`, `mapPrinter`, `mapPrintJob` and the rest).
- 2.0: `jobLabel` in `apps/web/src/lib/forgePrinting.ts`, used by `/printing/jobs/[id]/label` and reprint.

### Tests

- `node --experimental-strip-types --test scripts/legacy-migration/forge1xMap.test.cjs`: template codes, version statuses, layouts and fields, media, bridges, printers and their profiles, group order and strategies, routing rules, supplies, jobs (finished and not), events and batches.
- `node --experimental-strip-types scripts/legacy-migration/legacy-migration-db.cjs` (the copy's end-to-end test, run in CI): a 1.0 company with media 2.0 already has and media too large, a template code to clean and one 2.0 already uses, two published versions and a draft, a paired bridge and one still pairing, a printer with a profile, a Bluetooth printer and one on the unpaired bridge, a round-robin group, rules by site, by department and to a printer not copied, two supplies, and history: a batch with a printed and a failed label, a label still queued, and a reprint. It checks each against 2.0, and that applying again copies nothing twice.
