# JSA Management Module

This module extends the existing JSA/JHA module (`forge_jsas`, `jsa_jha.*` permissions, workflow
transitions and execution RPCs from NX02) into a full Job Safety Analysis management module. It does
not create a second JSA module. Authentication, navigation, the workflow engine, CAPA, audit,
notifications, evidence, PDF (pdf-lib) and Excel (`writeXlsx`) are all reused.

## Status at a glance

| Area | State |
| --- | --- |
| Schema, guards, RLS, risk engine, workflow gates | Implemented (migration `20270201100000_jsa_management_module.sql`) |
| Services and REST API | Implemented (`apps/web/src/lib/forgeJsa*.ts`, `apps/web/src/app/api/jsas`, `apps/web/src/app/api/jsa`) |
| UI (12 pages plus builder, field view and briefing workspace) | Implemented (`apps/web/src/app/(back)/jsas/**`, `apps/web/src/components/jsa`) |
| Template engine and package importer | Implemented (`forgeJsaTemplateImport.ts`, `scripts/jsa/import-template-package.mjs`) |
| Rice processing package (70 templates, 283 steps) | Transcribed, and checked word for word against the seed package. Each shared environment needs the import below |

### Rice processing package

All 70 templates are in `seeds/jsa/industries/rice-processing/templates/`, transcribed from the manual (FIS-RICE-JSA-MAN-001,
Rev 00) and the master register. The package's `import_status` stays `awaiting_source` in each environment until the
importer runs there with `--apply`. See `seeds/jsa/industries/rice-processing/README.md` for how the source was mapped.

21 templates carry a High provisional residual (10). With the default settings a JSA made from one of them cannot be
approved until site validation brings every step below 10.

## Data model (migration summary)

The schema is `apps/web/supabase/migrations/20270201100000_jsa_management_module.sql`, with the
guard follow-ups `20270201110000_jsa_lifecycle_guard_hardening.sql` and
`20270202100000_jsa_activation_requires_approved.sql`. `20270531100000_jsa_review_schedule.sql` sets the review date when
a revision is published (see Review dates). All are idempotent, follow the portability
guard and are translated for Aurora.

**New tables (18).** Every tenant table carries `organization_id`, and a tenant-reference guard
trigger rejects any reference to another tenant's row.

- **Catalog:** `forge_jsa_industries`, `forge_jsa_template_categories`,
  `forge_jsa_template_packages`, `forge_jsa_templates` (global rows have `organization_id is null`
  and are read-only), `forge_jsa_template_import_runs`.
- **Libraries:** `forge_jsa_ppe_types`, `forge_jsa_regulatory_library` (global plus tenant entries).
- **Settings:** `forge_jsa_settings`, one row per tenant: residual blocking flags, additional
  approval stages, review frequency, due-soon window, acknowledgment statement.
- **JSA content:** `forge_jsa_permit_requirements`, `forge_jsa_regulatory_references`.
- **Review and field use:**
  - `forge_jsa_approvals` (append-only signed decisions)
  - `forge_jsa_acknowledgments` (append-only, tied to a revision)
  - `forge_jsa_assignments`
  - `forge_jsa_risk_history` (append-only)
- **Stop-work and corrective actions:** `forge_jsa_stop_work_sequences`,
  `forge_jsa_stop_work_reports`, `forge_jsa_field_hazard_reports`,
  `forge_jsa_corrective_action_links` (links to the existing CAPA records).

**Extensions to existing tables**

- `forge_jsas`: sections (emergency, stop-work, site validation, etc.), generated `revision_label`
  (Rev 00, Rev 01…), generated `authorized_for_field_use` (true only when the revision is
  approved or active and validated), template provenance, review due dates.
- Steps, hazards and controls gain the builder fields. Hazards hold likelihood and severity keys
  only; scores and bands are computed by a trigger.

**Guards**

- Approved and active revisions are immutable. Changes go into a new revision through
  `forge_create_jsa_revision`.
- Lifecycle gates on status changes. Each review stage must follow the previous one, and a
  revision can become `active` only from `approved` (publish through `forge_activate_jsa_revision`;
  a suspended revision is reinstated to `approved` first).
- The briefing guard: an execution cannot start against a JSA that is not authorized for field use.
- Append-only tables reject updates and deletes.

**RPCs**

- `forge_jsa_record_review_decision`
- `forge_jsa_approval_blockers(org, jsa, 'validation_complete' | 'approved')`
- `forge_jsa_instantiate_template`
- `forge_jsa_reorder_steps`
- `next_forge_jsa_stop_work_number`
- Rewritten: `forge_create_jsa_revision`

**Also added by the migration**

- RLS on every new table.
- Permission rows.
- Menu items under the "JSA Management" category.

`supabase/seeds/20_risk_prevention.sql` now sets `forge.jsa_lifecycle_bypass` around its demo JSA
inserts, so the seed can still insert approved demo rows.

## Risk engine

The engine uses a 5x5 matrix. Likelihood runs from rare to almost certain, and severity from
insignificant/negligible to catastrophic. Score = likelihood × severity.

**Default bands:** 1–4 Low, 5–9 Moderate, 10–16 High, 17–25 Critical. Bands come from the
tenant's risk matrix, so they are configurable per tenant.

**Server-side scoring:** the database computes every score. The API accepts only rating keys and
ignores any score the client sends. A hazard without ratings has no score (null), never zero.

**Approval blockers** come from `forge_jsa_approval_blockers`. Approval is blocked by:

- High or critical residual risk, by default. Each is controlled by a tenant setting.
- Unrated hazards.
- Steps without hazards.
- Hazards without controls.
- Missing mandatory PPE or required permits.
- Incomplete site validation.

Missing mandatory safeguards or permits block approval regardless of score.

**Risk matrix:** the builder's Steps & hazards and Site validation sections show the 5x5 matrix with the revision's hazards
counted per cell, for the initial, provisional residual or validated rating, in the company matrix's own bands. Unrated
hazards are counted apart and never placed.

## Workflow

```
DRAFT → SITE VALIDATION → SUPERVISOR REVIEW → SAFETY MANAGER REVIEW → [additional tenant stages] → APPROVED → ACTIVE
          ↘ Changes Requested (editable, resubmit) · Rejected · Suspended ⇄ Active · Superseded · Archived
```

- **Signed review decisions:** each review stage records a signed decision (typed name plus drawn
  signature), keeping its SHA-256 reference and an audit entry. The author cannot give final
  approval.
- **Revisions:** activating a revision supersedes the previous one. Acknowledgments are tied to the
  revision the employee saw, so a new active revision makes earlier acknowledgments outstanding.
- **Review dates:** publishing a revision sets its next review to the effective date plus its review frequency (else the
  company setting, else 365 days). A later date set on that revision by hand is kept; a date copied from the previous
  revision is not. Lifting a suspension keeps the date. JSAs published before migration `20270531100000` keep whatever
  date they had, which may be none.
- **Field use:** the field view and briefings show a JSA as authorized only when
  `authorized_for_field_use` is true. Drafts and unvalidated JSAs carry the banner
  "DRAFT - NOT APPROVED FOR OPERATIONAL USE" on screen and on every PDF page.
- **Briefings:** a pre-job briefing (an execution of the existing runtime) needs every verification
  item (PPE, permits, equipment, controls, hazards, qualifications, emergency arrangements) and the
  crew's acknowledgments before it can be authorized. An additional hazard reported in the field
  blocks authorization until it is reviewed and, where needed, the JSA is reassessed.
- **What an acknowledgment is not:** the UI and PDFs state that a JSA acknowledgment does not replace
  training, qualification or permits.

## Permissions

All checks run on the server (`forgeJsaAccess.ts`). The tenant always comes from the session; the
API strips any `organization_id` the client sends. Scope (own / assigned / location / division /
organization) comes from the existing effective-access model. A JSA in another tenant returns 404.

| Permission | Grants |
| --- | --- |
| `jsa_jha.view` | Library, dashboard, workspace, field view, revisions |
| `jsa_jha.create` | Create blank, copy templates, new revision |
| `jsa_jha.edit` | Builder edits on draft / changes-requested revisions |
| `jsa_jha.submit` | Submit / resubmit for site validation |
| `jsa_jha.validate` | Site validation stage decision, validation evidence and checklist |
| `jsa_jha.review` | Supervisor review decision |
| `jsa_jha.approve` | Safety manager (final) decision, approval queue |
| `jsa_jha.publish` | Activate an approved revision, suspend and reinstate |
| `jsa_jha.archive` | Archive or retire |
| `jsa_jha.assign` | Assign JSAs to employees, view acknowledgment status |
| `jsa_jha.acknowledge` | Acknowledge the current revision |
| `jsa_jha.execute` | Create and run pre-job briefings |
| `jsa_jha.briefing_manage` | Authorize briefings, review field hazard reports |
| `jsa_jha.stopwork_report` | File a stop-work report |
| `jsa_jha.stopwork_resolve` | Resolve stop-work, authorize restart, create corrective actions |
| `jsa_jha.export` | PDF, manual and register exports |
| `jsa_jha.analytics_view` | Dashboard metrics, reports |
| `jsa_jha.templates_import` | Import template packages into the tenant |
| `jsa_jha.templates_manage` | Manage tenant template catalog entries |
| `jsa_jha.settings_manage` | JSA administration settings |

Global template packages can be imported only by the platform roles `forge_owner` and
`forge_creator`. Menu entries are filtered by permission, but hidden controls are never the
authorization: every route checks again.

## REST API

All routes are Next.js route handlers.

- **Responses:** JSON with `Cache-Control: no-store`.
- **Requests:** writes require a same-origin request; JSON bodies are capped at 2 MB.
- **Errors:** `{ error, ...details }` with 400 / 401 / 403 / 404 / 409 (row-version conflict) / 422
  (blockers).

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/api/jsas?page=&pageSize=&status=&search=&locationId=…` | Scoped, paged list |
| POST | `/api/jsas` | Create a blank JSA, or `{ templateId }` to create from a template |
| GET / PATCH / DELETE | `/api/jsas/{id}` | Workspace (with blockers) / update sections (`rowVersion`) / archive |
| GET / POST | `/api/jsas/{id}/revisions` | Revision history / start a new revision |
| POST | `/api/jsas/{id}/content` | Builder operation `{ op, ... }`: steps (add, update, delete, duplicate, reorder), hazards, controls, PPE, permits, references |
| POST | `/api/jsas/{id}/validate` | Site validation operations: checklist item, evidence, validated risk, control verification |
| POST | `/api/jsas/{id}/submit` | Submit or resubmit |
| POST | `/api/jsas/{id}/review` | Signed review decision for the current stage |
| POST | `/api/jsas/{id}/approve` | Final signed approval (safety manager stage) |
| POST | `/api/jsas/{id}/publish` | Activate an approved revision |
| POST | `/api/jsas/{id}/suspend` | Suspend, or `{ action: 'reinstate' }` |
| POST | `/api/jsas/{id}/assign` | Assign to personnel `{ personnelIds, dueDate, notes }`, or cancel |
| POST | `/api/jsas/{id}/acknowledge` | Acknowledge the current revision (with signature) |
| GET | `/api/jsas/{id}/acknowledgments` | Acknowledgment status per assignee |
| GET | `/api/jsas/{id}/export` | PDF of this revision |
| GET / POST | `/api/jsa/templates` | Catalog with filters and package import status / bulk copy |
| GET | `/api/jsa/templates/{id}` | Template preview |
| POST | `/api/jsa/templates/{id}/copy` | Copy into the tenant as an independent draft (asks to confirm duplicates) |
| POST | `/api/jsa/templates/import` | Validate or apply a template package |
| GET / POST | `/api/jsa/briefings` | List / create a pre-job briefing |
| GET / PATCH / POST | `/api/jsa/briefings/{id}` | Workspace / verification items / advance `{ to }` |
| POST | `/api/jsa/briefings/{id}/acknowledge`, `/authorize`, `/complete`, `/hazards` | Crew acknowledgment, authorization, completion, additional hazard report |
| GET / POST | `/api/jsa/stop-work` | List / file a stop-work report (halts the active briefing, notifies) |
| POST | `/api/jsa/stop-work/{id}/resolve` | Resolve or authorize restart |
| GET / POST | `/api/jsa/corrective-actions` | JSA-linked CAPA list / create |
| GET | `/api/jsa/approvals` | Approval queue for the caller's stages |
| GET | `/api/jsa/analytics?…filters` | Dashboard metrics, all counts from live queries |
| GET | `/api/jsa/export?type=manual\|department\|register` | Facility or department manual PDF / Excel master register |
| GET / PUT | `/api/jsa/settings` | Tenant JSA settings |
| GET / POST | `/api/jsa/cron` | Daily review reminders (scheduler only: `Authorization: Bearer $FORGE_CRON_SECRET`) |

## UI

The menu group "JSA Management" contains:

- `/jsas/dashboard`: dashboard with filters
- `/jsas`: library
- `/jsas/create`: create
- `/jsas/templates`: industry templates, with preview at `/jsas/templates/{id}`
- `/jsas/assigned`: assigned JSAs
- `/jsas/briefings`: pre-job briefings, with the workspace at `/jsas/briefings/{executionId}`
- `/jsas/acknowledgments`: employee acknowledgments
- `/jsas/approvals`: approval queue
- `/jsas/corrective-actions`: corrective actions
- `/jsas/stop-work`: stop-work
- `/jsas/reports`: reports and exports
- `/jsas/admin`: administration

Each JSA also has:

- `/jsas/{id}/manage`: the 10-section builder and review page
- `/jsas/{id}/field`: the mobile field view (facility, effective date and status at the top)

The Field app's JSA run (`/field/jsa/{executionId}`) also shows the revision, effective date, permits, stop-work criteria
and emergency procedures.

The PDFs carry the company logo (Company Settings), the electronic acknowledgments of that revision and, for a revision in
effect only, blank lines to sign on paper.

## Notifications

Notifications go through the existing engine: `forge_notification_events` with in-app and email
deliveries, deduped by key. Recipients are active members of the same tenant who hold the permission
for the next stage; the actor is never notified. Events:

- the next review stage
- returned or rejected revisions
- assignments
- activation and suspension
- stop-work reports
- corrective actions assigned from a JSA (through the Corrective Actions notice)
- review due and review overdue: the daily job `/api/jsa/cron` tells the owner (or author), the responsible supervisor
  and the people who can give final approval in scope, once per JSA, review date and kind. It is in
  `scripts/forge-cron-jobs.json`, so it runs only where the scheduled jobs are turned on.

## Regulatory library

The global library holds these references:

- OSHA 29 CFR 1910.272, .146, .147, .132, .134, .95, .1200, .178, .212, .252, .28 and .38
- NFPA 660 and NFPA 70E

Tenants add state or local references as their own entries.

How references are handled:

- Each entry has an applicability note and a facility scope (`grain_handling`, `all`, `verify`). A
  reference is attached to a JSA only by a person; nothing is applied automatically.
- The 1910.272 note separates rice mills from grain elevators, because some paragraphs apply only to
  grain elevators.
- PDFs and the UI state that a JSA does not certify regulatory compliance.

## Tests

| Suite | Command | Result |
| --- | --- | --- |
| Rules and importer (risk engine, workflow, template planning, importer) | `node --experimental-strip-types --test apps/web/tests/jsa-management-rules.test.cjs` | 37 / 37 pass. Added to CI. |
| Database (lifecycle gates, immutability, server scoring, blockers, cross-tenant refusal, template copy independence, briefing guard, stop-work) | Aurora rehearsal, then `JSA_DB_DATABASE=forge2_rehearsal JSA_DB_SCHEMA=forge2 JSA_DB_AUTH_SCHEMA=forge2_auth node --test apps/web/tests/jsa-management-db.cjs` | 12 / 12 pass |
| Type-check | `pnpm --filter forge-industrial-safety-2.0-web type-check` | Pass |
| Portability / translation | `node scripts/portability/check-portability.cjs`; `translate-migrations.cjs --check` | Pass |

## Deployment

1. Apply migrations as usual (`supabase db push`, or the Aurora pipeline with
   `translate-migrations`). The migration is additive and idempotent.
2. Deploy the web app. No new dependencies or environment variables are needed.
3. Grant the new `jsa_jha.*` permissions to roles (for example: validator → `validate`, supervisor →
   `review`, safety manager → `approve` and `publish`, field employees → `acknowledge` and
   `stopwork_report`).
4. Optionally adjust `/jsas/admin`: residual blocking, extra approval stages, review frequency,
   acknowledgment statement.
5. To import the rice package, run
   `node --experimental-strip-types apps/web/scripts/jsa/import-template-package.mjs --package=apps/web/seeds/jsa/industries/rice-processing`.
   It validates first. Add `--apply` with `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` to import.
   The import is idempotent and never touches tenant JSAs.

## Outstanding items for human review

1. **Rice package mapping.** The source has no control types. A person should review the types assigned to the 654
   controls, and the PPE and permit mapping (see the package README).
2. **Severity labels.** The manual uses Negligible/Minor/Serious/Major/Catastrophic, which matches the labels the module
   shows for the core matrix keys (insignificant/minor/moderate/major/catastrophic).
3. **Regulatory content needs review by a qualified person:**
   - 1910.272 applicability per facility, rice mill vs grain elevator paragraphs
   - NFPA editions adopted by the authority having jurisdiction
   - every applicability note
4. **Master register layout.** The real register has one row per step ("Step Risk Detail"), not one row per control, so
   `DEFAULT_REGISTER_COLUMNS` does not match it. The rice templates were transcribed directly. The Excel register the
   app exports has not been aligned with it.
5. **Older NX02 specs.** Updated to the site-validation flow. The `nx02*-db` suites and the
   `nx02h`/`nx02r` JSA specs now reach approved/active JSAs through
   `apps/web/tests/nx02-jsa-flow.cjs`. That helper submits to site validation, records the signed
   review decisions and publishes, the same way `jsa-management-db.cjs` does. The suites assert the
   gates: no execution before field authorization, no work before briefing authorization, no bare
   approve, and one open revision per lineage. The 14 `nx02*` Playwright specs, plus
   `workflow-instance-first-load.spec.cjs`, run in CI's `browser-smoke` job, after its other
   Supabase-mode specs: `setup-nx02r-playwright.mjs` adds a second location, so the execution,
   cross-tenant, observation and closed-record specs run last. The 14 `nx02*-db` suites run in the
   same job, in the step "Run NX-02 JSA, observation, risk and workflow database regression". It
   comes after the second-tenant setup and the other `*-db` suites, before the browser specs. All
   of them use Supabase REST with the service role key on 2.0's Supabase layout; none needs the
   Aurora layout. `nx02r-ai-scope-db.cjs` and `nx02r-jsa-hardening-db.cjs` add locations, and they
   remove the ones they added before they exit. The step then checks that Tenant A still has one
   location, which the earlier NX-02 browser specs expect. The Field F4 tests
   (`field-f4-safety-db.cjs`, `field-f4-safety.spec.cjs`) use the same helper for their JSA fixture
   instead of the lifecycle bypass, and authorize the run before it goes active.
6. **Not verified in this sprint:**
   - Supabase `db reset` with seeds (no Docker in the build environment)
   - `next build`
   - Playwright browser runs
7. **ESLint.** ESLint is not enforced in CI; the new files follow the existing style after
   `eslint --fix`.
8. **Database gate gaps (fixed).** The original lifecycle guard gated only moves into the review
   stages, `approved` and `active`. Direct service-role writes could take a draft to field use
   (`validated` → `suspended` → `approved` → `active`), and the bare transition RPC could skip
   signed stages. Migration `20270201110000_jsa_lifecycle_guard_hardening.sql` closes this:
   - a status change must be an active `jsa.lifecycle` transition;
   - signed transitions (`rule_config.signature`), `validation_status`/`validated_by`/`validated_at`
     changes and `forge_jsa_approvals` inserts are accepted only inside
     `forge_jsa_record_review_decision`, which marks its transaction with the local setting
     `forge.jsa_review_decision`;
   - `forge.jsa_lifecycle_bypass` (seeds) still skips the gates.

   Covered by `jsa-management-db.cjs` ("status, site validation and approvals move only through the
   workflow and signed decisions") and the NX02 hardening suites.

   Migration `20270201120000_jsa_transition_rpc_validation.sql` closes the last gap in the
   transition RPC. `forge_perform_jsa_version_transition` now refuses any key that isn't an active
   `jsa.lifecycle` transition from the JSA's current status to the target. Before, `submit` on a JSA
   already in `site_validation` succeeded as a no-op that bumped `row_version` and wrote workflow
   history, and `resubmit` was accepted on a draft. Covered by "the transition RPC accepts only real
   workflow transitions, never a same-status no-op".
