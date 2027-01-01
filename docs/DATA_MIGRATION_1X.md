# Copying a company's data from Forge 1.0 into 2.0

Phase 4 of [CONSOLIDATION_1X_INTO_2X_PLAN.md](CONSOLIDATION_1X_INTO_2X_PLAN.md). One 1.0 company (tenant) is copied into one 2.0 company (organization), then switched to 2.0 one module at a time.

Covered so far: **structure** (sites, divisions, departments, positions), **users**, **personnel**, **incidents** (with their files), **OSHA** (cases and Form 300A), **corrective actions** and **forms** (with their submissions, and the photos 1.0 kept inside both), **safety supplies**, **training** (courses, assignments, completions and certificates), **equipment** (as 2.0 assets), **LOTO** (procedures, with their energy sources, steps and photos) and **scan** (QR codes, their scan log, equipment status changes made from a scan, and issue reports). Other modules come later.

## The tool

`scripts/legacy-migration/migrate-tenant.cjs` (Node 22, psql):

```
node --experimental-strip-types scripts/legacy-migration/migrate-tenant.cjs <command> --tenant <1.0 tenant id> --org <2.0 organization id> [options]
```

| Command | What it does | Writes to 2.0 |
|---|---|---|
| `inventory` | Counts the 1.0 records and writes a draft mapping file to review | No |
| `plan` | Works out the copy: a report (`.json`) and the exact SQL `apply` would run (`.sql`) | No |
| `apply --operator <name>` | Runs that SQL in one transaction. If anything fails, nothing is copied and a failed run is recorded. Run again, it adds what is new in 1.0 and [brings 1.0 edits into records copied earlier](#catching-up-changed-records) | Yes |
| `rehearse --operator <name>` | Runs `apply`'s SQL for real and rolls it back | No |
| `verify --operator <name>` | Checks that nothing is left to copy or bring up to date, every copied record still exists in 2.0, and nothing else changed in 1.0 since | A run row |
| `switch --module <m> --operator <name>` | Records that module as moved to 2.0. Only allowed straight after a successful verify | A cutover row |

Connections:
- **1.0** is read through `FORGE_1X_DATABASE_URL` or `FORGE_1X_DATABASE_SECRET_ARN`, and only read. The tool reads as the company being copied (`app.current_tenant_id`), so a plain read-only login is enough: 1.0's row level security shows it that company and nothing else.
- **2.0** is written through `FORGE_2X_DATABASE_URL` or `FORGE_2X_DATABASE_SECRET_ARN` (`SUPABASE_DB_URL` still works), or the local Supabase container when none is set.
- **`FORGE_2X_LAYOUT`** says where 2.0's tables are: `supabase` (the default: `public.*` and `auth.users`) or `aurora` (`forge2.*` and `forge2_auth.users`, inside 1.0's Aurora).
- **Photo storage** (`--evidence-store` or `FORGE_2X_EVIDENCE_STORE`): where `apply` uploads the photos 1.0 kept inside records, 2.0's `forge-evidence` storage. `s3://<2.0 bucket>/<2.0 key prefix>` on Aurora (when unset, 2.0's own `FORGE_S3_BUCKET` and `FORGE_S3_KEY_PREFIX` give it), `supabase` for a Supabase-hosted 2.0 (`SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY`), or a local folder for a trial. `apply` refuses to start when there are photos to upload and none is set. `verify` checks each uploaded photo is there when one is set, and otherwise says it didn't check.

See [Running it on Aurora](#running-it-on-aurora) for the secrets and the rest.

Output goes to `.legacy-migration/` (git-ignored), or `--out <dir>`, which may be an `s3://bucket/prefix/` location. `--map` may be one too. **It holds personal data**: the SQL and reports contain names, dates of birth, addresses and injury details. Keep it on the operator's machine, don't attach it to tickets or chats, and delete it once the company is switched.

## Procedure for one company

1. **Make the 2.0 company** in Creator, with its time zone. Times in 1.0 without an offset are read in that zone (or the 1.0 tenant's when the 2.0 company has none).
2. **Inventory.** `inventory` writes `.legacy-migration/<tenant>-map.json`. It won't overwrite a file that's already there.
3. **Review the mapping file** (below). Every OSHA division needs a location; `plan` refuses a file with a mistake in it and lists each one.
4. **Plan.** Read the counts and the notes in the report. Notes say what was changed or left out and why (for example "No severity in 1.0; set to Minor. Review it.").
5. **Apply.** Running it again later copies only what isn't copied yet, and brings across what changed in 1.0 since ([Catching up changed records](#catching-up-changed-records)), so it can be re-run after fixing 1.0 data or the mapping. The counts list files, photos, certificates and training_people on their own lines: files are switched with `incidents`, photos with `corrective_actions`, `forms` and `sanitation`, certificates and training_people (people 1.0 knows only from training records) with `training`.
6. **Spot-check in 2.0.** A few people, incidents, OSHA logs, corrective actions, form submissions, supply rooms and QR codes, side by side with 1.0. Fix anything a note asked you to review.
7. **Verify.** It must pass before anything is switched.
8. **Switch** each module (`structure`, `users`, `personnel`, `incidents`, `osha`, `corrective_actions`, `forms`, `supplies`, `training`, `equipment`, `loto`, `scan`, `discipline`, `sanitation`, `printing`, `calendar`, `workers_comp`, `inspections`, `observations`, `jsas`, `fleet`, `dot`, `documents`, `emergency_alerts`, `messaging`, `help_desk`, `tasks`, `forklifts`, `cranes`, `machines`, `hot_work`, `confined_space`, `heights`, `electrical`, `chemicals`, `warehouse`, `manufacturing`, `contractors`, `process_safety`, `environmental`, `emergency_response`), after checking it with the company. Then point the company's users at 2.0 for that module. For `scan`, that means 1.0 sending its sticker links (`/scan/<token>`) to 2.0's `/v2/scan/<token>`: see [Scan](#what-happens-to-the-data).

Between apply and switch, the company should stop entering data in 1.0 for those modules. If they don't, verify reports each record changed in 1.0 after it was copied. For most records it goes by 1.0's last-changed time. For users it compares their access and roles, and for Form 300A the details, because those can change without that time moving. Running `apply` again brings the changes across for the records listed in the next section. **Everything else is copied once**: bring such a change across in 2.0 by hand, then run `verify --accept-changed yes`.

### Catching up changed records

A company that keeps working in 1.0 after its copy is caught up by running `plan`, `rehearse`, `apply` and `verify` again right before its switch. `apply` then updates these records as well as adding new ones:

| 1.0 record | What follows 1.0 |
|---|---|
| `industrial_personnel` | Every field the copy fills, the restricted details (date of birth, sex, address) and the first two emergency contacts |
| `industrial_departments` | Name, site, division, contact person and status. 2.0 has no contact email for a department, so a change to only that updates the link's snapshot |
| `industrial_incidents` | The incident and its people |
| `industrial_osha_cases` | Open cases. See *Locked records* below |
| `industrial_training_sources` | The course |
| `industrial_training_assignment_assignees` | Its status (2.0 keeps the score and date on the completion). A copied completion doesn't complete its assignment in 2.0, so this has to come across |
| `industrial_training_records` | The completion, where 2.0 allows it. Certificate files are rows of their own (`forge_documents`), which every `apply` adds anyway |
| `industrial_form_definitions` | The form. Changed fields are published as the next version; earlier submissions keep theirs |
| `industrial_loto_procedures` | Draft procedures, with their energy sources, steps and photos. See *Locked records* below |

It goes field by field, comparing 1.0 as it was copied (the link's `snapshot`), 1.0 now and 2.0 now:

- **Changed in 1.0, and 2.0 still has what the copy wrote**: the 1.0 value is written.
- **Changed in 1.0 and in 2.0**: 2.0's value stays, and the record *needs a decision*. Its other changes still come across.
- **Not changed in 1.0**: never touched, whatever 2.0 has.
- **The module is switched to 2.0**: never touched. 2.0 is the one in use, and a later verify names the records 1.0 changed.

The link's snapshot and time move on in the same transaction, once nothing on the record waits, so a second run changes nothing. An edit somebody makes in 2.0 while `apply` runs is kept: each update only happens while 2.0 still has the value the plan read.

`plan` and `rehearse` print the counts for each module under *to update* and *to decide*, and for each 1.0 table the names of the changed fields and how many records each is on. No values are printed. `verify` fails while anything is left to update, and while a record needs a decision.

**Settling a decision.** Either make 2.0 say the same as 1.0 in 2.0 itself, or put the record in the mapping file's `catchUp`:

```json
"catchUp": {
  "locked": { "osha": "report", "loto": "report" },
  "records": { "industrial_personnel:<1.0 id>": "2x" }
}
```

- **records**: `2x` keeps what 2.0 has, `1x` takes 1.0's.
- `verify --accept-changed yes` also accepts the records waiting for a decision, as they are, all at once. It doesn't accept changes `apply` would bring across.

**Locked records.** An OSHA case or a LOTO procedure can be a document somebody relies on, so these aren't changed without a say-so:

| | By default | With `catchUp.locked` set to `follow` | Never changed by the copy |
|---|---|---|---|
| **OSHA** | An open case follows 1.0. One closed in 2.0, or deleted in 1.0 since, is only reported | Those follow 1.0 too (a deleted one is voided) | A voided case, one on a location and year whose Form 300A is certified in 2.0, one that moved to another log, and a changed injury year |
| **LOTO** | A draft follows 1.0. One in review, approved or retired is only reported | Those follow 1.0 too, with 1.0's status and approval | One with lockouts in 2.0, one deleted in 1.0 since, and one whose equipment or number changed |

Recommended: read the report first, then set `follow` for the final catch-up of a company that has only worked in 1.0. Until the module is switched, 1.0's approval is the one in force and it covers 1.0's text, so the copy in 2.0 should be that text. `follow` still never overwrites a field that was edited in 2.0. Settle the last column by hand in 2.0, then mark those records `2x`.

**What isn't caught up.** Other tables are still reported by `verify` and brought across by hand. So are a changed due date or title on a training assignment (1.0 keeps them on the assignment, not on the employee's row, which is all `verify` looks at), and a LOTO procedure's history of returned reviews. Fields the copy has no place for in 2.0 (a CPR or first aid certificate id on a person, for example) are only kept in the link's snapshot.

One 1.0 company pairs with one 2.0 company. The database refuses a run that pairs either with a different one.

## Company-specific setup

Things a company needs in 2.0 that the copy tool doesn't bring across. Do them once the company's personnel are switched, since each one depends on employee numbers being in 2.0.

### Producers Rice Mill (PRM): LOTO policy acknowledgment

In 2.0, PRM's employees sign the Lockout/Tagout Disciplinary Policy (PRM-EHS-900-11) at the employee kiosk, and the signed copy goes to Form Submissions and to the employee's personnel profile. Until PRM moves, they sign the same form in 1.0. Those signatures are brought across at the move, so nobody signs twice.

**While PRM is on 1.0**

1. **Add the form to 1.0.** In 1.0's **Forms**, under **Import forms**, choose **Upload form file** and upload [forms/loto-disciplinary-policy-acknowledgment-1x.json](forms/loto-disciplinary-policy-acknowledgment-1x.json). Leave the title blank. The form shows in the forms list as active.
2. **Have each employee sign it.** Someone with Forms access opens **Fill out**, picks the form and enters the employee's employee number. The employee then reads the policy, checks the agreement box, prints their name and signs. The employee number links the submission to the employee's 1.0 profile.
3. **Supervisor signature.** Each submission waits for the supervisor. The supervisor signs it in 1.0, or uses **Send link to Supervisor** to sign it from a link.

Don't change the form's fields in 1.0 once employees have started signing. 2.0 brings it across as version 1, and the signatures go with it.

**At the move.** Do this after PRM's personnel are switched: 2.0 links each signature to the employee by employee number, so the employees must already be in 2.0.

1. **Check the kiosk migration is applied** (`20261211100000_forms_kiosk_acknowledgments.sql`): `forge_form_templates` has a `kiosk_enabled` column.
2. **Export the form and its signatures from 1.0.** This is a read-only query against 1.0's database, with `:tenant` set to PRM's 1.0 tenant id:

   ```sql
   with f as (
     select * from industrial_form_definitions
     where tenant_id = :'tenant' and title = 'Lockout/Tagout Disciplinary Policy Acknowledgment (PRM-EHS-900-11)'
   )
   select jsonb_build_object(
     'formTemplates', (select coalesce(jsonb_agg(to_jsonb(f)), '[]') from f),
     'formSubmissions', (select coalesce(jsonb_agg(to_jsonb(s)), '[]') from industrial_form_submissions s join f on f.id = s.form_definition_id)
   );
   ```

   Save the result as a `.json` file. **It holds personal data** (names, employee numbers and signatures), so handle it like the copy tool's output.
3. **Import it into 2.0.** In **Forms → Import** (`/forms/import`), run a dry run first. It should show 1 form and every submission, with 0 **Without a form** and 0 **Employee not found**.
   - **Without a form** counts submissions whose form isn't in the file. They would be skipped.
   - **Employee not found** counts submissions whose 1.0 employee number matches no person in PRM's 2.0 personnel (archived people aren't matched; people who have left or are inactive are, so their 1.0 signature stays on their file). They would be imported but not linked to an employee, so the kiosk wouldn't count them. **Problems** names each one with its 1.0 id and the number. Numbers are matched the way the kiosk sign-in matches them, so "EMP-0042", "emp 42" and "42" are the same number.

   If **Employee not found** isn't 0, add or fix those people in **Personnel**, then run the dry run again. Import only when it shows 0: a later import skips submissions it already imported, so it won't link them afterwards. Then **Import**.
4. **Confirm every signature reached its employee.** The import's count should already be 0; this lists any that slipped through:

   ```sql
   select s.submission_number, s.answers->>'employeenumber' as employee_number, s.title
   from forge_form_submissions s
   join forge_form_templates t on t.id = s.template_id
   where t.organization_id = :'org' and t.title = 'Lockout/Tagout Disciplinary Policy Acknowledgment (PRM-EHS-900-11)'
     and s.source_system = 'forge_1x' and s.subject_personnel_id is null;
   ```

   Expect no rows. For each row, find the person in 2.0, then open the submission in **Form Submissions**, choose **Edit**, enter their employee number and save. Saving links it to that person. **Edit links active employees only** (the fill page looks people up with `findSubjectPersonnel`). For someone who has left or is inactive, the import is the only way their signature gets linked, which is another reason to get the dry run to 0 first.
5. **Offer it on the kiosk.** Open the imported form in **Forms**, tick **Offer on the employee kiosk** and **Save draft**. Don't publish a new version: that would ask every employee to sign again.
6. **Make a kiosk link** in **Training → Kiosk** (one per break room or tablet), and give PRM the link. It's shown once.
7. **Try it.** An employee who signed in 1.0 sees the policy as **Signed** with the 1.0 date, and their signed copy is on their profile under **Forms & Acknowledgments**. An employee who hasn't signed sees **Not signed yet**, and their kiosk submission waits for a supervisor signature. Every signature, from 1.0 and from the kiosk, is listed in **Lockout / Tagout → Policy Acknowledgments** (`/loto/acknowledgments`), which filters by location and date signed and prints.
8. **Paper copies.** 2.0 has no place to attach a document to a personnel profile. Employees who signed only on paper need to sign at the kiosk to have it on file in 2.0. Otherwise keep the paper copies on file at PRM.

If PRM never used the form in 1.0, skip steps 2 to 5 and create it in 2.0 from [forms/loto-disciplinary-policy-acknowledgment.json](forms/loto-disciplinary-policy-acknowledgment.json) instead: in **Forms → New form**, with the same fields, tick **Offer on the employee kiosk** and **Publish**.

## The mapping file

```json
{
  "sourceTenantId": "…",
  "organizationId": "…",
  "sites": { "<1.0 site id>": "<2.0 location id>" , "<1.0 site id>": null },
  "oshaDivisions": { "Milling": "site:<1.0 site id>", "Shipping": "new", "Office": "<2.0 location id>" },
  "roles": { "tenant_admin": "company-administrator", "worker": "employee" },
  "defaultRole": "employee",
  "oshaUnplaced": { "pending": "skip", "recordable": "skip", "notRecordable": "skip" },
  "scanUnplaced": "wait",
  "alertSignFeeds": "wait",
  "scanForms": { "<1.0 QR id>": "<1.0 form id>" },
  "autoSignatures": ["<1.0 form id>"],
  "firebaseFiles": { "business": "business-…", "files": { "tenants/<1.0 tenant id>/…": { "size": 12345, "contentType": "application/pdf" } } },
  "scanEmployeeReturnToService": false,
  "equipmentTypes": { "Forklift": "forklift", "Pump": "equipment" }
}
```

- **sites**: an existing 2.0 location, or `null` to create a location from the site. The draft matches by site key against location code, then by name. When it can't match, it creates a new location.
- **oshaDivisions**: 1.0 keeps an OSHA 300 log (and a 300A) per *division*; 2.0 keeps them per *location*. Each division maps to a 2.0 location id, `site:<1.0 site id>` (the location that site becomes), or `new` (a location named after the division). The draft picks a location or site with the same name, otherwise `new`. A case with no division goes on its site's location; one with neither is placed as described under [OSHA cases](#what-happens-to-the-data).
- **oshaUnplaced** (optional): where OSHA cases go that nothing in 1.0 places, by recordability (`pending`, `recordable`, `notRecordable`): `skip` (the default), a 2.0 location id, or `site:<1.0 site id>`. The draft sets all three to `skip`. Choosing a location is the company's decision: those cases join that location's OSHA 300 log. A skipped pending (undecided) draft is left out by design: its incident is still copied, and the OSHA decision can be made from it in 2.0. A skipped **recordable** case is never dropped quietly: plan and verify print it under *NEEDS A DECISION*, and `switch --module osha` is refused until `oshaUnplaced.recordable` names a location and `apply` and `verify` have run again. After changing the setting, `apply` again copies just those cases.
- **alertSignFeeds** (optional, default `wait`): 1.0 has a web address that digital signs read alerts from, and 2.0 has none yet. `wait` blocks switching `emergency_alerts` while one is on. `leave` says the company knows its signs won't show alerts sent from 2.0.
- **scanUnplaced** (optional, default `wait`): what happens to an active 1.0 QR code (one with a sticker that still scans) that 2.0 has no place for yet. That's a QR on equipment, a vehicle or a LOTO procedure that wasn't copied, or on something 2.0 has no QR code for, such as a supply kit. The choices:
  - `wait`: not copied. Plan and verify print it under *NEEDS A DECISION*, and `switch --module scan` is refused. Copying what it points at first, then `apply` again, copies it.
  - `leave`: not copied, with a note. Its sticker stops working when scan is switched. DVIR stickers and sanitation labels whose record isn't copied follow this setting too.
  - `location`: copied as a scan-menu QR on the location of its site (the QR's, or its target's), with a note. Its sticker then opens that location's menu: report an issue and history, but not the equipment's own actions.
- **autoSignatures** (optional): 1.0 form ids whose automatic EHS Director signature (1.0's "auto-apply my signature") is turned on in 2.0 too, for the same director's 2.0 login. 1.0 trusted that setting only when its audit log showed the director turning it on, and the copy can't read 1.0's audit log, so the company confirms each form here. A form that signs automatically in 1.0 and isn't listed gets a note and waits for signatures in 2.0. People's 1.0 saved signatures (PNG or JPEG) are copied to their 2.0 login either way; 2.0 signs with the director's only while they hold forms.sign_director for the whole company.
- **firebaseFiles** (optional): for a company 1.0 imported from Firebase. Some driver files on 1.0's roster and DQFs are only links to that old Firebase storage, but 1.0's import also put the files in 1.0's document storage, at the same path under `tenants/<1.0 tenant id>/` with the company's Firebase id (`business`) replaced by its 1.0 id. List each stored object here by its key, with the size and type S3 gives (the copy can't look in 1.0's storage itself). A link whose file is listed is recorded where 1.0 stored it; any other is noted. Links on titled safety records and lockouts are read the same way, and a workers' comp file 1.0 recorded no size for needs its size and type here too.
- **catchUp** (optional): what to do with copied records that changed in 1.0 since and can't simply be updated. See [Catching up changed records](#catching-up-changed-records).
- **scanForms** (optional): puts a sticker on a form, by 1.0 QR id and 1.0 form id, when what it opens in 1.0 has no place in 2.0 (a document). In 2.0 it opens that form for anyone who enters an employee number. This is the company's decision, because the sticker then does something else than in 1.0.

  This is the company's decision. Inactive and lost QRs 2.0 has no place for are only noted, under `wait` and `leave`.
- **scanEmployeeReturnToService** (optional, default `false`): 1.0 let anyone who entered a valid employee number return equipment to service. 2.0 makes that a setting on each QR, off by default. `true` keeps 1.0's behaviour on every copied QR that allows return to service. This is the company's decision too.
- **equipmentTypes** (optional): each 1.0 equipment type, as written, to a 2.0 asset type: `equipment`, `forklift`, `crane`, `machine`, `tool`, `ppe`, `safety_device`, `facility_system`, `vehicle_equipment`, `technology` or `other`. A type not listed becomes `equipment`. The draft lists every type 1.0 has, with a type suggested from its name (forklift, crane, conveyor, extinguisher and so on); check them. A forklift, crane or machine is also enrolled in that 2.0 program (its inspections) from the asset, by hand, and gets a note saying so.
- **roles**: 1.0 role codes to 2.0 tenant roles (`company-owner`, `company-administrator`, `location-administrator`, `supervisor`, `employee`, `read-only`). The draft guesses from the code's name; check it. Users without a mapped role get `defaultRole`.

## What happens to the data

**Structure.** Site names have extra spaces collapsed; code, address and active status are kept. Divisions come from the company's division list and from every division a department, person or record names. Archived departments and positions are copied inactive. Departments with the same name at the same location become one 2.0 department, and positions with the same name in one department become one position (1.0 often has these repeats). Each 1.0 record still keeps its own link, so several can point at one 2.0 department, position or location; the mapping file can also point two 1.0 sites at one location.

**Users.** Only users who can sign in to 2.0: an active membership in the company and a Cognito identity. Their Cognito login is linked (`forge_identity_link_user`), so they sign in to 2.0 as before. Users who never signed in, or whose access is suspended, revoked or expired, are left out with a note.

**Personnel.** Names are split from the display name when 1.0 didn't store them separately ("Lee, Pat" too). Date of birth, sex and home address go into the restricted `forge_personnel_sensitive` table, and the first two emergency contacts are copied. A person's email is their own, else 1.0's company email for them, unless two or more people have that one: then it's the company's shared address (`info@…`), and their email is left blank. Supervisors known only by name are matched when exactly one employee has that name. Two active people can't share an employee number in 2.0 (EMP-0042 and 42 count as the same), so the second is copied without it, with a note. 2.0 also requires a person's position to belong to their department. 1.0 didn't, so a person whose position is in another department is copied without the position, with a note to set it in 2.0.

**Emergency text consents.** So 2.0 texts the people 1.0 texts: each signed 1.0 consent record (`industrial_personnel_sms_consents`) is copied to `forge_sms_consents` with its number, wording, version, signature and who recorded it (method `forge_1x`, its note saying how 1.0 got it). Then, where 1.0's state differs from where that leaves 2.0, one more row says what 1.0 does now: signed up (`sms_authorized_at`) at the number now on the record, including people signed up before 1.0 kept signed records, or opted out (`sms_opted_out_at`). A consent signed or stopped in 2.0 after 1.0's last change is left as it is. People signed up in 1.0 whose number isn't a valid mobile number are noted, not signed up.

**Incidents.** 1.0 kept most fields in the record's payload, sometimes as JSON text encoded more than once, with field names that differ between the app and spreadsheet imports; all of these are read. 1.0 had no incident numbers. They're given in the order incidents happened, per year (`INC-2025-000001`), and 2.0's numbering continues after them. 1.0 "closed" stays closed, "in workflow" becomes approved, and everything else submitted. Witnesses, the reporter and people not on file are kept as named people on the incident. Archived (deleted) incidents aren't copied. Copied incidents don't raise "incident submitted" events, so AI Watch and notifications don't fire for old records.

**Medical refusals.** A 1.0 medical refusal becomes a 2.0 **Medical Refusal** incident, with its Medical Evaluation / Treatment Refusal Acknowledgment in `forge_incidents.medical_refusal`, read by 2.0's own rules (`apps/web/src/lib/forgeMedicalRefusalRules.ts`): the confirmations, services offered, decision, comments, witness and both signatures. 1.0 saved signatures as JPEG images, which 2.0 keeps as they are. 1.0 had no patient statement, so it's left empty. A refusal with no form (a spreadsheet import), an incomplete form, or a signature kept as a link instead of a drawn image is copied as it is, with a note (the link isn't copied). A refusal an earlier run copied as Other, before 2.0 had the type, is still to copy: the next `apply` sets its type and form, once, and only while it's still Other with no form, so a change made in 2.0 since is kept.

**Drug & alcohol consent and test.** Each 1.0 incident's drug & alcohol consent forms (`drugAlcoholConsents`, one per employee, mostly post-accident testing; older incidents kept one form as `drugAlcohol`, for the person affected) go to `forge_incidents.drug_alcohol_consents`, read by 2.0's own rules (`apps/web/src/lib/forgeDrugAlcoholConsentRules.ts`): reason, acknowledgments, employee and witness signatures, and the test's status, collection and results. An employee link follows the copied person (kept by name, with a note, when that person wasn't copied); an untouched form is dropped; a signature kept as a link isn't copied, and an incomplete form is copied as it is, with a note. An incident an earlier run copied before 2.0 had these forms is still to copy: the next `apply` adds its forms, once, and only while it still has none.

**Drug/Alcohol incidents.** A 1.0 Drug/Alcohol incident becomes a 2.0 **Drug & Alcohol** incident, with the supervisor's reasonable suspicion observation in `forge_incidents.reasonable_suspicion`, read by 2.0's own rules (`apps/web/src/lib/forgeReasonableSuspicionRules.ts`): observed signs, narrative, DOT coverage, observers and signatures, removal from duty, transportation, employee statement and follow-up. Its consent forms come across as above. An incident with no observation, an incomplete one, or a signature kept as a link is copied as it is, with a note (the link isn't copied). One an earlier run copied as Other is still to copy: the next `apply` sets its type and observation, once, and only while it's still Other with no observation.

**Text blocks on forms.** 1.0 kept a form's text-block wording (its builder's placeholder) in `source_payload`, not in `schema_json`; the copy takes it from there. A form an earlier run copied without that wording is still to copy: the next `apply` publishes its latest version with the wording put back as the next version (published versions never change), fills the working copy, and moves submissions copied from 1.0 onto the new version when it differs only by the wording.

**OSHA cases.** Each goes on the location its division maps to, else its site's location. A case with neither (most often a PENDING recordability draft) is placed, in this order, by:
1. its incident (named by `incidentId`, or by `awsIncidentId` in cases imported from 1.0's AWS era): the location that incident got in 2.0, else the incident's 1.0 site;
2. its employee: the person's 1.0 site (their record, or their department's site), found by the case's person link, else by a name that is exactly one person (as supervisors are matched);
3. its establishment, when the text names exactly one mapped site (by name or site key) or OSHA division, whole or as one part of a path ("Producers Rice Mill / Stuttgart Milling Operations / Packing"). A room name ("5th Floor", "Packing") places nothing, and neither does a text naming two places.

Each placed case gets a note saying how. What's still unplaced follows the mapping file's `oshaUnplaced`. By default pending drafts are skipped with a note (their incidents are copied, so the decision can be made in 2.0), and an unplaced recordable case blocks switching OSHA until it has a location.

1.0 case numbers are kept (`7` becomes `2025-007`); when two cases on one log share a number, the one that happened first keeps it and the other is renumbered after the highest number on that log. Days away and restricted are capped at 180, as OSHA requires. A recordable case missing its outcome or type is copied as pending, to be completed. 2.0 flags privacy only on recordable cases, so a 1.0 privacy case copied as pending gets the name "Privacy Case" instead of the worker's; mark it private when completing it. A case linked to an incident by the incident's imported (Firebase) id is matched as 1.0 matches it, and takes that incident's division when it has none of its own. An archived case is kept as voided, with the reason. Cases with no injury date, or one in the future, aren't copied.

**Form 300A.** From the company's division settings, then the older per-site copies (the first for a location and year wins). A 300A that 1.0 shows as certified is certified again in 2.0, through 2.0's own certification, so the totals are 2.0's count of the copied cases. One missing details 2.0 needs is copied as a draft, with a note.

**Incident files.** 2.0 keeps 1.0's file storage, so files aren't copied: each file 1.0 shows on an incident is recorded as evidence on the 2.0 incident, pointing at the object 1.0 stored (`storage_bucket` `forge-1x-documents`, `storage_path` 1.0's object key). 2.0 only reads those objects; archiving the evidence in 2.0 leaves the object alone. The uploader is kept when they have a 2.0 login. Files 1.0 deleted, never finished uploading or flagged as malware aren't recorded, nor documents from another part of 1.0 that an incident names (1.0 serves only incident attachments from an incident), and neither are attachments older imports kept only by name or link; each gets a note. A file attached in 1.0 after the copy fails verify until `apply` is run again, which records just that file. 2.0 opens these files with the S3 storage driver (`FORGE_STORAGE_PROVIDER=s3`, `apps/web/src/lib/platform/storageS3.ts`), which reads them from `FORGE_1X_DOCUMENT_BUCKET`, 1.0's `S3_DOCUMENT_BUCKET`; with Supabase Storage they are listed but can't be downloaded.

**Corrective actions.** 1.0 wrote these from several places (the manual form, inspection completion, QR issue reports, sanitation, the Firebase import), each with its own words, all read as 1.0's own reports read them:
- **Status:** open words (`OPEN`, `ACTIVE`, which the manual form writes, `SUBMITTED`, `APPROVED` and so on) become open, `IN_PROGRESS` in progress, and cancelled ones canceled. `COMPLETED` (or `CLOSED`, `RESOLVED`, `VERIFIED`), or an unknown status with a completion date, becomes **closed**, dated when 1.0 completed it. 1.0 has no verification step, so copies aren't sent to 2.0's verifiers; the closure note says so and keeps 1.0's close-out notes and who closed it out. Any other status is copied as open, with a note.
- **Severity** comes from 1.0's priority: LOW, MEDIUM, HIGH, CRITICAL, and sanitation's MAJOR (high). Inspection CAPAs have none in 1.0 and become moderate, as 2.0's own inspection CAPAs do. An unknown priority becomes moderate, with a note.
- **Source:** inspection CAPAs show "Inspection in 1.0: <inspection title>". QR issue reports, sanitation and other 1.0 sources are recorded as Other, named the same way, and manual ones as Manual. There's no link to the inspection itself.
- **Owner:** the 1.0 person's 2.0 record, with their login when they have one (reminders and "assigned to me" go by it). When they have no 2.0 record, their name is written into the description. A QR report's person is the one who reported it, so it's recorded as "Reported by", not as the owner.
- **Location** comes from the site, and the **division** from the department.
- **Due date:** the end of the due day, as for 2.0's inspection CAPAs. The required action becomes the action plan, and the finding goes in the description.
- **Numbering** goes in the order the CAPAs were raised (`CA-000001`…), skipping numbers 2.0 already uses, and 2.0's own numbering carries on after them.
- No linked Task is made. 1.0 had none, and the CAPA works without one; its workflow is started the first time it's opened.
- Archived (deleted) CAPAs aren't copied.
- **Photos** 1.0 kept inside the CAPA (inspection and QR report photos, and close-out photos) become photo evidence on the 2.0 CAPA, described as "Photo from Forge 1.0" or "Close-out photo from Forge 1.0". See [Photos](#photos-kept-inside-records) below.
- After the copy, **2.0's hourly reminder sends one overdue notice** for each open copied CAPA that is past due and whose owner has a 2.0 login. Tell the company before switching, or close out stale ones in 1.0 first.
- Corrective actions inside a 1.0 incident's root-cause analysis are part of the incident record in 1.0, not CAPAs, and aren't copied yet.

**Forms.** Copied with the same mapping as 2.0's own import (Forms → Import from 1.0, `apps/web/src/lib/forgeFormImportRules.ts`), so a form comes out the same either way. It reads 1.0's tables directly instead of an export file, which adds what an export doesn't carry:
- **Forms** come over with their fields turned into 2.0 field types. Field ids stay the same, so answers still match. Labels like "Supervisor Signature" become supervisor signature fields.
- Active and archived forms are published as version 1, and each submission is pinned to that version. 1.0 had no versions: a submission showed the form as it is now. Draft forms stay drafts.
- A form 1.0 put on a site gets that site's location. A form with no fields, or one too large for 2.0, isn't copied, with a note.
- Forms built in 1.0 keep their fields in the form. Forms from the Firebase import keep them in the record's payload, which is read too.
- **Already imported:** a form or submission the company brought in earlier through Forms → Import from 1.0 is recognised by its 1.0 id (or Firestore id) and linked, not copied twice. Its submissions are filed under the form 2.0 already has, pinned to its latest version.
- **Submissions** are numbered `FRM-<year>-000001` in the order they were submitted, by the year submitted, skipping numbers 2.0 already uses. 2.0's numbering carries on after them.
- **Status:** 1.0's pending signature stays waiting for a signature, draft stays a draft, and the rest are submitted. Supervisor and EHS Director signatures still missing can be signed in 2.0 as usual.
- **Signatures** carry over in the answers, marked imported, with who signed and when.
- **Location:** a submission takes its site's location, or its form's.
- **Who it's about:** 1.0's own link to the person when it has one. Otherwise the employee number in the answers, matched as 2.0's kiosk and import match it ("EMP-0042" is 42). A number that matches nobody in 2.0 gets a note, and the submission is copied without a person.
- 1.0 didn't record who submitted a form (only a typed name, which stays in the answers), so 2.0 shows no submitter.
- Firebase submissions that name their form by its Firestore id are matched to it. A submission whose form isn't there isn't copied, with a note.
- **Photos** in photo answers become photo evidence on the 2.0 submission, and the answer holds their evidence ids, as 2.0's own photo answers do. See [Photos](#photos-kept-inside-records) below.
- **Not carried over yet:** the policy text 1.0 adds to Producers Rice Mill's MVR consent form by code (`producers-mvr-policy.ts`). It is not part of the form in 1.0, so it has to be added to that form in 2.0 by hand.

**Safety supplies.** The catalog, the supply rooms and what is in them, PPE held by people, the stock history, and the work around it, open or closed: requests, purchase orders and receipts, counts, kits, unit inspections, transfers, signed issues and the settings. Nothing has to be finished in 1.0 first.
- **Categories** match 2.0's built-in ones by code. Others are added.
- **Supply rooms** take their site's location. A room with no site isn't copied, and neither is its stock or history, with a note: 2.0 keeps every room at a location. A room whose code 2.0 already uses is copied as `<code>-1X`.
- **Vendors** keep their number. One whose name 2.0 already has isn't copied.
- **Items** keep their 1.0 number (`SSI-000001`) unless 2.0 already uses it; then it gets a suffix (`SSI-000001-1X-…`), with a note. Vendors do the same. 2.0 tracks lots or serial numbers, not both, and keeps expiry dates on lots. An item that tracked both keeps serial numbers. One that tracked expiry tracks lots too (a serialized one drops expiry). Each change gets a note. Required training is kept for the courses 2.0 finds by code. A maximum below the minimum is left empty. Short name, GL account and cost center go in the notes.
- **Sizes, stock, lots and serialized units** are copied per room. A lot number that appears twice in one room is merged into the first, with the quantities added.
- **PPE assignments:** assigned stays assigned. Returned and lost ones are copied as returned, a lost one with condition and disposition lost. The location comes from the unit, the lot, the person's site or the item's room.
- **Stock history:** each 1.0 transaction becomes a 2.0 movement with its quantities before and after, so the movements and usage reports cover 1.0's history. Counts, scrap, damage and expiry write-offs become adjustments with the 1.0 type as the reason ("Scrap in 1.0: wet").
- **Issues:** each 1.0 issue (an `ISSUE` or `PPE_ISSUE` transaction) becomes a 2.0 issue record with a new `ISS-` number, the recipient's printed name and their signature (an image up to 200 KB; any other is left off, with a note), and its movement points at it.
- **Transfers** keep their number; both sides of the move point at the transfer. One between rooms that weren't both copied isn't copied, with a note (its movements still are).
- **Requests** keep their number and status (1.0's "partially approved" is approved, "ready for pickup" is ready, "under review" is in review), with their lines, custom items and history. A QR request with no supply room goes to the first copied room at its site. The requester's status link keeps working (both versions store the same hash of it). An employee request whose person wasn't copied is kept under their name as a visitor's request, with a note. What 1.0 held for an open request is held in 2.0 too: the line keeps its reserved amount and the stock's reserved goes up to match. A closed request holds nothing. If 1.0's stock showed a different amount reserved than its requests do, there is a note; 1.0's reservation entries in the stock history aren't copied as movements.
- **Purchase orders** keep their number, vendor, totals and status (1.0's "waiting for approval" is a draft, with a note in it; "partial" is partially received), with their lines. One whose vendor or room wasn't copied isn't copied, with a note. **Receipts** keep their number. 1.0 kept no lines on a receipt, so each takes its line from the stock received with it (same order, same room, within a minute) and that movement points at it; one with no match is copied without a line, with a note.
- **Counts** keep their number, type and status (1.0's "pending approval" is submitted) in one room. A line counted in another room, or an item counted twice, is left out with a note. Adjustments 1.0 posted for a count point at it.
- **Kits** keep their number, type and status, with what should be in them. 1.0 didn't record what was actually in a kit, so a ready kit is taken as full and any other as empty. A kit in a room that wasn't copied isn't copied.
- **Unit inspections** are copied for units that were. Anything but a pass is a fail, and a fail without deficiencies says so. Their photos become evidence on the 2.0 inspection, handled like the photos kept inside CAPAs and form answers (see below): a data URL is uploaded, a stored 1.0 file stays where it is.
- **Settings:** negative stock, signatures, training override, count approval, blind counts, PO approval and purchase requests carry over; of 1.0's several expiry warnings, 2.0 uses the earliest (largest) one. If 2.0 already has its own supply settings, those are kept, with a note.
- **Not copied:** recalls, purchase requests, vendor prices and reorder rules. 1.0 had tables for them but no screen that made them, so a company normally has none; any rows found are reported.
- **Audit log:** each entry in 1.0's supply audit log becomes a line of 2.0's supply activity on the copied record it was about (an inspection's goes on its unit), with who did it, when, the reason and the values 1.0 recorded before and after. Entries about requests and transfers aren't copied (a request's history comes as its events, and a transfer is its own record), nor are entries about records that weren't copied; each kind gets one note with the count.
- 2.0's numbering (items, units, vendors, purchase orders, receipts, counts, kits, transfers) carries on after the copied numbers.
- After the copy, **2.0's daily supply reminder** sends one digest of low stock, expiring lots and replacements due to each person who handles them. Copied PPE that is overdue for replacement is in it.

**Photos kept inside records.** 1.0 kept some photos inside the CAPA's or submission's own record rather than as files. Each one becomes a `forge_record_evidence` row on the copied record, of type photo, from 1.0 (`source_system` `forge_1x`, no uploader: 1.0 didn't record one):
- A **data URL** (how 1.0's apps sent photos) is decoded and checked the way 2.0 checks a photo upload: a JPEG, PNG, WebP, GIF or HEIC whose bytes are that image, up to 10 MB. `apply` uploads it to `forge-evidence` at `<org>/<record type>/legacy-1x/<1.0 record id>/<hash of the photo>.<ext>`, before it runs the SQL. The path depends only on the record and the photo, so a failed or repeated apply writes the same object again.
- A **1.0 storage key** (`{ objectKey, sizeBytes }`) or a **stored document** (`{ documentId }`) is recorded where 1.0 keeps it (`forge-1x-documents`), as incident files are, if the key is in the company's own 1.0 storage and the file is complete and not flagged.
- The same photo twice on one record (1.0 copies an inspection photo into the close-out) is copied once. Links to files outside 1.0 (older imports kept only a link), entries with no image, and photos that fail the checks are left out with a note.
- Photos are counted on their own line. A photo added in 1.0 after the copy is copied by the next `apply`, and `verify` fails while one is left. It also fails when an uploaded photo is missing from storage.

**Training.** 1.0 kept training two ways, and both become 2.0 completions of a course by a person:
- **LMS courses** (`industrial_training_sources`) become 2.0 courses, or are matched to a 2.0 course with the same name, with a note. Their content is copied too (below).
- **Assignments**: each person on a 1.0 assignment becomes a 2.0 assignment of the course, with its due date (the day it was due on the company's clock). Completed or passed is completed, in progress or failed (a retry is allowed) is in progress, not started is assigned, and an archived assignment is canceled.
- **Graded completions** keep their date, score, result (passed or failed) and pass mark, are approved, recorded as earned online (so 2.0 won't let the score be edited), and are linked to the person's assignment.
- **Training records** (spreadsheet imports, the Firebase import and manual entries) name their course in words. Each becomes a completion of the 2.0 course with that course code, else that name (spaces and case aside), which is added when 2.0 has none. Completion date, expiry (the day it ends on the company's clock), score, result, instructor, certificate number and notes are kept, approved, as manual entries. A record with no completion date, an expiry before its completion, or a score outside 0 to 100 gets a note; the first isn't copied, the others lose that value. Archived (deleted) records aren't copied.
- **A pass 1.0 kept twice is one completion.** 1.0 wrote each passed course as a graded completion and as a training record. The copy pairs them by the quiz attempt 1.0 stored on both (else the assignment, employee number and attempt number), never by name or date, and links both 1.0 rows to one 2.0 completion: the graded one, with any expiry, instructor, certificate number, notes and certificates from the record. For a paper quiz it is the record, which has the day the quiz was taken. Pairs an earlier `apply` copied as two are merged by the next one: the extra is archived with a reason, not deleted, and its attachments move to the one that stays. A pair where someone already archived either in 2.0 is left alone. Retakes stay separate.
- **Certificates** uploaded on a training record stay where 1.0 stored them: each is a training attachment in 2.0 (`storage_bucket` `forge-1x-documents`) that opens from the record as 2.0's own do. Files 1.0 deleted, never finished, flagged, or of a type 2.0 doesn't keep on training records (PDF and images), documents from another part of 1.0, and any past 2.0's 10 a record aren't recorded, with a note.
- **People** are found by their copied personnel record, else their 1.0 login, else their employee number ("EMP-0042" is 42): first an active 2.0 person with that number, then the copy of the one 1.0 person with it (archived ones included).
- **People known only from training records.** An employee number on a training record that would be copied, with no 1.0 personnel record at all (mostly former employees: orientation, PPE sign-offs, LOTO training), becomes one inactive 2.0 person (`employment_status` `inactive`, not archived). They get the number and the name the records carry (the spreadsheet's `importEmployeeName`), else "Employee <number>". `custom_data` says they came from 1.0 training history only. Their training records, certificates, and any assignments or completions with that number belong to that person. Each person is linked in `forge_legacy_links` as `training_employee_number` / `<number key>`, so `apply` adds them once and `verify` checks they are still there. They are counted on their own line, `training_people`, which `plan`, `apply` and `verify` print, and a note gives the number and each person. Records with no employee number, archived records and records with no completion date add no one and still aren't copied. Anything else for someone with no 2.0 record isn't copied, with a note.
- Quiz attempts, progress, acknowledgements and kiosk links are copied too (below).

**Training content** (part of module `training`, counted on its own line `training_content`; port slice 39a).

- **Versions.** The version 1.0's learners got (the newest published one of a published course) is published in 2.0, so the course can be assigned and taken as soon as it's copied. A newer draft is the draft, and the rest are retired, with 1.0's version numbers. 1.0's course builder made no version; such a course gets version 1. A course 1.0 never published is a draft. A deleted version isn't copied.
- **Passing mark:** 1.0 graded by the assignment. The published and draft versions take the newest active assignment's mark, else the version's, else 70%. Different marks on active assignments are noted.
- **Acknowledgement:** 1.0 asked for one before the quiz, so the published and draft versions do, with the wording of 1.0's kiosk.
- **Sections** keep their text, order, required flag and minutes. A block with no text, which 1.0's player couldn't show either, is noted.
- **Questions** belong to the course in 1.0, so the published version and the draft both get them all: publishing the draft doesn't lose the quiz. Draft questions are copied switched off. So is a deleted question that a quiz attempt used; other deleted ones aren't copied. 2.0 shows up to 6 answers, so with more the correct one and the first 5 others stay. A question with no text, fewer than 2 answers or no valid correct answer isn't copied. All of these are noted. The page reference goes in the explanation.
- **Materials** are read where 1.0 stored them (`forge_training_materials.storage_bucket` `forge-1x-documents`). They keep 1.0's types (Office files, GIF, WebM, QuickTime and Ogg too) and sizes up to 500 MB; uploads to 2.0 keep 2.0's types and 50 MB. Office files download, as 2.0 has no viewer for them. Topic and folder are kept. A material on no course goes with the course of an assignment that pins it, else on the archived course "Training library (Forge 1.0)".
- **What learners see first** is the material 1.0 showed: the ones active assignments pin, else the earliest published. It's the first section, optional when there is a quiz (1.0 didn't make anyone open it) and required when there isn't. Other materials are in the course's library, not shown to learners until someone puts them in a section.
- **Courses that already have content in 2.0** keep it, and 1.0's isn't copied, with a note. When several 1.0 editions became one course, the edition 2.0's course came from (else the newest) gives the content, and the others are noted. Their materials still go in the library.
- **Groups** come with their people; a group 2.0 already has by name gets 1.0's people added. 1.0 only labeled courses with groups, to filter by. In 2.0 a course on a group is one its people must keep current, so the labels aren't copied: a note lists them for the company to decide.
- **After the copy:** a published version is frozen, so parts added to a course in 1.0 later are noted, to add in 2.0. Quiz options 1.0 kept on assignments have no place in 2.0: showing fewer answers, a timer, adaptive mode and instant feedback.

**Training activity** (part of module `training`, counted on its own line `training_activity`; port slice 39b).

- **Quiz attempts** go on the person's copied assignment, numbered in the order they were taken, with 1.0's score and passing mark. The passed attempt and its training record point at each other. Answers follow the copied questions. A question 2.0 doesn't have is left out of the attempt, with a note, and the score stays 1.0's.
- **Who took it:** the attempt's graded completion says, else the personnel record, login or employee number. A number two people share counts only when one of them is on that assignment.
- **Unfinished attempts** are copied as abandoned: 2.0 can't take up a 1.0 quiz halfway, so the person starts it again.
- **Not copied, with a note:** practice quizzes (on no assignment; 2.0 keeps quizzes on assignments), and attempts by people with no 2.0 assignment.
- **Progress** keeps the sections done, when the content was finished, and the last acknowledgement. An acknowledgement 1.0's kiosk took just before a quiz is also on that attempt. One with no progress saved makes a progress row. Progress a person already has in 2.0 is kept.
- **Kiosk QR codes keep working.** 1.0 and 2.0 both keep only the sha256 of a kiosk token, so the copy keeps it and 2.0's `/training-portal/<token>` takes 1.0's tokens. 1.0 has to send its printed addresses there once training is switched ([DEPLOY_2X_PRODUCTION_PLAN.md](DEPLOY_2X_PRODUCTION_PLAN.md), "Needed in 1.0"). The sealed copy of the token isn't read into 2.0.
  - A link for a site is for its 2.0 location.
  - The QR code of a single active assignment becomes a kiosk link named "<assignment> (assignment QR)". It opens the employee's whole list of open training, not just that course.
  - These are copied turned off, with a note: a link that is off in 1.0, one for a single department (2.0's are for a location or everyone), one whose site has no 2.0 location, and every shared link when 1.0's training kiosk is turned off.
  - A link with no QR code isn't copied. One whose code is replaced or turned off in 1.0 after the copy is noted.

**Equipment.** 1.0's equipment (`industrial_equipment`) becomes 2.0 assets. 1.0 kept a thin row and the rest in its payload, under the keys its Firebase import used; the copy reads both as 1.0's equipment screen does.
- **Number:** 1.0's tag (equipment number or asset tag) is the asset number, unless 2.0 already uses it; then it gets 2.0's next `AST-` number, with the tag as its barcode and a note. Equipment with no tag gets the next number. 2.0's numbering carries on after copied `AST-000123`-style numbers.
- **Fields:** name (1.0's `imported-…` placeholders give way to the payload's name), type (from `equipmentTypes`), manufacturer or make, model, serial number, condition (excellent, good, fair, poor or unserviceable; anything else is good, with a note), and the 1.0 notes as its description. Created and updated times are kept.
- **Where:** its site's location (else a 2.0 location named as its payload's site), and the area at that location with its 1.0 area name, if 2.0 has one; otherwise the area name goes in the description. Its division is the one its payload names, else its department's. Equipment with neither gets a note. A location assignment is recorded, as when an asset is created in 2.0.
- **Status:** active, out of service (also when a scan set 1.0's out-of-service flag; the reason goes in the description), maintenance and reserved carry over, with 1.0's synonyms (in repair, decommissioned and so on). Retired, inactive, sold or scrapped equipment is copied retired, on its last update. A status 2.0 doesn't have is active, with a note. Equipment deleted (archived) in 1.0 isn't copied.
- **Elsewhere:** links to documents come with the `documents` module. LOTO procedures are the `loto` module; sanitation records on equipment come with their own module. A status change in 1.0 after the copy (from a scan, for example) is a change to the record, as for other modules.

**LOTO.** 1.0's lockout/tagout procedures (`industrial_loto_procedures`) become 2.0 LOTO procedures. 1.0 kept a thin row and its editor form in the payload; the copy reads both, and the energy source, isolation point and step tables where 1.0 has rows, as 1.0's procedure screen does (with no rows, it builds the points and steps from the form's steps the way 1.0 does).
- **Equipment:** 2.0 keeps a procedure on an asset. A procedure on copied equipment goes on that asset. One whose equipment was deleted (archived) in 1.0 isn't copied, with a note: restore the equipment in 1.0, or move the procedure, then `apply` again. One with no equipment record (Firebase imports name the equipment only) goes on the live 1.0 equipment with that tag or name if exactly one matches, else on a new 2.0 asset made from the name and number, one per location and name, linked as `loto_equipment` / `<1.0 procedure id>`, with a note.
- **Number and revision:** 1.0's procedure number, unless 2.0 already uses it (or it's longer than 2.0 allows); then 2.0's next `LOTO-` number, with a note. 2.0's numbering carries on after copied `LOTO-000123`-style numbers. A revision like `3` or `Rev 3` is the revision number; anything else (`Rev B`) keeps revision 1, and 1.0's revision is in `custom_data.forge_1x_revision`.
- **Status:** active and approved become approved (on 1.0's approval time and approver), in review and pending approval become review, draft and needs correction become draft, closed and archived-status procedures become retired. A status 2.0 doesn't have is draft, with a note. Procedures deleted in 1.0 aren't copied. 1.0's review returns (the reasons it sent a procedure back) are kept as 2.0's review returns.
- **Content:** title, scope, notes, precautions (de-duplicated), the print purpose, scope and enforcement texts, shutdown and restore sequences, restoration checks and the review due date. Each isolation point becomes an energy source (energy type from 1.0's name or tag code; one 2.0 has no type for is `other`, with 1.0's name kept), with its tag code, magnitude, location, isolation and lockout device and verification method. A missing location or verification method, which 2.0 requires, is "Not recorded in Forge 1.0", with a note. Steps keep 1.0's phase and order; verification steps stay verification steps. An approved procedure with no steps gets a note: 2.0 can't start a lockout on it until it has some.
- **Photos:** the equipment photo and the isolation point photos, with their arrows, are decoded, checked and uploaded to 2.0's `forge-loto` storage at `<org>/legacy-1x/<1.0 procedure id>/<slot>-<hash>.<ext>`, like the [photos kept inside records](#photos-kept-inside-records). 2.0 takes JPEG, PNG and WebP up to six per slot; a GIF or HEIC, a photo past six, a link (Firebase) or a 1.0 storage key isn't copied, with a note. verify checks each uploaded photo is in storage.
- **Lockouts** (`industrial_loto_records`, port slice 46) are copied to read, on Lockouts → Records from 1.0 (`/loto/records`), as [1.0's titled safety records](PORT_S44_RECORDS_FROM_1X.md) are: the procedure, equipment, lock or tag, who was authorized and affected, when it was issued, verified and closed and by whom, and the energy sources, isolation points and steps it was issued with. None becomes a 2.0 lockout. Its location is its own site's, else its procedure's or equipment's; with none, only people with a company-wide right see it.
  - **One still open** (issued or verified) isn't copied and blocks switching `loto`: close it in 1.0, then `apply` again. An import may have left others open, in progress or active, which 1.0 can't close. Those are copied with a note: check that equipment, as 2.0 doesn't show it as locked out.
- **Not copied:** 1.0's LOTO revision records and the attachments list (named in `custom_data` and a note). The site, area, department, division, tags and approver's name are kept in `custom_data`.

**Scan.** 1.0's QR codes (`qr_links`) become 2.0 QR codes that open the scan menu (port slice 10), with their scan log, the equipment status changes made from a scan, and issue reports. 1.0 printed its stickers as `<1.0 app>/scan/<token>`.
- **Stickers keep working.** 1.0 kept only the sha256 of a sticker's token, and the copy keeps it on the QR (`legacy_token_hash`). 2.0's scan page takes a token that isn't one of 2.0's, finds the copied QR by that hash and opens it, and the in-app scanner reads 1.0 sticker links too. Two conditions: the QR is active in 2.0, and 1.0 sends `/scan/<token>` to 2.0's `/v2/scan/<token>` (and a supply request station's `/safety-supplies/request/q/<token>` to `/v2/scan/<token>?next=supply-request`) once scan is switched ([DEPLOY_2X_PRODUCTION_PLAN.md](DEPLOY_2X_PRODUCTION_PLAN.md), "Needed in 1.0"). Nothing is reprinted. The sealed copy of the token that 1.0 kept for reprinting isn't read.
- **DVIR stickers and sanitation labels.** These aren't QR codes in 1.0: the token is on the vehicle (`dvir_public_token_hash`, its sha256), or on the sanitation location or pest device (`qr_token`, the token itself, which the copy hashes). Each live one becomes a 2.0 QR code on the copied record, named "DVIR: <unit>" or "Sanitation: <place>", with that hash in `legacy_token_hash`. They count under `scan`, and are copied after fleet and sanitation, for records copied by an earlier run too.
  - What 1.0 printed, and where it opens in 2.0 (`<t>` is the token as printed):

    | 1.0 sticker | What its QR code holds | 2.0 address | Opens |
    |---|---|---|---|
    | DVIR | `<1.0 app>/dvir/<t>`, `/dvir/?token=<t>` | `/v2/scan/<t>?next=dvir-pre_trip` | the vehicle's pre-trip DVIR; its menu has the post-trip one |
    | DVIR, post-trip link (`trip` or `tripType` of `POST` or `POST_TRIP`) | `<1.0 app>/dvir/<t>?tripType=POST_TRIP` | `/v2/scan/<t>?next=dvir-post_trip` | the vehicle's post-trip DVIR |
    | Sanitation location | the bare token | `/v2/scan/<t>` | that sanitation area's menu |
    | Pest device | the bare token | `/v2/scan/<t>` | that device's menu |

  - A sanitation label holds no address, so nothing can redirect it: it's scanned with 2.0's in-app scanner (`/v2/scan`, or Scan in the Field app), or its code is typed there. A phone's own camera shows only the text, as it does today. 1.0's Field app links `/scan/sanitation-location/<t>` and `/scan/sanitation-pest-device/<t>` go to `/v2/scan/<t>` too.
  - Different from 1.0: anyone could file a DVIR from the sticker, and 2.0 asks for the driver's employee number first (or a sign-in with permission to file DVIRs). 2.0 offers DVIRs only on a vehicle that is DOT-regulated and in service; a sticker on one that isn't DOT-regulated gets a note. Sanitation labels need a sign-in at that company, as in 1.0.
  - A sticker replaced or turned off in 1.0 after the copy is still to copy for verify; `apply` moves the QR code to the new token, or takes the token off. The same QR code is kept.
  - A QR code whose token is rotated in 2.0 (**Rotate Token**) stops opening from its 1.0 sticker too, and a later `apply` doesn't bring the 1.0 sticker back.
  - Not copied: a sticker whose vehicle, area or device isn't copied (a decision under `scanUnplaced` `wait`; otherwise a note, `location` doesn't place these), one on a record deleted in 1.0 (it no longer opens there either), and a sanitation label whose code isn't one 1.0 made (a text set through 1.0's API, which could be the same in two companies), with a note to print a new one.
- **What a QR points at:**
  - a site becomes its location;
  - a form becomes the copied form. So does a QR with no target whose settings name a form (`formDefinitionId`), as 1.0's scan page reads it. Its sticker opens `/scan/<token>/form`, where an employee number is enough to fill in and sign the form; with 1.0's "open the form directly" (`formOnly`) it offers nothing else;
  - equipment (`EQUIPMENT`, `MACHINE`, `TOOL`) becomes the copied asset, and a vehicle the copied fleet vehicle;
  - a LOTO procedure becomes a scan-menu QR on the copied procedure's asset: the sticker opens that equipment's menu, where **View LOTO** shows its approved procedures. That menu doesn't offer a **draft** or one **in review**, which 1.0 opens on scan, so the QR of such a procedure points at the procedure itself (2.0 target `loto_procedure`): the sticker opens it with a clear "not approved" warning, and gets a note. It goes on opening that procedure, without the warning, once it's approved. LOTO QRs copied before the copy did this (and before it made them all public) are put right by the next `apply`, unless they were pointed elsewhere in 2.0 or scan has been switched. A LOTO sticker kept in 1.0 without a target, whose settings still name its procedure (`lotoProcedureId`), is read as a QR on that procedure, as 1.0's scan page reads it;
  - a LOTO procedure **deleted (archived) in 1.0** whose sticker is still active: 1.0's scan page goes on opening that procedure on scan, signed in or not (its LOTO page doesn't look at `archived_at`, and deleting a procedure in 1.0 keeps its energy sources and steps), with its status and "Report a problem". The `loto` module copies such a procedure, and only such a one, as a **retired** 2.0 procedure (`retirement_reason` says why), on its equipment's asset, or on an asset made for it (retired too when 1.0 deleted the equipment). Its QR points at that procedure (2.0 target `loto_procedure`): the sticker opens it at once at `/q/<token>/loto`, with its status, "Back to actions" and "Report a problem", without a sign-in;
  - a QR that **points at nothing** (no target, and no LOTO procedure in its settings): 1.0's scan page shows its name, and lets whoever its access mode lets in report a problem. It's copied as the same sticker (2.0 target `unassigned`): its name and **Report an issue**, the reports going to its site's location. One with no site waits;
  - a **safety supply request station** (`SUPPLY_REQUEST_STATION`; in 1.0 the QR is the station): a 2.0 request station is made from its settings (name, work area, contractors, custom items, urgent, notes, catalog by category or item, stock shown, out-of-stock requests, the people notified), at its copied supply room (or, naming none, its location's only one), and the QR points at it (2.0 target `supply_station`). 1.0 lets anyone request when the station allows anonymous requests or doesn't require an employee ID: that's "anyone"; otherwise the requester gives an employee number. Settings 2.0 doesn't have (photos with a request), and categories, items or people not in 2.0, are noted. 1.0 printed a station's sticker as `<1.0 app>/safety-supplies/request/q/<token>`, which opens the request form: 1.0 sends it to `/v2/scan/<token>?next=supply-request`, which opens 2.0's request form for the copied station.
  - the company's **emergency text alert sign-up** sticker (`EMERGENCY_SMS_SIGNUP`): 2.0's sign-up QR (`sms_signup`, on the company itself). Scanning it opens the sign-up form as in 1.0, for anyone: employee number and last name, mobile number, 1.0's consent wording, and a typed signature. A match puts the number on the personnel record and signs the consent (method `qr_self`).

  Equipment, LOTO procedures, supplies and vehicles are copied first, in the same run. QRs on deleted equipment or vehicles wait, on LOTO procedures that weren't copied, and on anything 2.0 has no QR code for (supply items, kits, units and rooms, training). An active one follows the mapping file's `scanUnplaced`: by default it blocks switching scan until it has a place or the company decides. Once what it points at is copied, `apply` again copies the QR, its scan log and status changes.
- **The QR:** 1.0's display code (`QR-A1B2C3`, printed on the sticker) is its QR number, unless 2.0 already uses it; then it gets 2.0's next number, with a note, and the sticker still scans. 2.0's numbering carries on after copied `QR-000123`-style numbers. Name, description, scan count and last scan are kept.
- **Status:** active stays active. Inactive, lost, damaged and replaced become disabled, and archived stays archived. A QR deleted in 1.0 isn't copied.
- **Access:** a LOTO procedure's QR is "anyone can report an issue" (1.0 makes every LOTO sticker public on its first scan). Otherwise 1.0's public modes become "anyone can report an issue; employee number for the rest". Employee-number modes become "employee number or sign-in", and sign-in only stays sign-in only.
- **Actions:** report issue, out of service, return to service, history and LOTO keep 1.0's switches (unset is on in both). A failed inspection item takes equipment out of service, as it did in 1.0. Return to service by an employee follows `scanEmployeeReturnToService`. 1.0's inspection checklists aren't copied (1.0's inspection templates aren't), so a QR with one gets a note to choose a 2.0 checklist. So does a QR that linked to a LOTO procedure that isn't on the same asset, or to a JSA, document, training assignment or safety data sheet, which 2.0's menu doesn't carry.
- **Scan log:** each 1.0 scan event becomes a 2.0 scan-log entry with its time, action (the menu opening is 2.0's "scanned"), result, person and login. An issue report's entry links to its corrective action. 2.0's log entries have no uuid, so each carries its 1.0 id (`metadata.forge_1x_id`), which the link and verify go by. Scans of QRs that weren't copied aren't, with one note. A sticker scanned in 1.0 after the copy isn't a change to the QR: verify asks for the new scan to be copied, and `apply` copies it and catches the QR's counters up. A change to a QR's settings in 1.0 is a change, as for other records.
- **Equipment status changes:** 1.0 kept "taken out of service" and "returned to service" from a scan only in its QR audit log. Each becomes a row in the asset's status history (from, to, reason, notes, who, when, from a scan or an issue report), once the equipment's QR is copied. The rest of that audit log (created, token issued, settings changed and so on) stays in 1.0, with one note. Each copied QR keeps its whole 1.0 record.
- **Issue reports:** 1.0 kept each as a corrective action, which `corrective_actions` copies. The scan copy also lists it under its QR in 2.0's scan issues, with:
  - title, description, priority, category and "immediate hazard";
  - whether it took the equipment out of service (from 1.0's scan log);
  - the reporter, and the corrective action.

  Its photos are the ones the corrective action's copy uploaded to `forge-evidence` (see [Photos](#photos-kept-inside-records)), which verify checks are in storage. Photos the CAPA copy couldn't bring across aren't on the report either.
- **Not copied:** inspections started from a scan, 1.0's QR versions and its older scan tables from the Firebase import (`industrial_scan_*`), which nothing in 1.0 read. Any rows are counted in a note.

**Disciplinary actions** (module `discipline`). Each action on a copied person's file becomes a 2.0 disciplinary action on that person's file, active or rescinded as 1.0 holds it:
- The type, date, reason, details and "issued by" are kept. 2.0 sets the points and the date the action stops counting (12 months on) from the type and date, as 1.0 did, so an action dated Feb 29 counts until Feb 28.
- A rescinded action keeps its date and reason, and who rescinded it when that user was copied. When 1.0 recorded no reason, it says so.
- A category 2.0 doesn't have becomes Other, with a note. A type 2.0 doesn't have, or an action on someone with no 2.0 record, isn't copied, with a note.
- Signed write-ups stay where 1.0 stored them: each is evidence on the 2.0 action (`forge-1x-documents`), counted with files. Files 1.0 deleted, never finished, flagged, or that aren't discipline write-ups in 1.0 are left out with a note. A write-up added in 1.0 after the copy is copied by the next `apply`.

**Sanitation** (module `sanitation`, port slice 30). Every part of 1.0's sanitation program, open or closed, at the 2.0 location of its site:
- **Setup.** Facility profiles (skipped where 2.0 already has one for the location), zones and areas. A zone 1.0 kept for the whole company goes to the location of its areas; one whose code matches an active 2.0 zone there merges into it, with a note. An area whose zone is at another location is copied without the zone, and one with no site or zone isn't copied. Company checklists are copied with their version; built-in ones are matched to 2.0's by code. Question ids 2.0 doesn't accept are renamed (answers follow them).
- **Inspections** keep 1.0's number, answers, notes, signature and status (completed, discarded or in progress). The score is 2.0's own, from the answers, so a failed pre-operational inspection holds production as in 2.0. Answers to questions no longer on the checklist are kept in an extra section, "Other answers from Forge 1.0".
- **Findings and dust** keep their numbers, severities, recurrence and status (resolved becomes closed, with "Closed in Forge 1.0."). A finding's corrective action is the copied one. Dust takes the location's action level and stays linked to its finding.
- **Cleaning.** Sanitation chemicals are linked to the Chemical Safety inventory by product name (and manufacturer when both have one); one that isn't exactly one product there isn't copied, with a note, and schedules leave it out. Schedules keep their area, assignee, PPE, lockout and asset; a frequency 2.0 doesn't have becomes monthly, with a note. Tasks keep their number, status and signature; verifications are copied only when they're on a copied task (1.0 also verified inspections, which 2.0 doesn't).
- **Field reports.** Spills, pest devices and checks, environmental samples, compressed-air requests and concerns keep their numbers and status. An approved compressed-air request without the equipment and ignition checks 2.0 requires isn't copied, with a note. Concerns, unnumbered in 1.0, get 2.0 numbers.
- **Numbers.** A number another 2.0 record already has gets `-1X-` and part of the 1.0 id, with a note. 2.0's numbering continues after the copied numbers.
- **Photos.** Each photo becomes evidence on the record (counted with photos): uploaded images go to `forge-evidence`; photos 1.0 stored as files stay in `forge-1x-documents`. The record lists them as `1x:<evidence id>`, and 2.0 opens one only for someone who can see sanitation at that record's location.

**Labels & Printing** (module `printing`, port slice 32e; [PORT_S32_LABELS_PRINTING.md](PORT_S32_LABELS_PRINTING.md)). 1.0's sites are 2.0's locations.
- **Media** (label stock). One 2.0 already has by that name is kept, and the 1.0 one is linked to it, with a note; so is every other 1.0 one of that name. A size over 24 inches isn't copied.
- **Templates** keep their code, name, category and description. A code with characters 2.0 doesn't take in a code (spaces, #) is cleaned; one 2.0 already uses gets `-1X-` and part of the 1.0 id; both with a note. Versions keep their number, size, DPI, layout and fields (1.0 kept fields as rows). 2.0 keeps one published version and one draft: the newest published version stays published, the newest draft a draft, and any other is archived, with a note. A version made in 1.0 after its template was copied isn't copied, with a note.
- **Bridges** stay paired: the token hash is copied, and the bridge is offline until it reaches 2.0 (change its server address to 2.0's). One that never finished pairing in 1.0 isn't copied (pair it in 2.0). One already paired in 2.0 is kept and linked; one paired to another 2.0 company isn't copied.
- **Printers** keep their names, model, connection, Windows queue or Bluetooth id, capabilities and last health, offline and not ready until their bridge reports them. Their 1.0 printer profile gives the DPI, media and fallback printer; its darkness, speed, offsets, default copies, cut mode, orientation and preferred transport have no place in 2.0, with a note. A default printer stays the default unless 2.0 already has one at that location. One on a bridge that isn't copied isn't copied; one 2.0 already has (reported by the same bridge, or the same Bluetooth printer) is kept and linked. Divisions and departments aren't kept: 2.0 places printers by location.
- **Groups** keep their printers in the order 2.0 tries them: the primary first, then 1.0's order. 2.0 always takes the first available; a round-robin or least-busy group gets a note. A group with none of its printers in 2.0 isn't copied.
- **Routing rules** keep their name, priority, module, record type and printer or group. A rule on a 1.0 department applies to that department's division in 2.0, with a note. A rule whose site, department, printer or group isn't in 2.0 isn't copied, so it never sends labels somewhere else, or applies more widely, than it did.
- **Supplies** come across at the level 1.0 last counted, with their thresholds (a critical level above the low level is lowered to it, with a note) and the people they alert who are 2.0 users. One 1.0 kept for no printer counted every printer's labels, and is "all printers" in 2.0. Each label printed in 1.0 lowers a supply's level there, and the copy doesn't follow it after the first apply: check supply levels after switching.
- **Print history.** Batches, jobs and their events, with 1.0's statuses, times, errors, reprint reasons, requesters and the record printed (when it was copied). A job 1.0 hadn't finished comes across expired, saying what it was in 1.0, so 2.0 never prints it; the notes count them. A batch keeps 200 labels, as 2.0's do. 1.0 didn't keep the values a label was printed with; the label itself stays where 1.0 stored it (`forge-1x-documents`), and 2.0 shows it on the job and reprints it from there. Bridge pairing codes aren't copied: they last ten minutes.
- **Before switching:** change each bridge's server address to 2.0's, and check after switching that printers come online.


**Calendar** (module `calendar`, port slice 31c). 1.0's calendar categories, events and reminders:
- **Categories.** One named like a 2.0 category (2.0 gives each company 1.0's eight starting ones) is matched to it, with a note; others are added with their color and order. A color 2.0 can't read becomes 1.0's default, with a note. Archived categories aren't copied, and their events come without one.
- **Events** keep their title, description, times, repeat (daily, weekly or monthly, until a day or a number of times) and who added them, at the 2.0 location of their site (or the whole company's when they have none). An all-day event runs from midnight on its first day to midnight after its last in the company's time zone (1.0 kept whatever times were typed). A cancelled or archived event is copied cancelled. A link to a 1.0 task is left out with a note: 1.0's tasks aren't copied yet.
- **Reminders.** A pending reminder on an event becomes one that many minutes before each time the event happens, so it moves with the event as 2.0's do; one on a cancelled event, one whose event won't happen again, and one whose time passed unsent are copied cancelled (not sent late). Sent and cancelled reminders are kept as they were. A reminder about a task keeps its time and gets a title. People 2.0 doesn't have are left out, with a note; one reminding nobody 2.0 has reminds the person who set it, or isn't copied.

**Workers' comp** (module `workers_comp`, port slice 34). 1.0's carriers and claims, with everything on a claim. The most sensitive records in the copy: notes in the report never repeat what a claim, visit or form says, and the links of medical visits and signed forms keep only ids instead of the 1.0 row. The apply SQL does hold the medical details (see the warning at the top).
- **Reading them.** 1.0 hides medical visits and HIPAA forms from any session that doesn't ask for them, with no error. The tool asks (`app.industrial_wc_medical_access`), as well as reading as the company.
- **Carriers** are matched by name to 2.0's; others are added, archived ones as inactive. One named on a claim but not in 1.0's list is added, with a note. "Self pay" on a claim becomes 2.0's self-pay.
- **Cases** are read as 1.0's case page reads them: what was saved on the case, else what its import carried. Each keeps its number; one without a number gets 2.0's next (`WC-YYYY-NNNN`), and a number already used gets `-1X-` and part of the 1.0 id. A case whose employee isn't linked is matched to the one person with that name, or keeps the name. Its location is its site's, else its incident's, else the employee's. A missing or future injury date becomes the incident's, reported or added date, with a note. Archived cases are copied archived.
- **One live case for a person and injury date**, as 2.0 requires. A second one is copied archived, with a note.
- **Work status.** 2.0 has one status a day, so where 1.0's overlap the later entry holds and the earlier one gives way on those days, with a note. "No Change" and "N/A" aren't copied. A claim with lost-time dates and no work status gets an off-work period from those dates, unless it is over and has no end date.
- **Days and the OSHA log.** 1.0's days away and restricted were typed in; 2.0 counts them from work status, and every night puts its count for each open case linked to an OSHA case on the OSHA log. So an open case is linked only when 2.0's days, outcome and privacy flag are what its OSHA case already has. The rest are copied without the link, each with a note giving both counts, and the log stays as it was. **Go through these notes with the company**: correct the case's work status and OSHA details in 2.0, and saving them links and updates the OSHA case. 2.0 also needs an incident on a recordable case; one without is copied not marked, with a note.
- **Restrictions** keep 1.0's checklist; what 2.0 has no field for (side and part injured, weeks, notes) goes in the description. **Medical visits** keep every field. **Weekly notes** go under their week's Thursday, and two for one week become one.
- **Signed forms** (injury guidelines, HIPAA authorization) are copied as they happened: started, signed, emailed, voided, with their dates. The signature is uploaded to 2.0's `forge-wc-forms` storage. 2.0 prints a form on the company's own PDF, so **upload the company's PDFs first** (Workers' comp settings, **Case Forms**); a signed form without one isn't copied, and `workers_comp` can't be switched until it is.
- **Files** (port slice 47). 1.0's `industrial_attachments` holds the claim files its Firebase import brought in, which no 1.0 screen showed. Each becomes a document on its 2.0 case, read where 1.0 stored it. 1.0 doesn't say which are medical, so **only people with the medical permission see them** (`workers_comp.medical.view`; `forge_record_evidence.view_permission`). The case is the one the file names, by its 1.0 or Firebase id, or whose folder it is in; a file that names none stays in 1.0's storage, with a note. One with no recorded size waits for `firebaseFiles` and blocks switching `workers_comp`. The notes and links never hold a file's name.
- **The rest of that table** is noted, not copied: certificate images, and photos 1.0's field app also kept on their inspection, which are copied there.
- **Left out:** anything deleted in 1.0 inside a case, 1.0's weekly status email (turn it on in 2.0 for 2.0 users; a note says when 1.0's is on), and the date of birth and address on a case, which 2.0 takes from the person (they stay in the case's snapshot).

**Inspections** (module `inspections`, port slice 35a). 1.0's inspection templates and inspections. Copy corrective actions first, so a finding is linked to the action 1.0 opened for it.
- **Templates.** The company's own (1.0 kept them as inspection rows) and its copies of EHS audit templates; a shared EHS template is copied only when one of the company's inspections used it. One named like a 2.0 template is matched to it, with a note. A template with no questions isn't copied. Questions are yes / no / N/A, and a "no" raises a finding, as 1.0's did.
- **Inspections** get 2.0's numbers (`INSP-YYYY-NNNNNN`, after any the company has) in the year of the inspection date. Completed ones are closed with their result (fail with any "no", else pass); one in progress stays in progress. The place comes from the site and department, the inspector from the person who performed it (else the one responsible), the asset and QR sticker from what it was of. Names 2.0 has no field for (who performed it, signed it, was responsible) are shown on the inspection as "From Forge 1.0".
- **Checklist and findings.** Every question keeps its answer and notes. Each "no" is a finding on its question; the corrective action 1.0 opened for it becomes that finding's, linked as 2.0 links them, and the finding is closed when the action is.
- **Photos and signatures** become evidence on the inspection (2.0 now lists evidence on the inspection page). A drawn signature is uploaded; a typed one is kept as the name. The inspection's link keeps its 1.0 row without photos, the signature or the close-out links, whose token signs anyone in.
- **Left out:** inspections deleted in 1.0 and 1.0's demo data. Fleet vehicle inspections go into their vehicle's activity (see fleet).

**Observations and the risk register** (module `observations`, port slice 35b). 1.0 keeps both in one table: a row saved from the risk register (a title, an owner, empty details, no type) becomes a 2.0 risk, and every other row an observation.
- **Observations** get 2.0's numbers (`OBS-YYYY-NNNNNN`, after any the company has) in the year they were observed. Safe behavior and good catches are safe, near misses stay near misses, and the rest (unsafe behavior or condition, hazard, environmental) are unsafe. An open one is submitted, one in progress needs action, and a closed one is closed with 1.0's follow-up (root cause, corrective and preventive action, coaching, notes, who completed it and when) as its closure summary. One 1.0 archived is closed and archived. 1.0's risk level is 2.0's risk band (medium is moderate) on the company's risk matrix.
- **Category.** 2.0's category of the same name (PPE, Housekeeping, ...), else the one its type means. 1.0's own word (Ergonomics, LOTO, ...) is kept on the observation.
- **People.** The place comes from the site and department, the reporter and assignee are their 2.0 records. **An anonymous report names no one**: who sent it is kept apart, as 2.0 keeps its own anonymous senders, and the reporter's name 1.0 stored isn't copied. The people observed (and who was at fault), the reporter and assignee names and 1.0's category are shown on the observation as "From Forge 1.0".
- **Photos**, the follow-up's after photos and the supervisor's drawn signature become evidence. The link keeps the 1.0 row without them or the follow-up link hashes.
- **Risks** get `RISK-YYYY-NNNNNN`. Open ones are active, closed ones keep their date, and 1.0's details become the description. The owner is the one 2.0 person with that name; otherwise the name is shown on the risk.
- **Left out:** anything deleted in 1.0, 1.0's demo data, and the log of observation emails.

**JSAs** (module `jsas`, port slice 35c). **Every 1.0 JSA is copied as a draft**, whatever 1.0's status, and goes through 2.0's review and approval before anyone works to it: 1.0 had no review, ratings or revisions.
- **Numbers** are 2.0's (`JSA-YYYY-NNNNNN`, after any the company has) in the year the JSA was made. Title, task, location, site and department come across; an archived one is archived.
- **Contents.** 1.0 kept steps, hazards, controls and PPE as four separate lists; 2.0 puts each hazard under a step and each control under a hazard. So 1.0's steps are the steps, its hazards go under one more step, "Hazards and controls from Forge 1.0 (move each to its step)", and its controls under the first hazard, each noting that 1.0 didn't say which hazard it controls (when there was more than one). Hazards come unscored, on the company's risk matrix, for the reviewer to rate. PPE items are required.
- **Crew sign-offs** are kept on the JSA's "From Forge 1.0" card (who and when; a drawn signature is evidence). They aren't 2.0 acknowledgments, which 2.0 takes only of the approved revision, so the crew signs again once it is approved. A signer 2.0 doesn't have is noted.
- **Left out:** anything deleted in 1.0 and 1.0's demo data. The link keeps the 1.0 row without the drawn signatures.

**Fleet** (module `fleet`, port slice 37a). 1.0's vehicles with their history (port slice 37a), and its company drivers and DVIRs (37b). Driver qualification files and 1.0's other DOT records are the `dot` module.
- **Vehicles** get 2.0's numbers (`VEH-NNNNNN`, after any the company has); 1.0's asset number is the unit number. Type, year, make, model, VIN, plate, registration, DOT, the tax and filing statuses, disposal and the site come across, and the insurance details 1.0 kept in the vehicle's saved form. Status is 1.0's (out of service with its reason; sold, removed and disposed stay so). What 2.0 has no field for (1.0's location text, a driver known only by name, the fringe social security flag) is in the vehicle's notes under "From Forge 1.0". A value 2.0 has no option for is noted.
- **A vehicle 2.0 already has.** One with the same VIN (made in 2.0, by its CSV import say) is that vehicle: its 1.0 maintenance, documents and history are added to it, and its details in 2.0 are kept. A unit number 2.0 already uses is left off the copy, with a note.
- **Meters.** 1.0's mileage and engine-hour readings go through 2.0's meter log, oldest first; a reading lower than the one before goes in as a correction (2.0 refuses it otherwise). The vehicle's own figure in 1.0 ends the log when it isn't the last reading (1.0 changed it without a reading when it was typed on the vehicle or imported). On a vehicle already in 2.0, only readings newer and not lower than its last are added.
- **Driver** is the 2.0 person 1.0 assigned, and 1.0's assignment log comes across with its dates. A driver who isn't a 2.0 person is left off, with a note.
- **Status history.** Out of service and return to service from a scan of the vehicle's QR come from 1.0's QR log (with the scan module). 1.0 kept no other status history; the last change it noted on the vehicle is added when the QR log has none.
- **Maintenance** gets 2.0's numbers (`FM-YYYY-NNNNNN` by the year it was done), with its type, cost, due and completed dates.
- **Documents.** 1.0 kept each file inside the record; it is stored in 2.0's `forge-fleet` storage, as 2.0's own uploads are (a PDF or a JPG, PNG or WebP photo, up to 12 MB). One 1.0 kept only a reference for, or a file 2.0 doesn't take, is noted.
- **Inspections.** 1.0's vehicle inspections (a title and notes on a vehicle, no checklist) are entries in the vehicle's activity: "Inspection in Forge 1.0", with the notes and any defect reported.
- **QR codes** on vehicles are placed on the copied vehicle (see scan).
- **Company drivers** (1.0's insurance MVR roster) go on 2.0's roster (DOT > Company drivers). 1.0's roster shows the status, dates and notes from the driver's saved form over its columns, and so does the copy: status (on insurance, pending MVR, suspended, removed; a driver 1.0 removed stays removed, and a status 2.0 hasn't, such as `ACTIVE`, becomes on insurance when an insurance date is set and pending MVR otherwise, with a note), license, MVR consent, first, last and next MVR, insurance dates, the year's MVR sample and its completed audits (as entries in the driver's MVR history). Each is linked to the 2.0 person; one 2.0's roster already has is that entry: 1.0's details fill it in when it is still blank (2.0 makes a blank entry when a company driver's person is copied), and otherwise its own are kept; its files are added either way. When 1.0 has two entries for one person, the one not archived gives the details. A driver who isn't a 2.0 person is copied by name.
- **MVR reports, MVR consents and license copies.** One 1.0 stored stays where 1.0 stored it and is read there (as copied training certificates are); a license image 1.0 kept inside the record goes to 2.0's `forge-dot` storage. One that is only a link to 1.0's old Firebase storage is read from 1.0's storage too, when the mapping file lists it (`firebaseFiles`). A license link that means the copy on the driver's DQF is noted as that. A file 1.0 kept only as another web address, or one 2.0 doesn't take (it takes PDFs and photos up to 12 MB), is noted. 1.0's insurer name and email become the DOT settings' when 2.0 has none; 1.0's removal emails aren't a 2.0 setting (noted).
- **DVIRs** go on their copied vehicle (1.0's vehicle id, or its truck number), numbered `DVIR-YYYY-NNNNNN` by inspection year, as submitted by import. 2.0's checklist is 1.0's: the answers, each "no" as a defect, remarks, trailer numbers and the driver's, mechanic's and next driver's drawn signatures (1.0's are JPEG; 2.0 shows them) come across, and the follow-up status follows what was signed: open for a mechanic, waiting for the driver's review, or closed. An older 1.0 DVIR that kept only defect lists gets its items from them, as 1.0 shows it. A DVIR on a vehicle that isn't copied is noted; one 1.0's import made from an inspection is that inspection. A DVIR doesn't change its vehicle's status (the vehicle's own status comes from 1.0). 1.0 deleted DVIRs after 91 days; 2.0 keeps them, archiving instead.
- **Left out:** vehicles deleted (archived) in 1.0, and 1.0's demo data. The vehicle's DVIR sticker (`/dvir/<token>`) is copied with `scan`, as a QR code on the vehicle. The link keeps the 1.0 vehicle without the token, the document without its file, the driver without license number, birth date, license images, MVR files or medical details, and the DVIR without its signatures.

**DOT** (module `dot`, port slice 38). 1.0 keeps every DOT record in one table. DVIRs go with fleet; the rest is this module, copied after fleet.

- **What a row is** follows the category 1.0 saved, then the words 1.0's own screens look for. Rows 1.0 made from its company drivers or fleet vehicles aren't copied: those are on the roster and in Fleet. A note counts them.
- **Driver qualification files** go to their person, found as 1.0 finds them: the linked person, an imported id, or the employee number (with or without `EMP-`). A file that names nobody 2.0 has isn't copied, with a note: link it in 1.0 and apply again. 1.0 shows a person's several open records as one profile, the latest value of each field winning, so they become one 2.0 file. If 2.0 already has an open file for the person, it is that one: documents and files are added, and its details in 2.0 are kept. Archived ones stay archived for 1.0's reason. An open one whose person is inactive comes across archived, as 1.0 would do itself.
- **Worksheet:** license class, number, state and expiration, restrictions, medical certificate, registry number, diabetic eye exam and MVR dates (1.0's "MVR (Annual)" is the day it runs out), and each document's date placed in the file, with the road test names, examiner number and yearly review. Text 1.0 has where a date belongs counts as on file, as in 1.0, and is kept in the file's notes, with the old `DRV-` number, CDL class, endorsements, medical examiner and random test dates. A seasonal driver whose 2.0 profile has no employment type gets seasonal, so 2.0 doesn't ask for a medical certificate 1.0 didn't.
- **Files** 1.0 stored stay in 1.0's storage and are read there (`forge_dot_files.storage_bucket` `forge-1x-documents`). The same stored file can be on a DQF and on the roster, as a license photo is in 1.0, and 2.0's limit of 10 files a document counts only 2.0's uploads. A file kept inside the record is uploaded to `forge-dot`. Noted and not copied: a file 1.0 lost (it asks for it again), one kept only as a web address (unless it is a Firebase link the mapping file lists in `firebaseFiles`), an unfinished upload, and types 2.0 doesn't keep (GIF, BMP). Stored files that no 1.0 record names aren't found by the copy.
- **Other records** (roadside, accident, drug and alcohol, company, other; a hand-made vehicle record is other) keep their title, dates, person, location and whether they're closed. What was typed on them goes in the description. A due date before the record's date is left off, with a note. An archived one is copied closed, saying so. An accident 1.0 made from an incident is a short entry naming the incident, so the Accidents list matches 1.0's.
- **Settings.** For Producers Rice Mill, 1.0 hard-codes five more documents it doesn't ask for and that every DOT driver is a company driver. The first copy sets both in 2.0's DOT settings, unless the company already chose its own document list.
- **Check after copying:** 2.0 wants a license's expiration and a copy; 1.0 accepted either, so some licenses show Missing. The I-9 and the two CDL affidavits are copied but hidden until turned on in DOT settings, as in 1.0.
- **Left out:** 1.0's demo data, a DQF's own status (Compliant, Expired; 2.0 works it out), the link from a DQF to signed form submissions (the submissions are in Forms), and license, birth date and medical details typed on other DOT records (with a note). Notes and links never hold license numbers, medical or drug-test details, or files.

**Document Control** (module `documents`, port slice 40). Copied after equipment, whose documents it links.

- **Folders and documents** keep their folder, description, site, owner and review date. A number 2.0 already uses, one longer than 60 characters, or none, becomes 2.0's next `DOC-` number, with a note when 1.0 had one. Active documents get their numbers before archived ones.
- **Versions** keep their number, file name, change summary, and who submitted and approved them and when. Files stay in 1.0's storage and are read there (`forge_document_versions.storage_bucket` `forge-1x-documents`). A version's effective date is the day it was approved, in the company's time zone. An unfinished upload, a file outside the company's 1.0 storage, or one over 50 MB isn't copied, with a note.
- **Status.** 2.0 has one approved version and one in review. Several in review: the newest stays, the others are drafts, with a note. Published in 1.0 with no approved file to copy: a draft, with a note; an older version isn't brought back. 1.0 marked every archived document obsolete, even a draft; one that was never approved is an archived draft.
- **Who it is for.** 1.0 let you choose a site, department or role but showed and asked everyone. **2.0 follows the choice**, so a document for one site is now only for that site. A choice that isn't in 2.0 is noted; with no choice left, the document is for everyone.
- **Acknowledgments** go on the version that was read, replaced ones too, with their date, so nobody is asked again. 2.0 asks for acknowledgment only where 1.0 did. An acknowledgment by someone with no 2.0 login, or on a version 2.0 doesn't have, is an entry in the document's history with the person's name.
- **Firebase documents** are often a name with no file. They are drafts until a file is uploaded; a note counts them.
- **Company setup uploads** (`platform_company_documents`) are draft documents in the folder "Company documents", which only document managers see.
- **Documents on equipment** (`industrial_equipment_document_links`) show on the asset's page. A link waits for its equipment and document to be in 2.0; apply again.
- **After copying:** a version added in 1.0 later isn't copied (add it in 2.0); a later acknowledgment is, on the next apply. verify doesn't see a change to who a document is for. Overdue reviews show at once, and their reminders go out with the first run of `/api/documents/cron`.

**Emergency alerts** (module `emergency_alerts`, port slice 41). The copy sends nothing: no notices, emails or texts.

- **Finished alerts** become cleared alerts with their number, message, issue, updates and all-clear, who sent and cleared them, and when. A long detailed message goes ahead of the instructions; nothing is cut.
- **Who each alert was for.** 1.0 kept a line for every employee, with or without a login. All of them are on the alert (`forge_emergency_alert_legacy_people`): how each was notified, how their text went, and when they acknowledged it and what they wrote. Phone numbers aren't copied there. People with an active 2.0 login still see the alerts they were sent. 1.0's "acknowledged" isn't 2.0's "I'm safe", so a copied alert shows this list and no roll call.
- **An alert still active in 1.0** isn't copied, and blocks switching. Give the all-clear in 1.0, then apply again.
- **Alerts never sent** (draft, pending or approved) become templates that aren't offered. Canceled ones aren't copied, with a note.
- **Templates** keep their words. One longer than 2.0 sends (headline 120 characters, instructions 2,000) isn't offered until it is shortened. A name 2.0 already uses gets "(1.0)".
- **Groups** become saved groups, which 2.0 shares with announcements, and the alert form can now pick them. 1.0's rule groups took people at the sites **and** in the departments; 2.0's take either. When the departments all belong to those sites, the departments alone say the same. Otherwise the people who match on the day of the copy are listed by name, with a note to keep the group up to date. A group of everyone, or with nobody in it, isn't copied. One that was off or expired is archived.
- **Digital signs** that read 1.0's address block switching: see `alertSignFeeds`.
- **Texts:** a note says when 1.0 sends alerts by text and 2.0's texts are off.
- **Not copied:** the alert audit log, settings, and Mvix sign mappings. Emergency response records are the `emergency_response` module.

**Messaging** (module `messaging`, port slice 42). Nobody is notified.

- **Who can open a conversation:** the people in it in 1.0 who have a 2.0 login, and nobody else. No administrator, and not the person running the copy: notes and reports give ids and counts, never a title, message or file name.
- **Conversations.** Direct ones, groups and channels (which 1.0 treated as groups). A group with no name is called after its people, as 1.0 showed it. 1.0 let any member change a group; in 2.0 only its owner can. If 1.0's owner has no 2.0 login, the longest-standing active member owns it. Groups deleted in 1.0 come across closed.
- **One conversation per pair.** If 1.0 has two direct conversations between the same people, or they already started one in 2.0, it is one conversation in 2.0. 1.0's messages go before what they wrote in 2.0.
- **Messages** keep their text, links, replies, sender and time, in the order sent. What was unread in 1.0 is unread in 2.0. A message deleted in 1.0 shows as removed. 2.0 shows a link's address, not the title 1.0 gave it.
- **People with no 2.0 login** keep their name on what they wrote. A direct conversation with one of them is named after them and can be read, not written to.
- **Files** stay where 1.0 stored them and are read there (`forge_msg_attachments.storage_bucket` `forge-1x-documents`). One that never finished uploading, was deleted or flagged, or isn't in the company's own 1.0 storage isn't copied, with a note.
- **Until the switch, 1.0 leads.** People keep writing in 1.0, so apply again just before switching. Each apply adds the new messages and files, and follows 1.0's members, group names and read marks. Somebody taken out of a group in 1.0 is taken out in 2.0; somebody who got a login is back in their conversations. After the switch, an apply still adds messages written in 1.0, but changes nothing about who is in a conversation.
- **Don't use copied groups in 2.0 before the switch:** a change to a copied group's people or name there is undone by the next apply.
- **Not copied:** online status, and 1.0's message notices.

**Help Desk** (module `help_desk`, port slice 48). Nobody is notified.

- **Tickets** keep their subject, description, priority, status, dates, location, and who asked, with their messages, files, history, tags and watchers. A ticket deleted in 1.0 isn't copied, nor is a message deleted there.
- **Numbers** stay the same (`SUP-2026-000123`). If 2.0 already gave that number to another ticket, the copied one gets 2.0's next number, its page shows both, and searching for the 1.0 number finds it. 2.0's counter moves past the copied numbers.
- **What customers see is what 1.0 showed them.** Internal notes, AI drafts and system messages are for Forge staff, and so is a file on one of them.
- **People with no 2.0 login** keep their name on what they asked, wrote and uploaded. A ticket one of them asked can be opened only by people who may see the company's or its location's tickets. A watcher with no login isn't copied.
- **Forge staff** are matched by email to 2.0's active Forge staff, and teams by name. A ticket whose assignee isn't on that list is unassigned, with a count in the notes: add the staff before the copy.
- **Finished tickets** need a resolution summary in 2.0, which 1.0 didn't have: it says "Closed in Forge 1.0. See the conversation for how." The disposition is kept for staff.
- **Open tickets have no response-time (SLA) clock**, because one counted from 1.0's dates would be overdue at once and alert staff. Forge staff should look through the open list after the switch.
- **Files** stay where 1.0 stored them and are read there (`forge_support_attachments.storage_bucket` `forge-1x-documents`). One that never finished uploading, was deleted or flagged, or isn't in the company's own 1.0 storage isn't copied, with a note.
- **Until the switch, 1.0 leads.** Apply again just before switching: it adds new tickets, messages, files and history, and brings a changed ticket's status, priority, assignee, tags and watchers up to date. A ticket somebody has already worked in 2.0 still gets 1.0's new messages, but its status and the rest stay as 2.0 has them, and `verify` names it.
- **Dropped:** a ticket's link to a 1.0 record (noted), and the query part of the page address it was sent from, which can carry a sign-in token.
- Notes give the ticket's number and counts, never what a ticket says, who asked, or a file name. The copy's records (`forge_legacy_links`) leave those out too.

**Tasks** (module `tasks`, port slice 43). Nobody is notified.

- **Tasks** get 2.0's next numbers (`TASK-NNNNNN`) and keep their title, description, assignee, location, dates and who added them. A task deleted in 1.0 isn't copied, with a note.
- **Status.** Assigned and acknowledged tasks are Open; who acknowledged one is in its history. Started, completed and cancelled ones are In Progress, Completed and Canceled. Medium priority is Normal. A status or priority 2.0 lacks becomes Open or Normal, with a note.
- **Due dates** were a day in 1.0, late once the day was over: they are due at 11:59 PM that day in the company's time zone.
- **An assignee who isn't in 2.0's Personnel** is named in the description, and the task is unassigned. So is the department, which 2.0's tasks don't have.
- **Subtasks and the checklist** come across with what is done, when and by whom, and so does the task's history.
- **Calendar.** Events and reminders are linked to their task, including those copied before tasks were.
- **Records are copied once.** Finish changes to tasks in 1.0 before the copy, or bring them across by hand. An item or history entry added later in 1.0 is added by the next apply.

**1.0's titled safety records** (modules `forklifts`, `cranes` and `machines`, port slice 44; `hot_work`, `confined_space`, `heights`, `electrical`, `chemicals`, `warehouse`, `manufacturing`, `contractors`, `process_safety`, `environmental`, `emergency_response`, port slice 45). 1.0 kept these as titled rows without the facts 2.0's trucks, permits, chemicals, racks, contractor companies and the rest need, so none becomes one of those.

- **Each is copied to read**, on its module's Records from 1.0 page: title, category, status, date, location, person and every other field 1.0 saved.
- **Hot work, confined space, heights and electrical** records are on their permit type's page (`/permits/hot-work/records`). **An emergency response record** shows 1.0's response type as its category, and the company's day it was activated as its date.
- **Location and person** are linked only when 1.0 linked them. A location or name that was only typed stays as typed. A record with no linked location is seen only by people with a company-wide right to the module.
- **Files** (port slice 47) show on the record: photos and PDFs 1.0 kept inside it (up to 10 MB, uploaded to `forge-evidence`), files in 1.0's storage (up to 25 MB, read there), and links to 1.0's old Firebase storage that `firebaseFiles` lists. They count with photos. Any other is noted, without its name. A record copied before slice 47 gets its files on the next `apply`. Closed lockouts' files come the same way.
- **Left out, and counted in the notes:** files whose own or field name is private, medical details, who was hurt, birth dates, licence, social security, tax and bank numbers, passwords and access tokens. What to leave out is told by a field's name, so read a few records of each module before switching it. The note doesn't name them, and the link's snapshot leaves out 1.0's payload.
- **A record deleted in 1.0** isn't copied, with a note.
- **1.0's starter library** isn't copied, with one note per module saying how many: job safety analyses loaded in bulk (`reportedBy` "JSA Library Seed" and `notes` "Seed v1"), marked compliant though nobody did the work. One that has been changed since, or that has a site, location or person, is copied.
- **Enter what is still current in 2.0** (trucks, cranes, machines, operators, open permits and spaces, chemicals and their safety data sheets, racks, lines, contractor companies, environmental permits, emergency plans) from these records before relying on 2.0's checks and reminders.

**Not copied yet:** purchase request and transfer items of safety supplies, EHS audit template versions, and certificate templates with their images. Every copied 1.0 row is kept whole in `forge_legacy_links.snapshot` (except message text, what Help Desk tickets say and who asked, the fields of 1.0's titled safety records and lockouts, inline LOTO photos, medical visits, workers' comp forms, and the private details of company drivers and DOT records), so nothing else 2.0 has no field for is lost. That table, the runs and the cutover records are readable only by the server.

## Running it on Aurora

In production 2.0 lives in 1.0's Aurora (the `forge2` schemas; see [DEPLOY_2X_PRODUCTION_PLAN.md](DEPLOY_2X_PRODUCTION_PLAN.md)), and the copy runs as an **ECS one-off task inside the VPC**, like 1.0's own migrations. There is no bastion. Its 1.0 and 2.0 are the same database: 1.0's tables in `public`, 2.0's in `forge2`. Before the first copy, 2.0's migrations are applied with `migrate-aurora` (below).

**Image.** `scripts/aurora/Dockerfile`, built from the repo root (`docker build -f scripts/aurora/Dockerfile -t forge2-tools .`). It holds Node 22, psql 15, Amazon RDS's certificate authorities, the AWS SDK (Secrets Manager and S3) and only the scripts. Its default command is `migrate-aurora`, and the copy overrides the command. The task definition lives in 1.0's infrastructure, not here.

**Task environment** (the same task definition serves both tools):

| Variable | Value |
|---|---|
| `AWS_REGION` | `us-east-1` |
| `FORGE_2X_LAYOUT` | `aurora` |
| `FORGE_2X_DATABASE_SECRET_ARN` | the `forge2_migrator` secret, `forge-<env>-secrets-forge2-migrator` |
| `FORGE_1X_DATABASE_SECRET_ARN` | the 1.0 read-only login's secret, `forge-<env>-secrets-forge2-copy-reader` |
| `FORGE_2X_DATABASE_HOST`, `FORGE_1X_DATABASE_HOST`, `…_NAME`, `…_PORT` | only when a secret doesn't hold them (RDS's secret JSON has `host`, `port` and `dbname`; a login-only secret doesn't) |
| `…_SSLMODE` | optional. The default `require` already checks the certificate chain against RDS's authorities in the image; `verify-full` checks the host name too |
| `PGOPTIONS` | optional, e.g. `-c statement_timeout=0` if the logins have a timeout shorter than a whole company's apply |

A secret is either RDS's JSON (`username`, `password`, `host`, `port`, `dbname`) or a `postgresql://` URL. The password reaches psql through `PGPASSWORD`, never its command line, and the tools never print it.

**Commands** (the container command override; the reviewed mapping file and every report go under one S3 prefix, because a task's own disk is gone when it stops):

```
OUT=s3://forge-<env>-documents-511343547817-us-east-1/forge2/migration-runs/<tenant id>/

["scripts/legacy-migration/migrate-tenant.cjs", "inventory", "--tenant", "<1.0 tenant id>", "--org", "<2.0 organization id>", "--out", "$OUT"]
   … download <tenant id>-map.json from $OUT, review it, upload it back …
["scripts/legacy-migration/migrate-tenant.cjs", "plan",   "--tenant", "…", "--org", "…", "--out", "$OUT"]
["scripts/legacy-migration/migrate-tenant.cjs", "apply",  "--tenant", "…", "--org", "…", "--out", "$OUT", "--operator", "<name>"]
["scripts/legacy-migration/migrate-tenant.cjs", "verify", "--tenant", "…", "--org", "…", "--out", "$OUT", "--operator", "<name>"]
["scripts/legacy-migration/migrate-tenant.cjs", "switch", "--tenant", "…", "--org", "…", "--out", "$OUT", "--operator", "<name>", "--module", "<module>"]
```

Each is one `aws ecs run-task` on the cluster `forge-<env>-ecs-platform`, launch type Fargate, in the private subnets, with a security group the database's security group admits. The task's log (`/forge/<env>/forge2-tools`) has the counts and where the reports went. The reports and SQL in S3 hold personal data, as above: the prefix is readable only by the task role and the operators, and it is deleted once the company is switched.

**Database logins** (an administrator sets them up once; neither is a superuser):
- `forge2_migrator`, created by the platform shim; ops sets its password and stores it in the secret. The copy writes 2.0 as this login, which owns every `forge2` object. It needs `TEMP` on the database (PUBLIC has it by default) for the copy's temporary table of users.
- A 1.0 read-only login for the copy, e.g. `forge2_copy_reader`: `CONNECT`, `USAGE` on schema `public`, and `SELECT` on the tables the copy reads (`tenants`, `tenant_settings`, `users`, `persons`, `authentication_identities`, `user_tenant_memberships`, `membership_role_assignments`, `roles`, `forge_documents`, and the `industrial_*` tables of the copied modules, including `industrial_training_records`, `industrial_training_sources`, `industrial_training_assignments`, `industrial_training_assignment_assignees` and `industrial_training_completions`, and for equipment `industrial_equipment` and `industrial_equipment_document_links` (counted), and for scan `qr_links`, `qr_link_versions`, `industrial_qr_link_scan_events`, `industrial_qr_link_audit_events`, the four `industrial_scan_*` tables, `industrial_fleet_vehicles` and `industrial_loto_procedures`, and for LOTO `industrial_loto_procedures`, `industrial_loto_energy_sources`, `industrial_loto_isolation_points`, `industrial_loto_steps`, and `industrial_loto_records` and `industrial_loto_procedure_revisions` (counted), and for workers' comp the seven `industrial_workers_comp_*` tables and `industrial_attachments`, and for inspections `industrial_inspections` and `platform_ehs_audit_templates`, and for observations `industrial_observations`, `industrial_jsas`, and fleet's `industrial_fleet_vehicles`, `industrial_fleet_mileage_history`, `industrial_fleet_engine_hours_history`, `industrial_fleet_assignment_history`, `industrial_fleet_maintenance`, `industrial_fleet_documents`, `industrial_fleet_drivers`, `industrial_fleet_driver_settings` and `industrial_dot_compliance_records`, and for emergency alerts `industrial_emergency_alerts` and the `industrial_emergency_alert_*` tables for versions, channels, recipients, acknowledgments, deliveries, templates, groups, group members, CAP feeds and settings, for messaging the four `industrial_messaging_*` tables, `support_tickets`, `support_ticket_messages`, `support_ticket_events`, `support_ticket_attachments`, `support_ticket_tags`, `support_ticket_watchers` and `support_tags`, and `industrial_tasks`, `industrial_task_subtasks`, `industrial_task_checklist_items` and `industrial_task_activity`, and `industrial_forklift_records`, `industrial_cranes_rigging_records` and `industrial_machine_safety_records`, and for the other titled records `industrial_hot_work_records`, `industrial_confined_space_records`, `industrial_working_at_heights_records`, `industrial_electrical_safety_records`, `industrial_chemical_safety_records`, `industrial_warehouse_safety_records`, `industrial_manufacturing_safety_records`, `industrial_contractor_safety_records`, `industrial_process_safety_records`, `industrial_environmental_safety_records` and `industrial_emergency_response_records`). No `BYPASSRLS`: 1.0 forces row level security on these tables, and the copy reads as the company it is copying.

**IAM** (the task role; the execution role only pulls the image and writes the log):
- `secretsmanager:GetSecretValue` on the two secrets, and `kms:Decrypt` on their key through Secrets Manager (`kms:ViaService` = `secretsmanager.us-east-1.amazonaws.com`).
- `s3:GetObject` and `s3:PutObject` on `arn:aws:s3:::forge-<env>-documents-511343547817-us-east-1/forge2/migration-runs/*`, `s3:ListBucket` on the bucket with an `s3:prefix` condition of `forge2/migration-runs/*` (so a mapping file that isn't there yet reads as missing, not as forbidden), and `kms:GenerateDataKey` and `kms:Decrypt` on the bucket's key.
- `s3:PutObject` and `s3:GetObject` (verify checks uploads with a HEAD request, which needs `GetObject`) on `arn:aws:s3:::<2.0 bucket>/<2.0 key prefix>forge-evidence/*` and `…forge-loto/*` (LOTO photos) and `…forge-wc-forms/*` (signatures on workers' comp forms), and `kms:GenerateDataKey` and `kms:Decrypt` on that bucket's key: for the photos 1.0 kept inside records, uploaded to 2.0's evidence storage. Add `FORGE_2X_EVIDENCE_STORE=s3://<2.0 bucket>/<2.0 key prefix>` (or 2.0's `FORGE_S3_BUCKET` and `FORGE_S3_KEY_PREFIX`) to the task environment.
- Nothing else: the copy records 1.0's files where 1.0 keeps them and never reads them.

**Users on Aurora.** Users are created exactly as Cognito sign-in creates them, through `forge_identity_link_user`, keyed by the 1.0 user's Cognito subject. Each becomes a row in `forge2_auth.users`, with the subject in `cognito_sub`, a `forge2.users` directory row, and a `forge_identity_links` row. When the person first opens 2.0, sign-in finds that link and they are the same user. A 1.0 user who never signed in has no subject and isn't copied (as on Supabase).

## Testing it locally

```
node scripts/legacy-migration/dev-source-db.cjs
node --experimental-strip-types --test scripts/legacy-migration/forge1xMap.test.cjs
node --experimental-strip-types scripts/legacy-migration/legacy-migration-db.cjs
```

The first builds an empty 1.0 database (`forge1x_source`) in the local Supabase container from all of 1.0's migrations (about a minute). The second tests the field mapping. The third seeds a 1.0 company with the awkward cases real data has (including unplaced OSHA drafts, training of both kinds, training records for a former employee with no 1.0 personnel record, inline photos, equipment imported from Firebase, and QR codes on a site, on deleted (then restored) equipment and on LOTO procedures, and LOTO procedures with child rows, from Firebase, with no equipment record and on deleted equipment; uploads go to a temporary folder), runs inventory → plan → apply → apply again → verify → switch against a throwaway 2.0 company, checks the results, and removes both companies. Against your own local copy of a 1.0 company, pass `--source-db forge1x_source` instead of setting `FORGE_1X_DATABASE_URL`.

On an Aurora-shaped database (plain Postgres 15 with pgvector, no Supabase), with 1.0 and 2.0 in one database as in production:

```
docker run -d --name forge2-aurora-tools -e POSTGRES_PASSWORD=postgres pgvector/pgvector:pg15
node --experimental-strip-types scripts/aurora/aurora-tools-db.cjs
```

It builds 1.0's schema, applies the platform shim, runs `migrate-aurora` (dry run, a real run, a second run reading its connection from a Secrets Manager secret, a wrong login, a failing migration), then runs the whole test above on the `aurora` layout: reading 1.0 through a read-only login and writing 2.0 as `forge2_migrator`. CI runs both, and `scripts/aurora/connection.test.cjs`, on every pull request.
