# Forms assigned to people

A supervisor or administrator can assign a published form to specific employees, chosen by employee number. Each employee then owes the form until they submit it.

1.0 had no per-person form assignment; its nearest feature assigned training by employee number. This is new in 2.0 and builds on the Forms module ([PORT_S9_FORMS.md](PORT_S9_FORMS.md)).

## Who can do what

| Permission | Employee | Supervisor / location admin | Safety manager, company admin / owner |
| --- | --- | --- | --- |
| `forms.assign`: assign forms and follow assignments | | location | organization |
| `forms.submit`: see and fill forms assigned to you | own | location | organization |

- **Organization scope** can assign to anyone in the company and sees every assignment.
- **Location or division scope** can assign only to people at the assigner's locations or divisions. It sees their assignments, plus any the assigner made.
- **Own or assigned scope** cannot assign; the page says so.

## Assigning (`/forms/assignments`)

1. Pick a published form.
2. Enter employee numbers: one per line, or separated by commas, semicolons or spaces. A whole list can be pasted, up to 2,000 at a time.
   - Numbers match the same way as everywhere else (`employee_number_key`): "EMP-0042", "emp 42" and "42" are one person.
   - **Find people** searches active employees by name or number within your scope. Clicking one adds their number.
3. Optionally set a due date and a note to the employees.
4. **Check numbers** shows the result without saving. **Assign** saves it and shows the same report.

The report lists who gets the form, and why each other number does not:

| Group | Meaning |
| --- | --- |
| No one has these employee numbers | No match, or the person is archived. |
| Match more than one person | Nobody is picked. One organization's unique index normally prevents this, but it is reported rather than guessed. |
| Not active employees | Terminated, on leave and so on. |
| Outside your locations or divisions | Location / division scope only. |
| Already owe this form | The person already has an open assignment of this form. |
| Entered more than once | Counted once. |

A person can hold only one open assignment of a form (a partial unique index). If two assigners save at the same moment, the second sees that person under "already owe this form".

The list below the panel shows open, completed or cancelled assignments, filtered by form and by person or number. Overdue open assignments are marked. An open assignment can be **cancelled**; a draft the person had started stays a draft. Completed assignments link to their submission.

## Owing and filling a form

- **In the app, under Assigned to me (`/forms/assigned`):** forms assigned to the person linked to your sign-in (`forge_personnel.auth_user_id`), with due date, note and who assigned them.
  - **Fill out** opens `/forms/fill/<form>?assignment=<id>`, which shows an "Assigned to you" banner.
  - If you already saved a draft, **Continue draft** opens it instead.
  - Recently completed assignments are listed with a link to the submission.
- **On the employee kiosk:** after signing in with their employee number, an employee sees the forms assigned to them at the top, marked "Assigned to you, due …", next to the kiosk policy forms. This works whether or not the form is kiosk-enabled.
  - Forms with photo fields can't be filled at the kiosk (as before), so they are not offered there.

**Completion:** a submission made against an assignment carries `assignment_id`. The assignment completes as soon as that submission leaves draft, either submitted or waiting only on a supervisor / EHS Director signature (the person's part is done). It records `completed_submission_id`.
- The assignee becomes the submission's subject unless the form's employee number field names someone else. The submission is therefore on their personnel file and within their own scope.
- Only an open assignment completes. A second submission, or the app and kiosk at once, keeps the first completion.

## Data

Migration `apps/web/supabase/migrations/20261225130000_forms_person_assignments.sql`:

- `forge_form_assignments` holds:
  - the template and person;
  - status `open` / `completed` / `cancelled`;
  - due date and note;
  - the person's location and division when assigned (for location / division scope);
  - who assigned it and when;
  - completion (`completed_at`, `completed_submission_id`) and cancellation (`cancelled_at`, `cancelled_by`).
- Checks:
  - completed needs `completed_at`;
  - cancelled needs `cancelled_at`;
  - a partial unique index on (template, person) where open.
- `forge_form_submissions.assignment_id` links a submission to its assignment. Deleting an assignment clears the link and keeps the submission.
- **RLS:**
  - The table is written only by the server, with the service role, after the app's permission and scope checks.
  - A signed-in member may read only their own assignments in their own organization (the person linked to `auth.uid()`).
  - Anonymous callers get nothing.
- The `forms.assign` permission and its role defaults are added for the supervisor, location administrator, safety manager, company administrator and owner roles.

**Both database targets:** the migration is written for Supabase (`public.*`). `scripts/portability` translates it to Aurora (`forge2.*`, `forge2_auth.uid()`, the `forge2_*` roles), like every other migration; no statements are dropped. App code reaches either through PostgREST.

**Company-sized lists:** every list that grows with company size goes through `src/lib/forgeInChunks.ts`. That covers employee number keys, person ids, assignment ids and inserts in batches of 500.
- Open assignments are listed in full, page by page.
- Completed and cancelled ones show the newest 1,000.

## Code

| Area | Files |
| --- | --- |
| Rules (no server imports) | `src/lib/forgeFormAssignmentRules.ts` |
| Data | `src/lib/forgeFormAssignments.ts` |
| Actions | `app/(back)/forms/assignmentActions.ts`; completion in `forms/submissionActions.ts` and `src/lib/forgeFormKiosk.ts` |
| Pages | `app/(back)/forms/assignments/page.tsx`, `app/(back)/forms/assigned/page.tsx`, `components/forms/FormAssignPanel.tsx`, the fill page banner, the kiosk list |

## Tests

```bash
node --experimental-strip-types --test apps/web/tests/forms-person-assignment-rules.test.cjs
node apps/web/tests/forms-person-assignment-db.cjs
pnpm exec playwright test apps/web/tests/forms-person-assignment.spec.cjs --reporter=line --workers=1
```

- CI runs the DB checks and the browser spec on Supabase, and the browser spec again on the Aurora-shaped stack (`off-supabase` job).
- To run the DB checks on that stack (`node scripts/portability/aurora-stack.cjs up`), use its env plus `MEMBER_JWT_SECRET=<FORGE2_JWT_SECRET> MEMBER_JWT_ROLE=forge2_authenticated`, since it has no `/auth/v1` sign-in.
- Before this PR, all three suites passed locally on both an isolated Supabase stack and the Aurora-shaped stack.

- **Unit (12):**
  - parsing pasted numbers;
  - key matching identical to `employeeNumberKey`;
  - sorting numbers into assignable / unknown / ambiguous / inactive / outside scope / already assigned / repeated;
  - scope, scope filter, due dates, overdue and ordering.
- **DB (7):**
  - anonymous callers are denied;
  - a member reads only their own;
  - members cannot write;
  - one open assignment per person and form;
  - status timestamps;
  - re-assigning after completion, and the link cleared on delete;
  - a 320-number lookup in chunks of 150.
- **Browser (4):**
  - assign by pasted numbers, with 200 unknown numbers, a terminated person and a repeat, then re-assigning is reported;
  - the assignee fills it from Assigned to me and the assignment completes;
  - a kiosk employee completes theirs at the kiosk;
  - cancel.
