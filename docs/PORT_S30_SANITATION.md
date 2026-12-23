# Port slice 30: Grain Facilities Sanitation

1.0's sanitation program (`industrial_sanitation_*`, `/sanitation`) ran housekeeping and sanitation at grain elevators, mills and feed plants: facility profiles, zones and areas, checklists, inspections, findings, combustible dust measurements, a master cleaning schedule, verifications, pest control, environmental samples, spills, concern reports, sanitation chemicals and compressed-air requests. It is coming to 2.0 in four parts:

- **30a:** facility profiles, zones and areas, checklists (19 built-in), inspections with scoring, pre-operational release or hold, photos and signatures, findings with corrective actions, and dust measurements.
- **30b:** the master sanitation schedule, cleaning tasks, verifications, sanitation chemicals and compressed-air requests (see [Cleaning](#cleaning-30b)).
- **30c:** spills, concern reports, pest devices and checks, environmental samples, an area page, and QR stickers for areas and pest devices (see [Field reports](#field-reports-30c)).
- **30d:** CSV exports, the audit package, and inspection PDFs to download or email (see [Reports](#reports-30d)).
- **30e:** copying 1.0's sanitation records into 2.0 (see [1.0 data copy](#10-data-copy-30e)).

Menu: **Compliance Programs** → Sanitation (`/sanitation`).

Sanitation has its own tables rather than 2.0's general Inspections module. That module is shared by many others and has no per-question photos, severity or scoring.

## What changed from 1.0

- **Built-in checklists show for every company.** In 1.0, row security hid the built-in checklists from companies, so only checklists a company wrote itself could be used. In 2.0 the 19 built-ins are listed for everyone and can be copied to change them.
- **Scoring follows the checklist.** 1.0 stored a scoring setup on each checklist but never used it. 2.0 scores every inspection one way, in the database, with the same rule in the page while answering:
  - Start at 100. Each failed major question takes 10 off and each failed minor question 2.
  - A failed critical or auto-fail question makes the score 0.
  - **Pass** at 80 or more with no major or critical failure, **Critical fail** with any critical failure, otherwise **Fail**.
  - A pre-operational inspection is **Released** with no failures and on **Production hold** with any. A critical failure on a pre-op inspection also sets stop work and product hold on its finding.
- **Findings can be worked.** 1.0 recorded findings but had no way to start, close or reopen them. 2.0 does, with a note to close ("how was it corrected?") and to reopen ("why?").
- **Dust alerts reach the managers.** 1.0 alerted only the person who took the measurement. 2.0 notifies everyone who manages sanitation at the location.
- **Numbers can't repeat.** 1.0 counted inspection, finding and measurement numbers outside a transaction, so two at once could get the same number. 2.0 takes them from a locked counter: `SAN-2026-000001`, `FND-2026-000001`, `DUST-2026-000001`.
- **Correct OSHA citations.** 1.0 cited 1910.272(i)(2) and (i)(3) for the dust action level. The housekeeping paragraph is (j): (j)(2) for the 1/8-inch action level in priority areas, (j)(3) for compressed-air blowdown.
- **Rights per location.** Each right is checked against the location of the record, not just whether the person has sanitation access.

## Setup

- **Facility profiles** (`/sanitation/settings`), one per location: kinds of facility (grain elevator, feed mill, flour mill, rice mill and so on), compliance frameworks (OSHA 1910.272, FDA 21 CFR Part 117 and 507, NFPA 660, SQF, BRCGS and so on), the dust action level (1/8 inch by default; a company may set a stricter level, never more than 12 inches), the usual dust unit (inches or millimetres), whether cleaning is verified by someone else, and notes.
- **Zones** group a location's areas. **Add standard zones** adds Z1 (food contact) to Z4 (warehouses, grounds and exterior). Zone codes are unique per location. A zone can't be archived while it has areas.
- **Areas** are what gets inspected: rooms, production lines, equipment, bins and silos, pits and tunnels, galleries and headhouses, docks, warehouses and grounds. An area can be a **priority housekeeping area** (OSHA 1910.272(j)(2)), with the reason. An area can't be archived while it has inspections in progress.
- **Checklists** (`/sanitation/templates`): the 19 built-ins from 1.0 (81 questions), and the company's own. Each question has a risk level (critical, major or minor) and can be auto-fail, expect a photo, or call for a dust measurement. Company-wide sanitation managers write checklists, or copy a built-in one. Changing the questions makes a new version; inspections already started keep the version they started with.

## Inspections

- **Start** at an area or the whole location, with a checklist, shift and (for pre-operational checklists) the product line and production order. The title is made from the checklist and area if left blank. A device that sends the same start twice (offline retry) gets the same inspection back.
- **Answer** each question pass, fail or N/A. A failure needs notes. Up to 10 photos per question (JPG, PNG or WebP, up to 5 MB). Answers are saved 1.5 seconds after the last change, and a failed save is retried every 15 seconds and when the device is back online. The page shows the answered count, score and status as answers come in.
- **Dust measurement** questions link to recording dust for this inspection.
- **Complete** needs every question answered, notes on every failure and the inspector's signature: drawn, or their typed name. Each failed question becomes a finding, with how many times the same question failed in the same area in the last 90 days.
- **Discard** an inspection in progress, with a reason.
- A completed inspection is kept as recorded and can be printed, with its answers, photos, signature, findings and dust measurements.

## Findings

- Findings come from failed inspection questions, dust over the action level, or are recorded by hand (with severity: critical, major, minor or observation).
- **Recurring:** the second time the same question (or, for findings recorded by hand, the same category) is found in the same area within 90 days, the finding is marked recurring.
- **Critical and major findings open a corrective action** (source: sanitation finding), due in 1 day for critical and 7 days for major. If that fails, the finding page offers to open it again. Critical findings notify the location's sanitation managers.
- **Status:** open → in progress → closed (with how it was corrected); a closed finding can be reopened (with why).

## Dust measurements

- Record the surface, measurement point, depth in inches or millimetres, method, time, comments and up to 10 photos. Millimetres are converted to inches (÷ 25.4).
- An area marked priority is always measured as priority. A measurement can also be marked priority by hand.
- **Over the action level** means a priority area with a depth greater than the location's action level. The form says so while typing. Saving opens a critical finding ("Dust over the action level in a priority housekeeping area", citing 29 CFR 1910.272(j)(2)) and its corrective action, and notifies the location's sanitation managers.
- A measurement taken for an inspection must be at the inspection's location while it is in progress.

## Cleaning (30b)

**Sanitation chemicals.** 1.0 kept its own list of cleaning chemicals. 2.0 uses the Chemical Safety catalog instead: a manager picks a chemical that is approved (or restricted) there and records how it is used for sanitation: purpose, concentration, contact time, how it is applied, whether it is approved for food-contact surfaces, and areas it must be kept out of. A chemical restricted in Chemical Safety can only be used at the locations it is allowed at, and one no longer approved can't be used at all.

**Master sanitation schedule.** Each entry says what is cleaned (location, zone, area, equipment), how (procedure, method, PPE, tools, chemicals), how often (hourly, every shift, daily, weekly, every 2 weeks, monthly, quarterly, every 6 months or yearly), who does it, and its safety needs: shutdown, lockout (with the LOTO procedure), confined space, combustible dust, allergen changeover and food contact. A zone marked food contact makes its entries food contact. A non-food-contact chemical can't be put on a food-contact entry. Entries can be paused, and their revision goes up when the procedure, frequency, chemicals or lockout change.

**Cleaning tasks** (CLN-YYYY-000001). Due entries become tasks every hour (`/api/sanitation/cron`, cadence hourly) and when a manager presses **Make due tasks now**. 1.0 made one task per missed period and moved the next due time on by one period, so a missed run piled tasks up. 2.0 makes one task per due entry, makes none while a task from it is still open, and moves the next due time past now. Managers can also create one-off tasks, reassign or reschedule, and cancel with a reason. The assigned person gets a notice if they have a sign-in.

- **Start:** a task needing lockout can't start until the cleaner confirms the lockout is applied and energy isolated.
- **Finish:** before and after photos, the chemicals used and their concentration (only those allowed for the task), issues found, notes and the cleaner's typed or drawn signature. The schedule entry's last completion is updated. Without verification the task closes; otherwise it waits for verification.
- **Overdue** is worked out, not stored: past due and not yet cleaned.

**Verification.** Method (visual, ATP swab with its RLU reading, micro swab, flashlight, white glove or other), pass or fail, notes, photos and the verifier's signature. With independent verification on the location's facility profile (the default), the cleaner can't verify their own work. A failure needs notes, sends the task back for a reclean (counted) and can record a finding, which gets a corrective action when it is critical or major; the cleaner is told. A pass leaves the task verified (1.0 set it to verified and then straight to closed).

**Compressed-air cleaning requests** (CAIR-YYYY-000001). In grain handling, compressed air may be used to blow dust down only when ignition sources in the area are shut down or controlled (29 CFR 1910.272(j)(3)). A request names the area and why, with six checks: equipment status, ignition sources, other ignition sources, PPE, barricading and dust collection. Managers are told. A manager approves only with the first three confirmed (they can confirm them when approving), or denies with a reason; the requester is told. Then it is marked done and the area checked afterwards. Requests waiting for approval or approved can be cancelled.

## Field reports (30c)

**Spills** (SPL-YYYY-000001). What spilled, about how much, where exactly, the equipment involved, the cause, the hazards (slip or fall, combustible dust, possible product contamination, could attract pests), the effect on production and photos. Managers at the location are told. 1.0 let anyone allowed to clean set any status; 2.0 moves a spill forward only: reported, clean-up in progress, cleaned (straight from reported is allowed), verified, closed. Starting and finishing the clean-up needs `sanitation.clean`; verifying and closing need `sanitation.verify`. A spill can record one finding (any severity; critical and major get a corrective action). A closed spill can't change.

**Concern reports** (CON-YYYY-000001), in 1.0's 13 kinds: dust, grain spill, pests, chemical, trash, equipment, water or leaks, drains, food contamination, foreign material, employee practices (GMP), grounds and other. 1.0 only recorded them. In 2.0 managers are told, and someone with `sanitation.inspect` marks a concern in review, resolves it or dismisses it (each with a note), or records it as a finding. The reporter is told how it ended and can always open their own concern.

**Pest devices** (PD-0001 unless a number is given; unique per company): trap, bait station, insect light trap, glue board, monitor or other; the target pest; placement, vendor, how often it is checked (daily to quarterly) and the next check. Managers add, edit and remove them.

**Pest checks** on a device, or pest activity seen anywhere: activity (none, low, moderate, high), kind of pest, species, number seen, droppings, nesting, entry point, product exposure, service done and photos. A device check moves its next check on by its frequency past now (1.0 never moved it). Activity becomes a finding, which 1.0 never did: product exposure is critical, high activity or nesting major, moderate activity minor. Checks are kept as recorded.

**Environmental samples** (EM-YYYY-000001): ATP, micro swab, air, water, product or other, with the sample point, test, laboratory and lot. The result is entered once: passed, failed (opening a finding, critical in a food-contact zone and major elsewhere unless the person picks another severity; managers are told) or cancelled with a reason.

Findings made from spills, concerns, pest checks and samples record where they came from, and share their photos.

**Area page** (`/sanitation/areas/<id>`): what can be done there (inspect, measure dust, report a spill or concern, record pest activity or a sample), its recent inspections, open findings, spills, concerns and pest devices, and its QR codes.

**QR stickers.** Sanitation areas and pest devices are targets in the shared QR module (`sanitation_area`, `pest_device`), made from the area or device page, and signed-in only. Scanning an area sticker offers inspect, measure dust, report a spill, report a concern and the area page; a pest device sticker offers the device's check and its history. Each action shows only to people with the right for it, and the page it opens checks again. They appear in QR Management with the rest. (1.0's location stickers also offered "Complete cleaning"; in 2.0 cleaning tasks are worked from the Cleaning list.)

## Reports (30d)

**Reports tab** (`/sanitation/reports`). Anyone who can see Sanitation exports the records at their locations as CSV: inspections, findings, dust measurements, cleaning tasks, the master schedule, spills, concern reports, pest checks, pest devices, environmental samples, compressed-air requests and sanitation chemicals. 1.0 exported eight of these with a few raw columns each; 2.0 writes every kind with readable columns (location and area names, people's names, labels instead of codes, linked finding numbers) and times in the company's time zone. An export can be narrowed to one of the person's locations and to a date range (both days included, read in the company's time zone, up to 366 days) on when the records happened; the schedule, pest devices and chemicals are exported as they stand. A file holds up to 5,000 rows, newest first. Cells that start like a spreadsheet formula are made plain text. Each export is written to the audit log (`sanitation.exported`).

**Audit package** (`/sanitation/reports/audit`). A printable report of a period for an auditor or inspector, at the person's locations or one of them: a summary of counts, then a table for each section chosen (inspections completed in the period, findings, dust, cleaning tasks, the master schedule, spills, concern reports, pest checks, samples, compressed-air requests and chemicals), up to 500 rows each with a note when there are more. The dates are required. 1.0 built it as HTML from the API; in 2.0 it is a page that prints, and opening one is written to the audit log (`sanitation.audit_package_opened`).

**Inspection PDF.** A completed inspection has **Download PDF** and **Email PDF**. The PDF (letter size) has the company logo and name, the inspection's facts (location and area, checklist and version, inspector, times, shift, line, order, result, score, failed items), every answer with its severity and regulation when failed, notes and photos (PNG and JPEG, up to 40; others are counted as not included), the signature, notes, findings and dust measurements, with page numbers. As in 1.0, anyone who can see Sanitation at the inspection's location can email it to up to 25 of the company's people, each to the email address on their personnel record, with a note; people without an address are skipped and said so. Each person gets their own message. Every attempt, sent or not (including when no email provider is set up), is recorded on the inspection's activity, by name, and in the audit log with the file's size and checksum. Downloads are audited too. 1.0 attached a PDF of up to 25 MB; 2.0 refuses one over 20 MB and suggests downloading it instead.

## 1.0 data copy (30e)

The 1.0 copy (`scripts/legacy-migration`, see `docs/DATA_MIGRATION_1X.md`) has a `sanitation` module that copies all seventeen of 1.0's sanitation tables, keeping numbers, statuses, signatures and photos. 1.0's photos are not copied into the sanitation bucket: each becomes evidence on its record (`forge_record_evidence`), and the record lists it as `1x:<evidence id>`. The photo route opens one only for someone who can see Sanitation at the location of the record the evidence belongs to, so a reference copied into another record gives nothing away. The inspection PDF includes an inspection's own 1.0 photos.

## Overview

Open spills, open concerns, pest devices due a check, and samples awaiting results or failed in the last 30 days (30c). Overdue cleaning, cleaning due within a day, tasks awaiting verification or a reclean, and open compressed-air requests (30b). Today's inspections, passed and failed; inspections in progress; open critical and major findings; dust over the action level in the last 7 days; the 30-day average score against the 30 days before; each area's status (critical, major, needs attention or good) with its open findings and last score; recently completed inspections; and recurring findings.

## Access

| Permission | Lets people | Default roles |
|---|---|---|
| `sanitation.view` | See inspections, findings, dust measurements, cleaning, spills, concerns, pest devices, samples, areas, checklists and profiles; export CSV, open the audit package, and download or email inspection PDFs (30d) | Read-only (company-wide), supervisor, location administrator, company administrator, owner |
| `sanitation.inspect` | Start, answer, complete and discard inspections; record findings and dust; start, close and reopen findings; pest checks and samples; review concerns and record findings from spills (30c) | Supervisor, location administrator, company administrator, owner |
| `sanitation.clean` (30b) | Start and finish cleaning tasks, request compressed air and mark it done; clean up spills (30c) | Employee, supervisor, location administrator, company administrator, owner |
| `sanitation.verify` (30b) | Verify cleaning and check areas after compressed-air cleaning; verify and close spills (30c) | Supervisor, location administrator, company administrator, owner |
| `sanitation.manage` (sensitive) | Facility profiles, zones and areas; the master schedule, one-off tasks, reassigning and cancelling, sanitation chemicals, approving compressed air, pest devices and QR stickers (30c). At company-wide scope, also checklists. | Location administrator, company administrator, owner |

Role templates: read-only, supervisor, safety manager and company administrator; 30b adds standard user (view and clean). The employee role also gets view and clean at its locations, so cleaners can work their tasks. Anyone with a right beyond viewing at a location can report a spill or a concern there.

## Files

- **Database:** `20261229100000_s30_sanitation.sql`, which creates:
  - Tables: counters, profiles, zones, areas, checklists, inspections, findings, dust measurements and activity.
  - The 19 built-in checklists, updated in place (with a new version when their questions change).
  - `forge_sanitation_*` functions for scoring, recurrence, numbering and every workflow.
  - Guards: changes only through the workflow, completed inspections and findings kept as recorded, no deletes, and records stay within one company.
  - The private `forge-sanitation` photo bucket, RLS on every table with no direct access, plus permissions, grants, the menu entry and the corrective action source.
- **Rules:** `src/lib/forgeSanitationRules.ts`: scoring (the same as the database's), completion checks, checklist checks, dust conversion and the action level, finding moves, area status and the average score.
- **Server:** `src/lib/forgeSanitation.ts` (rights per location, loaders and the overview), `src/lib/forgeSanitationServer.ts` (session), `src/lib/forgeSanitationNotify.ts` (managers and notices) and `src/lib/forgeSanitationPhotos.ts` (uploads and signed links).
- **Pages and components:** `src/app/(back)/sanitation/` (overview, inspections, findings, dust, zones and areas, checklists, facility profiles, photo routes and actions) and `src/components/sanitation/`.
- **30b database:** `20270106100000_s30b_sanitation_cleaning.sql`: sanitation chemicals, schedules, cleaning tasks, verifications and compressed-air requests; the workflow functions for each; the guards extended to them (verifications kept as recorded, verified, closed and cancelled tasks and finished requests can't change, linked chemicals, equipment, LOTO procedures and people must be the company's); and the `sanitation.clean` and `sanitation.verify` permissions and grants.
- **30b server and pages:** `src/lib/forgeSanitationCleaning.ts` (loaders, choices, overview figures and the hourly run), `src/lib/forgeSanitationSchedulePage.ts`, `src/app/api/sanitation/cron/route.ts`, the `tasks`, `schedule`, `chemicals` and `air` pages, the task photo route, and `src/components/sanitation/CleaningForms.tsx`. The cron job is listed in `scripts/forge-cron-jobs.json`.
- **30c database:** `20270107100000_s30c_sanitation_field.sql`: spills, concerns, pest devices, pest checks and environmental samples; their workflow functions; where a finding came from; the guards extended to them (closed spills and dealt-with concerns can't change, pest checks and sample results kept as recorded, linked devices and areas must be at the same location); and the `sanitation_area` and `pest_device` QR targets.
- **30c server and pages:** `src/lib/forgeSanitationField.ts` (loaders, overview figures, QR codes), the `spills`, `concerns`, `pests`, `samples` and `areas/[id]` pages, the report photo route, and `src/components/sanitation/ReportForms.tsx`. The scan menu changes are in `forgeScanRules.ts`, `forgeScanContext.ts`, `forgeQr.ts`, `forgeQrDestination.ts`, `ScanMenu.tsx`, `ScanPageShell.tsx` and `(back)/qr/actions.ts`.
- **30d database:** `20270108100000_s30d_sanitation_reports.sql`: `forge_sanitation_inspection_emailed`, which records an emailed (or failed) PDF on a completed inspection's activity.
- **30d server and pages:** `src/lib/forgeSanitationReportRules.ts` (export kinds, date ranges, recipients and the email), `src/lib/forgeSanitationReports.ts` (each kind's columns and rows, and the people who can be emailed), `src/lib/forgeSanitationPdf.ts` (the PDF) and `src/lib/forgeSanitationInspectionPdf.ts` (gathering an inspection for it); the `reports` page, `reports/export/[kind]` and `inspections/[id]/pdf` routes and `reports/audit` page; `src/app/(back)/sanitation/reportActions.ts` (emailing) and `src/components/sanitation/EmailPdfForm.tsx`.
- **30e database:** `20270109100000_s30e_sanitation_1x_copy.sql`: `sanitation` as a module that can be switched to 2.0, and `1x:` photo references accepted on sanitation records.
- **30e copy and server:** the `sanitation` module in `scripts/legacy-migration/migrate-tenant.cjs`, its mapping in `forge1xMap.ts`, and `legacyPhoto` in `src/lib/forgeSanitation.ts` (used by the photo route and the inspection PDF).
- **Elsewhere:** corrective actions link back to their sanitation finding (`forgeCapaSourceLink.ts`), and the storage driver knows the new bucket.

## Notices

Each one is an in-app notification and an email, plus a push for people with a phone on (it opens Alerts, because My Work doesn't list cleaning tasks). Nobody is told about something they did themselves, or after they have left the company.

| Notice | `event_type` | Who is told |
| --- | --- | --- |
| Dust over the action level | `dust_alert` | Everyone who manages sanitation at the location |
| Critical finding, from any source | `critical_finding` | The same |
| Failed environmental sample (a critical one is a critical finding instead) | `sample_failed` | The same |
| Spill reported | `spill_reported` | The same |
| Concern reported | `concern_reported` | The same |
| Compressed-air request | `air_requested` | The same |
| Concern resolved, dismissed or made a finding | `concern_closed` | Whoever reported it |
| Compressed-air request approved or denied | `air_approved`, `air_denied` | Whoever asked |
| Cleaning task assigned or come due | `task_assigned` | The assigned person, if they have a sign-in |
| Cleaning failed verification | `reclean_required` | Whoever cleaned |

- **Names.** The database takes only small letters and underscores in `event_type`. Until this was fixed, these names began with `sanitation.`, so every notice was refused and nobody got one. Notices for that time were not sent afterwards. `tests/notification-event-names.test.cjs` checks the names of every module.
- **When one fails,** the record stays. The audit log gets `sanitation_notice.failed` on the record, with the reason, and the server log gets `[sanitation] notice …`. For dust, critical findings and failed samples the person who saved it is asked to tell the managers. The hourly run returns the number of `failures`.

## Tests

Run from `apps/web`:

- **Notices:** `node --experimental-transform-types tests/sanitation-notices-db.cjs` (20 checks). Runs each real server action and covers who is told, both deliveries and the push, the link, the email's address under `/v2`, and what a failed notice leaves. `node --experimental-strip-types --test tests/notification-event-names.test.cjs` (4 tests, no database) covers the names every module and SQL function writes.

- **Rules:** `node --experimental-strip-types --test tests/port-s30-sanitation-rules.test.cjs` (23 tests; 5 for 30b: frequency steps, skipped periods, task states, independent verification and compressed-air checks; 4 for 30c: spill and concern moves, pest severities and due devices, failed samples).
- **Database:** `node --experimental-strip-types tests/port-s30-sanitation-db.cjs` (14 groups). Covers:
  - The built-in checklists, facility profiles, zones and areas.
  - Checklist checks and versions, the inspection lifecycle, and the database's score matching the page's.
  - Recurrence, pre-operational hold, discarding, findings and their moves.
  - Dust units, priority areas, the action level and its finding.
  - The guards, no direct access, and permissions, grants, the menu and the corrective action source.
- **Browser:** `SMOKE_BASE_URL=http://localhost:3000 npx playwright test tests/port-s30-sanitation.spec.cjs --reporter=line --workers=1` (7 tests). Covers:
  - A priority area, and an inspection that autosaves, scores, signs and opens a critical finding with its corrective action.
  - Closing and reopening a finding, and dust over the action level.
  - Copying and editing a checklist, photo uploads and the photo access check, and an employee without management rights.
- **30b database:** `node --experimental-strip-types tests/port-s30b-sanitation-db.cjs` (9 groups). Covers:
  - Sanitation chemicals only from approved Chemical Safety entries, once each.
  - Schedule validation, food-contact zones, chemical rules and revisions.
  - Generating: one task per due entry, none while one is open, the next due time past now.
  - Lockout before starting, signature and allowed chemicals to finish, closing without verification.
  - Independent verification, the ATP reading, a failure with notes and a finding, the reclean, and a pass that stays verified.
  - One-off tasks, cancelling, archiving; compressed-air checks, denial and the done-then-checked order.
  - The guards, no direct access, and the permissions and grants.
- **30b browser:** `SMOKE_BASE_URL=http://localhost:3000 npx playwright test tests/port-s30b-sanitation.spec.cjs --reporter=line --workers=1` (6 tests). Covers a sanitation chemical, a due schedule entry made into one task, lockout before starting, a signed finish, a failed verification with a finding and corrective action then a passed reclean with an ATP reading, a compressed-air request approved only after the ignition checks, and an employee who sees cleaning but can't change the schedule (and the hourly run refusing a call without its secret).
- **30c database:** `node --experimental-strip-types tests/port-s30c-sanitation-db.cjs` (5 groups). Covers spills (forward-only moves, one finding with its source and photos), concerns (notes to resolve or dismiss, made a finding, then done), pest devices and checks (numbering, next check, severities, kept as recorded), samples (result once, failure severities, cancel with a reason), and the guards and no direct access.
- **30c browser:** `SMOKE_BASE_URL=http://localhost:3000 npx playwright test tests/port-s30c-sanitation.spec.cjs --reporter=line --workers=1` (6 tests). Covers an employee reporting and cleaning a spill from the area page and a manager verifying, recording a finding and closing it; a concern made into a finding; a pest device whose QR scan opens its check and high activity opening a finding; an area QR offering the area actions; a failed swab in a food-contact zone; and the overview figures.
- **30d rules:** `node --experimental-strip-types --test tests/port-s30d-sanitation-reports.test.cjs` (6 tests). Covers export kinds and audit sections, date ranges in the company's time zone (across the change to daylight saving, the 366-day limit), report times and file names, choosing recipients (once each, up to 25, an email address needed), the email's wording and escaping, and the PDF rendering a long checklist onto more pages.
- **30d database:** `node tests/port-s30d-sanitation-db.cjs` (2 groups). Covers recording an emailed PDF (completed inspections only, one company, sent and failed names in the message) and the guards (service role only, kept as recorded).
- **30e database:** `node tests/port-s30e-sanitation-db.cjs` (4 groups). Covers sanitation as a module the copy can switch, the inspection and record photo checks accepting a 1.0 photo (`1x:<uuid>`, nothing more) beside the record's own uploads, and only the server calling them.
- **30e browser:** `SMOKE_BASE_URL=http://localhost:3000 npx playwright test tests/port-s30e-sanitation.spec.cjs --reporter=line --workers=1` (1 test). Covers a 1.0 photo on an inspection opening from where it is stored, and the same kind of reference not opening when its evidence is archived, on something other than a sanitation record, another company's, or not an evidence id.
- **30e copy:** from the repo root, `node --experimental-strip-types --test scripts/legacy-migration/forge1xMap.test.cjs` (the sanitation mapping: checklists and answers, signatures, statuses, numbers and the rules 2.0 checks) and `node --experimental-strip-types scripts/legacy-migration/legacy-migration-db.cjs` (a 1.0 company's sanitation program copied end to end, with its photos, notes, numbering and a second apply that copies nothing twice).
- **30d browser:** `SMOKE_BASE_URL=http://localhost:3000 npx playwright test tests/port-s30d-sanitation.spec.cjs --reporter=line --workers=1` (3 tests). Covers the Reports tab's exports (a location and today, formula cells made plain, a bad range, the audit log), the audit package (all sections, only spills, a bad range), and a completed inspection's PDF download and email (locally, with no email provider, the page says email isn't set up and the attempt is recorded; with `FORGE_EMAIL_CAPTURE_DIR` set the captured message is checked).
