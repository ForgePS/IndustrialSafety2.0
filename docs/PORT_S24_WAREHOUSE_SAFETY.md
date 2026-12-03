# Port slice 24: Warehouse Safety

1.0 had a **Warehouse Safety module** (`legacy/forge-platform`: `industrial_warehouse_safety_records`, high-risk code `WAREHOUSE_SAFETY`). It was a generic table of titled rows: title, status, date, site, department and person. Nothing in it was specific to warehouses.

This slice builds what the parity matrix asks for ("warehouse inspections, housekeeping, rack/storage hazards, dock safety, traffic controls, CAPA and analytics") on these rules:

| Rule | What the slice does |
|---|---|
| ANSI MH16.1, RMI; OSHA 1910.176(b) | Storage racks are recorded with their beam and bay capacities, a posted load plaque, anchoring and protection. A load check compares a planned load with the posted capacities. |
| SEMA rack inspection guidance | Rack damage is graded green, amber or red. For an upright bent over a 1 m gauge, the front face is green up to 5 mm and amber up to 10 mm; the side face is green up to 3 mm and amber up to 6 mm; anything beyond is red. A measurement sets the grade, and the inspector can only make it worse. |
| ANSI MH16.1 (beam deflection) | Beam deflection under load over span/180 is red. A residual set over span/900 is amber. |
| SEMA (action on damage) | Red damage puts the rack out of service: the bays are offloaded and isolated, then the part is replaced. Amber damage restricts the rack and must be repaired within 28 days (a setting). Green damage is recorded and rechecked. |
| SEMA / RMI inspection frequency | An internal inspection every 30 days and an expert inspection every 365 days (settings). An expert inspection also counts as internal. |
| NFPA 13 | The top of storage stays at least 18 in below standard sprinkler deflectors and 36 in below ESFR ones (settings). |
| OSHA 1910.178(k)(1)-(3), 1910.30(a) | A dock check before each trailer is worked: restraint engaged or wheels chocked, trailer floor sound, a jack under an uncoupled trailer, the dock plate or leveler secured and rated for the heaviest truck and load, interior lights, area clear. A failed check marks the trailer unsafe. |
| OSHA 1910.176(a), 1910.178(n) | Zones record aisle width against the widest vehicle: a one-way aisle needs the vehicle plus 3 ft, a two-way aisle twice the vehicle plus 3 ft. They also record pedestrian separation, a speed limit, mirrors at intersections, and a posted rating for mezzanines. |
| OSHA 1910.22(a), 1910.37, 1910.176(c), 1910.178 | Housekeeping/egress and traffic/pedestrian walkthrough checklists are seeded into the Inspections module, whose findings already open corrective actions. |

Menu: **Compliance Programs** → Warehouse Safety (`/warehouse`).

## What it does

### Zones

- **Kinds:** racking, bulk storage, dock, staging, aisle, battery charging, mezzanine, cold storage, yard, other.
- **What is recorded:**
  - storage height, sprinkler type and deflector height, floor load rating and whether it is posted;
  - traffic (none, one-way, two-way), aisle width, widest vehicle or load, pedestrian separation, speed limit and mirrors.
- **Problems** (`forge_warehouse_zone_problems`):
  - `aisle_width`: the aisle is narrower than the traffic needs;
  - `pedestrian_separation`: vehicles share the zone with no walkways or barriers;
  - `speed_limit`: no speed limit set;
  - `mirrors`: two-way traffic without mirrors;
  - `sprinkler_clearance`: storage is too close to the sprinklers;
  - `load_rating`: a mezzanine with no posted rating.
- The form shows the problems as you type. A zone can be archived once no racks or docks are left in it.

### Racks

- **Numbering:** `RK-0001`, per company.
- **What is recorded:**
  - location and zone, label, type and manufacturer;
  - bays, levels, beam and bay capacity, top of storage and flue space;
  - load plaque, anchoring, column protection and end-of-aisle guards;
  - installed date and the last inspections.
- **Status** follows the open damage. Red damage makes the rack out of service and amber damage makes it restricted; otherwise it is in service. A rack can be removed with a reason.
- **Standing** (`forge_warehouse_rack_standing`) gives the next internal and expert due dates and these problems:
  - red damage not offloaded;
  - out of service until repaired;
  - amber damage past its repair date;
  - no load plaque, not anchored, or no beam capacity;
  - an inspection overdue;
  - flue space under 3 in;
  - storage too close to the zone's sprinklers.

### Inspections and damage

- **Inspections:** internal or expert. An expert inspection needs the inspector's name. The checklist has ten items (`WAREHOUSE_RACK_CHECKLIST`) answered yes, no or N/A; a "no" needs at least one damage item. Inspections are kept as recorded.
- **Damage:**
  - bay, level and component;
  - an optional measurement (upright front or side, beam under load, beam residual set) with the beam span;
  - grade, description and photos (private bucket, 5 MB each).
- **Repair dates:** red damage is due the day it is reported, amber within the setting, and green is "accepted" with no follow-up.
- **Follow-up:**
  - **Offload:** only red or amber. Red damage must be offloaded before it can be repaired.
  - **Repair sign-off:** needs a note saying what was replaced or who confirmed the rack is safe.
  - Once every amber and red item is repaired, the rack goes back in service.
- **Cause and forklift (24d):** every damage record has a cause: forklift impact, another vehicle, product handling or unknown (the default; older records are unknown). For a forklift impact the in-app report and inspection forms also offer the forklift (any of the company's powered trucks from slice 19 that isn't retired, those at the rack's location first). The QR damage form asks for the cause only, never for a forklift. The rack page shows the cause and links the forklift; the forklift's page lists the rack damage it caused (for people who can see warehouse records).
- **Corrective action:** opened from amber or red damage (source type "Rack damage", linked once). The record link goes to the rack.

### Docks

- **What is recorded:**
  - door number, zone;
  - leveler or plate type and its rated capacity (required unless there is none);
  - restraint (vehicle restraint, wheel chocks or both);
  - lights, driver signal light, in or out of service.
- **Dock checks:**
  - **Numbering:** `DC-YYYY-00001`.
  - **What is recorded:** operation, trailer, carrier, whether the tractor is attached, and the heaviest truck and load.
  - **Answers:** the items that apply to that door (`dockChecklistFor`).
  - **Refusals:** a check isn't accepted at an out-of-service door, or with an item unanswered.
  - **Result:** safe or unsafe, with the problems listed. The answers can't be changed afterwards.
- **After an unsafe check:** the trailer can be released, and a corrective action can be opened (source type "Dock check", linked once).

### Pages

- **Overview** (`/warehouse`):
  - counts;
  - red damage (not offloaded first) and amber damage past its repair date;
  - inspections due or overdue;
  - unsafe trailers still at the dock;
  - zone problems;
  - a 12-month rack damage trend by grade;
  - open corrective actions;
  - links to the walkthrough templates.

  For managers, opening it seeds the templates (`forge_warehouse_ensure_templates`).
- **Racks** (`/warehouse/racks`):
  - **List:** filters by location, zone and status, and a CSV export (`/warehouse/racks/export`).
  - **Forms:** new and edit, with live set-up problems.
  - **Rack page:** standing, details, the load check, damage with offload, repair and corrective action, inspections, the QR code and activity.
  - **Actions:** inspect (`/inspect`), report damage (`/report`), a printable inspection record (`/print`), and remove.
- **Docks** (`/warehouse/docks`):
  - list, new and edit;
  - **Door page:** unsafe trailers still at the door, with release and corrective action, recent checks, the QR code and activity;
  - the dock check (`/check`).
- **Collisions** (`/warehouse/collisions`, 24d; linked from the overview's damage trend): rack damage over the last 12 months at the locations you can see, each record counting as one impact:
  - tiles: all damage, forklift impacts, the share graded red or amber, and racks with repeat impacts;
  - impacts by month, with the forklift and red-or-amber counts;
  - racks with repeat impacts: 2 or more in the last 90 days (`repeatImpactRacks`), with the first and last date;
  - by zone, by forklift (forklift impacts only, linked to the truck) and by cause.
- **Zones** (`/warehouse/zones`): grouped by location, with new and edit (live problems) and archive.
- **Settings** (`/warehouse/settings`): company-wide managers only. It also lists the walkthrough templates.
- **QR codes:** made from the rack or door page. Their target types are `warehouse_rack` and `warehouse_dock`. They are kept out of the generic QR form, which only allows editing them with the target unchanged.
  - **Rack QR, "Report rack damage":** for an employee identified by number on an employee-number QR, or a signed-in member with a warehouse permission at the rack's location. Anonymous visitors identify first (`?next=warehouse-damage`). The report is saved as via QR under the visitor's name.
  - **Rack QR, "Inspect this rack":** signed-in users with `warehouse.inspect` or `warehouse.manage` there.
  - **Dock QR, "Dock check":** signed-in users with `warehouse.inspect` there.
  - Each use is logged in the QR's scan log: report issue or inspection complete, with record type `warehouse_rack` or `warehouse_dock_check`. A denied use is logged too.

### Reminders

- **Route:** `GET /api/warehouse/cron` (or POST) with Bearer `FORGE_CRON_SECRET`. It runs hourly as the `warehouse` job in `apps/web/scripts/run-forge-crons.mjs`, so unsafe trailers are caught quickly; the notice log keeps every other reminder to once per subject, stage and due date.
- **What it sends:** in-app and email notices, once per subject, stage, due date and person (`forge_warehouse_notice_log`).
  - Internal and expert rack inspections due within the reminder window, or overdue, go to `warehouse.inspect` holders at the location.
  - Red damage not offloaded, and amber damage past its repair date, go to `warehouse.manage` holders at the location.
  - An unsafe dock check not released after 2 hours goes to `warehouse.inspect` holders at the location.
- **Dashboard:** for `warehouse.manage`, "Racks out of service" and "Rack damage past its repair date".

### Imports (24c)

Racks and dock doors can be imported through the Import Center (`/imports`, types "Storage racks (warehouse)" and "Dock doors (warehouse)"; `warehouse.manage` company-wide). Rows save through `forge_warehouse_rack_save` and `forge_warehouse_dock_save`, so the usual checks apply.
- **Racks** match an existing one by rack number, else by label at the location. Columns follow the rack CSV export's headings. New racks are numbered, and the zone is found by name at the location. Inspection dates count for new racks only.
- **Doors** match by door number at the location.
- **Duplicates** are skipped or updated (only the cells given).
- **Rollback** removes a created rack or door while nothing has been recorded on it (inspections, damage, dock checks, a QR code, record links), keeping its history. An updated one is restored.

See `PORT_S23_IMPORT_CENTER.md`.

### Settings

| Setting | Default | Range |
|---|---|---|
| Internal rack inspection | Every 30 days | 7–90 |
| Expert rack inspection | Every 365 days | 90–730 |
| Amber damage repaired within | 28 days | 1–90 |
| Clearance below standard sprinklers | 18 in | 12–60 |
| Clearance below ESFR sprinklers | 36 in | 18–60 |
| Reminder window | 14 days | 1–60 |

## Permissions

| Permission | Lets you |
|---|---|
| `warehouse.view` | See racks, damage, docks and dock checks, zones and trends |
| `warehouse.report` | Report rack damage |
| `warehouse.inspect` | Record rack inspections and dock checks, offload damaged bays and release trailers |
| `warehouse.manage` | Set up racks, docks and zones, sign off repairs, open corrective actions and change the settings (company-wide only) |

All four can be scoped to locations. Default grants by role:

| Role | Permissions |
|---|---|
| Employee | View and report (location) |
| Read-only | View (organization) |
| Supervisor | View, report and inspect (location) |
| Location administrator | All four (location) |
| Company administrator, owner, safety manager, company admin | All four (organization) |

## Schema

`20261202100000_s24_warehouse_safety.sql`:
- **Feature and menu:** feature `warehouse_safety`, menu `nav.warehouse`, and the corrective action source types `warehouse_rack_damage` and `warehouse_dock_check`.
- **Tables:**
  - `forge_warehouse_settings`;
  - `forge_warehouse_zones`;
  - `forge_warehouse_racks`, `forge_warehouse_rack_inspections` and `forge_warehouse_rack_damage`;
  - `forge_warehouse_docks` and `forge_warehouse_dock_checks`;
  - `forge_warehouse_activity` and `forge_warehouse_notice_log`. The log's once-only key treats nulls as equal.
- **Workflow functions** (service role only; they raise plain-language errors):
  - `forge_warehouse_zone_save`, `forge_warehouse_zone_archive`;
  - `forge_warehouse_rack_save`, `forge_warehouse_rack_remove`, `forge_warehouse_rack_inspect`;
  - `forge_warehouse_report_damage` (via `report` or `qr`; an anonymous reporter gives a name), `forge_warehouse_damage_offload`, `forge_warehouse_damage_repair`;
  - `forge_warehouse_dock_save`, `forge_warehouse_dock_check`, `forge_warehouse_dock_release`;
  - `forge_warehouse_link_capa`, `forge_warehouse_save_settings`, `forge_warehouse_ensure_templates`.
- **Checks:** `forge_warehouse_zone_problems` and `forge_warehouse_rack_standing`.
- **Helpers:**
  - `forge_warehouse_damage_grade` and `forge_warehouse_aisle_needed`;
  - `forge_warehouse_settings_for`;
  - `forge_warehouse_today` gives the company's calendar day;
  - `forge_warehouse_rack_refresh` sets the status from the damage.
- **Guards:**
  - Every table changes only inside the workflow functions.
  - Inspections and activity are append-only. Nothing is deleted.
  - Recorded damage keeps what was found; only its follow-up fields change, and closed damage stays closed.
  - A dock check keeps its answers; only the release and the corrective action link are added.
  - Every link stays inside one company, and damage photos must be under the company's folder.
- **Storage:** the private bucket `forge-warehouse`. Paths are `<org>/racks/<rack>/<file>`.

`20261202110000_s24b_warehouse_ui.sql`: the QR target types `warehouse_rack` and `warehouse_dock`, and `forge_guard_qr_target` extended for them (every earlier target is kept).

`20261203110000_s24c_warehouse_imports.sql`: the Import Center types `warehouse_racks` and `warehouse_docks`, the rack and dock tables in `forge_import_dependents`, and `forge_warehouse_rack_remove_imported` / `forge_warehouse_dock_remove_imported` (service role only). These work only while the record's import is rolling back. They refuse a removed rack or archived door, and one with inspections, damage, dock checks, a QR code or record links. Otherwise they delete it with its notice log and add a "removed" activity entry; the activity is kept.

`20261203120000_s24d_warehouse_collisions.sql`:
- **Damage columns:** `forge_warehouse_rack_damage` gains `cause` (`forklift_impact`, `other_vehicle`, `product_handling`, `unknown`; default unknown) and `forklift_id` (`forge_forklifts`, set null on delete). A forklift is allowed only for a forklift impact.
- **Damage function:** `forge_warehouse_add_damage` (used by the report and the inspection) takes the cause and forklift. Naming a forklift without a cause means a forklift impact. The activity entry says the cause.
- **Company guard:** the forklift must be the company's.

**App side:**
- The registries have the `warehouse_rack` resource type and the generated-CAPA source.
- `forgeCapaSourceLink` links back to the damage or the dock check.
- The page-side mirror of the rules is `apps/web/src/lib/forgeWarehouseRules.ts`.

## Tests

- **Unit:** `node --experimental-strip-types --test apps/web/tests/port-s24-warehouse-rules.test.cjs` (8; 24d: repeat impacts, counts and the red-or-amber share) and `apps/web/tests/port-s24c-warehouse-imports.test.cjs` (6: rack and dock import fields, export headings, option labels, match keys, row and record problems).
- **Database:** `node apps/web/tests/port-s24-warehouse-db.cjs` (10 groups; needs Docker). It covers:
  - zones: refusals, the problems, the aisle and sprinkler math, and duplicate names;
  - racks: numbering, set-up refusals, standing problems, zone archive and rack removal refusals;
  - grades and the "only worse" rule, report refusals, and photos outside the company;
  - rack status from damage, red offloaded before repair, and the amber repair date;
  - inspections: a failed item needs damage, an expert needs a name and counts as internal;
  - dock checks: results and problems, refusals at an out-of-service door and for unanswered items, and the release;
  - corrective actions linked once, and the templates seeded once;
  - guards: workflow only on real rows, recorded damage fixed, inspections and activity append-only, dock check answers fixed, one company;
  - no access for anon or signed-in users;
  - permissions, grants, the menu and the bucket.
- **Database (24c/24d):** `node apps/web/tests/port-s24c-warehouse-imports-db.cjs` (4 groups; needs Docker). It covers:
  - the import types and dependents;
  - remove-imported refused outside a rollback and with inspections, damage, dock checks or a QR code, and removing otherwise with the history kept;
  - the damage cause and forklift: the default, a forklift implying a forklift impact, a forklift refused for another cause or from another company, the activity entry;
  - no direct access.
- **Reminders:** `node apps/web/tests/port-s24-warehouse-cron.cjs` (10 checks; needs the dev server). It covers:
  - internal due soon, internal and expert overdue, red not offloaded, amber late, and an unsafe trailer after 2 hours, each once per recipient, in-app and email;
  - nothing for a quiet rack, amber damage still in time, a fresh unsafe check or a released trailer;
  - a second run sending nothing;
  - a wrong secret refused.
- **Playwright:** `port-s24-warehouse.spec.cjs` (7). It covers:
  - a zone with problems;
  - rack set-up, the load check and its QR code;
  - an inspection with red damage taking the rack out of service, then offload, repair and back in service;
  - an anonymous damage report from the rack QR, with the scan log;
  - an unsafe dock check, a corrective action and the release;
  - settings and templates;
  - a view-only employee who can report but not inspect or manage.

  `port-s24c-warehouse.spec.cjs` (8) covers:
  - an in-app damage report with a photo upload (stored under the rack's folder and served back), a forklift impact and the forklift, shown on the rack and forklift pages;
  - the printable inspection record;
  - the rack CSV export downloaded and read;
  - "Inspect this rack" and "Dock check" from QR codes, with the scan log, and the QR damage form asking for the cause with no forklift list;
  - the two dashboard items matching the database;
  - collision analytics: the overview link, repeat impacts, by forklift, by zone, by cause, the totals and the forklift page;
  - a rack import through the Import Center (export-style headings, a refused row, a skipped duplicate, run, rollback);
  - a dock import with one door created and one updated, then rolled back and restored.
- **Clean-up:** tests create their own tagged records and remove only those, as `supabase_admin` in replica mode, children first.

## Remaining

- 1.0 data migration. 1.0's warehouse records are generic titled rows with no rack, dock or zone data, so there is nothing to map beyond notes. Racks and dock doors from other systems can now be imported (24c).
- Zones aren't imported; a rack or door row names a zone that is already set up.
- Not covered: rack load plaque photos.
- Collision analytics count every damage record as one impact. They don't link to the forklift's own incident or near-miss records, and the forklift is not asked for on the QR form.
