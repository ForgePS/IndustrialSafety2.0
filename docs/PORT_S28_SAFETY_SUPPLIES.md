# Port slice 28: Safety Supplies

1.0's Safety Supplies program (`industrial_supply_*`, `/safety-supplies`) tracked PPE and safety supplies: a catalog, supply rooms and their stock, lots and serial numbers, issues to employees, PPE assignments, requests, purchasing, counts, kits and inspections. It is coming to 2.0 in four parts:

- **28a:** the catalog, supply rooms, stock, receiving, issuing with training checks and signatures, returns, transfers, adjustments, PPE assignments and the movement record.
- **28b:** employee requests and QR request stations (see [Part 28b](#part-28b-requests-and-request-stations)).
- **28c:** vendors, purchasing and receiving, reorder, counts, unit inspections, kits and recalls (see [Part 28c](#part-28c-purchasing-counts-inspections-kits-and-recalls)).

Menu: **Equipment & Operations** → Safety Supplies (`/supplies`), and **My supply requests** (`/supplies/my-requests`) for everyone who can request.

## What changed from 1.0

- **Stock can't be counted twice.** In 1.0, two people issuing from the same stock at the same moment could both succeed. Each change now locks the stock row and checks the new on-hand and available amounts together, so stock never goes below zero unless the company setting allows it.
- **Every change is a movement.** Receiving, issuing, returns, transfers, adjustments and PPE returns each write a movement row: what, how many, where from and to, the lot or unit, the cost, who did it and why. Movements and issues can't be edited or deleted.
- **First-expiring lot first.** An issue takes stock from the lot that expires first, unless a lot is chosen. Expired and quarantined lots are never issued.
- **Training is checked before issuing.** An item can need training courses. Issuing it to someone without current completions is refused, unless the settings allow an override and the person issuing has `supplies.manage` at that location. The override reason is kept on the issue.
- **Returned PPE is scrapped unless it is fit.** PPE returned in good or fair condition can go back to stock. PPE returned damaged or unsafe is scrapped, and a serialized unit goes out of service. Lost PPE is recorded as lost.
- **Rights per location.** 1.0 gave anyone with supply access every supply room. 2.0 checks each right (view, issue, stock, manage) against the location of the supply room.

## Catalog

- **Items** have a number (made for you if left blank), a category, a unit, a package quantity, identification (manufacturer, model, SKU, barcode, UPC, PPE type, standards), stocking levels (minimum, maximum, reorder point, order quantity, lead time, standard cost), a usual supply room and notes.
- **Kind of item** sets the tracking: consumable, reusable, serialized (each unit gets an FAS- asset number), lot-controlled (stock is kept per lot, optionally with expiry dates) or assigned to the person it is issued to. Serial and lot tracking can't both be on, and expiry needs lot tracking. Tracking can't change once the item has stock movements.
- **Sizes (variants)** keep their own stock.
- **Safety:** how long until assigned PPE should be replaced, how often serialized units are inspected, and the training courses needed before the item is issued.
- **Employee requests:** whether employees may request the item and how many at once (used by 28b).
- **Categories:** 1.0's 11 standard categories (personal protective equipment, respiratory protection, fall protection, first aid, emergency response, lockout/tagout, confined space, welding and hot work, traffic and work zone, general safety, other), plus any the company adds.

## Supply rooms and stock

- A **supply room** is a room, warehouse, cabinet, vehicle or job box at a company location. Rooms can sit inside other rooms and have a custodian.
- Each room can set its own minimum, maximum and reorder point for an item.
- **Stock** shows on hand, reserved and available per item, size and room. The overview shows stock value, items at or under their reorder point (with a suggested order quantity), lots expired or expiring within the warning window, assigned PPE due for replacement, units out of service and the latest movements.

## Workflows

| Workflow | What it does |
|---|---|
| Receive | Adds stock to a room, with unit cost (keeps a weighted average cost), a lot number and expiry date for lot-controlled items, or a serial number for each unit of a serialized item |
| Issue | Gives items to a person in personnel or to a named contractor or visitor, from one room: sizes, quantities, lots (first to expire by default) and units, training checks, assignment to the person, and a signature (required unless the settings turn it off). The receipt is printable. |
| Return | Unused stock back to a room |
| Return PPE | An assignment comes back in good, fair, damaged or unsafe condition, or is lost |
| Transfer | Stock moved between rooms. Lots keep their numbers and expiry dates. |
| Adjust | A count or correction, with a reason |
| Quarantine | Takes a lot out of use, or puts it back |
| Unit status | Puts a serialized unit out of service, marks it lost or retires it |

## Settings

Allow negative stock (off by default), require a signature on issues (on), allow training overrides (off), and the expiry warning window (30 days).

## Access

| Permission | Lets people | Default roles |
|---|---|---|
| `supplies.view` | See the catalog, rooms, stock, issues, assignments and movements | Supervisor, location administrator, company administrator, owner, read-only |
| `supplies.issue` | Issue supplies and take returns | Supervisor, location administrator, company administrator, owner |
| `supplies.stock` | Receive, transfer, adjust, quarantine lots and change unit status | Location administrator, company administrator, owner |
| `supplies.manage` | Edit supply rooms and their levels, and override training checks. At company-wide scope, also the catalog, categories and settings. | Location administrator, company administrator, owner |

Supervisors and location administrators are granted these rights at location scope. Company administrators and owners have them organization-wide. Employees have none. The feature key is `safety_supplies`.

## Files

- **Database:** `20261213100000_s28_safety_supplies.sql`, which creates:
  - Tables: settings, counters, categories, supply rooms, items, variants, stock, lots, serial units, issues, transfers, assignments, movements and activity.
  - 31 `forge_supply_*` functions.
  - Guards: changes only through the workflow, issues and movements kept as recorded, and records stay within one company.
  - RLS on every table, plus permissions, grants and the menu entry.
- **Rules:** `src/lib/forgeSupplyRules.ts`, covering tracking, stock state, suggested order, expiry, first-expiring-lot order, the issue cart and PPE return disposition.
- **Server:** `src/lib/forgeSupplyAccess.ts` (rights per location, loaders) and `src/lib/forgeSupplyServer.ts` (page session).
- **Pages and components:** `src/app/(back)/supplies/` (overview, items, rooms, receive, issue, issues, transfer, adjust, return, assignments, movements, settings) and `src/components/supplies/`.

## Tests

Run from `apps/web`:

- **Rules:** `node --experimental-strip-types --test tests/port-s28-supplies-rules.test.cjs` (12 tests).
- **Database:** `node tests/port-s28-supplies-db.cjs` (12 groups). Covers:
  - Settings, the catalog and tracking rules.
  - Receiving lots and units, and issuing first-expiring-lot first while skipping expired and quarantined lots.
  - Stock that can't go below zero, and two issues at once.
  - Training checks and overrides, PPE returns and transfers with lots.
  - Adjustments, the guards, other companies refused, and permissions, grants and the menu.
- **Browser:** `tests/port-s28-supplies.spec.cjs` (6 tests). Covers:
  - A supply room, plus a lot-controlled and a serialized item.
  - Receiving two lots and two units.
  - An issue refused for missing training, then made with an override and a signature, with the lots and unit checked in the database.
  - The harness returned damaged and scrapped.
  - A counted adjustment in the movements.
  - An employee refused access.

## Part 28b: requests and request stations

### What changed from 1.0

- **Stock is reserved on approval.** In 1.0 an approved request didn't hold anything, so the same stock could be promised twice. Approving now reserves each item in the supply room; handing over or cancelling releases it.
- **Handing over is an issue.** Fulfilling a request goes through the 28a issue, so lots (first to expire), serialized units, PPE assignment, training checks and the signature all apply. The issue is linked from the request's timeline.
- **Contractors and visitors only where the station allows.** A station QR is open to anyone only when the station takes contractors and visitors. Otherwise the QR asks for an employee number, and the request is made in that employee's name.
- **A status link instead of a login.** Someone who asks at a station gets a link to their request. Only a hash of the link is stored.
- **Notices go to the right people.** A new request goes to the people the station names, or, if it names nobody, to everyone with `supplies.issue` at the supply room's location. Urgent requests say so first. The requester is told when the request is approved, backordered, ready, denied, handed over or cancelled, if their personnel record has a login.

### Requests

- **Who asks:** an employee in the app (My supply requests), an employee or a contractor/visitor at a station, or the supplies team on someone's behalf (a phone call, someone at the counter).
- **What a request holds:** SSR- number, supply room, items (with sizes) or items not on the list, quantities, priority (routine, needed soon, urgent), needed-by date, work area and notes.
- **The request form checks:** only requestable items, at most the item's maximum per request, a size where the item has sizes, and the station's rules. The database checks everything again.

| Step | What it does |
|---|---|
| Start review | Marks it in review and takes it, if nobody has it yet |
| Approve | Approves each item, or fewer than asked. 0 turns that item down. Stock items are reserved. |
| Backorder | Marks items that can't be filled yet, with an expected date. Approve once they come in. |
| Deny | Needs a reason. Only before anything is approved. |
| Ready for pickup | Tells the requester |
| Hand over | Issues what was approved, with a signature. It can be partial, and "close" releases the rest. |
| Cancel | Needs a reason. Releases anything reserved. The requester can cancel their own open request. |
| Note / message | A note goes on the timeline. A message is shown to the requester. |

### Request stations

- A station belongs to one supply room and gets a QR code when it is added. If the QR is lost, a new one can be made from the station page, and archiving the station archives its QR codes.
- **What it offers:** every requestable item, items in chosen categories, chosen items only, or only what is in stock in the room.
- **Stock shown:** none, "in stock / low / out" (5 or fewer is low, as in 1.0), or the exact number.
- **Options:** take contractors and visitors, items not on the list, urgent requests, notes and out-of-stock items. A paused station shows on a scan but takes nothing.
- **Scan menu:** "Request safety supplies" and "My supply requests", with every request logged on the QR's scan log.

### Access

`supplies.request` (own scope) lets people ask for themselves. Employees, read-only users, supervisors, location administrators, company administrators and owners have it. Reviewing and handing over needs `supplies.issue` at the request's location. Setting up stations needs `supplies.manage` there.

### Files

- **Database:** `20261214100000_s28b_supply_requests.sql`. It creates:
  - Tables: stations, requests, request lines and request events.
  - Functions: station save and archive, requestable items, submit, review, assign, approve, backorder, deny, ready, fulfil, cancel and note.
  - The `supply_station` QR target, extended guards, RLS, the permission and the menu entry.
- **Server:**
  - `src/lib/forgeSupplyRequests.ts` (loaders, status links, requester session).
  - `src/lib/forgeSupplyNotify.ts` (notices).
  - `src/app/(back)/supplies/requestActions.ts`.
- **Pages:**
  - `src/app/(back)/supplies/requests/`, `stations/` and `my-requests/`.
  - `src/app/scan/[token]/supplies/` (request form, my requests, status link).
  - Components in `src/components/supplies/` (`RequestForm`, `RequestActions`, `FulfilForm`, `StationForm`, `RequestDetailView`).

### Tests

Run from `apps/web`:

- **Rules:** `node --experimental-strip-types --test tests/port-s28b-supply-requests-rules.test.cjs` (7 tests).
- **Database:** `node tests/port-s28b-supply-requests-db.cjs` (6 groups): stations, submitting, review/approve/backorder, ready and fulfil, guards, and the permission and menu.
- **Browser:** `tests/port-s28b-supply-requests.spec.cjs` (7 tests). Covers:
  - A station and its open QR code.
  - A contractor asking without a login, and the status link.
  - An employee identified by number asking for a size.
  - A signed-in employee's urgent request, and the notice to the team.
  - Approve, ready and hand over, with stock reserved and released, the signed issue and the requester's notices.
  - Deny with a reason, and an employee cancelling their own request.
  - Archiving the station and its QR code.

## Part 28c: purchasing, counts, inspections, kits and recalls

### What changed from 1.0

- **Receiving an order is receiving stock.** In 1.0 a purchase order and the stock it brought in were kept apart. Receiving against an order now goes through the 28a receive, so lots, expiry dates, serial numbers, the weighted average cost and the movement record all apply. Each delivery is a receipt (RCT-) that can't be edited.
- **Orders can be received in parts and closed short.** An order is part received until every line is in. When the rest isn't coming, it is closed short with a reason.
- **Approval by someone else.** With "purchase orders need approval" on, an order is approved before it is marked ordered, and the person who wrote it can't approve it.
- **Reorder knows what is on order.** The suggested quantity for low stock takes off what is already on open orders to that supply room, and a draft is made per preferred vendor and room.
- **Counts adjust from the stock as it is when posted.** Stock moving while a count is under way isn't lost: the count posts its difference to the current stock. Lots are counted one by one; serialized units are inspected, not counted. Only one count can be open per room.
- **A failed inspection takes the unit out of use.** A unit in stock that fails comes off available stock and goes out of service. A unit with a person that fails is marked unsafe so it is returned. Passing can put an out-of-service unit back.
- **Kits are restocked from a supply room.** A restock takes stock first-expiring-lot first and records what went in. A kit's status (ready, needs restock, has expired items) follows its contents.
- **Recalls find what is affected.** A recall lists the lots and serial numbers (or every one of the item), then finds them in stock and with people. Each is quarantined, removed or cleared, and a held unit has to come back first.

### Vendors and purchasing

- **Vendors** (VEN-): contact, account number, terms and address. For each item they sell: part number, price, pack size, minimum order, lead time and whether they are the preferred vendor (one per item and size).
- **Purchase orders** (PO-): a vendor, the supply room it ships to, lines (catalog items with sizes, or something described), tax and shipping. A line's cost defaults to the vendor's price, then the item's last or standard cost.

| Step | What it does |
|---|---|
| Approve | Only from draft. With approval required, not by the writer. |
| Mark as ordered | The order date (today when blank), expected date (from the vendor's lead time when blank) and the vendor's reference |
| Receive | What came in on each line, with lot, expiry and serials. Never more than is still to come. Updates the vendor's last price. |
| Close short | Only when part received. Needs a reason. |
| Cancel | Before anything is received. Purchase requests on it go back to approved. |

- **Reorder low stock** lists stock at or under its reorder point in the rooms the person buys for, with what is on order and the preferred vendor. Chosen rows become draft orders. Rows without a preferred vendor are ordered by hand.
- **Purchase requests** (PRQ-): anyone who stocks or buys at a room can ask purchasing to buy something, with estimated costs and a needed-by date. Purchasing approves or rejects it, then puts it on a new draft order or one already going to the same room. The requester can cancel their own. The setting "people may raise purchase requests" turns them off.

### Counts

A count (CNT-) is a cycle count, a full count or a spot check of a supply room, optionally of one category. It can be blind (expected quantities hidden while counting). Counts are saved as you go and submitted once every line is counted. With "counts need approval" on, a count with differences waits for a manager, who approves it (stock is adjusted) or sends it back to be recounted.

### Inspections

Serialized units due or overdue for inspection are listed, using the item's inspection interval and the inspection warning window (14 days by default). An inspection records the kind, date, inspector, a checklist, pass or fail, the unit's condition, deficiencies, corrective action and the next date. Inspections can't be edited or deleted.

### Kits

A kit (KIT-) is a first aid, spill, eyewash, AED, fire, trauma or other kit kept at a place and restocked from a supply room. It lists what should be in it. A check records what was found and when items expire. A restock fills what is short. Kits can be put out of service and archived.

### Recalls

A recall (RCL-) holds the notice: title, manufacturer, reference, item, model, lots and serial numbers, and what to do. Saving it looks for what is affected, and "Look again" looks again. Each record found is quarantined, removed from stock or cleared as not affected. The recall closes once nothing is left open; quarantined items may stay held for the maker.

### Settings

Purchase orders need approval (off), people may raise purchase requests (on), counts need approval (off), blind counts by default (off), and the warning window for inspections and kit checks (14 days).

### Access

| Permission | Lets people | Default roles |
|---|---|---|
| `supplies.purchase` | Vendors, purchase orders, reorder, and deciding and ordering purchase requests at the location | Location administrator, company administrator, owner |
| `supplies.inspect` | Inspect serialized units and check kits | Supervisor, location administrator, company administrator, owner |

Receiving against an order needs `supplies.purchase` or `supplies.stock`. Counts need `supplies.stock`, and approving them `supplies.manage`. Setting up kits and recalls needs `supplies.manage`. Restocking kits and dealing with what a recall found needs `supplies.stock` (or `supplies.manage`) where it is.

### Files

- **Database:** `20261216100000_s28c_supply_purchasing.sql`. It creates:
  - Tables: vendors and vendor items, purchase orders and lines, purchase requests and lines, receipts and receipt lines, counts and count lines, inspections, kits, kit contents and kit checks, recalls and recall matches.
  - 46 `forge_supply_*` functions, including new versions of the 28a apply, receive and adjust functions that link movements to receipts, counts, kits and recalls.
  - The five new settings, extended guards, RLS, and the two permissions with their grants.
- **Rules:** `src/lib/forgeSupplyRules.ts` (order totals, line and receiving checks, what each status allows, count progress, due dates, inspection checks, kit status and shortfall, recall actions).
- **Server:** `src/lib/forgeSupplyPurchasing.ts` (loaders), `src/app/(back)/supplies/purchasingActions.ts` and `purchasingData.ts`.
- **Pages:** `src/app/(back)/supplies/vendors/`, `orders/` (with `reorder/` and `requests/`), `counts/`, `inspections/`, `kits/` and `recalls/`, with components in `src/components/supplies/` (`PurchasingForms`, `CountForms`, `InspectionForm`, `KitForms`, `RecallForms`, `SupplyDialog`, `ActivityCard`, and `formLines` for the form rows the server pages build).

### Tests

Run from `apps/web`:

- **Rules:** `node --experimental-strip-types --test tests/port-s28c-supply-purchasing-rules.test.cjs` (11 tests).
- **Database:** `node tests/port-s28c-supply-purchasing-db.cjs` (10 groups). Covers:
  - Vendors and what they sell.
  - Purchase requests: approve, reject, order, back to approved, cancel.
  - Purchase orders: lines, approval by someone else, ordering, receiving in parts, closing short and cancelling.
  - Reorder: the preferred vendor, less what is on order.
  - Counts: per lot, stock moving during the count, approval, sending back, one open count per room.
  - Inspections, kits and recalls.
  - The guards, and the permissions and grants.
- **Browser:** `tests/port-s28c-supply-purchasing.spec.cjs` (8 tests). Covers:
  - A vendor and its preferred item.
  - Reorder to a draft order, marked ordered, part received with the stock checked, and closed short.
  - A purchase request approved and put on an order.
  - A count that posts a missing item.
  - A failed inspection taking a unit out of service.
  - A kit set up and restocked from the supply room.
  - A recall found, quarantined and closed.
  - The new settings on the settings page.

## Part 28d: reports, reminders, imports, the 1.0 copy and the personnel card

### What changed from 1.0

- **Reports are in Reporting.** 1.0's supply reports were their own pages. In 2.0 they are part of the report library, so they can be filtered, grouped, saved, shared, scheduled and exported as CSV or PDF, like every other report.
- **The monthly department email is a scheduled report.** 1.0 emailed "Monthly Safety Supplies by Department" on the 1st. In 2.0 the setting makes a saved report of last month's usage by department and schedules it for 8:00 on the 1st in the company's time zone. It goes to whoever turned it on and to the people with `supplies.manage` (25 at most). Recipients can be changed in Reporting like any schedule. Turning the setting off pauses the schedule.
- **Reminders come as one daily digest.** 1.0 sent a notice per item. 2.0 sends each person one digest a day with only what is new to them: low or out-of-stock items, lots expiring or expired, PPE due for replacement or overdue, units due for inspection and kits due for a check. Each person gets only the kinds their rights cover at that location. Stock that recovers and runs low again is reported again.
- **Imports are new.** 1.0 had no supply import. The Import Center now takes a catalog file and an opening stock file, with a dry run and rollback.
- **1.0's supply data can be copied** with the data copy tool (see `docs/DATA_MIGRATION_1X.md`).

### Reports

All need `supplies.view`, and show only the locations that right covers.

| Report | Shows | Default period |
|---|---|---|
| Supplies on hand | Stock per item, size and room with min, max and status (out, low, ok) and value | None |
| Supply movements | Every movement with kind, quantity, cost, person and department | Last 30 days |
| Supply usage summary | Received, issued, returned, adjusted, moved and kit restocks per item and room | Last 30 days |
| Supplies by department | Issued, returned, moved and net use with cost per department, item and room (1.0's monthly email) | Last month |
| PPE assignments | Who holds or held what, since when, and when it is due for replacement | All time (by issue date) |
| Supply lots and expiry | Lots with days left and expiry state | None |
| Supply purchase orders | Orders with vendor, status and totals | Last 90 days |
| Supply unit inspections | Inspections with result | Last 90 days |

### Reminders

`/api/supplies/cron` runs daily (`scripts/run-forge-crons.mjs`, with `FORGE_CRON_SECRET`) for every company with Safety Supplies on and a supply room. The warning windows are the settings already there: expiry warning days for lots, the new PPE replacement warning days, and the inspection warning days for units and kits. `forge_supply_notice_log` records what each person was told, so a subject is reported once per stage (and per due date for PPE, units and kits).

### Imports

| Type | Permission | Does |
|---|---|---|
| Safety supply items (catalog) | `supplies.manage` | Adds items, or updates them when the item number, barcode or name matches. Categories are found by name or code. |
| Safety supply stock (opening stock) | `supplies.stock` | Receives stock into a supply room (found by code or name), with lot and expiry for lot items. Serialized items aren't imported: receive them with their serial numbers. |

Rolling back removes an imported item only while nothing uses it, and reverses imported stock with an adjustment ("Import rolled back") only while nothing else has moved that item in that room since. The newest receipt goes first.

### Settings

Reminders on (on), PPE replacement warning (30 days), and email the monthly department report (off).

### Personnel card

A person's page shows the PPE they hold, with replacement dates, and their last five issues. It shows to people whose supplies rights cover the person's location, and only when there is something to show.

### Files

- **Database:** `20261217100000_s28d_supply_reports.sql`. It adds:
  - The new settings and the link to the monthly saved report.
  - `forge_supply_notice_log`.
  - The two import types and their rollback functions.
  - `supplies` as a module the 1.0 copy can switch over.
- **Rules:** `src/lib/forgeSupplyReportRules.ts` (usage by department and item, reminder digests).
- **Reports:** `src/lib/forgeSupplyReports.ts`, added to `src/lib/forgeReportCatalog.ts`.
- **Reminders:** `src/lib/forgeSupplyReminders.ts` (also keeps the monthly report's schedule in step with the setting) and `src/app/api/supplies/cron/route.ts`.
- **Imports:** `src/lib/forgeImportRules.ts` (fields and checks) and `src/lib/forgeImportAdapters.ts` (the two adapters).
- **1.0 copy:** `scripts/legacy-migration/forge1xMap.ts` and `migrate-tenant.cjs` (the `supplies` module).
- **Personnel card:** `src/components/supplies/PersonnelSupplyCard.tsx`.

### Tests

Run from `apps/web`:

- **Rules:** `node --experimental-strip-types --test tests/port-s28d-supply-reports-rules.test.cjs` (13 tests): usage by department and item, reminder keys and digests, the settings, and the two import types.
- **Database:** `node tests/port-s28d-supply-reports-db.cjs` (5 groups). Covers:
  - The settings and the monthly report link.
  - Import types and dependents.
  - Removing imported items and reversing imported stock.
  - The reminder log, and the cutover module.
- **1.0 copy:** `node --experimental-strip-types scripts/legacy-migration/legacy-migration-db.cjs` (from the repository root) copies a seeded 1.0 company's supplies and checks the counts, notes, values and a second run.

## Part 28e: the rest of 1.0's supply data, and a browser check of 28d

### What changed

- **Nothing has to be finished in 1.0 before the copy.** 28d copied the catalog, rooms, stock, lots, units, PPE and the stock history. The copy now also brings 1.0's requests (with their lines, history and what they hold), purchase orders with their lines and receipts, counts, kits, unit inspections, transfers, signed issues and the settings, open or closed. `docs/DATA_MIGRATION_1X.md` says how each is mapped.
- **Signed issues are 2.0 issue records.** Each 1.0 issue keeps the recipient's printed name and signature, gets an `ISS-` number, and its movement points at it, as 2.0's own issues do.
- **What open requests hold stays held.** The request line keeps its reserved amount and the stock's reserved goes up to match, so available stock is the same in 2.0 as in 1.0.
- **Movements point at what caused them:** an issue, a transfer, a receipt or a count.
- Recalls, purchase requests, vendor prices and reorder rules aren't copied: 1.0 had tables for them but nothing that filled them. Any rows found are reported.

### Files

- **1.0 copy:** `scripts/legacy-migration/forge1xMap.ts` (mappers for requests, lines, events, purchase orders, counts, kits, inspections and settings) and `migrate-tenant.cjs` (the `supplies` module reads 13 more 1.0 tables and the issue signatures).
- **Browser check:** `apps/web/tests/port-s28d-supply-reports.spec.cjs`.

### Tests

- **1.0 copy:** `node --experimental-strip-types scripts/legacy-migration/legacy-migration-db.cjs` (from the repository root). The seeded company adds a second room and a transfer into it, a signed issue, a purchase order part received with its receipt, a count waiting for approval, an approved request holding stock (with a custom line), a contractor's fulfilled QR request, kits (one in a room that isn't copied), a failed inspection with a photo, settings and a recall. It checks each record, the links from movements, what stock is held, the notes, the numbering and a second run.
- **Browser (28d):** from `apps/web`, `SMOKE_BASE_URL=http://localhost:3000 npx playwright test tests/port-s28d-supply-reports.spec.cjs --reporter=line --workers=1`. It covers three things:
  - A person's page shows PPE they hold and their issue.
  - Settings: a longer PPE warning, and the monthly department report becomes a scheduled saved report; the card then warns.
  - Reporting lists the eight supply reports, and on-hand stock and PPE assigned show the item.

## Part 28f: inspection photos and 1.0's supply audit log

### What changed

- **Inspections have photos.** 1.0 kept photos on a unit inspection. In 2.0 an inspection's page has an Evidence panel (record evidence, as on CAPAs and incidents). People who may inspect the unit can add photos there.
- **The 1.0 copy brings both:** an inspection's photos become evidence on the copied inspection, and 1.0's supply audit log becomes 2.0 supply activity on the record it was about. Nothing about supplies is left only in 1.0. `docs/DATA_MIGRATION_1X.md` has the details.

### Files

- **Record type:** `supply_inspection` in `src/lib/forgeResourceRegistry.ts` (Safety Supplies, `supplies.view` to see, `supplies.inspect` to add, scoped by the inspection's location).
- **Page:** `src/app/(back)/supplies/inspections/[id]/page.tsx`.
- **1.0 copy:** `scripts/legacy-migration/forge1xMap.ts` (`supplyInspectionPhotos`, `supplyAuditSubject`, `mapSupplyAudit`) and `migrate-tenant.cjs`.

### Tests

- **Browser:** from `apps/web`, `SMOKE_BASE_URL=http://localhost:3000 npx playwright test tests/port-s28f-inspection-photos.spec.cjs --reporter=line --workers=1` uploads a photo to a failed inspection and checks it is kept on it.
- **1.0 copy:** `node --experimental-strip-types scripts/legacy-migration/legacy-migration-db.cjs` (from the repository root). The seeded inspection has a photo, which is uploaded and recorded on the copied inspection. Five audit entries are seeded: three are copied (an item added, an inspection on its unit, a settings change with its values) and two are noted (a request, and a room that isn't copied).
