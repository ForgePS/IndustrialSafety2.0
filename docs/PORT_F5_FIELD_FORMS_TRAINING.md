# Field slice F5: Forms and training

The fifth slice of the Field app ([PORT_FIELD_APP_PLAN.md](PORT_FIELD_APP_PLAN.md)). It replaces 1.0's field forms (`/forms`, `/forms/[formId]`) and training (`/training`, `/training/[assignmentId]`) screens (`legacy/forge-platform/apps/field-web`). It builds on the Field app frame from F1 ([PORT_F1_FIELD_SHELL.md](PORT_F1_FIELD_SHELL.md)).

There is no new table, permission or migration. The screens call the full site's form code (slice 9, [PORT_S9_FORMS.md](PORT_S9_FORMS.md); assignments, [FORMS_PERSON_ASSIGNMENT.md](FORMS_PERSON_ASSIGNMENT.md)) and My Training code (slices 3 and 6, [PORT_S3_TRAINING_LMS.md](PORT_S3_TRAINING_LMS.md), [PORT_S6_TRAINING_GAPS.md](PORT_S6_TRAINING_GAPS.md)). They check the same permissions and scope.

## Screens

| 1.0 field route | 2.0 Field route | What it does |
| --- | --- | --- |
| `/forms` | `/field/forms` | Assigned to me, my drafts, every form I may fill, sent lately |
| `/forms/[formId]` | `/field/forms/<form>` | Fill out the latest published version; `?assignment=` fills an assignment |
| (draft and result in the runner) | `/field/forms/submissions/<id>` | My draft, to finish; or what was sent, read-only |
| `/training` | `/field/training` | My assignments: overdue, to do, completed |
| `/training/[assignmentId]` | `/field/training/<assignment>` | The course player: sections, materials, quiz |

## Forms

- **Who:** the company has Forms and the person has `forms.submit`, as for the Forms quick action in F1. Otherwise the screen says it isn't available.
- **`/field/forms`:**
  - **Assigned to me:** open assignments made to the person's employee record (`listMyFormAssignments`), with the due date, Overdue, and Draft started. A draft started on an assignment opens the draft.
  - **My drafts:** the person's own drafts, newest first. Drafts that belong to an assignment are shown on the assignment instead.
  - **Forms:** active, published forms, grouped by category and searchable by title, category or description.
    - With a location chosen at the top of the Field app, the list shows forms for that location plus forms for any location, as 1.0 did (`formMatchesLocation`).
    - "All my locations" shows every form.
  - **Sent lately:** the person's last ten sent submissions, with their status.
  - If the person's sign-in isn't linked to an employee record, a note says why no assigned forms show.
- **Filling** (`/field/forms/<form>`):
  - It uses the full site's renderer, so every slice 9 field type works the same way:
    - conditions;
    - Yes / No / N/A with the required note on No;
    - the drawn signature;
    - supervisor and EHS Director signatures, which are signed later;
    - up to 5 photos per question, from the camera or files;
    - location;
    - the employee number, which links the submission to that person.
  - **Location:** the location chosen in the Field app is filled in when the form may be placed there (`formPlacementOptions`, as on the full site). Division starts empty.
  - **Assignment:** `?assignment=` shows who assigned it, the due date and the note. Submitting completes it. A closed assignment says so, and the form can still be filled on its own.
  - **Save draft** and **Submit** call the full site's `saveFormSubmission`, so the checks, status, subject person, signatures, assignment completion, EHS Director notice, history and audit are the same.
    - A refused answer is marked and scrolled into view.
    - Saving a new form opens its submission page.
- **Kept on the phone (autosave):**
  - Every change is written to the phone's local storage a moment after typing stops. The key is per company, person and form, or per submission for a saved draft, so two people on one phone never share answers.
  - Reopening the form brings the answers back, says so, and offers **Start over**.
  - The phone's copy keeps the submission id the form was opened with, so photos already uploaded still belong to it.
  - It is dropped once saved, after 14 days, or when the saved draft on the server is newer.
  - A saved draft that hasn't been changed on the phone isn't copied there.
  - The questions appear once the phone's copy has been checked, so the renderer starts from the restored answers. Changes that leave the answers the same aren't counted as typing: the signature pad clears itself when it is drawn or resized.
  - 1.0 kept field drafts in local storage too (`saveFormDraft`). 1.0 preferred whichever copy had more answers; 2.0 prefers the newer one.
- **A submission** (`/field/forms/submissions/<id>`):
  - **The person's own draft** opens in the filler to finish.
  - **Anything else** is shown read-only:
    - number and status;
    - which signatures are still missing;
    - the answers;
    - a link to the full site for signing, printing, editing and history.
  - **Who can open it:** the person who can edit it, or anyone with `forms.view` whose scope covers it, as on the full site. Otherwise 404.
- **Form QR codes and linked forms:** a form QR code, and a form linked to an equipment or location code, open the scan menu (slice 10). In the Field app, F2's `fieldScanActions` now sends their **Fill out** actions to `/field/forms/<form>` through `fieldFormHrefFor`. This needs the Forms module and `forms.submit`; without them the action keeps the full-site link. `fieldFormHrefFor` maps the full site's form links (`/forms/fill/<id>`, `/forms/submissions/<id>/edit`) to these screens.

### Ready for offline (F7)

F7 queues form saves. F5 leaves two things in place for that:

- **One plain request:** each save is `buildFieldFormSave`'s object, the exact input of `saveFormSubmission`. It holds only data and carries the submission id chosen on the phone.
- **Saving the same new submission twice stores it once:** `saveFormSubmission` now handles a new submission whose id already exists (a lost response, or a queue resending).
  - If the existing row is the sender's draft of the same form, the save updates it.
  - If it was already sent, nothing changes, and the reply is the same as for the first send.
  - Anyone else's row with that id is refused.
  - The database refuses a second row with the same id; the DB test checks this.

## Training

- **Who:** the company has My Training and the person has `my_training.view`. Their sign-in must be linked to an employee record; if not, the screen says so.
- **`/field/training`:**
  - **Overdue** first, then **To do** by due date (undated last), then the last 20 completed.
  - Each row shows the status, due date, length and course code.
  - Exempt and cancelled assignments aren't listed.
  - Certifications and expiry dates stay on Me (F1).
- **The course** (`/field/training/<assignment>`):
  - The full site's course player, in the Field frame:
    - sections, with Mark Section Complete;
    - materials (video, PDF, images), each opened by a short-lived link;
    - the acknowledgement;
    - the quiz and its review.
  - It uses the My Training actions, which check that the assignment belongs to the signed-in person.
  - Someone else's assignment is 404.
  - The certificate link opens the full site's certificate page.

## Changes to F1 and F2

- Home's **Forms** quick action opens `/field/forms`. **My training** opens `/field/training`, and now also needs `my_training.view`.
- **My Work:**
  - A form opens `/field/forms/<form>?assignment=<id>`, or its draft at `/field/forms/submissions/<id>`.
  - Training opens `/field/training/<id>`.
- **Me:** Training's "Assigned to me" opens `/field/training`.
- **Scan menu (F2):** in the Field app, **Fill out** actions open `/field/forms/<form>`.

## Changes from 1.0

- **One renderer:** 1.0's field app had its own form runner beside the desktop's. F5 uses the full site's, so a form fills the same on both and gives the same record.
- **Published versions:** the field fills the latest published version, pinned on the submission, as on the full site. 1.0 used the live definition.
- **Assigned forms** are slice 9's assignments to people by employee number. 1.0 listed forms by location only.
- **Training** uses the 2.0 LMS course player. It has the same sections, materials, quiz and acknowledgement as the full site and the kiosk.

## Not yet

- **Offline:** filling and queueing with no signal, and caching forms for offline, are F7. What's here is kept on the phone but needs a connection to save.
- **Signing on the phone:** signing as supervisor or EHS Director, and sending sign links, stay on the full site. A signer reached by a sign link already gets the phone-friendly `/sign/<token>` page.
- **Division default:** the Field app has no division preference (see F1), so division starts empty.

## Code

- **Rules:** `apps/web/src/lib/forgeFieldFormsRules.ts`, which is pure:
  - paths and the full-site link mapping;
  - search, the location filter and categories;
  - the save request;
  - the phone's copy;
  - training groups.
- **Server:** `apps/web/src/lib/forgeFieldForms.ts`, which loads the forms screen and says whether forms and training are available.
- **Pages:** `apps/web/src/app/field/forms/` (list, `[id]` fill, `submissions/[id]`) and `apps/web/src/app/field/training/` (list, `[id]` course).
- **Components:** `apps/web/src/components/field/FieldFormFiller.tsx` (renderer, phone copy, Save draft / Submit) and `FieldUnavailable.tsx`.
- **Full site:** `apps/web/src/app/(back)/forms/submissionActions.ts`, where a resent new submission is not stored twice.
- **F1 / F2:** `forgeFieldRules.ts` (quick actions, and form actions in `fieldScanActions`), `forgeField.ts` (My Work links) and `field/me/page.tsx`.

## Tests

```bash
node --experimental-strip-types --test apps/web/tests/field-f5-rules.test.cjs
node apps/web/tests/field-f5-forms-training-db.cjs
SMOKE_BASE_URL=http://localhost:3000 npx playwright test apps/web/tests/field-f5-forms-training.spec.cjs --reporter=line --workers=1
```

| File | What |
| --- | --- |
| `tests/field-f5-rules.test.cjs` | Paths and the full-site link mapping; search; the location filter; categories; the save request surviving a queue; scanned form actions; the phone copy's key, reading, expiry and server-newer rule; empty forms; the default location; training groups; F1's links. |
| `tests/field-f5-forms-training-db.cjs` | Anonymous callers and members get no submissions directly and can't write them. A resent submission id is refused. Published versions can't change. Members can't record training progress, attempts or completions, or complete their own assignment. The employee role and the standard-user template have `field.access`, `forms.submit`, `forms.view` and `my_training.view`. |
| `tests/field-f5-forms-training.spec.cjs` | As the employee on an iPhone: Home's links; search. Filling a form: kept across a reload, the Field location filled in, No without a note refused, the conditional question, signature and employee number, then Needs signature, with the record checked in the database. An assigned form: draft, My Work opens the draft, submit completes the assignment. A missing submission is 404. Training: overdue in the list and in My Work, section and quiz completed, then listed as Completed. Someone else's assignment is 404. On a tablet: the rail layout. With `forms.submit` denied: Forms is unavailable and its quick action is gone. |
