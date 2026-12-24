# Port slice 22: Chemical Safety

1.0 had two pieces of chemical safety:
- **Chemical Safety module** (`legacy/forge-platform`: `industrial_chemical_safety_records`, high-risk code `CHEMICAL_SAFETY`): a table of titled rows with a free-text status.
- **Sanitation chemical list** (`industrial_sanitation_chemicals`): name, manufacturer, an SDS document, approved and restricted areas, concentration, PPE, storage location, expiry and lot.

1.0 also had an "SDS / chemical safety" QR scan action (`scan-actions.ts`, `open_sds`).

This slice builds what the parity matrix asks for ("chemical inventory, SDS, HazCom, storage/location, approvals, quantities, labeling, exposure/PPE links and reporting") on these rules:

| Rule | What the slice does |
|---|---|
| OSHA 1910.1200(e)(1)(i), (b)(1) | A list of the hazardous chemicals at each location: the inventory, printable as the written program's chemical list. |
| OSHA 1910.1200(g)(8) | An SDS for every chemical in use, kept with every revision. It opens from the location's QR code, including for anonymous scans. |
| OSHA 1910.1200(f)(1), (f)(6) | GHS label elements: product identifier, signal word, pictograms, hazard and precautionary statements, supplier. A printable secondary container label, and unlabeled secondary containers are flagged. |
| OSHA 1910.106(d)(3)(i), (e)(2)(ii)(b) | Flammable liquids: at most 60 gal of Category 1-3 (120 gal of Category 4) in one storage cabinet; outside cabinets and storage rooms, at most 25 gal of Category 1 and 120 gal of Category 2-4 in one area. |
| Segregation (NFPA 400 / common practice) | Flammables kept from oxidizers, acids from bases, and water-reactives from acids and bases, in the same storage area. |
| OSHA 1910.1000, 1910.1020 | Exposure monitoring samples compared with the PEL or TLV, with the action level at half the limit. The records are kept and can't be changed. |
| NFPA 704 | Health, flammability and instability ratings and the special hazard, shown as the diamond. |
| EPCRA section 312, 40 CFR 370 (Tier II) | Per facility and reporting year: the maximum amount on hand and the average daily amount in pounds, their range codes, the OSHA hazard categories and storage. The threshold is 10,000 lb; for an extremely hazardous substance (40 CFR 355) it is 500 lb or the TPQ, whichever is lower. |
| OSHA 1910.1200(h) | Training: a chemical can require courses, and the company can name a HazCom course for everyone at a location with a chemical in use. People without a current completion are listed. |

Menu: **Compliance Programs** → Chemical Safety (`/chemicals`).

## What it does

### Catalog and approval

- **Numbering:** `CH-0001`, per company. The catalog is company-wide.
- **Identity:** product name, manufacturer and phone, emergency phone, product code, synonyms and intended use.
- **Hazards (from the SDS):**
  - physical state;
  - signal word and pictograms (GHS01–GHS09; the form suggests pictograms from the hazard classes);
  - hazard classes, with the flammable liquid category and whether a corrosive is an acid or a base;
  - flash point, H and P statements, first aid;
  - PPE, glove and respirator type;
  - NFPA 704.
- **Ingredients:** name, CAS number (the check digit is validated), percentage range, OSHA PEL, ACGIH TLV and carcinogen.
- **Storage groups** are worked out from the hazard classes: flammable, oxidizer, acid, base, water-reactive, toxic and compressed gas.
- **Tier II fields:**
  - the density in lb/gal, or a specific gravity (× 8.34 lb/gal), so volumes can be weighed;
  - **extremely hazardous substance (EHS)**, marked by hand with its threshold planning quantity (TPQ), or automatically when an ingredient's CAS number is on the EHS list (`forge_chemical_ehs_list`, a starter subset of 40 CFR 355 Appendix A; the lower TPQ where two are listed).
- **Required training:** courses from the Training module that everyone working where the chemical is in use must have current.
- **Approval:**
  - A new chemical is **requested** (with a reason), then **approved**, **approved with restrictions** (conditions of use and/or the locations it may be stored at) or **rejected** (with a reason).
  - Approval needs a current SDS (setting).
  - When the company doesn't require approval, a new chemical is approved at once.
  - An approved chemical can later be restricted. A chemical with no containers in use can be **discontinued**.

### Safety data sheets

- **Sources:** each revision is an uploaded file (private bucket `forge-chemical-sds`), a Document Control document, or a link.
- **Revisions:** a new revision becomes current, and the old ones are kept. An SDS older than the current one is refused, and revision dates can't be in the future.
- **Review:** the SDS is reviewed every 36 months (setting). Adding a revision, or confirming the current one is still the manufacturer's latest, sets the next review date.

### Inventory

- **Containers** are recorded per location and storage area:
  - storage type (flammable cabinet, corrosive cabinet, general cabinet, shelf, inside storage room, outdoor, gas cage);
  - container type, count, size and unit;
  - lot, received and expiry dates;
  - whether it is a secondary (workplace) container, and whether it is labeled.
- **When they can be recorded:** only once the chemical is approved (when approval is required), and only at its allowed locations if it is restricted.
- **Counts:** a count sets the number on hand. Zero empties the container, and disposal needs a note (for example a waste manifest number). Every change is in the container's history, which can't be changed.
- **Storage problems** are reported per location and area. Area names are compared without case or extra spaces.
  - incompatible groups stored together, naming the products;
  - flammable liquid quantities over the 1910.106 limits, converted to gallons from mL, L, fl oz and qt.

  With **Block storage problems** on, a container that would add a new problem is refused.
- **Chemical standing:**
  - in use but not approved;
  - no SDS, or the SDS review is overdue;
  - containers at a location it isn't approved for;
  - expired containers;
  - unlabeled secondary containers;
  - containers not counted within the count interval (365 days);
  - training gaps: "N people at <location> lack <course>" for each required course.

### Training

- **Who needs it:** active people (`forge_personnel`, by their location) at a location where a chemical requiring the course has a container in use. The **HazCom course** setting covers everyone at a location with any chemical in use.
- **Current:** an approved, completed or passed completion that isn't archived and hasn't expired (`forge_training_completions`, the same test as Forklifts and Permits). A lapsed one shows as **expired**, none as **missing**.
- **Where it shows:** the chemical page (required courses and who lacks them, by location), the inventory (every gap, including HazCom), the chemical's standing, and reminders. People's names are shown only to those with inventory, approve or manage rights at the location.

### Tier II report

- **Page:** `/chemicals/reports/tier2?location=&year=` (the Tier II tab), for the facilities the person can see. The default year is the one before this one, because reports are due March 1 for the year before.
- **Amounts** are rebuilt from the container history (`forge_chemical_inventory_log`). For each day of the year, each container's count and location are taken at the end of the day, with its current size and unit.
  - Weights (lb, kg, oz, g) are converted directly. Volumes use the density.
  - Containers in cubic feet of gas, and volumes of a chemical with no density, are left out and named on the row.
  - The **average daily amount** is over the days the chemical was on site.
- **Each row shows:**
  - the chemical, CAS numbers and physical state;
  - EHS (with the listed CAS) and the EHS share of a mixture;
  - the maximum and average amounts with their range codes (01–13);
  - the days on site and the threshold, with whether to report;
  - the hazard categories (the OSHA HazCom categories Tier II uses, from the hazard classes);
  - the storage areas, storage types and container types.
- **Which rows are listed:** chemicals that reached their threshold. An EHS's share of a mixture is compared with its EHS threshold, and the whole product is still compared with 10,000 lb. **Include chemicals under the threshold** lists the rest.
- **Exports:** CSV (`/chemicals/reports/tier2/export`) and a print view (`/chemicals/reports/tier2/print`).

### Exposure monitoring

- **Samples:** personal or area samples, with:
  - chemical and ingredient;
  - person, location and task;
  - date and duration;
  - limit type (8-hour TWA, STEL, ceiling), result, limit and unit;
  - method and lab.
- **Over the limit** and **at or above the action level** (half the limit) are worked out by the database.
- **Corrective action:** a sample can open one Corrective Action. It is linked back to the chemical as a record link (resource type `chemical`, relationship `generated_capa`); links for corrective actions opened before slice 22c are backfilled.
- **Records:** samples can't be changed or deleted.

### Pages

- **Overview** (`/chemicals`): requests waiting for approval, chemicals without an SDS, SDS reviews due, storage problems, expired and uncounted containers, and exposures over the limit.
- **Catalog** (`/chemicals/list`, `/chemicals/new`, `/chemicals/[id]`, `/chemicals/[id]/edit`):
  - **Chemical page:** identity, GHS elements and the NFPA diamond, PPE, ingredients, standing, approval and restrictions, SDS card (current and history, add a revision, confirm it is current), containers by location, exposure samples and activity.
  - **Actions:** review (approve, restrict, reject) and discontinue.
- **Label** (`/chemicals/[id]/label`): a printable GHS secondary container label, listing any element still missing.
- **Inventory** (`/chemicals/inventory`): in-use containers grouped by location and area, with each area's storage problems.
  - **Containers:** add and edit (warnings shown as you type), count, dispose, and each container's history.
  - **HazCom chemical list** for a location (`/chemicals/inventory/print`), the written program's list.
  - **Export:** CSV (`/chemicals/inventory/export`).
- **Exposures** (`/chemicals/exposures`): the samples, with over-limit and action-level badges, the record form, and "Open corrective action". The corrective action links back to the sample (source type "Chemical exposure sample").
- **Settings** (`/chemicals/settings`): company-wide managers only.
- **SDS files:** uploaded to the private bucket and opened through a signed link after a `chemicals.view` check.
- **QR code:** a location QR offers **Safety data sheets** in every access mode, anonymous included. It lists approved chemicals with containers in use at that location, showing only:
  - product name and manufacturer;
  - signal word and pictograms;
  - the current SDS.

  Only those SDS open from it. Showing the list and opening a sheet are recorded in the QR's scan log ("Viewed safety data sheets", "Opened a safety data sheet", with the person if they identified themselves). A sheet not listed there is logged as denied.

### Reminders

- **Route:** `GET /api/chemicals/cron` (Bearer `FORGE_CRON_SECRET`; daily job `chemicals` in `apps/web/scripts/run-forge-crons.mjs`).
- **What it sends:** in-app and email reminders, once per subject, due date and stage.
  - SDS reviews coming due or overdue, and approved chemicals with no SDS, go to approvers and managers.
  - Requests waiting go to approvers.
  - Containers expiring or expired, and counts overdue, go to inventory users at the location.
  - Training gaps (a required or HazCom course missing or expired) go to inventory users at the person's location, once per person, course and stage.
- **Dashboard:** "Chemical requests waiting" and "Exposures over the limit" for `chemicals.approve`.

### Settings

| Setting | Default | Range |
|---|---|---|
| New chemicals need approval before they are stocked | Yes | |
| Approval needs an SDS on file | Yes | |
| SDS review | Every 36 months | 6–60 |
| Count each container | Every 365 days | 30–730 |
| Block storage problems (incompatible groups, flammable limits) | No (warn only) | |
| Reminder window | 30 days | 1–120 |
| HazCom training course | None | Any company course |

## Permissions

| Permission | Lets you |
|---|---|
| `chemicals.view` | See chemicals, SDS and the inventory |
| `chemicals.request` | Request a new chemical |
| `chemicals.inventory` | Add, move, count and dispose of containers, and add SDS revisions |
| `chemicals.approve` | Approve, restrict or reject chemicals, and see and record exposure monitoring |
| `chemicals.manage` | Edit the catalog, discontinue chemicals, and change settings |

All five can be scoped to locations. Default grants by role:

| Role | Permissions |
|---|---|
| Employee | View and request (location) |
| Read-only | View (organization) |
| Supervisor | View, request and inventory (location) |
| Location administrator | View, request, inventory and approve (location) |
| Company administrator, owner, safety manager, company admin | All five |

## Schema

`20261129100000_s22_chemical_safety.sql` (and `20261129110000_s22b_chemical_ui.sql`, which adds the corrective action source type "Chemical exposure sample"):
- **Tables:**
  - `forge_chemical_settings`;
  - `forge_chemicals`, the catalog, with generated `storage_groups`, and `forge_chemical_components`;
  - `forge_chemical_sds`; one current revision per chemical and language;
  - `forge_chemical_containers` and `forge_chemical_inventory_log`;
  - `forge_chemical_exposures`, with generated `over_limit` and `action_level`;
  - `forge_chemical_activity` and `forge_chemical_notice_log`. The log's once-only key treats nulls as equal.
- **Workflow functions** (service role only; they raise plain-language errors):
  - `forge_chemical_save`, `forge_chemical_review`, `forge_chemical_discontinue`;
  - `forge_chemical_add_sds`, `forge_chemical_confirm_sds`;
  - `forge_chemical_container_save`, `forge_chemical_container_count`, `forge_chemical_container_dispose`;
  - `forge_chemical_record_exposure`, `forge_chemical_link_capa`.
- **Checks:**
  - `forge_chemical_standing`;
  - `forge_chemical_storage_problems`, which can also test a container that isn't saved yet;
  - `forge_chemical_data_problems`.
- **Helpers:**
  - `forge_chemical_cas_valid`, `forge_chemical_storage_groups` and `forge_chemical_gallons`;
  - `forge_chemical_today` gives the company's calendar day.
- **Guards:**
  - Every chemical table changes only inside the workflow functions.
  - SDS revisions, container history, exposure samples and activity are append-only. A sample can gain one corrective action link.
  - Every link stays inside one company.
- **Storage:** the private bucket `forge-chemical-sds`. Paths must start with the organization id.

`20261130100000_s22c_chemical_followups.sql`:
- **Columns:**
  - `forge_chemicals`: `density_lb_per_gal`, `specific_gravity`, `ehs`, `ehs_tpq_lb` and `required_course_ids`;
  - `forge_chemical_settings`: `hazcom_course_id`;
  - `forge_chemical_notice_log`: `course_id`, part of the once-only key, and the new subject kind `chemical_training`.
- **Table:** `forge_chemical_ehs_list` (CAS number, name, TPQ), a reference list.
- **Functions:**
  - `forge_chemical_tier2(org, location, year)`;
  - Tier II helpers: `forge_chemical_pounds`, `forge_chemical_tier2_range`, `forge_chemical_tier2_threshold`, `forge_chemical_tier2_hazards` and `forge_chemical_ehs_of`;
  - `forge_chemical_training_gaps(org, chemical?, location?)`;
  - `forge_chemical_reporting_problems`.
- **Redefined:**
  - `forge_chemical_save` takes the new fields; its signature is unchanged;
  - `forge_chemical_standing` adds training gaps after the slice 22 checks;
  - `forge_chemical_link_capa` writes the record link.
- **Backfill:** record links for exposure corrective actions opened before this migration.
- **App side:** the registries (`forgeResourceRegistry`, `forgeRelationshipRegistry`) have the `chemical` resource type. The scan-log actions `view_sds` and `open_sds` are written through `forge_record_qr_event`.

The page-side mirror of the rules is `apps/web/src/lib/forgeChemicalRules.ts`. For Tier II this covers `poundsFrom`, `densityLbPerGal`, `tier2RangeCode`, `tier2Threshold`, `tier2Reportable` and `tier2HazardCategories`.

## Tests

- **Unit:** `node --experimental-strip-types --test apps/web/tests/port-s22-chemical-rules.test.cjs` (11). Slice 22c adds pounds, densities, range codes, thresholds, EHS mixtures, hazard categories, field problems and training lines.
- **Database:** `node apps/web/tests/port-s22-chemicals-db.cjs` (10 groups; needs Docker). It covers:
  - catalog validation, numbering and storage groups;
  - SDS revisions, approval, restriction and review dates;
  - containers, storage compatibility, flammable limits, blocking, counts and disposal;
  - exposure samples and the CAPA link;
  - the CAPA record link back to the chemical, and the migration's backfill run twice without duplicates;
  - Tier II:
    - daily amounts from a dated history (a count partway through the year), with the maximum and average;
    - range codes;
    - a volume weighed through its specific gravity;
    - an EHS by CAS under its TPQ but over 500 lb;
    - a hand-marked EHS reaching its 100 lb TPQ;
    - skipped units, and a container added after the year;
  - training gaps: missing, expired and current completions, the standing line, and the HazCom course;
  - guards;
  - no direct access;
  - permissions, grants, the menu and the bucket.
- **Reminders:** `node apps/web/tests/port-s22-chemicals-cron.cjs` (11 checks; needs the dev server). It covers:
  - each reminder kind once per recipient, in-app and email;
  - a training gap, logged with its course;
  - a second run sending nothing;
  - a wrong secret refused.
- **Playwright:** `port-s22-chemicals.spec.cjs` (9). It covers:
  - request (with a specific gravity), SDS by link, approve;
  - containers with the incompatible-storage and flammable limit warnings;
  - a count to zero emptying the container;
  - the label page;
  - an exposure over the limit opening a corrective action;
  - a location QR showing SDS to an anonymous visitor, and the scan log showing the views;
  - the Tier II report (page, CSV, print) with an EHS over its threshold;
  - training gaps on the chemical page and the inventory;
  - settings;
  - a view-only employee, who sees no training gaps.
- **Clean-up:** tests create their own tagged records and remove them as `supabase_admin` in replica mode, children first.

## Remaining

- 1.0 data migration. This moves to the Import Center slice, which saves through `forge_chemical_save`. 1.0's generic chemical records are copied to read, not into the catalog: `PORT_S44_RECORDS_FROM_1X.md`. The sanitation chemical list maps onto the catalog, with approved areas becoming restrictions.

Known limits of the Tier II rebuild:
- The container history doesn't record size or storage-type changes, so each day uses the container's current size, unit and storage type.
- A container added and emptied on the same day doesn't count, because amounts are taken at the end of each day.
- The EHS list is a starter subset; other EHS are marked by hand.
