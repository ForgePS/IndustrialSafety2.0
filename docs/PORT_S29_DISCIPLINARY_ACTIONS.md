# Port slice 29: Disciplinary Actions

1.0 kept disciplinary actions on a person's file (`legacy/forge-platform`: `industrial_personnel_disciplinary_actions`, `personnel-discipline-helpers.ts`, `personnel-disciplinary-actions.tsx`). This slice brings them to 2.0, with their effect on the safety score, the performance report section and the 1.0 copy.

## What it does

- **On the personnel page**, a Disciplinary actions card lists the person's actions: type, category, date, reason, and whether each still counts. It shows the points currently taken off the safety score.
- **Types and points** are 1.0's:

  | Action | Points |
  | --- | --- |
  | Documented coaching | 2 |
  | Verbal warning | 5 |
  | Written warning | 10 |
  | Final written warning | 15 |
  | Suspension | 20 |
  | Termination | 25 |

- **Categories:** safety, PPE, attendance, conduct, policy, other.
- **Counting:** an action counts for 12 months from its date, the last day included; one dated Feb 29 counts until Feb 28. A future-dated action doesn't count until its date. Rescinded actions stay on file but don't count.
- **Recording** (Record action) takes the type, category, date, reason, details and who issued it. The form shows the points and the date they stop counting.
- **Each action has its own page** with its details and its signed write-ups (record evidence). While it is active, it can be edited or rescinded. Rescinding needs a reason; a rescinded action can't be edited or brought back.
- **Safety score:** in Analytics, an employee's score loses the points of their counting actions, and "N discipline points" is listed among the reasons. This applies only for viewers who may see discipline; for others, discipline isn't part of the score, so it can't be inferred.
- **Performance report:** a new Disciplinary actions section shows, per group, the actions issued in the period by type, and the people and points counting today.

## Permissions

| Permission | What it allows | Granted to |
| --- | --- | --- |
| `personnel.discipline.view` (sensitive) | See actions on personnel files, the discipline section and discipline in employee scores | Company owner and company administrator, and the safety manager and company admin templates (as in 1.0, its admin roles) |
| `personnel.discipline.manage` (sensitive) | Record, edit and rescind actions, and attach write-ups; includes viewing | The same roles |

Both are scoped like the personnel file:
- **Organization** scope reaches everyone.
- **Location** and **division** scope reach the people placed there.
- **"Own" and "assigned"** never reach discipline, so no one sees or records their own, or their team's, through those scopes.

## Rules in the database

`forge_personnel_disciplinary_actions`:
- Points and counts-until are set from the type and date on every write, so they can't drift.
- The person must be in the same company, and an action stays on the file it was recorded on.
- A rescinded action needs a reason and a date, and can't be changed afterwards (only archived).
- No direct access for anon or signed-in users: the server writes after checking the permission and the person's scope.
- Every create, edit and rescind is written to the audit log.

## 1.0 data copy

The `discipline` module of the copy (`scripts/legacy-migration`) brings each action onto the copied person's file, active or rescinded, with its signed write-ups as evidence where 1.0 stored them. See `docs/DATA_MIGRATION_1X.md`.

## Files

- **Database:** `apps/web/supabase/migrations/20261228100000_s29_disciplinary_actions.sql`
- **Rules:** `src/lib/forgeDisciplineRules.ts`
- **Server reads and access:** `src/lib/forgeDiscipline.ts`
- **Server actions:** `src/app/(back)/personnel/[id]/discipline/actions.ts`
- **Pages:**
  - `src/app/(back)/personnel/[id]/discipline/new/page.tsx`
  - `src/app/(back)/personnel/[id]/discipline/[actionId]/page.tsx`
- **Components:**
  - `src/components/personnel/PersonnelDisciplineCard.tsx`
  - `src/components/personnel/DisciplineForms.tsx`
- **Record type:** `disciplinary_action` in `src/lib/forgeResourceRegistry.ts`
- **Analytics:** `src/lib/forgeAnalyticsRules.ts` (score and section), `src/lib/forgeAnalytics.ts`
- **1.0 copy:** `scripts/legacy-migration/forge1xMap.ts` (`mapDisciplinaryAction`, `disciplineAttachments`) and `migrate-tenant.cjs`

## Tests

- **Rules:** `node --experimental-strip-types --test apps/web/tests/port-s29-discipline-rules.test.cjs` (6 tests): points, the 12-month window, what counts, the score impact, form checks, and the employee score.
- **Database:** `node apps/web/tests/port-s29-discipline-db.cjs` (5 groups): points and counts-until set by the database, checks, rescinding, no direct access, and permissions and grants.
- **Browser:** from `apps/web`, `SMOKE_BASE_URL=http://localhost:3000 npx playwright test tests/port-s29-discipline.spec.cjs --reporter=line --workers=1` (2 tests):
  - record, attach a write-up, edit and rescind an action;
  - the card is hidden from a user without the permissions.
- **1.0 copy:** `node --experimental-strip-types scripts/legacy-migration/legacy-migration-db.cjs` (from the repository root). Four 1.0 actions are seeded:
  - a written warning with a write-up and a missing file;
  - a rescinded verbal warning;
  - a coaching dated Feb 29 in a category 2.0 doesn't have;
  - a type 2.0 doesn't have.

  The test checks what is copied and what is noted. The mapper tests are in `forge1xMap.test.cjs`.
