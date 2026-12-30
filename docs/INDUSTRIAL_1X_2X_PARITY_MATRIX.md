# Forge Industrial Safety 1.0 → 2.0 Parity & Advancement Matrix

## Purpose

Forge Industrial Safety 2.0 does not replace 1.0 by merely recreating module names. Industrial Safety 1.0 is the minimum functional baseline. A 2.0 capability is complete only when it:

1. preserves every useful 1.0 capability and workflow,
2. reduces unnecessary clicks and duplicate data entry,
3. works cleanly on field/mobile and desktop,
4. participates in shared permissions, audit, attachments, tasks, notifications and reporting,
5. integrates with related modules instead of creating isolated records,
6. adds automation and Forge AI where useful without removing human review,
7. has migration coverage, regression coverage and production validation.

This document is the release gate for 1.0 → 2.0 parity.

## Source of truth

The 1.0/AWS-era module baseline is taken from the existing Forge Platform implementation:

- `ForgePS/Forge-Platform/packages/contracts/src/industrial.ts`
- `apps/industrial-web/src/lib/navigation.ts`
- `apps/industrial-web/src/lib/ops-modules.ts`
- `apps/industrial-web/src/lib/high-risk-modules.ts`
- `apps/industrial-web/src/lib/compliance-modules.ts`
- `apps/industrial-web/src/lib/coordination-modules.ts`
- `docs/data-migration/INDUSTRIAL-DDL-S1-DOMAIN-MATRIX.md`

The 2.0 implementation state is evaluated against `ForgePS/IndustrialSafety2.0` on the current `forge-creator-2.0` line.

## Status model

Every module and sub-capability moves through the same gate:

- **MISSING** — no usable 2.0 runtime exists.
- **FOUNDATION** — schema, registry, navigation, partial UI, or shared services exist but the workflow is not complete.
- **FUNCTIONAL** — primary 2.0 workflow works, but exact 1.0 parity has not been proven.
- **PARITY** — every required 1.0 capability for the module has been mapped and reproduced.
- **ADVANCED** — 2.0 materially improves the 1.0 workflow through integration, automation, UX, analytics, configurability, or AI.
- **VALIDATED** — permissions, scope, audit, migration, field/mobile, smoke and regression testing have passed.
- **PRODUCTION READY** — validated, migration-safe, supportable, observable, documented, and approved for tenant rollout.

A module must not skip directly from FUNCTIONAL to PRODUCTION READY.

---

## Master module matrix

| 1.0 module | 1.0 group | Current 2.0 state | 2.0 required result | Priority |
| --- | --- | --- | --- | --- |
| Industrial Core | Dashboard | COMPLETE | Port slice 7 (docs/PORT_S7_DASHBOARD.md): 1.0's home dashboard with What Needs Your Attention across every module, quick actions, Tasks Due, Safety Index (6 / 12 months, plus DOT file compliance), Task Scheduler, Incident Trend, Injury History with OSHA recordables and DART, Inspections by Location, the injury body map and My Workspace. Per-user layout (show, order, size, pinned modules) saved in the database. Upcoming Events and My Reminders blocks added with the calendar (slice 31b, docs/PORT_S31_CALENDAR.md). Remaining: none | P0 |
| Analytics | Dashboard | FUNCTIONAL | Port slice 27 (docs/PORT_S27_ANALYTICS.md): Safety Intelligence Center with 3/6/12-month periods and a location filter, the dashboard's safety score and grade, rule-based insights, KPIs drilling down to Reporting, zero-filled trends, department and location scores with 1.0's observation impact, activity across 16 modules, DOT, LOTO and injury hotspots; Performance Report by location, division or department with incidents, OSHA TRIR and DART (typed-in, Form 300A or estimated hours), workers' comp, observations, inspections, training, CAPA, JSAs, LOTO and employees to support; Excel and CSV exports and print; a schedulable monthly safety statistics report in Reporting; link to the Forge AI analytics summary. Every number uses the viewer's own permission and scope for that module. Slice 29 adds the disciplinary actions section and discipline in employee scores. Remaining: sanitation section (Sanitation arrived in slice 30a; no section yet), area grouping, observations in the employee score | P3 |
| Personnel | People & Training | FUNCTIONAL | Preserve all personnel/profile workflows; add qualification state, assignment intelligence, expirations, document links and cross-module competency checks | P0 |
| Training | People & Training | COMPLETE | Port slice 39 copies 1.0's course content (versions, sections, questions, materials), training groups, quiz attempts, progress and kiosk links, whose printed QR codes keep working (docs/DATA_MIGRATION_1X.md). Port slices 3 and 6 (docs/PORT_S3_TRAINING_LMS.md, docs/PORT_S6_TRAINING_GAPS.md): LMS, kiosk, groups, matrix, record attachments, records search, personnel history, team activity, assignment/reminder/expiring notices, automatic retraining, question import, quiz QC, overdue report, materials library with folders/topics. Remaining: schedule /api/training/cron, xlsx import, video normalization, study mode, per-assignment QR, certificate templates | P0 |
| JSAs | People & Training | COMPLETE | Port slice 35c copies 1.0's JSAs as drafts for review, with their steps, hazards, controls, PPE and crew sign-offs as a record (docs/DATA_MIGRATION_1X.md). NX-02H atomic authoring/revision/activation, residual hazard assessment UI, PPE/training requirements, crew acknowledgments, stop-work, templates; Playwright authoring/activate + DB contracts green. JSA Generator (new, not a 1.0 port): curated task library, optional AI hazard suggestions, atomic draft generation, print/PDF with crew sign-off — see `docs/JSA_GENERATOR.md` | P1 |
| Observations | Risk & Prevention | COMPLETE | Port slice 35b copies 1.0's observations (follow-up, people observed, photos and signatures; anonymous reports stay anonymous) and its risk register rows as risks (docs/DATA_MIGRATION_1X.md). NX-02H atomic lifecycle, anonymous reporter isolation (Playwright + DB), CAPA/risk links, Forge AI search/analyze | P1 |
| Risk Register | Risk & Prevention | COMPLETE | NX-02H atomic lifecycle (draft/assessment/review/active/closed), matrix versioning immutability, approval/acceptance/reviews, CAPA links; matrix admin + lifecycle Playwright green | P1 |
| Incidents | Incident & Claims | FUNCTIONAL | Complete incident reporting/investigation parity; add linked people/assets, root cause, CAPA, claims/OSHA decision support, notifications, AI assistance and trend links | P0 |
| OSHA Recordkeeping | Incident & Claims | FUNCTIONAL | Port slice 1 (docs/PORT_S1_OSHA_RECORDKEEPING.md) and Batch 1 (docs/PORT_B1_PARITY_FIXES.md): cases from incidents, privacy cases, classification, days away/restricted, Form 300 log, 300A summary, per-establishment CSV, awaiting-decision list and print checks. Remaining (Batch 2): Form 300/301 on the official PDFs and the 300A posting layout | P1 |
| Inspections | Risk & Prevention | FUNCTIONAL | Port slice 35a copies 1.0's templates and inspections (checklists, findings linked to their corrective actions, photos and signatures as evidence on the inspection page; docs/DATA_MIGRATION_1X.md). Preserve templates/checklists/findings; add shared CAPA, risk scoring, recurrence, scheduling, assignment, evidence and analytics. Offline field workflow: field slice F7a (docs/PORT_F7_FIELD_OFFLINE.md) | P0 |
| Workers' Compensation | Incident & Claims | FUNCTIONAL | Port slice 2 (docs/PORT_S2_WORKERS_COMP.md) and Batch 1: case lifecycle, incident and OSHA linkage, carriers, work status and restrictions, medical encounters, weekly status emails, forms, archived view, search and relinking. 1.0's claims are copied by the `workers_comp` module of the 1.0 copy (port slice 34, docs/DATA_MIGRATION_1X.md), with their files for people with the medical permission (port slice 47). Remaining (Batch 2): printable claim with the incident narrative and employee details | P1 |
| Forms | Risk & Prevention | FUNCTIONAL | Port slice 9 (docs/PORT_S9_FORMS.md): company form library and builder (1.0 field types, text mode, CSV checklist import), immutable published versions, fill / submissions with photos and the Employee # subject link, supervisor and EHS Director signatures with sign links and notices, blank and filled print, 1.0 import. QR-to-form via slice 10 form QRs and linked forms. Remaining: offline field fill, Excel import, submissions CSV and reporting | P1 |
| Scan | Risk & Prevention | FUNCTIONAL | Port slice 10 (docs/PORT_S10_SCAN.md): QR action menu for asset, location and form QRs; access modes; employee-number identification with sessions and rate limits; daily/weekly/monthly inspections from a scan with findings, CAPAs and auto out of service; public issue reports creating CAPAs with photos and notices; out of service / return to service with status history; equipment history; LOTO and linked forms; scan log with action and person; in-app camera scanner. Slice 11 adds vehicle QRs with pre-/post-trip DVIR. Slice 28b adds supply request station QRs. Remaining: SDS, JSA, document and training targets; training status on identify; sticker printing and QR replacement. 1.0's scan schedule tables had no code and are not a parity item | P1 |
| Corrective Actions | Risk & Prevention | FUNCTIONAL | Port slice 8 (docs/PORT_S8_CORRECTIVE_ACTIONS.md): inspection findings open CAPAs, public single-use closeout link, incident RCA (5 Whys) with a CAPA per action and print, assigned / due soon / overdue / needs verification notifications, reports with on-time % and CSV. Remaining: effectiveness-review reminders, recurrence, escalation, CAPA status sync back to findings | P0 |
| DOT Compliance | Compliance Programs | COMPLETE | Port slice 38 copies 1.0's driver qualification files (worksheet, documents and files) and other DOT records (docs/DATA_MIGRATION_1X.md). Port slice 5 (docs/PORT_S5_DOT.md): driver qualification files with the 1.0 worksheet and uploads, personnel-synced DOT/company-driver flags, insurance MVR roster with the annual sample, other DOT records, dashboard, compliance report and CSV, per-organization settings. Remaining: digital form links, reports catalog, AI context, scheduled reminders and insurer emails | P2 |
| Contractor Safety | Compliance Programs | FUNCTIONAL | Port slice 15 (docs/PORT_S15_CONTRACTORS.md): companies with approval, sponsor, allowed sites and EMR/TRIR; insurance and safety documents with private files and expiry; workers with orientation and training / certifications; computed cleared-to-work standing; site sign-in that refuses uncleared workers unless a manager overrides with a reason; on-site list and sign-out; settings for required documents and orientation length. 1.0 had only generic titled records. Remaining: expiry reminders, evaluations, permits, incident/CAPA links, contractor self-service, roll-call feed | P2 |
| Process Safety | Compliance Programs | FUNCTIONAL | Port slice 16 (docs/PORT_S16_PROCESS_SAFETY.md): management of change with named approvers, rejection with reasons and resubmission, before/after-startup actions tracked as Corrective Actions, linked controlled documents, a pre-startup safety review that gates implementation, temporary changes with revert-by dates, and an append-only history; process hazard analyses with method, team, five-year revalidation and recommendations as Corrective Actions. 1.0 had only generic titled records. Remaining: reminders, PHA worksheets, other PSM elements (PSI, MI, audits), incident/JSA links, templates | P2 |
| Environmental Safety | Compliance Programs | FUNCTIONAL | Port slice 17 (docs/PORT_S17_ENVIRONMENTAL.md): permits with expiry tracking and linked controlled documents; recurring obligations (monitoring, reports, inspections) with completion logs that advance the due date; numbered spill/release, exceedance, complaint and NOV events with agency notice, corrective actions tracked as Corrective Actions, and close gated on both; hazardous waste manifests with LQG/SQG exception report windows; an overview of what needs attention and an events report. 1.0 had only generic titled records. Remaining: reminders, monitoring data against limits, emissions/waste totals, inspection checklists, attachments, incident links | P2 |
| Assets & Equipment | Equipment & Operations | FUNCTIONAL | Preserve assets/equipment; add lifecycle, inspections, maintenance, meters, documents, QR, incidents, CAPA, training prerequisites and status history | P0 |
| Fleet | Equipment & Operations | FUNCTIONAL | Port slice 37a copies 1.0's vehicles with their meter readings, driver assignments, status changes, maintenance, documents, vehicle inspections and QRs; 37b copies the company-driver roster with its MVR and license files, and DVIRs with their signatures and defects (docs/DATA_MIGRATION_1X.md). Port slice 11 (docs/PORT_S11_FLEET.md): vehicles with every 1.0 field, driver assignment and meter history, out of service / disposal with status history, documents, renewals, 1.0 CSV import, inventory reports; DVIRs (54-item checklist, defects take the unit out of service and open a repair, mechanic certification, signed next-driver review, print, scan DVIR from a vehicle QR); recurring maintenance; Drivers tab from DOT; reminders cron; vehicle QR scan menu. Remaining: fuel, custom report builder, scheduling the cron, cost totals | P2 |
| Forklifts | Equipment & Operations | FUNCTIONAL | Port slice 19 (docs/PORT_S19_FORKLIFTS.md): trucks as assets with an OSHA 1910.178 profile (class I–VII, type, power, capacity, attachments and nameplate check, UL designation), existing equipment can become a forklift; pre-shift checks with built-in and company items by power source, every item answered, an authorized operator for the truck's class, hour meter; defects, with critical ones taking the truck out of service and keeping it there by any route until closed, repairs recorded as maintenance; operator training, evaluation and authorization per class with a 3-year (configurable) expiry, required course, refresher after incidents or unsafe operation, suspend / reinstate / revoke, wallet card; incident links; personnel card, dashboard item and expiry reminders cron. 1.0 had only generic titled records. Remaining: schedule the cron, QR pre-shift check for employees, overdue-check reminders, fuel / charging logs | P2 |
| Cranes & Rigging | Equipment & Operations | FUNCTIONAL | Port slice 20 (docs/PORT_S20_CRANES_RIGGING.md): cranes as assets (overhead, mobile and tower types, capacity, radius, load test); shift and periodic inspections (OSHA 1910.179 / 1926.1412) with built-in and company items by crane group, third-party periodic entry; critical defects keep the crane out of service by any route until closed, repairs recorded as maintenance; rigging register (slings, hardware, below-the-hook) with tags, rated loads, ASME removal criteria, removal on a failed inspection, return only after repair, destroy; operator / rigger / signal person qualifications (certification for mobile and tower operators, 5-year limit, employer evaluation and expiry, suspend / reinstate / revoke, wallet card); lift plans with gross load, % of capacity, hitch and sling-angle capacity, critical-lift triggers (capacity, tandem, personnel, occupied areas, blind, power lines), crew and inspection checks, submit / approve / return / complete / cancel, no self-approval of critical lifts, shift inspection before completion, print; incident links, personnel card, dashboard items and reminders cron; load charts per configuration (capacity read at the radius, off-chart refused, locked while in use); tandem lifts split between two cranes with a per-crane limit (75% default), each with its own operator and shift inspection; shift inspection from the crane's QR code; all Forge crons scheduled by scripts/run-forge-crons.mjs and .github/workflows/forge-crons.yml; personnel lifts (OSHA 1926.1431: justification, platform rating and occupants, 125% proof test, loaded platform at most 50% of capacity, pre-lift meeting and trial lift on the day before completion); chart interpolation as a company setting and per-chart deductions (jib, attachments, hook block). 1.0 had only generic titled records. Remaining: a personnel platform register reused across plans, CAPA from crane defects | P2 |
| Machine Safety | Equipment & Operations | FUNCTIONAL | Port slice 21 (docs/PORT_S21_MACHINE_SAFETY.md): machines as assets (type, energy sources, hazards; one of forklift / crane / machine); safeguards with performance level and the 1910.217 safety distance (63 in/s x stopping time); pre-use and periodic inspections with built-in items by machine group, every safeguard checked, power presses at most 7 days; critical defects and failed safeguards keep the machine out of service by any route until closed; ANSI B11.0 guarding risk assessments (initial and residual risk, medium residual needs a CAPA, complete supersedes, review date); corrective actions from defects and assessed hazards; LOTO procedure required for hazardous energy; QR pre-use inspection and defect report, standing, dashboard item and daily reminders (with a cron test); corrective actions linked back to the machine (resource type `machine`, source link on the action page); ISO 13849-1 PLr from the risk graph on assessed hazards, with completion refused while a named safety function is below it. 1.0 had only generic titled records. Remaining: full ISO 13849-1 verification (category, MTTFd, DCavg, CCF) | P2 |
| Electrical Safety | Equipment & Operations / High-Risk Work | FUNCTIONAL | Port slice 18 (docs/PORT_S18_PERMITS.md): energized electrical work permits on the shared Permit-to-Work engine, with NFPA 70E justification, shock and arc flash boundaries, incident energy or PPE category, qualified persons, checklist, training checks, approval and issue, and LOTO procedure links. Remaining: wider electrical safety program (equipment labels, arc flash studies), permission per permit type | P2 |
| Lockout / Tagout | High-Risk Work | COMPLETE | Port slice 4 (docs/PORT_S4_LOTO.md): photos with arrows, 1.0 content, return for correction, group lockouts with verify/return-to-service, training-enforced lock holders, print sheet with QR, public QR view, CAPA link. 1.0's closed lockouts are kept to read, with their files (port slices 46 and 47, docs/PORT_S44_RECORDS_FROM_1X.md). Remaining: reports, AI lockout context, sanitation links, Brady labels, scheduled review reminders, permit links | P0 |
| Confined Space | High-Risk Work | FUNCTIONAL | Port slice 18 (docs/PORT_S18_PERMITS.md): permit-required space register, entry permits with entry supervisor / attendant / entrants, rescue service, checklist, gas tests against company limits (a failing test suspends), entry sign-in/out log, training checks, approval, issue, suspension and closure, print and history. Field slice F4 (docs/PORT_F4_FIELD_SAFETY.md): today's permits on a phone, drawn signatures by the people named, stop-work, gas tests, entry log, and the posted permit's QR. Remaining: schedule the cron, contractor training checks | P2 |
| Hot Work | High-Risk Work | FUNCTIONAL | Port slice 18 (docs/PORT_S18_PERMITS.md): hot work permits with the 35 ft rule checklist, optional gas test, operator and fire watch, approval, issue and expiry, and a fire watch after the work (60 minutes by default) that blocks closing until it ends. Remaining: schedule the cron, simultaneous-operations warnings | P2 |
| Working at Heights | High-Risk Work | FUNCTIONAL | Port slice 18 (docs/PORT_S18_PERMITS.md): fall protection permits with working height, methods, anchorage, rescue plan, equipment inspection checklist, competent person and training checks. Remaining: equipment inspection records per harness/lanyard | P2 |
| Chemical Safety | Facility & Operations Safety | FUNCTIONAL | Port slice 22 (docs/PORT_S22_CHEMICAL_SAFETY.md): company chemical catalog (GHS signal word, pictograms, hazard classes, H/P statements, NFPA 704, PPE, ingredients with validated CAS and PEL/TLV); request, approve, restrict to locations or reject; SDS revisions (upload, Document Control document or link) with review dates; containers by location and area with append-only history, counts and disposal; incompatible storage and OSHA 1910.106 flammable liquid limits (warn or block); GHS secondary container labels; HazCom chemical list per location and CSV export; exposure monitoring against PEL/TLV with action level and CAPA; SDS from a location QR, including anonymous, logged in the QR scan log; EPCRA Tier II per facility and year (max and average daily lb rebuilt from inventory history, range codes, EHS by CAS or by hand with TPQ, HazCom hazard categories, storage; page, CSV, print); required training per chemical plus a company HazCom course, with gaps in standing, inventory and reminders; exposure CAPAs record-linked to the chemical; reminders and dashboard (slices 22, 22b, 22c). Remaining: none beyond the known limits (1.0 data comes in through the Import Center, slice 23) | P2 |
| Warehouse Safety | Facility & Operations Safety | FUNCTIONAL | Port slice 24 (docs/PORT_S24_WAREHOUSE_SAFETY.md): storage racks (ANSI MH16.1 capacities, load plaque, anchoring, flue space) with internal and yearly expert inspections; rack damage graded green/amber/red from SEMA upright and L/180 beam measurements (a measurement only makes a grade worse), red out of service until offloaded and repaired, amber repair window; damage reported from a rack QR, including anonymously; NFPA 13 sprinkler clearance; zones with aisle width against the widest vehicle, pedestrian separation, speed limits and mirrors; loading dock checks before each trailer (1910.178(k) restraint, trailer floor, jack, dock plate rating) with release; housekeeping/egress and traffic walkthrough templates in Inspections; CAPA from damage and unsafe dock checks with record links; overview trends, CSV, print, dashboard and reminders; rack and dock imports through the Import Center with rollback, and collision analytics (damage cause and forklift, impacts by month, zone, forklift and cause, racks hit twice in 90 days) shown on the forklift too (slices 24c, 24d). Remaining: zone imports, links from collisions to forklift incidents, rack load plaque photos | P3 |
| Manufacturing Safety | Facility & Operations Safety | FUNCTIONAL | Port slice 25 (docs/PORT_S25_MANUFACTURING_SAFETY.md): production lines at a location and department with their machines in order (LOTO procedures and machine safety profiles through the assets), JSAs and required training; line hazard register by station with 5x5 risk before and after controls by the hierarchy (weak controls on high risks flagged), OSHA 1910.95 noise bands and the revised NIOSH lifting equation (RWL, lifting index); pre-shift startup checks where a failed guard, e-stop, interlock or lock-removal item holds the line and untrained crew are refused or flagged; safety stops (andon) from the app or a line QR, including anonymously, holding the line for injuries, guard bypass and fire until a manager releases it, reviewed with root cause and a linked incident; changeovers with LOTO or the minor servicing exception; production line walkthrough template in Inspections; CAPA from stops, hazards and startup checks; overview trends (stops by month, startup pass rate, categories, root causes, days since injury), CSV, print, dashboard and reminders. Remaining: photos on anonymous QR reports, line and hazard imports | P3 |
| Emergency Response | Emergency Management | FUNCTIONAL | Port slice 14 (docs/PORT_S14_EMERGENCY.md): action plans, scenario procedures, drills with after-action reviews, response teams with members, review dates; emergency alerts (live and drill) to the company or chosen locations / departments / people with an audience check and confirmation, templates, in-app + email delivery, updates and all-clear to the same people, "I'm safe / I need help" responses with a roll call; location-scoped senders limited to their locations. Slice 26 adds texts to people with emergency text consent, with or without an account. Slice 41 lets alerts go to Messaging's saved groups, and copies 1.0's finished alerts (with who each was for and who acknowledged), templates and groups. Remaining: QR self-signup for texts, CAP / signage feed, copying 1.0's emergency response records, emergency equipment readiness, CAPA from drills | P2 |
| Tasks | System Tools | FUNCTIONAL | Shared operational work queue with assignments, comments, deadlines, source links, reminders, dependencies, escalation and CAPA linkage. Slice 43 (docs/PORT_S43_TASKS.md) adds 1.0's subtasks and checklists and copies 1.0's tasks. Remaining: a notice to the person a task is assigned to, and acknowledging a task | P0 |
| Messaging | System Tools | FUNCTIONAL | Port slice 26 (docs/PORT_S26_MESSAGING.md): private direct and group conversations (members only, whatever their role) with replies, links, checked files, removal, mute, unread counts and notices that never include the message; announcements to the company or chosen locations / departments / people / saved groups with templates, scheduling, email and texts, required acknowledgment with reminders, per-person delivery history and CSV export; email preferences; signed text consent kept separately for emergency alerts and announcements, tied to the number, append-only and ended by STOP; emergency alerts, updates and all-clears by text, including employees without an account. Texts are off until a company turns them on, and the AWS sender hasn't been tried against a live account. Slice 42 copies 1.0's conversations with their messages and files, for the people who were in them. Remaining: legal review of the announcement consent wording, QR self-signup for emergency texts, carrier delivery receipts and direct STOP handling, online status, per-company senders | P3 |
| Document Control | System Tools | COMPLETE | Port slice 40 copies 1.0's folders, documents with their versions and acknowledgments, company setup uploads and documents on equipment (docs/DATA_MIGRATION_1X.md). Port slice 12 (docs/PORT_S12_DOCUMENTS.md): folders, controlled documents with numbered file versions, submit / approve / send back with reasons (no self-approval, one version in review), effective dates, distribution by location / department / role, read-and-acknowledge of the current version for the people it is for, acknowledgment progress and CSV, periodic reviews with confirm review, obsolete / archive, notices, review reminders cron and a dashboard count. Remaining: schedule the cron, links from other records, acknowledgment reminders | P2 |
| QR Links | System Tools | FUNCTIONAL | Managed QR definitions and scan history preserved; slice 10 adds location and form targets, the scan menu, access modes, per-QR action setup, a scan log with action / person / result and a 30-day summary. Remaining: versioning, token replacement, sticker printing | P1 |
| Reporting | System Tools | FUNCTIONAL | Port slice 13 (docs/PORT_S13_REPORTING.md): library of 12 reports across incidents, OSHA 300, workers' comp, inspections, CAPA, personnel, LOTO, assets, DOT and tasks, each with its module's permission and scope; date presets, location / status filters, column choice, group-by with totals; CSV and PDF; saved and shared reports run with the viewer's permissions; daily / weekly / monthly schedules in a time zone to company members (notice + email link); run history; slice 27 adds the cross-module monthly safety statistics report. Remaining: schedule the cron, XLSX (the writer now exists in `forgeXlsxWrite.ts`, used by Analytics), sanitation / training / JSA / observations / fleet reports (supplies added in slice 28d) | P2 |
| Import Center | System Tools | FUNCTIONAL | Port slice 23 (docs/PORT_S23_IMPORT_CENTER.md): CSV imports for personnel, locations, departments, positions, training records, fleet vehicles, chemicals (incl. 1.0 sanitation chemical columns) and chemical containers; column mapping with aliases and saved mappings, templates; preview with per-row problems, warnings, in-file and existing duplicates (skip or update), same-file warning; second-person approval above a threshold; batched, resumable runs with once-only row results and retries; results and errors CSV; rollback within a window (created records removed unless something depends on them, updates restored unless changed since); journal and history. also Excel .xlsx workbooks (built-in reader), a malware scan gate before mapping (EICAR, executables, macros, embedded objects, external links, zip bombs; ClamAV when configured) with quarantine and a second-person review when the scan fails, and background runs and rollbacks by the scheduled worker with a lease (slices 23c, 23d); a workbook's sheets listed on upload, and taking over a run whose person lost access (slice 23e); warehouse racks and docks (slice 24c); safety supply items and opening stock (slice 28d). Remaining: rescanning files kept before a scanner was configured | P3 |
| Safety Supplies | Equipment & Operations | COMPLETE | Port slice 28a (docs/PORT_S28_SAFETY_SUPPLIES.md): catalog with sizes, serial (FAS- asset numbers) and lot tracking with expiry; supply rooms at company locations with their own levels; receive with weighted average cost, issue to personnel or a named visitor with training checks (override with a reason when allowed), first-expiring-lot first, PPE assignment and a signed printable receipt; returns, PPE returns (damaged or unsafe is scrapped), transfers keeping lots, counted adjustments, lot quarantine, unit status; stock locked per change so it can't be issued twice; append-only movements; rights per location. Slice 28b adds requests: employees ask in the app, and QR request stations take requests from employees by number or, where allowed, contractors and visitors by name (with a status link); stations choose what they offer and how much stock they show; the supplies team reviews, approves (reserving stock), backorders with expected dates, denies, marks ready and hands over through a signed issue; the requester and the team are notified. Slice 28c adds purchasing: vendors with their prices and a preferred vendor per item, purchase requests approved and put on orders, purchase orders (approval by someone other than the writer when required) received in parts through the stock receive with lots and serials, and closed short; reorder of low stock less what is on order; cycle, full and spot counts (blind if chosen, approval if required) posted against stock as it is; inspections of serialized units that take failed units out of service; kits restocked first-expiring-lot first; and recalls that find affected lots, units, stock and people to quarantine, remove or clear. Slice 28d adds eight supply reports in Reporting, the monthly department usage email as a scheduled saved report, a daily reminder digest (low stock, expiring lots, PPE replacement, unit inspections and kit checks) to the people whose rights cover each, catalog and opening stock imports through the Import Center with rollback, the 1.0 data copy (`supplies` module) and a supplies card on the personnel page. Slice 28e extends the copy to 1.0's requests (with what they hold), purchase orders and receipts, counts, kits, unit inspections, transfers, signed issues and settings, open or closed, so nothing has to be finished in 1.0 first. Slice 28f adds photos to unit inspections and copies 1.0's inspection photos and supply audit log | TBD |
| Disciplinary Actions | People & Training | COMPLETE | Port slice 29 (docs/PORT_S29_DISCIPLINARY_ACTIONS.md): actions on the personnel file (coaching to termination with 1.0's points, categories, reason, details, issued by), 12-month safety score deduction, edit while active, rescind with a reason, signed write-ups as record evidence, two sensitive permissions scoped like the personnel file, discipline in Analytics employee scores and a performance report section, the 1.0 data copy (`discipline` module) with write-ups. 1.0 had no links to policy acknowledgments or incidents, so none are copied | TBD |
| Human Resources | People & Training | COMPLETE | New in 2.0, slice 49 (docs/S49_HUMAN_RESOURCES.md): hiring, onboarding and offboarding, time off, attendance points, reviews and goals, HR cases, pay and benefits with a payroll file, My HR for employees and My Team for supervisors. 1.0 had none beyond Personnel and Disciplinary Actions | P1 |
| Labels & Printing | System Tools | COMPLETE | Port slice 32a (docs/PORT_S32_LABELS_PRINTING.md): media profiles (starting with 1.0's four Brady i4311 profiles); label templates with codes, categories and versions: one draft, publishing archives the version before, published versions never change; a designer for elements layouts (text, field text, QR code, Code 128 barcode, box, line, placed in inches by dragging or typing) and the standard layout (brand, title, subtitle, lines, QR code, caption and footer, shrunk to fit), with fields and `{{field}}` placeholders; labels rendered as SVG at the label's DPI; ZPL export; printing from the browser at the label's real size. Port slice 32b: printers and Forge Printer Bridges on 1.0's bridge protocol (pairing codes, heartbeat, printer reports, job claiming, PNG labels checked by SHA-256, status reports), publishing printers and a default per location, test prints, printing to a printer, the print queue and history, cancel, and reprint with a reason. Port slice 32c: the Print label button and dialog on the record pages of equipment, LOTO, personnel, inspections, OSHA, emergency, sanitation, supplies, fleet vehicles and training kiosk links (printer or browser, standard label or template, copies, content, QR and text size), and print batches with counts, stop on failure and cancel. Port slice 32d: routing rules and printer groups (Choose for me, then location and company defaults), fallback printers offered when a printer can't print, print supplies counted as jobs finish with low-supply notifications, print analytics, direct Bluetooth printing to Brady printers from the browser (Brady Web SDK, analytics off), and HTML templates printed as their text on the standard label, as 1.0's production server did. Port slice 32e: the 1.0 copy (module `printing`): media, templates and versions, bridges (still paired), printers, groups, routing rules, supplies and print history, each job's label read where 1.0 stored it | TBD |
| Calendar | System Tools | COMPLETE | Port slices 31a to 31c; slice 31a (docs/PORT_S31_CALENDAR.md): categories (1.0's eight once per company), one-off and repeating events (daily, weekly, monthly; until and count) in the company's time zone, month / week / day / agenda views with the tasks due by the person's Tasks right, category and location filters, a linked task through Tasks, rights to view and manage by location. Slice 31b adds reminders before each time an event happens or at a set time (about a task or on their own), in the app, by email or both, moved with their event, sent every five minutes by /api/calendar/cron; the Reminders page; and the dashboard's Upcoming Events and My Reminders blocks. Slice 31c: the 1.0 copy's `calendar` module brings categories, events and reminders across (reminders before each time their event happens, links to 1.0 tasks reported until tasks are copied). | TBD |
| Executive Walkthrough | Dashboard | FUNCTIONAL | Port slice 33a (docs/PORT_S33_EXECUTIVE_WALKTHROUGH.md): 1.0's 22-scene platform overview script with 2.0 routes, scenes skipped when the viewer can't open the page; the studio (`/presentation/studio`) with on/off, 1.0's six narration voices, speed, captions, opening and closing cards, closing text, and per-scene narration, length and leave-out; the player (`/presentation/play`) showing each real page behind captions and browser narration, with chapters and keyboard controls; title cards with the company logo; public share links (`/walkthrough/[token]`) with 256-bit hashed tokens, required expiry (90 days at most), revocation, optional scrypt PIN, per-address rate limits and nothing of the company beyond the presentation; started, finished and share-view counts. Remaining (33b): recorded Polly narration cached in S3, MP4 export with its render tokens, the 1.0 settings copy | TBD |
| Grain Facilities Sanitation | Facility & Operations Safety | COMPLETE | Port slices 30a to 30e (docs/PORT_S30_SANITATION.md): facility profiles per location with the dust action level, standard and custom zones, areas with priority housekeeping marking, the 19 built-in checklists (visible to every company, unlike 1.0) and company checklists with versions, inspections with autosave, photos, live scoring (critical 0, major −10, minor −2), pre-operational release or production hold, drawn or typed signatures and print, findings with 90-day recurrence, start/close/reopen with notes and corrective actions for critical and major findings, dust measurements in inches or mm with a critical finding, corrective action and managers notified over the action level (29 CFR 1910.272(j)(2)), and an overview with area statuses. Slice 30b: sanitation chemicals from the Chemical Safety catalog with food-contact approval and areas kept out, the master sanitation schedule (nine frequencies, lockout with the LOTO procedure, food contact, chemicals, assignee), cleaning tasks made hourly and on demand without piling up missed periods, lockout confirmed before starting, signed completion with photos and chemicals used, verification (visual, ATP, swab and others; independent of the cleaner where the profile says so) with a reclean and a finding on failure, and compressed-air requests approved only with the 1910.272(j)(3) ignition checks, then done and checked. Slice 30c: spills moved forward from report to verified clean-up and closed, concern reports in 1.0's 13 kinds reviewed and resolved, dismissed or made findings, pest devices with checks that move the next check on and turn activity into findings, environmental samples whose failure opens a finding (critical in food-contact zones), an area page, and QR stickers for areas and pest devices in the shared QR module. Slice 30d: CSV exports of twelve kinds of record with readable columns, narrowed to a location and dates in the company's time zone, a printable audit package of a period, and completed inspections as a PDF to download or email to the company's people (each attempt recorded on the inspection). Slice 30e: the 1.0 copy's `sanitation` module brings every sanitation record across with its numbers, statuses, signatures and photos (as evidence on the record, opened only at that record's location). | TBD |

---

## Field/mobile validation (F8b)

Field slice F8b opened every module at a phone size (390 × 844) and a tablet size (820 × 1180) and ran the modules' own browser tests at both. **It was done in a desktop browser (Chromium) set to those sizes, on a local copy with test data, not on real phones or tablets.** Touch, cameras, iPhone Safari, slow networks and push delivery still need a check on real devices.

**No module is marked VALIDATED.** The gate above also asks for migration. The docs record no module's 1.0 copy as run and checked in production yet. What this pass covers is the field/mobile part, and the smoke and regression tests listed.

- **Pages** is how many of the module's pages were opened at each size as an administrator: every page without a record in its address, plus one of each kind of record it links to. All 404 pages (with the Field app's own 41) open without an error, don't scroll sideways, and have no button, link or field out of reach. A record page whose list was empty was not opened. The Forge staff console and the print pages were left out.
- **Phone** and **Tablet** are the module's browser tests that passed at that size. They include permission, scope and company-separation checks where the module has them.
- **Field app** says whether the module also has phone-first screens at `/field`. Those have their own tests (F1 to F8a and push).

| Module | Pages | Phone | Tablet | Field app | Still missing for VALIDATED |
| --- | --- | --- | --- | --- | --- |
| Industrial Core | 7 | 4 of 4 | 4 of 4 | Home, My Work, Me | Production check |
| Analytics | 2 | 6 of 6 | 6 of 6 | No | Production check |
| Personnel | 5 | 6 of 6 | 6 of 6 | No | 1.0 copy run and checked in production |
| Training | 19 | 15 of 15 | 15 of 15 | Yes | 1.0 copy run and checked in production |
| JSAs | 17 | 27 of 27 | 27 of 27 | Yes | 1.0 copy run and checked in production |
| Observations | 3 | 8 of 8 | 8 of 8 | Report | 1.0 copy run and checked in production |
| Risk Register | 4 | 7 of 7 | 7 of 7 | No | 1.0 copy run and checked in production |
| Incidents | 3 | 15 of 15 | 15 of 15 | Report | 1.0 copy run and checked in production |
| OSHA Recordkeeping | 5 | 3 of 3 | 3 of 3 | No | 1.0 copy run and checked in production |
| Inspections | 4 | 2 of 2 | 2 of 2 | Yes | 1.0 copy run and checked in production |
| Workers' Compensation | 8 | 14 of 14 | 14 of 14 | No | 1.0 copy run and checked in production |
| Forms | 7 | 25 of 25 | 25 of 25 | Yes | 1.0 copy run and checked in production |
| Scan | in Field | 12 of 13 | 12 of 13 | Yes | 1.0 copy run and checked in production; one outdated test |
| Corrective Actions | 4 | 7 of 7 | 7 of 7 | Yes | 1.0 copy run and checked in production |
| DOT Compliance | 9 | 7 of 7 | 7 of 7 | No | 1.0 copy run and checked in production |
| Contractor Safety | 4 | 4 of 4 | 4 of 4 | No | 1.0 copy run and checked in production |
| Process Safety | 4 | 5 of 5 | 5 of 5 | No | 1.0 copy run and checked in production |
| Environmental Safety | 9 | 4 of 4 | 4 of 4 | No | 1.0 copy run and checked in production |
| Assets & Equipment | 7 | 5 of 5 | 5 of 5 | Equipment | 1.0 copy run and checked in production |
| Fleet | 13 | 20 of 20 | 20 of 20 | Vehicle inspections | 1.0 copy run and checked in production |
| Forklifts | 8 | 15 of 15 | 15 of 15 | Yes | 1.0 copy run and checked in production |
| Cranes & Rigging | 12 | 33 of 33 | 33 of 33 | Yes | 1.0 copy run and checked in production |
| Machine Safety | 7 | 7 of 7 | 7 of 7 | Yes | 1.0 copy run and checked in production |
| Lockout / Tagout | 7 | 11 of 11 | 11 of 11 | Yes | 1.0 copy run and checked in production |
| Permits (confined space, hot work, heights, electrical) | 12 | 11 of 11 | 11 of 11 | Yes | 1.0 copy run and checked in production |
| Chemical Safety | 8 | 9 of 9 | 9 of 9 | SDS | 1.0 copy run and checked in production |
| Warehouse Safety | 9 | 15 of 15 | 15 of 15 | Yes | 1.0 copy run and checked in production |
| Manufacturing Safety | 4 | 8 of 8 | 8 of 8 | Yes | 1.0 copy run and checked in production |
| Emergency Response | 6 | 4 of 4 | 4 of 4 | Yes | 1.0 copy of response records and alerts run and checked in production |
| Tasks | 3 | 1 of 1 | 1 of 1 | No | 1.0 copy run and checked in production; notice on assignment; acknowledging |
| Messaging | 9 | 13 of 13 | 13 of 13 | Yes | 1.0 copy run and checked in production |
| Document Control | 7 | 8 of 8 | 8 of 8 | No | 1.0 copy run and checked in production |
| QR Links | 4 | 5 of 5 | 5 of 5 | No | 1.0 copy run and checked in production |
| Reporting | 7 | 3 of 3 | 3 of 3 | No | Production check |
| Import Center | 3 | 13 of 13 | 13 of 13 | No | Production check |
| Safety Supplies | 34 | 25 of 25 | 25 of 25 | Request, issue | 1.0 copy run and checked in production |
| Disciplinary Actions | in Personnel | 2 of 2 | 2 of 2 | No | 1.0 copy run and checked in production |
| Labels & Printing | 9 | 12 of 12 | 12 of 12 | No | 1.0 copy run and checked in production |
| Calendar | 4 | 8 of 8 | 8 of 8 | No | 1.0 copy run and checked in production |
| Executive Walkthrough | 2 | 7 of 7 | 7 of 7 | No | Production check |
| Grain Facilities Sanitation | 32 | 23 of 23 | 23 of 23 | Yes | 1.0 copy run and checked in production |
| Food Safety | 19 | 6 of 6 | 6 of 6 | No | Production check |
| Help Desk | 13 | 4 of 9 | 9 of 9 | No | 1.0 copy (port slice 48) run and checked in production; staff console tests on a phone |
| Forge AI | 10 | 12 of 12 | 12 of 12 | No | Production check |

Together: 451 of 457 tests at phone size and 456 of 457 at tablet size. What didn't pass:

- **Scan, one test at both sizes:** it expects a signed-in person to land on `/inspections/…`. People with Field access now land on the Field inspection, which the Field tests cover.
- **Help Desk on a phone:** the Forge staff console shows cards instead of a table there, and the test looks for table rows; four later tests wait on it.

Fixed in this pass: sideways scrolling or cut-off controls on the lockouts, stop-work, JSA templates, forklift operators, corrective action reports, manufacturing settings and training quality pages; a see-through tab bar in the Field app; and photo uploads in manufacturing, warehouse, scan and sanitation, which failed when the site runs under `/v2`.

**Larger problems, not fixed here:**

1. **Fixed after this pass.** On a phone the full site neither showed which company is open nor let you change it. Below 1024px the header now has a second line with the open company, which people in more than one can change there. The company-switch tests of Corrective Actions, Tasks, Risk Register and Incidents, which failed at phone size in this pass, now pass there; the table and the total above include them. `tests/header-company-phone.spec.cjs` covers the header.
2. The full site's lists are wide tables. On a phone they scroll sideways inside their card, so most columns are out of sight. The Field app has phone-first lists for the modules marked above.
3. **Fixed after this pass.** On a phone the header's search box shrank to about the size of its icon, and on a tablet held upright the header's buttons covered it. Below 1024px it now sits beside the company on the second line, with its label. Wider than that, a long company name is shortened when space runs out, not search.
4. The JSA record page asks for equipment by its internal ID instead of a list to choose from.
5. In the Field app's alerts, the All and Unread links leave the Field app for the full site.
6. The local seed's Employee role has no Food Safety permissions, so that module's employee tests fail on a fresh seed until `food_safety.view` and `food_safety.record` are granted.

To run the page check again, from `apps/web` against a production build: `SMOKE_BASE_URL=http://localhost:3000 npx playwright test tests/field-f8b-layout.spec.cjs --reporter=line --workers=4`. A new page is picked up without being added to it.

---

## Known 2.0 additions beyond strict 1.0 parity

These are product requirements that should be delivered after or alongside parity, but they are not substitutes for missing 1.0 functions:

| 2.0 addition | Target |
| --- | --- |
| Food Safety | **Built in slice 16** (`docs/S16_FOOD_SAFETY.md`): plans, monitoring, deviations, verification, lots and recalls, prerequisite programs, suppliers and change control on the shared CAPA, notifications, audit, reporting and Forge AI services |
| Permit-to-Work engine | Shared workflow engine underpinning Confined Space, Hot Work, Heights, Electrical and future permit types |
| Universal Workflow Engine | Shared state transitions, approvals, returns, verification, closeout, escalation and history |
| Forge AI workflow assistance | Drafting, completeness checks, source-grounded Q&A, trend detection and proposed actions requiring user approval |
| Customer Support | Product support/ticketing for Forge customers; not a replacement for an EHS module. 1.0's Help Desk tickets are copied into it (port slice 48, docs/DATA_MIGRATION_1X.md) |
| Creator 2.0 | Tenant configuration/control plane for forms, lookups, navigation, features, roles and experience |

---

## Mandatory shared 2.0 services

2.0 should not recreate these inside every module. They are platform services consumed by modules:

- Tenant / Division / Location context
- Personnel identity and assignments
- Role and scope permissions
- Feature entitlements
- Creator-controlled forms and lookups
- Universal workflow/state engine
- Corrective Actions / CAPA
- Tasks
- Attachments
- Comments
- Activity history
- Immutable audit logging
- Approvals
- Electronic acknowledgments/signatures
- Notifications
- Email/SMS dispatch
- Calendar/reminders
- QR/scan services
- Field app (phone-first screens at `/field`): plan in docs/PORT_FIELD_APP_PLAN.md; F1 (frame, Home, My Work, Scan, Report, Me, `field.access`) built, docs/PORT_F1_FIELD_SHELL.md; F2 (scan pages in the Field app, flashlight and camera picker, equipment list and page with out of service / return to service, location overview) built, docs/PORT_F2_FIELD_SCAN.md; F3 (inspections hub and runner with photos, signature and findings to CAPAs; guided incident / near miss / security / hazard / observation reports with photos and drafts; my corrective actions with updates, photos and completion) built, docs/PORT_F3_FIELD_INSPECT_REPORT.md; F4 (LOTO, JSAs, permits: procedures step by step, lockouts, drawn sign-offs, stop-work, gas tests, entry log, permit QR) built, docs/PORT_F4_FIELD_SAFETY.md; F5 (forms: library, assigned, fill with drafts kept on the phone, submit; training: my assignments and the course player) built, docs/PORT_F5_FIELD_FORMS_TRAINING.md; F6 (emergency with plant emergency numbers, messages, SDS, fleet DVIR, forklift checks, safety supplies, sanitation, My records) built, docs/PORT_F6_FIELD_OPS.md; F7a (works without a connection: service worker and update banner, saved copies of forms, inspections, emergency, SDS and LOTO to read, and a queue that sends forms, inspections, hazard and observation reports and photos once each when back online; the rest says it needs a connection) built, docs/PORT_F7_FIELD_OFFLINE.md; F8a (crane shift inspections and rigging, machine pre-use inspections, dock and rack checks, production line startup checks and safety stops) built, docs/PORT_F8A_FIELD_MODULES.md; F7b (DVIR, forklift checks, supply requests and equipment problem reports offline) built, docs/PORT_F7_FIELD_OFFLINE.md; F8b web push (emergency alerts, new work, messages and other alerts on the phone, off until the server has a key pair) built, docs/PORT_F8B_FIELD_PUSH.md; the F8b validation pass done in a desktop browser at phone and tablet sizes, results under "Field/mobile validation (F8b)" above
- Document control
- Training/qualification checks
- Reporting/analytics
- Forge AI context and approved-action framework

---

## Workflow advancement requirements

### 1. Source-to-CAPA chain

Any qualifying record should be able to create or link a CAPA without duplicate entry:

`Incident / Inspection / Observation / JSA / Audit / Equipment / LOTO / Permit / Risk → CAPA → Task(s) → Verification → Effectiveness Review → Closure`

The source record must retain the relationship and surface current CAPA status.

### 2. Qualification-aware work

When work requires training or qualification, 2.0 should verify the person before assignment or execution:

`Work assignment → employee → required qualification → current training/certification → allow / warn / block based on tenant policy`

### 3. Asset-centered history

Every applicable asset should expose one linked history:

`Asset → QR → inspections → maintenance → defects → incidents → LOTO → CAPA → documents → training requirements → status history`

### 4. Permit-to-Work engine

High-risk modules should share a permit engine rather than duplicate workflow logic:

`Draft → Pre-check → Review → Approved → Active → Suspended (optional) → Completed → Closed`

Permit types can add domain-specific sections and controls.

### 5. One-time data entry

Data already known to Forge should prefill downstream records. Location, Division, Personnel, Asset, incident references and source metadata should not be repeatedly re-entered.

---

## Definition of module parity

A module cannot be marked **PARITY** until its module-level checklist contains all of the following:

- 1.0 routes/pages inventoried
- 1.0 create/read/update/archive/delete behavior mapped
- 1.0 status transitions mapped
- fields and lookups mapped
- permissions mapped
- tenant/location/user scope behavior mapped
- attachments/documents mapped
- comments/history/audit mapped
- notifications/reminders mapped
- reports/exports mapped
- QR/scan behavior mapped where applicable
- mobile/field workflow mapped
- migration source collections mapped
- 2.0 differences documented
- regression tests added
- smoke tests added
- tenant isolation tested
- historical records preserved
- zero silent data loss

## Definition of ADVANCED

After parity, a module must add measurable 2.0 improvements. At least the applicable items below must be implemented:

- fewer workflow steps than 1.0
- automatic prefill
- cross-module links
- automation/routing
- escalation
- configurable tenant behavior
- field/mobile optimization
- offline-safe behavior where required
- contextual Forge AI
- improved dashboards/analytics
- stronger validation
- stronger audit/evidence
- reusable shared services instead of module-local duplication

---

## Build order

### Wave 0 — Parity harness and shared architecture
1. Maintain this master matrix.
2. Create per-module parity checklists.
3. Finish shared workflow engine.
4. Build first-class CAPA.
5. Standardize attachments/comments/activity/audit/notifications.
6. Establish common module smoke-test pattern.

### Wave 1 — Risk & Prevention backbone
1. Corrective Actions / CAPA
2. Forms runtime/submissions
3. JSAs / JHAs
4. Observations
5. Risk Register
6. Scan workflow parity
7. Inspection → CAPA integration

### Wave 2 — Incident & Claims
1. OSHA Recordkeeping
2. Workers' Compensation
3. Incident → OSHA / Workers' Comp / CAPA linkage
4. return-to-work / restriction workflow

### Wave 3 — High-Risk Work
1. Permit-to-Work engine
2. Confined Space
3. Hot Work
4. Working at Heights
5. Electrical / Energized Work
6. Cranes & Rigging / Lift Plans
7. Machine Safety integration
8. LOTO integration

### Wave 4 — Equipment & Transportation Compliance
1. Fleet
2. DOT
3. Forklifts
4. equipment qualification/inspection integrations

### Wave 5 — Enterprise Compliance
1. Chemical Safety / SDS / HazCom
2. Contractor Safety
3. Process Safety
4. Environmental Safety
5. Warehouse Safety
6. Manufacturing Safety

### Wave 6 — Enterprise Tools
1. Document Control
2. Emergency Response
3. Messaging / Notifications
4. Reporting / Analytics
5. Import Center
6. Calendar / Reminders integration

### Wave 7 — Specialty Programs
1. Food Safety
2. Grain Facilities Sanitation
3. future industry-specific modules using the shared platform services

---

## Immediate next build

**Corrective Actions / CAPA is the next P0 module.**

The current 2.0 implementation has:
- inspection findings with basic corrective-action text/status,
- Tasks with a `corrective_action` flag and source linkage,
- audit infrastructure,
- permission/scope infrastructure,
- Creator forms/lookups,
- Forge AI action/context infrastructure.

The next implementation should turn these pieces into a single shared CAPA domain rather than leaving corrective actions embedded inside individual modules.

Minimum first CAPA release:

- CAPA number
- title / description
- corrective vs preventive vs containment type
- source module / source record / source reference
- Location / Division
- severity / risk
- immediate containment
- root cause
- action plan
- assigned owner
- due date
- status
- linked operational Task
- completion evidence
- verifier
- verification result
- verification notes
- effectiveness review
- closure
- comments/activity
- immutable audit
- scope-aware permissions
- inspection finding linkage
- incident linkage hook
- Creator-configurable lookups/forms
- list/dashboard overdue indicators
- smoke/regression tests

---

## Release rule

**Industrial Safety 1.0 remains the minimum functional specification until every required row reaches PARITY and the production migration path is validated.**

2.0 may change the UI, data model and implementation completely. It may not silently remove a useful 1.0 capability.

The desired end state is:

**1.0 capability parity + streamlined workflows + shared services + automation + cross-module intelligence + enterprise controls = Forge Industrial Safety 2.0.**
