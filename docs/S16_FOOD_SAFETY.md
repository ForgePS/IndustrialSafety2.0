# Slice 16: Food Safety & Process Management

A 2.0 specialty program (parity matrix, "Known 2.0 additions"). 1.0 had no food safety module; it had sanitation tasks only (`legacy/forge-platform/.../industrial-sanitation.service.ts`). This slice is built from FSMA Preventive Controls for Human Food (21 CFR 117 subpart C) with HACCP-style critical control points. The wording also fits SQF / BRCGS audits.

Menu: Compliance Programs → **Food Safety** (`/food-safety`).

## What it does

### Overview (`/food-safety`)

Every number is counted from the records in the person's scope:

- monitoring overdue
- open deviations
- lots on hold
- records past their review deadline, and records awaiting review
- overdue program tasks
- environmental positives in the last 30 days
- plans awaiting approval or due for reanalysis
- changes awaiting review

It also lists the controls needing a reading.

### Food safety plans (`/food-safety/plans`, `/plans/new`, `/plans/[id]`)

- **One plan per facility (location).** A plan has a title, scope, PCQI and the products it covers. Plans are numbered `FSP-000001`.
- **Process flow:** numbered steps with a type (receiving, storage, kill step, packaging, detection...).
- **Hazard analysis:** one entry per hazard and step, covering biological, chemical, physical, radiological and allergen hazards. Each has severity, likelihood, whether it needs a preventive control and the justification (117.130).
- **Preventive controls:**
  - Types: CCP, process, allergen, sanitation, supply-chain and other.
  - Each is measured or pass/fail, with critical min and/or max, the monitoring procedure and frequency.
  - A CCP must have both a corrective action procedure and a verification procedure.
- **Readiness:** a plan can't be submitted until:
  - it has products, steps and hazards;
  - every hazard that needs control has an active control;
  - every measured control has limits;
  - every CCP has its procedures.
- **Lifecycle:** draft → in review → approved. Whoever submitted a plan can't approve it.
  - Approval sets reanalysis due (36 months by default, 117.170) and supersedes the previous version in the same transaction.
  - A plan in review can be sent back with a reason. Draft and approved plans can be retired with a reason. Only drafts can be deleted.
- **Approved plans are locked.** Changes go through change control: an approved change that requires a plan revision starts **version N+1** as a copy, with products, steps, hazards and controls copied and remapped.
- **Verification:** calibration, records review, product testing, validation, reanalysis, internal audit and observation, recorded against the plan or one control. A result that isn't acceptable needs findings and opens a Corrective Action.

### Monitoring (`/food-safety/monitoring`)

- **Readings:** record one against any active control of an approved plan at your locations, optionally naming a lot.
  - **The database decides whether it is within limits.** It never trusts the caller.
  - A reading outside the limits opens a **deviation** (`FSD-000001`) and puts the named lot **on hold**, in the same transaction. The action then opens a Corrective Action (source `food_safety`), notifies the people who manage food safety at that location, and takes the recorder to the deviation.
- **Board:** every control with its last reading and status: on schedule, due now, overdue or never recorded. The grace period is a setting.
- **Records review (117.165(a)(4)):** a reviewer signs off a batch of unreviewed records.
  - You can't review your own records.
  - Records past the deadline (7 working days by default, at most 7) are flagged.
- **Corrections:** records can't be edited. An in-limit record entered by mistake is voided with a reason. A record that opened a deviation can't be voided; void the deviation instead.

### Deviations (`/food-safety/deviations`, `/deviations/[id]`)

- **Where they come from:** automatic from monitoring, or recorded by hand against an approved plan (an observation, a failed pre-op, a complaint). Lots picked by hand go on hold.
- **Corrective action (117.150):** record the root cause, the correction, what prevents recurrence and the **disposition** of the affected food:
  - released after evaluation
  - reworked
  - diverted
  - destroyed
  - no product affected (only when no lots are named)
- **Closing:** someone else with verify permission reviews and closes it, or sends it back. On close, held lots take the disposition (released, rejected or destroyed), unless another open deviation still holds them.
- **Voiding:** open deviations can be voided with a reason (approve permission). Their lots stay on hold until someone releases them.

### Lots & traceability (`/food-safety/lots`, `/lots/[id]`, `/lots/traces/[id]`)

- **Lot types:** ingredient, packaging, WIP and finished.
  - An ingredient needs its supplier (one step back).
  - A lot from a supplier that isn't approved or conditionally approved goes **straight on hold**.
- **Status:** pending → released, on hold, rejected or destroyed.
  - A held lot is released only by someone with approve permission, with a reason, and never while an open deviation names it.
  - A destroyed lot can't come back.
- **Genealogy:** inputs are recorded on the WIP / finished lot. Only released material can be used, and a link that would make a lot an ingredient of itself is refused (checked in the app and in the database).
- **Shipments** (one step forward): customer, date, quantity, BOL and destination.
  - Only released finished / WIP product can ship (database-enforced).
  - Shipments are voided with a reason, never edited.
- **Traces / mock recalls:** start from any lot, forward, back or both, as a mock or an actual recall.
  - The page shows the live trace: lots and their distance from the start, and the customers to contact with quantities.
  - Completing it stores the evidence (lots, customers, minutes) and whether it met the target (120 minutes by default).
  - An actual recall notifies everyone with approve permission.
  - Lots at locations outside your access are counted but not listed.

### Prerequisite programs (`/food-safety/programs`, `/programs/[id]`)

Programs belong to one location. Types: sanitation, allergen, environmental monitoring, pest control, glass & brittle plastic, water, hygiene, maintenance and other.

- **Schedules (master sanitation schedule and the rest):**
  - Each task has a frequency, area, SSOP text, and optionally the equipment (Assets) and the **LOTO procedure to apply first**. That link was "remaining" in slice 4.
  - Completion is pass or fail, optionally as a pre-op check. Pass sets the next due date; fail keeps it due, needs notes and opens a Corrective Action (due next day for a failed pre-op).
  - A task can require verification by someone other than the person who did it.
- **Environmental monitoring:**
  - Swab sites have a zone (1–4), tests (Listeria spp., L. monocytogenes, Salmonella, Enterobacteriaceae, APC, ATP, allergen swab) and a frequency. ATP sites have an RLU pass limit.
  - Swabs are recorded, and results entered when they come back. ATP is judged against the limit on the spot.
  - A positive opens a Corrective Action with zone-based severity (zone 1 pathogen = critical, with the product-hold instruction), makes the site due again tomorrow, and notifies managers.

### Suppliers & products (`/food-safety/suppliers`, `/suppliers/[id]`, `/products/[id]`)

- **Suppliers (117.410 supply-chain program):**
  - Approval statuses: pending, approved, conditional, suspended and disapproved. Every status except approved and pending needs a reason.
  - The next review date is set from the review interval (12 months by default). Only company-wide approve permission changes the status.
  - The supplier page lists the lots received from it.
- **Products:** name, code, intended use, shelf life and the **Big 9 allergen profile**. Allergen changes are recorded in the activity. Products and suppliers are company-wide: changing them needs company-wide manage.

### Change control (`/food-safety/changes`, `/changes/new`, `/changes/[id]`)

- **What a request records:** type (formulation, process step, critical limit, equipment, supplier, packaging, facility), the affected plan, impact (none / low / high), the hazard/risk assessment (required for high impact), target date, and temporary-until.
- **Lifecycle:** draft → submitted → approved / rejected / sent back → implemented → verified, or canceled.
  - The requester can't decide their own change.
  - A change that requires a plan revision can't be implemented until the revised version is approved.
  - The implementer can't verify it.
  - A submitted change is locked; closed changes are final.

### Settings (`/food-safety/settings`)

| Setting | Range | Default |
| --- | --- | --- |
| Records review | 1–7 working days | 7 |
| Monitoring grace | 0–240 minutes | 15 |
| Warning window | 1–90 days | 14 |
| Mock recall target | 15–1,440 minutes | 120 |
| Supplier review | 1–36 months | 12 |
| Plan reanalysis | 1–36 months | 36 |

## Scope

Plans, lots, programs, deviations, changes and monitoring belong to a location. Location-scoped people see and act on their own locations only, permission by permission: you can record at one plant and manage at another.

Products and suppliers are company-wide. Traces walk the whole company's genealogy but list only lots you can see.

## Permissions

| Permission | What it allows | Scopeable |
| --- | --- | --- |
| `food_safety.view` | See everything above | Yes |
| `food_safety.record` | Monitoring readings, program task completions, swabs and results | Yes |
| `food_safety.manage` | Write plans; record deviations and corrective actions; lots, holds, inputs, shipments, traces; programs and schedules; change requests. Products and suppliers need company-wide manage. | Yes |
| `food_safety.verify` | Records review, close / send back deviations, verification activities, verify completions and changes. Never their own. | Yes |
| `food_safety.approve` | Approve / return / retire plans, decide changes, release held lots, void deviations, supplier status (company-wide). Never their own submissions. Sensitive; needs confirmation. | Yes |
| `food_safety.settings` | Settings | No |

Grants:

- Employees: view and record at their location.
- Read-only: view, company-wide.
- Supervisors: view, record and manage at their location.
- Location administrators: view, record, manage and verify at their location.
- Safety managers, company admins, company administrators and owners: everything, company-wide.

## Schema

`20261206100000_s16_food_safety.sql`:

- **Feature, menu and CAPA source:** the `food_safety` feature (internal-demo, enterprise), menu entry `nav.food_safety` under Compliance Programs, and CAPA source `food_safety`.
- **Tables:** 24 `forge_food_*` tables (settings, sequences, products, suppliers, plans, plan products, process steps, hazards, controls, lots, lot links, shipments, trace exercises, monitoring logs, deviations, deviation lots, verifications, programs, program tasks, task completions, EMP sites, EMP samples, changes, activity). RLS is on, there is no anon or authenticated access, and access is service role only.
- **Database guards:**
  - Everything stays in one company and its locations.
  - A plan's content is editable only while it is a draft. Plan status moves are validated. Only drafts are deleted.
  - Approval separation of duties is a check constraint. One approved version and one open version per plan.
  - Monitoring is only against active controls of approved plans. `within_limits` is computed from the control. A record is immutable except a one-time review (not by the recorder) and a one-time void.
  - **Out-of-limit reading → deviation + lot hold** (trigger).
  - Deviation corrections need the 117.150 fields and a final disposition. The closer is not the corrector. Closed and voided deviations are final.
  - Genealogy has no cycles (recursive check). Only released finished/WIP lots ship. Shipments and traces are immutable once voided / completed. Destroyed lots stay destroyed.
  - EMP samples use the site's tests and are final once resulted. Completions are final, and their verifier is not the completer.
  - Changes: the decider is not the requester; implementing needs the approved plan revision; closed changes are final.
- **Functions:**
  - `next_forge_food_number(org, kind)`: FSP / FSD / MOC / TRC numbers.
  - `forge_food_approve_plan(...)`: atomic supersede and approve.
  - `forge_food_revise_plan(...)`: copies an approved version into a new draft for an approved change.
- **Forge AI:** the `search_food_safety` read capability (`food_safety.view`).
- **Permissions:** the six permissions and the role grants above.

Demo data: `supabase/seeds/45_food_safety.sql` adds, for the Cypress Bend Rice Mill:

- a full approved plan (receiving through metal detection CCP), approved by the second owner;
- two weeks of readings, most of them reviewed;
- one 14.6 % moisture reading that opened FSD-000001 and holds WIP-2612-02;
- lots with genealogy and shipments to three customers;
- sanitation, environmental monitoring and pest programs (the bagger task links to a LOTO procedure);
- a pending limit change, MOC-000001;
- a completed 38-minute mock recall.

The seed goes through the same guards the app does.

## Shared platform services used

- **Corrective Actions:** `createCapaForSource`, source `food_safety`. Opened for deviations, unacceptable verification, failed program tasks and environmental positives, with linked Task, activity, audit and workflow instance.
- **Notifications:** in-app and email deliveries for:
  - plan submitted / returned / approved;
  - deviation opened / corrected;
  - environmental positive;
  - change submitted / decided;
  - actual recall started.
- **Audit:** `writeForgeAudit` on every mutation, and `forge_food_activity` timelines on plans, deviations, lots, suppliers, programs, changes, traces and products.
- **Reporting:** three reports in the catalog, each scoped like the module:
  - `food_safety.monitoring`: filters for within / outside / not reviewed.
  - `food_safety.deviations`
  - `food_safety.lots`: filters by status, including on hold.
- **Forge AI:** `search_food_safety`, covering plans, controls needing readings, open deviations and lots on hold. Untrusted text is fenced. The tool is on the Inspection Intelligence agent.
- **Assets and LOTO:** linked from sanitation schedule tasks.

## Tests

- **Unit:** `node --experimental-strip-types --test apps/web/tests/s16-food-safety-rules.test.cjs` (19 tests). Covers dates and working days, settings, product / supplier / plan / step / hazard / control inputs, readiness, plan moves and approval, limits and readings, monitoring due and records review, deviations and dispositions, verification, lots and moves, genealogy cycles and trace, shipments and recall summary, schedules, EMP and change control.
- **Database:** `psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f apps/web/tests/s16-food-safety-guards.sql` (75 checks, rolled back). Covers every guard above, cross-company refusal, the approval and revision functions, the automatic deviation and hold, and no direct access.
- **Playwright:** `s16-food-safety.spec.cjs` (5 tests):
  - plan writing and self-approval refused;
  - an employee's failed CCP check → deviation, hold, CAPA, with the employee kept out of manage pages;
  - corrective action without self-closing;
  - mock recall;
  - another company's plan is a 404.
- **Not in CI:** like slices 8–15, these aren't in the CI workflow yet.

## Remaining

- Reminder cron: monitoring overdue, records review deadline, supplier review, plan reanalysis and EMP / schedule due dates. The due states are computed and shown; nothing emails yet.
- Record links in the universal relationship registry (food deviation → CAPA as `generated_capa`). The CAPA carries `source_type = food_safety` and `source_id` today.
- Supplier documents (COAs, audit certificates, letters of guarantee) through Document Control.
- Allergen matrix per line, and label / specification management.
- FSMA 204 key data elements (critical tracking events) beyond one-up / one-down.
- QR / kiosk monitoring entry on the floor, and offline capture.
- Training linkage: PCQI qualification and monitoring-staff training from Training / LMS.
- XLSX export of the food safety reports.
- Grain Facilities Sanitation (separate specialty program) can reuse the programs, schedules and LOTO links built here.
