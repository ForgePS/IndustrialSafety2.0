# Port slice 21: Machine Safety

1.0's Machine Safety module (`legacy/forge-platform`: `industrial_machine_safety_records`, `high-risk-modules.ts` code `MACHINE_SAFETY`, default category "machines") was a table of titled rows with a free-text status. It had none of these:
- a machine register;
- safeguards;
- guarding risk assessments;
- inspections or defects;
- links to LOTO or corrective actions.

This slice therefore follows the parity matrix ("machine registry, guarding assessments, safeguards, inspections, defects, CAPA and LOTO linkage") and these standards:

| Rule | What the slice does |
|---|---|
| OSHA 1910.212 | The machine's mechanical hazards are recorded (point of operation, nip points, rotating and reciprocating parts, flying chips, and others), with the safeguard for each. Every safeguard is checked at every inspection. A failed safeguard is always critical. |
| OSHA 1910.213 / .215 / .219 | Built-in checklist items for saws (blade guard, riving knife, anti-kickback), abrasive wheels (work rest 1/8 in, tongue guard 1/4 in, speed rating, ring test) and power transmission guarding. |
| OSHA 1910.217 | Mechanical power presses: clutch, brake and single-stroke checks at pre-use, and a periodic inspection at least weekly (the interval is capped at 7 days). Presence-sensing devices and two-hand controls must be at least Ds = 63 in/s × stopping time from the hazard. |
| OSHA 1910.147(c)(4) | A machine with hazardous energy needs an approved LOTO procedure. This can be turned off in settings. |
| ANSI B11.0 / B11.19 | Guarding risk assessment by task and hazard. Severity × probability gives high, medium, low or negligible, before and after the safeguards. |

Menu: **Equipment & Operations** → Machine Safety (`/machines`).

## Built on Assets

A machine is an asset (`forge_assets`, type "Machine", criticality high) with a machine profile, like forklifts (slice 19) and cranes (slice 20). These come from the asset:
- number, name, location and status;
- maintenance;
- QR codes and status history.

Existing equipment can be set up as a machine. An asset can be only one of forklift, crane or machine: the database refuses a second profile, and the pickers don't offer such equipment.

## What it does

### Machines (`/machines`, `/machines/list`, `/machines/[id]`)

- **Profile:** the machine type, in six groups (presses and shears, saws and woodworking, abrasive wheels, machining, automated and process machines, other), plus energy sources, mechanical hazards, its own inspection interval, operating instructions and notes.
- **Standing:** the machine page lists what is wrong right now (`forge_machine_standing`):
  - out of service;
  - open critical defects;
  - no periodic inspection, or it is overdue;
  - no guarding risk assessment, or its review is due;
  - energy sources but no approved LOTO procedure;
  - hazards but no safeguards;
  - a safeguard mounted closer than its minimum safety distance.
- **LOTO card:** the asset's approved LOTO procedures, with a link to add one.
- **Overview:** counts and lists of machines out of service, open critical defects, periodic inspections due, assessments due, and machines missing LOTO.

### Safeguards

- **Types:** fixed, interlocked, adjustable and self-adjusting guards; light curtains, laser scanners, safety mats, two-hand controls, emergency stops, pullbacks, restraints, gates, awareness barriers and enabling devices.
- **Details:** what each one protects and where, the hazard, its performance level (ISO 13849-1, a–e), and for distance-dependent devices the measured stopping time and the mounting distance. The form shows the minimum distance as you type.
- **Changes:** safeguards can be edited, and are archived instead of deleted.

### Inspections (`/machines/[id]/inspect`, `/machines/inspections`)

- **Checklists:** 21 built-in items: 12 pre-use and 9 periodic. Each applies to every machine or only to some groups. Companies add their own and archive them.
- **Answers:** every item is answered once (OK, defect or N/A where the item allows it), and every current safeguard is checked OK or defect. A defect needs a description.
- **Pre-use** is done on the day by the named person (normally yourself), and not on a machine that is out of service.
- **Periodic** is recorded by a manager and can name an outside inspector, up to 30 days afterwards. It moves the machine's periodic date. Nothing else can change that date.
- **From the QR code:** scanning the machine's asset QR code offers "Machine pre-use inspection" to an identified employee or a user with `machines.inspect` at the location. Someone who isn't identified is sent to identify and then returned. The inspection is recorded with source `qr_scan` and the QR code.
- **Records:** inspections can't be changed or deleted, and have a print view.

### Defects and service status (`/machines/defects`)

- **Sources:** each defect in an inspection opens a defect record, and defects can also be reported directly, from the machine page or from the machine's QR code.
- **From the QR code:** "Report a machine defect" on the scan menu of a machine's asset QR (`/scan/[token]/machine/defect`). The person must be identified first: an anonymous scan is sent to identify (`?next=machine-defect`), or to sign-in for a signed-in QR. They need to be an employee or hold `machines.inspect` / `machines.manage`. A defect can name a safeguard (always critical) or be a short title with a description, critical by default. A critical one takes the machine out of service, as from an inspection. The scan is logged as `report_issue` with record type `machine_defect`. Allowed on a machine already out of service, not on a retired one.
- **Out of service:** a critical item, or any failed safeguard, takes the machine out of service at once. This can be turned off in settings.
- **Closing:** defects close as repaired or not a defect, with a note. A repair can also be recorded as corrective maintenance on the asset.
- **Back in service:** a machine with an open critical defect can't be returned to service by any route: the machine page, the asset record or a QR scan.
- **Corrective action:** "Open corrective action" on a defect creates a Corrective Action, using the shared helper, and links it to the defect. A defect has at most one. The action's source type is "Machine defect" (`machine_defect`), it is linked to the machine as a related record (resource type `machine`, relationship `generated_capa`), and its Source card links back to the defect on the machine page (`/machines/[id]#defect-[defectId]`).

### Guarding risk assessments (`/machines/assessments`)

- **Numbering:** `MA-2026-0001`, per company and year. Each machine has one draft at a time.
- **Contents:**
  - date, assessor, team, scope and summary;
  - a row per task and hazard (normal operation, setup, cleaning, maintenance, and so on).
- **Hazard rows:** each row has:
  - severity and probability, giving the initial risk;
  - the machine's safeguards used, plus other controls;
  - residual severity and probability, giving the residual risk;
  - optionally the ISO 13849-1 risk graph parameters, giving the required performance level (PLr);
  - a recommended action.

  The risk matrix (ANSI B11.0):

  | Probability \ Severity | Catastrophic | Serious | Moderate | Minor |
  |---|---|---|---|---|
  | Very likely | High | High | High | Medium |
  | Likely | High | High | Medium | Low |
  | Unlikely | Medium | Medium | Low | Negligible |
  | Remote | Low | Low | Negligible | Negligible |

  The ISO 13849-1 risk graph (S severity of injury, F frequency or exposure, P possibility of avoiding it):

  | | F1 P1 | F1 P2 | F2 P1 | F2 P2 |
  |---|---|---|---|---|
  | S1 (slight, reversible) | a | b | b | c |
  | S2 (serious, irreversible or death) | c | d | d | e |

- **Completing needs:**
  - the date and assessor;
  - at least one row;
  - every hazard the machine is marked with assessed;
  - a residual risk on every row, never high;
  - a corrective action on any medium residual (this can be turned off in settings);
  - safeguards or controls named for every high or medium initial risk;
  - on a row with a PLr: S, F and P all chosen (or all cleared), and every named safeguard with a control function (light curtains, mats, interlocks, two-hand controls, presence sensing and so on) recorded at that performance level or higher. Mechanical guards (fixed, adjustable and self-adjusting guards, awareness barriers, pullbacks and restraints) have no control function to rate, so they are not checked.

  The editor shows the same list as you type, with each safeguard's PL beside it (red when below the row's PLr). The report has a "Required PL" column.
- **On completion:** the previous completed assessment becomes superseded, and the review date (36 months by default) is set on the machine. Completed assessments are read-only, print as a report, and can still open a corrective action for a row.
- **Cancel:** with a reason. A row with a corrective action can't be removed.

### Reminders

- **Route:** `GET /api/machines/cron` (Bearer `FORGE_CRON_SECRET`; daily job `machines` in `scripts/run-forge-crons.mjs`).
- **Recipients:** managers at the machine's location, in-app and by email, once per machine, kind, due date and stage.
- **What it sends:**
  - periodic inspection coming due or overdue;
  - assessment review coming due, overdue or missing;
  - hazardous energy with no approved LOTO procedure.
- **Dashboard:** "Critical machine defects open" for `machines.manage`.

### Settings (`/machines/settings`)

| Setting | Default | Range |
|---|---|---|
| Periodic inspections | Every 30 days (power presses at most 7) | 1–365 |
| Assessment review | Every 36 months | 6–60 |
| Machines with hazardous energy need an approved LOTO procedure | Yes | |
| A critical defect takes the machine out of service | Yes | |
| Medium residual risk needs a corrective action | Yes | |
| Reminder window | 14 days | 1–90 |

Settings also hold the company's own checklist items. Only a company-wide manager can change them.

## Permissions

| Permission | Lets you |
|---|---|
| `machines.view` | See machines, safeguards, assessments, inspections and defects |
| `machines.inspect` | Do pre-use inspections and report defects |
| `machines.assess` | Write and complete guarding risk assessments and open corrective actions for their rows |
| `machines.manage` | Add and edit machines and safeguards, record periodic inspections, close defects, take machines out of service and return them, checklists and settings |

All four can be scoped to locations, by the asset's location. Default grants by role:

| Role | Permissions |
|---|---|
| Employee | View and inspect (location) |
| Read-only | View (organization) |
| Supervisor | View, inspect and assess (location) |
| Location administrator | All four (location) |
| Company administrator, owner, safety manager, company admin | All four |

## Schema

`20261127100000_s21_machine_safety.sql`:
- **Tables:**
  - `forge_machine_settings`;
  - `forge_machines`, the profile, one per asset;
  - `forge_machine_safeguards`;
  - `forge_machine_inspection_items`; built-in items have no organization;
  - `forge_machine_inspections` and `forge_machine_defects`;
  - `forge_machine_assessments` and `forge_machine_assessment_hazards`;
  - `forge_machine_activity` and `forge_machine_notice_log`. The log's once-only key treats nulls as equal.
- **Asset changes:** asset type "machine", and the status history sources `machine_inspection` and `machine_defect`.
- **Workflow functions** (service role only; they raise plain-language errors):
  - `forge_machine_create`;
  - `forge_machine_record_inspection`;
  - `forge_machine_report_defect`, `forge_machine_resolve_defect`, `forge_machine_link_capa`;
  - `forge_machine_take_out_of_service`, `forge_machine_return_to_service`;
  - `forge_machine_assessment_save`, `forge_machine_assessment_problems`, `forge_machine_assessment_transition`;
  - `forge_machine_standing`.
- **Helpers:** `forge_machine_risk_level`, `forge_machine_min_safety_distance` and `forge_machine_interval_days`. `forge_machine_today` gives the company's calendar day.
- **Guards:**
  - Inspections and history are append-only.
  - Defects and assessments change only inside the workflow functions.
  - The machine's periodic and assessment dates change only through the workflow.
  - Built-in checklist items are fixed.
  - Every link stays inside one company.
  - An asset guard keeps a machine with an open critical defect out of service.
  - A machine can't also become a forklift or a crane.

`20261128100000_s21b_machine_followups.sql`:
- **Hazard rows:** `pl_severity` (S1/S2), `pl_frequency` (F1/F2), `pl_avoidance` (P1/P2) and `required_pl` (a–e), set by the save from the risk graph.
- **Helpers:** `forge_machine_required_pl`, `forge_machine_pl_rank` and `forge_machine_safeguard_has_pl`.
- **Redefined:** `forge_machine_assessment_save` (validates S / F / P) and `forge_machine_assessment_problems` (the PL checks).
- **Corrective Action source types** `machine_defect` and `machine_hazard`; existing machine CAPAs get their `forge_record_links` row to the machine.

The page-side mirror of the rules is `apps/web/src/lib/forgeMachineRules.ts`. The CAPA back-link is built in `apps/web/src/lib/forgeCapaSourceLink.ts`; the `machine` resource type is in `forgeResourceRegistry.ts` and `forgeRelationshipRegistry.ts`.

## Tests

- **Unit:** `node --experimental-strip-types --test apps/web/tests/port-s21-machine-rules.test.cjs` (10, with the PLr risk graph and checks)
- **Database:** `node apps/web/tests/port-s21-machines-db.cjs` (9 groups; needs Docker). It covers:
  - machines and exclusivity;
  - safeguards, safety distance and LOTO;
  - inspections, defects, out of service and CAPA links;
  - reported defects;
  - the risk matrix and assessments;
  - the ISO 13849-1 PLr (risk graph, partial S / F / P, unrated and under-rated safety functions, mechanical guards exempt) and the CAPA source types;
  - checklists;
  - no direct access;
  - permissions, grants and the menu.
- **Playwright:** `port-s21-machines.spec.cjs` (7). It covers:
  - adding a machine and its safeguards, with the distance warning;
  - a pre-use pass;
  - a failed safeguard taking the machine out of service, and return refused until the defect is repaired;
  - a corrective action from a defect, linked to the machine, with the back-link on the action page;
  - an assessment from draft to completed, with the PLr worked out live and a PL c curtain refused for PL d;
  - QR pre-use (locked until identify, anonymous redirect), then a critical defect reported from the same QR;
  - settings.
- **Reminders:** `node apps/web/tests/port-s21-machines-cron.cjs` (needs the dev server and Docker). It covers the wrong secret, the due / overdue / no-LOTO notices to managers (in-app and email), nothing sent for a quiet machine, and nothing sent twice.
- **Clean-up:** tests create their own tagged records and remove them as `supabase_admin` in replica mode, children first.

## Remaining

- Category, MTTFd, DCavg and CCF for a safety function (the full ISO 13849-1 verification). Today a function's PL is recorded as given, and checked against the PLr.
- 1.0's records are copied to read, not into the registers: `PORT_S44_RECORDS_FROM_1X.md`.
