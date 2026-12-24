# Port slice 20: Cranes & Rigging

1.0's Cranes & Rigging module (`legacy/forge-platform`: `industrial_cranes_rigging_records`, `industrial-domain.service.ts`, the shared `high-risk-workspace.tsx` with "lift plans" as its default category) was a table of titled rows with a free-text status. 1.0 had none of these:
- crane details or inspections;
- rigging gear;
- operator, rigger or signal person qualifications;
- load or capacity calculations;
- an approval step.

This slice therefore follows the parity matrix and these standards rather than 1.0's code:

| Rule | What the slice does |
|---|---|
| OSHA 1910.179(j) | Overhead, gantry, jib and monorail cranes get frequent (shift) and periodic (1–12 month) inspections. A deficiency that is a hazard is corrected before use. |
| OSHA 1926.1412 | Mobile and tower cranes get shift and annual inspections. A safety deficiency takes the crane out of service until corrected. |
| OSHA 1910.184, ASME B30.9 / B30.26 / B30.20 | Slings, hardware and below-the-hook devices carry a tag and rated load, are inspected, and are removed from service when damaged. They are never loaded beyond their rating for the hitch and angle. |
| OSHA 1926.1427 / .1425 / .1428 | Mobile and tower crane operators are certified by an accredited body (at most 5 years) and evaluated by the employer. Riggers and signal persons are qualified. |
| OSHA 1926.1408 | Work within 20 ft (configurable) of power lines needs documented precautions. |

Menu: **Equipment & Operations** → Cranes & Rigging (`/cranes`).

## Built on Assets

A crane is an asset (`forge_assets`, type "Crane / Hoist", criticality critical) with a crane profile, like forklifts in slice 19. These come from the asset:
- number, name, location and status;
- maintenance;
- QR codes and status history.

Existing equipment can be set up as a crane, unless it is already a forklift.

## What it does

### Cranes

- **Profile:**
  - type of crane, in three groups: overhead (bridge, gantry, semi-gantry, jib, monorail, hoist), mobile (truck-mounted, all-terrain, rough-terrain, crawler, carry deck, boom truck, articulating) and tower;
  - rated capacity;
  - span, maximum radius, boom length and lift height;
  - how it is controlled;
  - last load test and last periodic inspection.
- **Periodic inspection date:** it can be entered when the crane is set up. After that it changes only when a periodic inspection is recorded.
- **Load charts** (`/cranes/[id]/charts/new`, a card on the crane page): one chart per configuration, such as boom length, counterweight or outriggers. Each chart lists radius and rated capacity points (2 to 200). The database refuses:
  - a radius listed twice;
  - a capacity above the crane's rating, or a radius beyond its maximum;
  - a capacity that rises as the radius gets longer.

  A chart in use by a submitted or approved lift plan can't be changed. Archive it instead.

### Inspections

- **Checklists:** 35 built-in items: 20 for shift inspections and 15 for periodic ones. Each item applies to every crane or only to some groups. For example, runway and pendant items are for overhead cranes, outriggers and the load moment indicator for mobile cranes, and wind for tower cranes. Companies add their own items, and archive them instead of deleting.
- **Answers:** every item that applies is answered once: OK, Defect or N/A. N/A is allowed only where the item permits it, and a defect needs a description.
- **Shift inspections** are done on the day by a named person, and can't be done on a crane that is out of service.
- **From the QR code:** scanning the crane's asset QR code offers "Crane shift inspection" to an employee who has identified themselves, and to users with `cranes.inspect` at the crane's location. Someone who isn't identified is sent to identify first and then returned to the inspection. The inspection is recorded with source `qr_scan` and the QR code. A critical defect takes the crane out of service at once, and the scan menu then stops offering the inspection.
- **Periodic inspections** can be entered from a third-party report up to 90 days afterwards, with the inspector's company and certificate. They update the crane's periodic date.
- **Defects:** each defect opens a defect record. A critical one takes the crane out of service at once (this can be turned off in settings).
- **Records:** inspections can't be changed or deleted.

### Defects and service status

- **Closing:** defects close as repaired or not a defect, with a note. A repair can also be recorded as corrective maintenance on the asset.
- **Back in service:** a crane with an open critical defect can't be returned to service by any route, whether the crane page, the asset record or a QR scan. The database refuses it.

### Rigging (`/cranes/rigging`)

- **Register:**
  - tag number, unique per company;
  - type, in three categories: slings (wire rope, chain, web, round, mesh), hardware (shackle, hook, eye bolt, hoist ring, master link, turnbuckle, clip, swivel) and below-the-hook devices (spreader and lifting beams, plate clamps, vacuum lifters, magnets);
  - rated load (working load limit);
  - length, size, grade, manufacturer and serial number;
  - location. Gear with no location is shared by every location.
- **Inspections:**
  - pass or fail, with the ASME removal criteria for the item's type (for example broken wires, red core yarns showing, or a stretched chain);
  - a fail removes the item from service;
  - a removed item comes back only through a passing inspection marked "return to service", with a note on the repair and proof test;
  - items can also be removed by hand or destroyed. A destroyed item can't be changed.
- **Changes:** status and inspection date change only through inspections and these actions. While an item is on a submitted or approved lift plan, its type and rated load can't change and it can't be destroyed.

### Qualified crew (`/cranes/crew`)

- **Roles:** crane operator (for named crane types), qualified rigger and signal person. A person has one record per role.
- **Basis:**
  - certified by an accredited body, with the body, certificate number, issue date and expiry;
  - qualified by the employer, with the evaluation date and evaluator.
- **Rules:**
  - Mobile and tower crane operators need a certification, lasting at most 5 years.
  - Every operator also needs the employer's evaluation.
  - Employer qualifications last 36 months by default (12–60 in settings), unless an earlier expiry is given.
  - Dates can't be in the future, and nobody qualifies or evaluates themselves.
- **Actions:** suspend, reinstate, revoke and renew, plus a wallet card.

### Lift plans (`/cranes/lifts`)

- **Numbering:** `LP-2026-0001`, per company and year.
- **Contents:**
  - the lift: date, load, weight and how the weight is known;
  - the crane: radius, boom length, configuration, deductions and rigging weight, and either a load chart or a capacity typed from the chart;
  - for a tandem lift, the second crane with its own radius, chart or capacity, deductions and operator, and the share of the load each crane takes;
  - the rigging, each line with its hitch, sling angle and share;
  - the crew: operator, rigger, signal person and lift director;
  - conditions: ground, wind limit, exclusion zone, communication and power lines;
  - for a personnel lift, the platform and its proof test (see below);
  - steps and hazards.
- **The numbers:** the database works these out, and the form shows the same figures as you type.
  - Gross load = load + rigging + deductions, and % of the crane's capacity at the radius. Over 100% is never allowed.
  - **Load chart:** when the plan names a chart, the capacity is read from it, never typed. By default the reading is the capacity at the first listed radius at or beyond the lift radius (the conservative reading). With the company setting "read load charts by interpolation" on, it is the straight-line interpolation between the listed radii either side, rounded down to the pound. Either way the chart's own deductions are then taken off. A radius beyond the chart, or inside its minimum, is refused, and so are deductions that leave no capacity. The capacity is snapshotted when the plan is submitted and approved.
  - **Chart deductions:** a chart can list up to 20 deductions, each a label and a weight: a stowed or erected jib, an attachment, the hook block. They are what the manufacturer says to take off the chart in that configuration. They are different from the plan's deductions, which are added to the load.
  - **Tandem:** the hook load (load + rigging) is split by the primary crane's share (default 50%). Each crane carries its share plus its own deductions, against its own capacity. Neither may exceed the tandem limit (75% of capacity by default, configurable 50–100%). The plan's % of capacity is the higher of the two.
  - Each rigging line's rated capacity = rated load × hitch factor (choker 0.75, chain choker 0.80, basket 2.0) × sin(sling angle). Angles under 30° are refused.
  - Sling legs share the load. With 3 or more legs, only 2 are assumed to carry it. Below-the-hook devices and hardware marked "full" carry the whole load.
- **Critical lifts:** a lift is critical when any of these apply:
  - at or above 75% of capacity (configurable 50–95%);
  - more than one crane;
  - lifts personnel;
  - over occupied areas;
  - blind lift;
  - within the power line clearance;
  - any other reason entered.

  A critical lift needs a verified weight (not an estimate), a lift director and written steps.
- **Lifting personnel (OSHA 1926.1431):** a plan marked "Lifts personnel" also needs:
  - why conventional means (ladder, scaffold, aerial lift) would be more hazardous or are not possible, per (a);
  - the platform: a description, rated capacity, empty weight and the most people it is rated for;
  - the people (how many, and their weight) and their tools and materials, within the platform's rating and occupant limit, per (e);
  - the platform's proof test, per (j): the date (not after the lift and never in the future) and a load of at least 125% of its rated capacity;
  - at most 50% of the crane's capacity at the radius for the loaded platform and rigging, per (f)(1)(ii). In a tandem lift this applies to each crane's share.

  The lift's load is the loaded platform: the platform, the people and the gear. The database works it out on save, and the form shows it in place of the load weight.
- **On the day of a personnel lift:** once the plan is approved, the lift plan page records:
  - the pre-lift meeting, per (s): the date and who took part and what was covered;
  - the trial lift with the unoccupied platform, per (h): on the day of the lift, on or after the meeting.

  Complete is refused until both are recorded and the trial lift is on the lift date. Sending the plan back to draft, or changing it, clears them, so they are done again. Both are logged in the plan's history. The detail and print pages show the platform, the proof test, the 50% limit and the day's record.
- **Checks before going ahead:**
  - the crane is in service, and its periodic inspection is current on the lift date (for a tandem lift, both cranes);
  - every rigging item is in service and its inspection is current;
  - every rigging line carries its share;
  - the operator is qualified for the crane's type, and the rigger and signal person are qualified, unless settings turn crew checks off. In a tandem lift each crane has its own qualified operator;
  - a blind lift has a signal person, and the operator is not also the signal person;
  - power lines within the clearance have documented precautions.
- **Workflow:** draft → waiting for approval → approved → completed. Drafts save with gaps.
  - Submit, approve and complete re-run every check.
  - A submitted or approved plan can be sent back to draft with a reason.
  - Anything before completion can be canceled with a reason.
  - A critical lift can't be approved by its planner. A standard lift can be, unless settings say otherwise.
  - Complete needs the crane's latest shift inspection to be from today, with no critical defect, and after the crane's last change of service status. For a tandem lift, both cranes need one, and the lift is logged on both.
- **Print:** a print page with signature lines.

### Notices and reminders

- `GET /api/cranes/cron` (same auth as the other crons) runs daily from the scheduler (below). It sends in-app and email reminders, each once per subject, kind and due date:
  - crane periodic inspections due or overdue, to managers at the crane's location;
  - rigging inspections due or overdue, to managers at its location (company-wide managers for shared gear);
  - qualifications expiring or expired, to qualifiers at the person's location and to the person.
- Lift plans: submitting tells the approvers at the location; approving or sending back tells the planner.
- Suspending or revoking a qualification tells the person, unless they did it.
- Dashboard: "Lift plans waiting for your approval" (`cranes.approve`) and "Crane crew qualifications expiring" (`cranes.qualify`).

### Scheduler (all Forge crons)

- `apps/web/scripts/run-forge-crons.mjs` calls each cron route with its secret, one at a time. A job whose secret isn't set is skipped, and any failure makes it exit 1.
  - **Every 5 minutes:** helpdesk, permits, reporting, Forge AI events.
  - **Hourly:** corrective actions, training, workers' comp, fleet.
  - **Daily:** documents, forklifts, cranes, Forge AI.
- **Options:** `--cadence=frequent|hourly|daily`, `--only=a,b`, `--base`, `--list`.
- **GitHub Actions:** `.github/workflows/forge-crons.yml` runs the three cadences, and can be started by hand with a cadence and job list.
  - It needs the repository secrets `FORGE_APP_URL`, `FORGE_CRON_SECRET`, `HELPDESK_CRON_SECRET` and `FORGE_AI_CRON_SECRET`. Without `FORGE_APP_URL` it skips with a notice.
  - GitHub runs schedules only from the default branch, so the schedule starts once this is merged.

### Incidents

Incidents link to a crane, a rigging item, a lift plan or a qualification.

### Settings (`/cranes/settings`)

| Setting | Default | Range |
|---|---|---|
| Periodic crane inspections | Every 12 months | 1–12 |
| Rigging inspections | Every 12 months | 1–12 |
| Employer qualifications last | 36 months | 12–60 |
| A lift is critical from | 75% of capacity | 50–95% |
| Power line clearance | 20 ft | 10–50 ft |
| Lift plans need a qualified crew | Yes | |
| Complete needs a shift inspection today | Yes | |
| Planners may approve standard lifts | Yes | |
| A critical defect takes the crane out of service | Yes | |
| Reminder window | 30 days | 1–120 |
| Tandem lift limit per crane | 75% of capacity | 50–100% |
| Read load charts by interpolation | No (next listed radius) | |

Settings also hold the company's own checklist items.

## Permissions

| Permission | Lets you |
|---|---|
| `cranes.view` | See cranes, inspections, defects, rigging, crew and lift plans |
| `cranes.inspect` | Do shift inspections, inspect rigging and report defects |
| `cranes.plan` | Write lift plans and submit them |
| `cranes.manage` | Add and edit cranes and rigging, record periodic inspections, close defects, take cranes out of service and return them, remove or destroy rigging, link incidents, checklists and settings |
| `cranes.qualify` | Qualify operators, riggers and signal persons; suspend, reinstate and revoke |
| `cranes.approve` | Approve or send back lift plans |

All six can be scoped to locations. Cranes are scoped by the asset's location, rigging and lift plans by their own location, and crew by the person's location. Default grants by role:

| Role | Permissions |
|---|---|
| Employee | View and inspect (location) |
| Read-only | View (organization) |
| Supervisor | View, inspect and plan (location) |
| Location administrator | All six (location) |
| Company administrator, owner, safety manager, company admin | All six |

## Schema

`20261125100000_s20_cranes_rigging.sql`:
- **Tables:**
  - `forge_crane_settings`;
  - `forge_cranes`, the profile, one per asset;
  - `forge_crane_inspection_items`; built-in items have no organization;
  - `forge_crane_inspections` and `forge_crane_defects`;
  - `forge_rigging_items` and `forge_rigging_inspections`;
  - `forge_crane_qualifications`;
  - `forge_lift_plans` and `forge_lift_plan_rigging`;
  - `forge_crane_incident_links`, `forge_crane_activity` and `forge_crane_notice_log`.
- **Asset changes:** asset type "crane", and the status history sources `crane_inspection` and `crane_defect`.
- **`20261126100000_s20b_crane_charts_tandem.sql`:**
  - adds `forge_crane_load_charts` and `forge_crane_load_chart_points`;
  - adds the tandem limit setting;
  - adds the lift plan's chart, second-crane and share columns, with their snapshots;
  - adds `forge_crane_chart_capacity`, `forge_crane_load_chart_save` / `_archive`, `forge_lift_plan_crane_check` and `forge_crane_shift_ready`;
  - redefines the lift plan evaluate, save and transition functions.
- **`20261128110000_s20c_crane_personnel_lifts.sql`:**
  - adds the personnel lift columns to `forge_lift_plans`: justification, platform, occupants and gear, proof test, pre-lift meeting and trial lift;
  - redefines evaluate (the 1926.1431 problems, the 50% limit, `day_problems`, the loaded platform and the proof load needed, and the chart reading), save (the load is the loaded platform; platform fields cleared on a lift that isn't a personnel lift; the day's record cleared on every save) and transition (complete needs the day's record; return clears it);
  - adds `forge_lift_plan_record_personnel_step` for the meeting and the trial lift.
- **`20261128120000_s20d_crane_chart_reading.sql`:**
  - adds `forge_crane_settings.chart_interpolation` and `forge_crane_load_charts.deductions`;
  - adds `forge_crane_chart_listed_capacity`, `forge_crane_chart_deductions_lb` and `forge_crane_chart_reading`;
  - redefines `forge_crane_chart_capacity` (by the company's method, less the deductions), the chart save (validates deductions) and `forge_lift_plan_crane_check`.
- **Workflow functions** (service role only; they raise plain-language errors):
  - `forge_crane_create`;
  - `forge_crane_record_inspection`;
  - `forge_crane_report_defect`, `forge_crane_resolve_defect`;
  - `forge_crane_take_out_of_service`, `forge_crane_return_to_service`;
  - `forge_rigging_record_inspection`, `forge_rigging_set_status`;
  - `forge_crane_qualify`, `forge_crane_set_qualification_status`, `forge_crane_qualification_problem`;
  - `forge_lift_plan_save`, `forge_lift_plan_evaluate`, `forge_lift_plan_transition`.
- **Company day:** `forge_crane_today` gives the company's calendar day from its time zone. Every "today", "in the past" and "inspected today" rule uses it, so the database and the pages agree on the date. Forklifts in slice 19 still use UTC.
- **Guards:**
  - Inspections and history are append-only.
  - Defects, qualifications, lift plans and plan rigging change only inside the workflow functions.
  - Rigging status and dates, and the crane's periodic date, change only through the workflow.
  - Built-in checklist items are fixed.
  - Every link stays inside one company.
  - An asset guard keeps a crane with an open critical defect out of service.

## Tests

- **Unit:** `node --experimental-strip-types --test apps/web/tests/port-s20-crane-rules.test.cjs` (15, including chart reading, interpolation and deductions, tandem math and personnel lifts)
- **Database:** `node apps/web/tests/port-s20-cranes-db.cjs` (8 groups; needs Docker). It covers cranes, inspections and defects, rigging, qualifications, lift plans (math, critical triggers, crew, workflow), checklists and guards, no direct access, and grants.
- **Database, charts, tandem and personnel:** `node apps/web/tests/port-s20b-crane-charts-db.cjs` (6 groups): chart validation and in-use lock, capacity read from the chart and off-chart refusals, tandem split and per-crane limit, second operator, both cranes' shift inspections before completion; interpolation by setting and chart deductions; personnel lifts (platform, proof test, the loaded platform as the load, the 50% limit, the meeting and the trial lift on the day before completion).
- **Reminders:** `node apps/web/tests/port-s20-cranes-cron.cjs` (9): sent once, to the right people only.
- **Playwright** (run one file at a time):
  - `port-s20-cranes.spec.cjs` (10): settings and company checklist, cranes new and from equipment, shift pass and critical fail, return refused until the defect is closed, periodic for a past date, incident links, rigging lifecycle, view-only user.
  - `port-s20b-crane-scan.spec.cjs` (3): the scan action only for cranes, locked until identify, anonymous redirect; a passing QR inspection; a critical defect from the QR code taking the crane out of service.
  - `port-s20b-crane-charts.spec.cjs`: load charts and tandem lift plans in the UI, and chart deductions and the interpolation setting changing the capacity a plan reads.
  - `port-s20-lifts.spec.cjs` (14): crew qualification with validation, certification for mobile operators, suspend / reinstate / revoke, wallet and personnel cards, lift plan draft with the live panel, critical triggers, submit, self-approval refused, approval by a second person, completion after a shift inspection, print, a personnel lift from the form to the day's meeting and trial lift and its print, view-only user.
- **Clean-up:** tests create their own tagged personnel, then clean up as `supabase_admin` in replica mode, children first.

## Remaining

- Personnel lifts: the platform's own record (a register of platforms with their proof tests, reused across plans), the hoisting checks of 1926.1431(g) and the boom-free-fall and anti-two-block equipment checks. Today these are per plan.
- Corrective actions from crane defects. Cranes have no CAPA link today, so there is no back-link to add.
- 1.0's records are copied to read, not into the registers: `PORT_S44_RECORDS_FROM_1X.md`.
