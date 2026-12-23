# Field slice F3: Inspections, reports, corrective actions

The third slice of the Field app ([PORT_FIELD_APP_PLAN.md](PORT_FIELD_APP_PLAN.md)). It covers the inspections, reporting and corrective action pages of 1.0's field app (`/inspections`, `/report`, `/incidents/new`, `/capa`). It builds on F1 ([PORT_F1_FIELD_SHELL.md](PORT_F1_FIELD_SHELL.md)) and F2 ([PORT_F2_FIELD_SCAN.md](PORT_F2_FIELD_SCAN.md)).

Every screen writes through the module's own desktop actions. Permissions, scope, form validation, audit, activity, notifications and the corrective action per finding work exactly as on the full site. No new permission and no migration.

## Inspections

- **Hub (`/field/inspections`):**
  - Inspections the person runs or is assigned, at the chosen location, grouped Overdue / Due today / Upcoming / Completed (the last 14 days).
  - Home's **Inspections** quick action opens it, with the module and `inspections.view`.
  - My Work's inspection items open the Field runner.
- **Start (`/field/inspections/new`):**
  - Pick one of the company's active checklists, with search when there are many.
  - It starts today at the chosen location; a person with several locations and none chosen picks one first.
  - Goes through the desktop's `createInspection` (`inspections.create`).
- **Runner (`/field/inspections/<id>`):**
  - **Layout:** one card per question in a scrolling list, grouped by section, with a progress bar. Pass / Fail / N/A and Yes / No / N/A are large buttons; text and number questions are inputs.
  - **Saving:** each answer saves as it is given, through `saveInspectionItem` (`inspections.edit`, within scope).
  - **Findings:** an answer that raises a finding (the checklist's `finding_on`) needs a note, and can be flagged **Critical: stop work until it is fixed**.
  - **Photos:** attach to the question as photo evidence on the inspection. The description carries the question's id, so the runner shows the count per question. This needs `records.evidence.upload`, through the usual evidence upload.
  - **Signature:** the inspector signs on the pad. It is stored as signature evidence on the inspection, and is required when the person may upload evidence.
  - **Complete** re-checks every answer on the server, then:
    - raises a finding per such answer with `createInspectionFinding` (critical when flagged, otherwise moderate);
    - submits with `submitInspection` (`inspections.submit`), which opens a corrective action per finding.
  - **Result:** pass / fail, the findings with their corrective action numbers (each opens the Field corrective action page), and the answers.
  - **Without edit permission:** a person who can see but not answer an inspection is told so; someone with edit but not submit saves answers, and someone else completes it.
- **Scanned inspections:** a Field user starting or resuming an inspection from a QR code continues in the Field runner instead of the desktop record.

## Reports (`/field/report`)

- **Types:**

  | Type | Writes | Set for the person |
  | --- | --- | --- |
  | Incident or injury | Incident | Type picked by the person; near miss and security have their own type, and medical refusal and drug and alcohol testing stay on the full form (their consents and refusal sections) |
  | Near miss | Incident | Type `near_miss` |
  | Security | Incident | Type `security` |
  | Hazard | Observation | Type `UNSAFE` |
  | Safety observation | Observation | |
  | Equipment problem | Scan issue (F2) | Its own Field screen since F7b (`/field/report/equipment`) |
  | Corrective action | Desktop form | |

- **The form:**
  - It is the module's own configured form (`incidents.report`, `observations.observation`), so a company's field changes apply. One step per section, then a photos-and-send step.
  - **Pre-filled:** location from the Field app (or the only one), division when known, now for dates, and named for observations. Anonymous can be chosen, with the existing reporter isolation.
  - **Draft:** kept on the device until the report is sent, with **Start over**.
  - Locations, divisions and people are the desktop create page's choices.
- **Sending:** the module's create action (`createIncident`, `createObservationAction`), then its submit step (`submitIncident`, the observation `submit` transition), so the report reaches its reviewers. Date-times are sent as full timestamps, so the device's time zone is kept.
- **Photos:**
  - Taken on the last step, up to 5, attached once the report exists, through `/field/report/photos`.
  - Reporters usually can't edit what they filed (employees have `incidents.create`, not `incidents.edit`). So this route lets the person who created the incident or observation attach photos for an hour after filing, if they hold `records.evidence.upload`. Anyone who can edit the record may too, as on the desktop. Images only, checked from the file's first bytes.
- **Injuries:** the form's injury flag is kept. OSHA recordability is classified on the full site, as before.

## Corrective actions

- **List (`/field/actions`):** assigned to the person; To do (overdue flagged), then Waiting for verification. Home's **My corrective actions** opens it, and My Work's items open the Field page.
- **Page (`/field/actions/<id>`):**
  - What needs fixing, containment, plan, due date (overdue flagged), updates and photo count.
  - **Add an update:** the desktop comment action (view scope).
  - **Add photo:** photo evidence through the usual evidence upload (edit within scope + `records.evidence.upload`).
  - **Mark complete:** asks what was done. When the action has no plan yet, the note becomes the plan: one field, through the CAPA's own transactional update, with edit permission. The note is also posted as an update. Then the desktop's submit for verification runs with its checks (owner, due date, root cause when required). Needs `corrective_actions.submit`.
  - Verifying and closing stay on the full site.
  - Inspection results link here for each finding's corrective action.

## For an admin to know

In the seeded roles, the **employee** role has `inspections.create` but not `inspections.edit` or `inspections.submit`. On the desktop and in the Field app alike, an employee can start an inspection but not answer or complete it. Employees who carry out inspections need those two permissions (own scope is enough). F3 doesn't change role defaults.

## Differences from the plan

- **Runner layout:** the plan left "one question per card or a scrolling list" open. F3 uses a scrolling list of cards: it suits short daily checklists and shows progress at a glance.
- **Department:** not pre-filled. 2.0's report forms have location and division, no department.
- **Injury handoff:** no extra OSHA fields are added to the Field form; the company's configured incident form decides what is asked.

## Files

- `apps/web/src/lib/forgeFieldRules.ts`: report kinds, steps, defaults, required checks, the photo window, inspection groups, corrective action completion; Home and Report links.
- `apps/web/src/lib/forgeFieldInspections.ts`, `forgeFieldReports.ts`, `forgeFieldActions.ts`: loaders.
- `apps/web/src/app/field/inspections/` (hub, new, runner/result, actions), `app/field/report/[kind]/`, `app/field/report/actions.ts`, `app/field/report/photos/route.ts`, `app/field/actions/` (list, page, `capaActions.ts`).
- `apps/web/src/components/field/`: `FieldInspectionRunner`, `FieldStartInspection`, `FieldReportRunner`, `FieldActionControls`.
- `apps/web/src/lib/forgeField.ts`: My Work links to the Field inspection and corrective action pages.
- `apps/web/src/app/scan/[token]/inspect/`: Field users continue in the Field runner.

## Tests

- `apps/web/tests/field-f3-rules.test.cjs`: report kinds, steps, defaults and drafts, required checks, the photo window, inspection groups, completion.
- `apps/web/tests/field-f1-rules.test.cjs`: updated for the Inspections link (now `inspections.view`) and the new report types.
- `apps/web/tests/field-f3-inspect-report.spec.cjs`, on a phone:
  - the employee's near miss with a photo (submitted, typed, photo attached);
  - an anonymous hazard (UNSAFE, submitted, no named reporter);
  - the admin's inspection: Fail needs a note, flagged critical, signed, completed with a corrective action, listed under Completed;
  - a corrective action update and completion (plan saved, waiting for verification).
