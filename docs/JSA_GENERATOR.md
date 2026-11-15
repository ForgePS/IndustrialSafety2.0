# JSA Generator

A guided way to build a JSA / JHA. It's a new feature, not a port: Industrial 1.0 has a JSA page in its field app but no generator. It sits on top of the existing NX-02H JSA module, so a generated JSA is an ordinary draft. Revisions, review, activation, executions, crew acknowledgment and stop-work all work as before.

## What the user does

1. **Open it.** Go to **JSA / JHA → JSA Generator** (`/jsas/generate`). You need `jsa_jha.create`.
2. **Pick a starting point:**
   - a task from the Forge library
   - one of the tenant's own JSA templates (`is_template = true`, limited to the user's view scope)
   - **Write my own** (three blank steps)
3. **Fill in the job details:** title, task, job title or crew, work area, location, division and prepared-by. Location, division and prepared-by are limited to the user's scope, as on the normal create page.
4. **Edit the steps, hazards and controls.** For each step:
   - add, remove or reorder steps
   - give each hazard a category plus an initial and a residual likelihood and severity, rated on the tenant's risk matrix; the band and score show as you go
   - give each control a level from the hierarchy of controls: eliminate, substitute, engineering, administrative, PPE, other
5. **List the required PPE.**
6. **Optionally, click "Suggest hazards with Forge AI".** This shows suggestions for each step and extra PPE. Nothing goes into the JSA until the user clicks **Add** on a suggestion. Added items carry an "AI suggested" badge.
7. **Click "Create draft JSA".** The client and the server both validate the draft. It's then saved in one transaction and the user lands on the new JSA's page.
8. **Print it.** **Print / PDF** on any JSA page (`/jsas/[id]/print`) gives a landscape sheet that prints from the browser or saves as PDF. It contains:
   - the job details
   - a table of step → hazard (initial risk) → controls (most effective first) → residual risk
   - PPE and training checklists
   - a crew sign-off table, with supervisor and safety signature lines

   The sign-off table can be filled from one execution: its crew, with the time each person acknowledged in Forge. Unapproved JSAs print with a draft banner.

## Rules

- **Server-side scoring.** The database works out risk scores and bands from the matrix cells. Anything the client sends as a score is ignored.
- **Ratings must exist on the matrix.** Every hazard needs an initial likelihood and severity from the tenant's active matrix. Residual risk is optional, but if it's given it needs both a likelihood and a severity.
- **PPE alone isn't enough.** Every hazard needs at least one control, and PPE can't be its only control. That rule is checked in the UI and in `validateGeneratorDraft`. The database doesn't check it.
- **Controls are saved most effective first.** They're stored in hierarchy order, and the author's order is kept within each level.
- **PPE labels are cleaned up.** They're trimmed and duplicates are removed regardless of case.
- **Limits:**
  - 40 steps
  - 15 hazards per step
  - 15 controls per hazard
  - 40 PPE items
- **Custom matrices.** If a library task's ratings use keys the tenant's matrix doesn't have, those ratings are cleared and the user is asked to re-rate them.
- **No double saves.** Each save carries an idempotency key, so a double-click or a retry returns the same draft.

## Code

| Piece | Where |
| --- | --- |
| Curated task library (7 tasks, versioned) | `apps/web/src/lib/forgeJsaTaskLibrary.ts` |
| Draft model, validation, payload, AI schema and sanitizer (pure) | `apps/web/src/lib/forgeJsaGenerator.ts` |
| Server actions (save, load tenant template, AI suggest) | `apps/web/src/app/(back)/jsas/generate/actions.ts` |
| Generator page and editor | `apps/web/src/app/(back)/jsas/generate/` |
| Print / PDF view | `apps/web/src/app/(back)/jsas/[id]/print/page.tsx` |
| AI prompt `jsa.hazard_suggest@1` | `apps/web/src/lib/forgeAiPrompts.ts` |
| Migration | `apps/web/supabase/migrations/20261115150000_forge_jsa_generator.sql` |

### Task library

The library has seven tasks:

- confined space entry
- hot work
- lockout/tagout
- working at heights
- forklift operation
- manual material handling
- chemical transfer

All of the content was written for Forge. Each template has a `version`. Bump it whenever the content changes, because each generated draft records the key and version it started from. The library is generic on purpose. Never add customer, site or people data to it.

Unit tests enforce that:

- every template passes generator validation on the core matrix
- every hazard has a control that isn't PPE
- controls are listed in hierarchy order

### Migration

- **`forge_jsa_generations` table.** One row per generated JSA, recording:
  - the source kind (`library`, `tenant_template` or `blank`)
  - the library key and version, or the source template's id
  - the step, hazard and control counts
  - how many AI suggestions were accepted, and the agent run id
  - the idempotency key

  RLS: members of the organization can select. Only the service role writes, through the function below.
- **`forge_generate_jsa_draft(org, actor, payload, idempotency_key)`.** A `security definer` function that only the service role can execute; `anon` and `authenticated` are revoked. In one transaction it:
  1. checks the actor is an active member of the organization
  2. checks the location, division, personnel, template and matrix all belong to the tenant
  3. allocates the JSA number
  4. inserts the JSA, steps, hazards (scored from the matrix), controls and PPE
  5. writes the provenance row, the `generated` activity entry and the `jsa_jha.generated` audit entry

  Any invalid item rolls back the whole request.
- **The `suggest_jsa_hazards` Forge AI capability.** It's a `draft` type, requires `jsa_jha.create`, isn't sensitive and needs no approval. It has no chat tool, so it doesn't change the assistant's tool list. Tenants can turn it off with their usual capability overrides.

### AI suggestions

An AI request only runs if all of these hold:

- the user has `jsa_jha.create` and `forge_ai.use`
- Forge AI is enabled for the tenant
- the capability isn't turned off
- the user is under the per-minute rate limit and the tenant is under its monthly token budget

The call goes through `executeForgeAiRun` and `runStructured`, so it's logged in `forge_ai_agent_runs` and `forge_ai_usage_events` like any other AI request, plus a `jsa.hazard_suggestions` audit event. The prompt is versioned and its hash is pinned in the prompt tests. The draft text is sent between data-only markers. The model's output is checked against a strict schema, then cleaned before it's shown:

- suggestions for steps that don't exist are dropped
- hazards the step already lists are dropped
- hazards with no valid control are dropped
- category and risk keys that aren't on the tenant's lists are blanked, so the user has to pick them

Suggestions are never saved unless the user accepts them, and the saved draft records only how many were accepted.

## Tests

```bash
node --experimental-strip-types --test apps/web/tests/jsa-generator.test.cjs
node apps/web/tests/jsa-generator-db.cjs
SMOKE_BASE_URL=http://127.0.0.1:3020 pnpm exec playwright test apps/web/tests/jsa-generator.spec.cjs --workers=1
```

- **Unit tests (12):**
  - library integrity and hierarchy order
  - validation messages
  - the save payload: blank rows dropped, controls sorted, PPE deduplicated, AI items counted
  - adapting to a custom matrix
  - converting a tenant template
  - the AI schema's strictness, the sanitizer and accepting a suggestion
  - fencing draft text as data in the AI request
- **DB contract (39 checks):**
  - the happy path: matrix-based scoring, provenance, activity and audit
  - idempotent replay
  - rollback when any item is invalid
  - refusals: risk keys not on the matrix, half-rated residual risk, step limits, unknown sources
  - tenant isolation: location, matrix, template and actor
  - grants: `anon` and signed-in members can't execute the function
  - RLS on the provenance table: members can read their own tenant's rows, can't write, and can't see another tenant's rows
  - the capability row
- **Browser tests:**
  - generate a confined space entry JSA from the library, with edits
  - the print view: draft banner, table, PPE and sign-off rows
  - validation on a blank sheet
  - the AI pipeline with the test provider: it returns an empty answer and nothing is added
  - the generator fits at 375px width
  - an employee with own scope generates a lockout draft

## Not done

- Server-side PDF rendering. The print view relies on the browser's "Save as PDF".
- Word (DOCX) export.
- An editor for tenants to manage their own library. Tenant JSA templates already cover reusable content.
- Saving partly finished generator work. Nothing is stored until **Create draft JSA**.
