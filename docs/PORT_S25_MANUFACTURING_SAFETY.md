# Port slice 25: Manufacturing Safety

1.0 had a **Manufacturing Safety module** (`legacy/forge-platform`: `industrial_manufacturing_safety_records`). It was a generic table of titled rows: title, status, date, site, department and person. Nothing in it was specific to production lines.

The parity matrix asks for "production-line safety records, machine/process hazards, inspections, CAPA, LOTO, training and trend analytics". Machines (slice 21), LOTO procedures (slice 4), JSAs, inspections and training already exist in 2.0. This slice ties them to the production line and adds what is line specific, on these rules:

| Rule | What the slice does |
|---|---|
| OSHA 1910.212, 1910.147 | Before each shift a startup check confirms the guards, emergency stops, interlocks and removal of lockout devices. A failed critical item puts the line on safety hold. |
| OSHA 1910.147(a)(2)(ii) | A changeover on a line with a LOTO procedure records the procedure used. The other option is the minor servicing exception, with the alternative protection described. |
| OSHA 1910.95 | A noise hazard records the 8-hour TWA. At 85 dBA or more it needs the hearing conservation program; at 90 dBA or more, feasible engineering or administrative controls. The permitted time at L dBA is 8 / 2^((L-90)/5) hours. |
| Revised NIOSH lifting equation (Waters 1994, US units) | A manual lifting hazard gives RWL = 51 x HM x VM x DM x AM x FM x CM and the lifting index LI = load / RWL. Over 1 is increased risk; over 3 is high. |
| Hierarchy of controls (ANSI/ASSP Z10, ISO 45001 8.1.2) | Hazard controls are recorded by level: elimination, substitution, engineering, administrative or PPE. A high or critical risk with only administrative or PPE controls is flagged. |
| OSHA 1910.147(c)(7), 1910.119(g) and the line's required courses | Crew on a startup check without current required training are refused, or recorded as a problem when the company allows it. |
| Andon / stop-work authority (ISO 45001 5.4) | Anyone on the line can report a safety stop, including from the line QR without a login. Injury, a bypassed guard and fire or smoke always hold the line until a manager releases it. |

Menu: **Compliance Programs** → Manufacturing Safety (`/manufacturing`).

## What it does

### Lines

- **What is recorded:**
  - the location (and department), type, shifts, supervisor and products;
  - the machines in order, with their stations. Each machine shows its LOTO procedures read-only, and links to its machine safety profile when it has one;
  - the training the crew needs and the JSAs for the line.
- **Numbers:** `LN-0001`, running on.
- **Status** (set only by `forge_mfg_line_refresh`):
  - **Running**;
  - **Safety hold**: an open stop that holds the line, or a latest startup check whose result is hold. A later passing check releases a check hold, but not a stop hold;
  - **Idle**;
  - **Retired**.

### Hazards

- **Numbers:** `HZ-0001`, running on.
- **What is recorded:**
  - category, station and machine, and a description;
  - severity x likelihood (5 x 5) before and after controls;
  - controls by level, and the review date (a setting, 12 months by default).
- **Measurements:**
  - noise gives the band and the permitted hours;
  - manual lifting gives the RWL, the lifting index and its band.

  Both show while typing and are stored with the hazard.
- **Closing** needs a note. A hazard can open a corrective action.

### Startup checks

- **Numbers:** `SC-2026-00001`, yearly.
- **The checklist:**
  - guards, emergency stops, interlocks and lockout devices removed are critical. A "no" holds the line;
  - guards, emergency stops and lockout removal can't be marked n/a;
  - area clear, housekeeping, PPE, lighting, leaks and warning devices are recorded as problems.
- **Result:**
  - **All clear**;
  - **Started with problems**: a non-critical "no", or untrained crew when the company allows it;
  - **Line held**.
- **Crew:** members are picked from the company's people. A missing or expired required course is flagged as they are picked.
- **Where from:** the line page or the line QR (signed in with `manufacturing.operate`).

### Safety stops

- **Numbers:** `SS-2026-00001`, yearly.
- **What is recorded:** the category, station and machine, injury, a description and photos (up to 10, under the line's folder).
- **Holding the line:**
  - injury, a bypassed guard, and fire or smoke always hold it;
  - for anything else, the person stopping chooses.
- **Restart:**
  - resuming needs a note;
  - a stop that holds the line can be released only by a manager.
- **Review:**
  - needs a resumed stop, a root cause and what was found;
  - an injury needs its incident linked first;
  - a stop can open a corrective action.
- **From the line QR:** an employee identified by number, a signed-in member, or on a public-report QR anyone who gives their name. The scan is logged. An anonymous reporter can't upload photos.

### Changeovers

- **Numbers:** `CO-2026-00001`, yearly.
- **What is recorded:** the date, from and to product, energy control, and guards restored, tools removed and the first-piece check.
- **Energy control:**
  - on a line with a LOTO procedure, "not needed" is refused;
  - LOTO needs a procedure that belongs to a machine on the line;
  - minor servicing needs the alternative protection (at least 5 characters).
- **Refusals:** guards restored and tools removed are required, and a line on safety hold can't be changed over.

### Pages

- `/manufacturing`, the overview:
  - **Counts:** lines on hold, open stops, hazard reviews due, lines with no startup check today, and weak controls on high risks;
  - **Lists:** the lines on hold, open stops, hazards by band, weak controls, reviews due and open corrective actions;
  - **Trends:** stops by month (injuries, held, other) with the startup pass rate, stops by category and by root cause, and days since the last injury stop;
  - **Export:** the stops as CSV (`/manufacturing/stops/export`, filters location, line and since; formula cells are escaped).
- `/manufacturing/lines`: filters by location, status and "no startup check today".
- `/manufacturing/lines/new` and `/manufacturing/lines/[id]/edit`.
- `/manufacturing/lines/[id]`:
  - the status and hold reason, machines with LOTO, hazards, startup checks, stops and changeovers;
  - the QR codes and the activity;
  - the printable record (`/print`).
- `/manufacturing/lines/[id]/startup`, `/stop`, `/changeover` and `/hazards/new`, and `/manufacturing/hazards/[id]/edit`.
- `/manufacturing/stops/[id]`: restart, review, incident, corrective action and photos.
- `/manufacturing/settings`: company-wide managers only.
- **QR scan pages:**
  - `/scan/<token>/manufacturing/startup` needs sign-in;
  - `/scan/<token>/manufacturing/stop`: an employee-number QR identifies first (`?next=mfg-stop`); a signed-in QR goes to the login.
- **Dashboard items** (`manufacturing.manage`): lines on hold, open stops, hazard reviews due and missing startup checks.

### Reminders

`/api/manufacturing/cron` runs hourly through `apps/web/scripts/run-forge-crons.mjs` and `forge-crons.yml`, with `Authorization: Bearer $FORGE_CRON_SECRET`. Notices go through the shared outbox: an in-app delivery, plus an email that `/api/helpdesk/cron` sends.

| Notice | When | To |
|---|---|---|
| Hazard review | due within the reminder window, then overdue | `manufacturing.manage` at the location |
| Stop review | resumed and not reviewed within the stop review days | `manufacturing.manage` |
| Startup missing | a running line with no check today, from 10:00 company time, when the company requires checks | `manufacturing.operate` (managers included) |
| Line on hold | the day it was held | `manufacturing.manage` |
| Training gap | crew without current required training on the latest check (today or yesterday) | `manufacturing.manage` |

Each notice goes once per subject, stage, due date and person (`forge_mfg_notice_log`). The planner, `mfgNoticesDue`, is pure and lives in the rules file.

### Settings

- require a startup check before each shift (on);
- block untrained crew (on);
- hazard review months (12);
- stop review days (3);
- reminder days (14).

Company-wide managers can add the **production line walkthrough** template to Inspections. Its findings already open corrective actions.

## Permissions

| Permission | Lets you |
|---|---|
| `manufacturing.view` | See lines, hazards, startup checks, stops, changeovers and trends |
| `manufacturing.report` | Report a safety stop |
| `manufacturing.operate` | Record startup checks and changeovers, and resume a stop that doesn't hold the line |
| `manufacturing.manage` | Set up lines and hazards, release held lines, review stops, open corrective actions; company-wide only for the settings and the template |

All four can be scoped to locations. `manage` implies `operate` and `report`. The server refuses anything the person may not do at the line's location. Default grants by role:

| Role | Permissions |
|---|---|
| Employee | View and report (location) |
| Read-only | View (organization) |
| Supervisor | View, report and operate (location) |
| Location administrator | All four (location) |
| Company administrator, owner, safety manager, company admin | All four (organization) |

## Schema

`20261204100000_s25_manufacturing_safety.sql`:
- **Feature and menu:** feature `manufacturing_safety`, menu `nav.manufacturing`, and the corrective action source types `mfg_safety_stop`, `mfg_hazard` and `mfg_startup_check`.
- **Tables:**
  - `forge_mfg_settings`;
  - `forge_mfg_lines`, with `forge_mfg_line_machines`, `forge_mfg_line_courses` and `forge_mfg_line_jsas`;
  - `forge_mfg_hazards`;
  - `forge_mfg_startup_checks`, `forge_mfg_safety_stops` and `forge_mfg_changeovers`;
  - `forge_mfg_activity` and `forge_mfg_notice_log`. The log's once-only key treats a null due date as equal.
- **Workflow functions** (service role only; they raise plain-language errors):
  - `forge_mfg_line_save`, `forge_mfg_line_archive`;
  - `forge_mfg_hazard_save`, `forge_mfg_hazard_close`;
  - `forge_mfg_startup_check`;
  - `forge_mfg_report_stop` (via `app` or `qr`; an anonymous reporter gives a name), `forge_mfg_resume_stop`, `forge_mfg_review_stop`, `forge_mfg_link_incident`, `forge_mfg_add_stop_photo`;
  - `forge_mfg_changeover`;
  - `forge_mfg_link_capa`, `forge_mfg_save_settings`, `forge_mfg_ensure_templates`.
- **Helpers:**
  - `forge_mfg_risk_band`, `forge_mfg_niosh_fm` and `forge_mfg_niosh_rwl`;
  - `forge_mfg_settings_for`;
  - `forge_mfg_today` gives the company's calendar day;
  - `forge_mfg_next_number`, `forge_mfg_crew_gaps` and `forge_mfg_log`;
  - `forge_mfg_line_refresh` sets the line status.
- **Guards:**
  - every table changes only inside the workflow functions;
  - startup checks, changeovers and activity are append-only. Nothing is deleted;
  - a stop keeps what was reported; only its restart, review and link fields change;
  - every link stays inside one company.
- **Storage:** the private bucket `forge-manufacturing`. Paths are `<org>/lines/<line>/<file>`.

`20261204110000_s25b_manufacturing_ui.sql`:
- the QR target type `mfg_line`, and `forge_guard_qr_target` extended for it (every earlier target, warehouse ones included, is kept);
- `forge_mfg_stop_photo_prefix`, the folder a stop's photos must be under;
- `forge_mfg_add_stop_photo` replaced to require that folder, refuse `..` and duplicates, and allow at most 10 photos.

**App side:**
- **Server libraries:**
  - `forgeManufacturingAccess.ts`: rights by location;
  - `forgeManufacturingServer.ts`: loads, workflow calls and audit;
  - `forgeManufacturingNotify.ts`: reminders;
  - `forgeManufacturingPhotos.ts`: uploads and signed URLs.
- **Rules:** the page-side mirror of the rules is `forgeManufacturingRules.ts`. It is pure (no `@/` imports).
- **Registries:**
  - the `mfg_line` resource type and generated-CAPA source;
  - the QR target, scan actions (`mfg_startup_check`, `mfg_safety_stop`) and next keys (`mfg-startup`, `mfg-stop`);
  - the scan header shows a red banner for a line on hold;
  - `forgeCapaSourceLink` links back to the stop, hazard or startup check.

## Tests

- **Unit:** `node --experimental-strip-types --test apps/web/tests/port-s25-manufacturing-rules.test.cjs` (9). It covers:
  - the risk band, noise and the NIOSH equation;
  - startup results, stop holds and changeover problems;
  - settings problems, due states and trends;
  - the scheduled reminders, including the startup reminder only from 10:00.
- **Database:** `node --experimental-strip-types apps/web/tests/port-s25-manufacturing-db.cjs` (9 groups; needs Docker). It covers:
  - lines: numbering, machines in order, courses and JSAs, refusals;
  - hazards: bands, noise and lifting stored, review dates, closing;
  - startup checks: hold and release, n/a refused, crew gaps blocked or recorded;
  - stops: holds, manager release, review rules, the injury incident, photos under the line folder;
  - changeovers: the LOTO rules and the hold;
  - corrective actions, settings and the template;
  - guards and company isolation;
  - no access for anon or signed-in users.
- **Reminders:** `node apps/web/tests/port-s25-manufacturing-cron.cjs` (10 checks; needs the dev server). It covers:
  - hazard reviews due soon and overdue, a line on hold, a resumed stop not reviewed, and a training gap;
  - nothing for a quiet line, an idle line, a line checked today or the held stop itself;
  - a second run deduped;
  - a wrong secret refused.

  The startup reminder branch runs only from 10:00 company time. The unit test covers both sides of it.
- **Playwright:** `port-s25-manufacturing.spec.cjs` (8). It covers:
  - a line with two machines (one with LOTO) and a required course;
  - a lifting hazard with the live NIOSH result;
  - a startup check that holds the line (an untrained crew member flagged), then a passing check that releases it;
  - a public QR: an anonymous stop report with a name, the hold, sign-in locking on the startup check and the scan log;
  - manager release and review;
  - a changeover under the line's LOTO procedure, refused while held;
  - the overview trends and the CSV export;
  - settings and the walkthrough template.
- **Clean-up:** tests create their own tagged records and remove only those, as `supabase_admin` in replica mode, children first. The settings are restored, and the walkthrough template is removed only when the run added it.

## Remaining

- 1.0 data migration. 1.0's manufacturing records are generic titled rows with no line, machine or hazard data, so there is nothing to map beyond notes.
- No Import Center type for lines or hazards yet.
- An anonymous reporter on a public QR can't attach photos. Photos need a login or an employee number.
- The startup reminder at 10:00 company time is unit-tested, not run end to end.
- Audit entries written by the pages are kept after test clean-up. They are append-only.
