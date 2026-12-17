# Port slice 30: Grain Facilities Sanitation

1.0's sanitation program (`industrial_sanitation_*`, `/sanitation`) ran housekeeping and sanitation at grain elevators, mills and feed plants: facility profiles, zones and areas, checklists, inspections, findings, combustible dust measurements, a master cleaning schedule, verifications, pest control, environmental samples, spills, concern reports, sanitation chemicals and compressed-air requests. It is coming to 2.0 in three parts:

- **30a:** facility profiles, zones and areas, checklists (19 built-in), inspections with scoring, pre-operational release or hold, photos and signatures, findings with corrective actions, and dust measurements.
- **30b:** the master sanitation schedule, cleaning tasks, verifications, sanitation chemicals and compressed-air requests (see [Cleaning](#cleaning-30b)).
- **30c:** spills, concern reports, pest devices and findings, environmental samples, QR codes, reports, exports, the audit package and emailed PDFs.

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

## Overview

Overdue cleaning, cleaning due within a day, tasks awaiting verification or a reclean, and open compressed-air requests (30b). Today's inspections, passed and failed; inspections in progress; open critical and major findings; dust over the action level in the last 7 days; the 30-day average score against the 30 days before; each area's status (critical, major, needs attention or good) with its open findings and last score; recently completed inspections; and recurring findings.

## Access

| Permission | Lets people | Default roles |
|---|---|---|
| `sanitation.view` | See inspections, findings, dust measurements, areas, checklists and profiles | Read-only (company-wide), supervisor, location administrator, company administrator, owner |
| `sanitation.inspect` | Start, answer, complete and discard inspections; record findings and dust; start, close and reopen findings | Supervisor, location administrator, company administrator, owner |
| `sanitation.clean` (30b) | Start and finish cleaning tasks, request compressed air and mark it done | Employee, supervisor, location administrator, company administrator, owner |
| `sanitation.verify` (30b) | Verify cleaning and check areas after compressed-air cleaning | Supervisor, location administrator, company administrator, owner |
| `sanitation.manage` (sensitive) | Facility profiles, zones and areas; the master schedule, one-off tasks, reassigning and cancelling, sanitation chemicals and approving compressed air. At company-wide scope, also checklists. | Location administrator, company administrator, owner |

Role templates: read-only, supervisor, safety manager and company administrator; 30b adds standard user (view and clean). The employee role also gets view and clean at its locations, so cleaners can work their tasks.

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
- **30b database:** `20261230100000_s30b_sanitation_cleaning.sql`: sanitation chemicals, schedules, cleaning tasks, verifications and compressed-air requests; the workflow functions for each; the guards extended to them (verifications kept as recorded, verified, closed and cancelled tasks and finished requests can't change, linked chemicals, equipment, LOTO procedures and people must be the company's); and the `sanitation.clean` and `sanitation.verify` permissions and grants.
- **30b server and pages:** `src/lib/forgeSanitationCleaning.ts` (loaders, choices, overview figures and the hourly run), `src/lib/forgeSanitationSchedulePage.ts`, `src/app/api/sanitation/cron/route.ts`, the `tasks`, `schedule`, `chemicals` and `air` pages, the task photo route, and `src/components/sanitation/CleaningForms.tsx`. The cron job is listed in `scripts/forge-cron-jobs.json`.
- **Elsewhere:** corrective actions link back to their sanitation finding (`forgeCapaSourceLink.ts`), and the storage driver knows the new bucket.

## Tests

Run from `apps/web`:

- **Rules:** `node --experimental-strip-types --test tests/port-s30-sanitation-rules.test.cjs` (19 tests, 5 of them for 30b: frequency steps, skipped periods, task states, independent verification and compressed-air checks).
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
