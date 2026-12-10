# Copying a company's data from Forge 1.0 into 2.0

Phase 4 of [CONSOLIDATION_1X_INTO_2X_PLAN.md](CONSOLIDATION_1X_INTO_2X_PLAN.md). One 1.0 company (tenant) is copied into one 2.0 company (organization), then switched to 2.0 one module at a time.

Covered so far: **structure** (sites, divisions, departments, positions), **users**, **personnel**, **incidents** (with their files), **OSHA** (cases and Form 300A), **corrective actions**, **forms** (with their submissions) and **safety supplies**. Other modules come later.

## The tool

`scripts/legacy-migration/migrate-tenant.cjs` (Node 22, psql):

```
node --experimental-strip-types scripts/legacy-migration/migrate-tenant.cjs <command> --tenant <1.0 tenant id> --org <2.0 organization id> [options]
```

| Command | What it does | Writes to 2.0 |
|---|---|---|
| `inventory` | Counts the 1.0 records and writes a draft mapping file to review | No |
| `plan` | Works out the copy: a report (`.json`) and the exact SQL `apply` would run (`.sql`) | No |
| `apply --operator <name>` | Runs that SQL in one transaction. If anything fails, nothing is copied and a failed run is recorded | Yes |
| `verify --operator <name>` | Checks that nothing is left to copy, every copied record still exists in 2.0, and nothing changed in 1.0 since | A run row |
| `switch --module <m> --operator <name>` | Records that module as moved to 2.0. Only allowed straight after a successful verify | A cutover row |

Connections:
- **1.0** is read through `FORGE_1X_DATABASE_URL` or `FORGE_1X_DATABASE_SECRET_ARN`, and only read. The tool reads as the company being copied (`app.current_tenant_id`), so a plain read-only login is enough: 1.0's row level security shows it that company and nothing else.
- **2.0** is written through `FORGE_2X_DATABASE_URL` or `FORGE_2X_DATABASE_SECRET_ARN` (`SUPABASE_DB_URL` still works), or the local Supabase container when none is set.
- **`FORGE_2X_LAYOUT`** says where 2.0's tables are: `supabase` (the default: `public.*` and `auth.users`) or `aurora` (`forge2.*` and `forge2_auth.users`, inside 1.0's Aurora).

See [Running it on Aurora](#running-it-on-aurora) for the secrets and the rest.

Output goes to `.legacy-migration/` (git-ignored), or `--out <dir>`, which may be an `s3://bucket/prefix/` location. `--map` may be one too. **It holds personal data**: the SQL and reports contain names, dates of birth, addresses and injury details. Keep it on the operator's machine, don't attach it to tickets or chats, and delete it once the company is switched.

## Procedure for one company

1. **Make the 2.0 company** in Creator, with its time zone. Times in 1.0 without an offset are read in that zone (or the 1.0 tenant's when the 2.0 company has none).
2. **Inventory.** `inventory` writes `.legacy-migration/<tenant>-map.json`. It won't overwrite a file that's already there.
3. **Review the mapping file** (below). Every OSHA division needs a location; `plan` refuses a file with a mistake in it and lists each one.
4. **Plan.** Read the counts and the notes in the report. Notes say what was changed or left out and why (for example "No severity in 1.0; set to Minor. Review it.").
5. **Apply.** Running it again later copies only what isn't copied yet, so it can be re-run after fixing 1.0 data or the mapping. The counts list files on their own line; they're switched with `incidents`.
6. **Spot-check in 2.0.** A few people, incidents, OSHA logs, corrective actions, form submissions and supply rooms, side by side with 1.0. Fix anything a note asked you to review.
7. **Verify.** It must pass before anything is switched.
8. **Switch** each module (`structure`, `users`, `personnel`, `incidents`, `osha`, `corrective_actions`, `forms`, `supplies`), after checking it with the company. Then point the company's users at 2.0 for that module.

Between apply and switch, the company should stop entering data in 1.0 for those modules. If they don't, verify reports each record changed in 1.0 after it was copied. For most records it goes by 1.0's last-changed time. For users it compares their access and roles, and for Form 300A the details, because those can change without that time moving. **Records are copied once.** Bring the change across in 2.0 by hand, then run `verify --accept-changed yes`.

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
7. **Try it.** An employee who signed in 1.0 sees the policy as **Signed** with the 1.0 date, and their signed copy is on their profile under **Forms & Acknowledgments**. An employee who hasn't signed sees **Not signed yet**, and their kiosk submission waits for a supervisor signature.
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
  "defaultRole": "employee"
}
```

- **sites**: an existing 2.0 location, or `null` to create a location from the site. The draft matches by site key against location code, then by name. When it can't match, it creates a new location.
- **oshaDivisions**: 1.0 keeps an OSHA 300 log (and a 300A) per *division*; 2.0 keeps them per *location*. Each division maps to a 2.0 location id, `site:<1.0 site id>` (the location that site becomes), or `new` (a location named after the division). The draft picks a location or site with the same name, otherwise `new`. A case with no division goes on its site's location.
- **roles**: 1.0 role codes to 2.0 tenant roles (`company-owner`, `company-administrator`, `location-administrator`, `supervisor`, `employee`, `read-only`). The draft guesses from the code's name; check it. Users without a mapped role get `defaultRole`.

## What happens to the data

**Structure.** Site names have extra spaces collapsed; code, address and active status are kept. Divisions come from the company's division list and from every division a department, person or record names. Archived departments and positions are copied inactive. Departments with the same name at the same location become one 2.0 department, and positions with the same name in one department become one position (1.0 often has these repeats). Each 1.0 record still keeps its own link, so several can point at one 2.0 department, position or location; the mapping file can also point two 1.0 sites at one location.

**Users.** Only users who can sign in to 2.0: an active membership in the company and a Cognito identity. Their Cognito login is linked (`forge_identity_link_user`), so they sign in to 2.0 as before. Users who never signed in, or whose access is suspended, revoked or expired, are left out with a note.

**Personnel.** Names are split from the display name when 1.0 didn't store them separately ("Lee, Pat" too). Date of birth, sex and home address go into the restricted `forge_personnel_sensitive` table, and the first two emergency contacts are copied. Supervisors known only by name are matched when exactly one employee has that name. Two active people can't share an employee number in 2.0 (EMP-0042 and 42 count as the same), so the second is copied without it, with a note. 2.0 also requires a person's position to belong to their department. 1.0 didn't, so a person whose position is in another department is copied without the position, with a note to set it in 2.0.

**Incidents.** 1.0 kept most fields in the record's payload, sometimes as JSON text encoded more than once, with field names that differ between the app and spreadsheet imports; all of these are read. 1.0 had no incident numbers. They're given in the order incidents happened, per year (`INC-2025-000001`), and 2.0's numbering continues after them. 1.0 "closed" stays closed, "in workflow" becomes approved, and everything else submitted. Witnesses, the reporter and people not on file are kept as named people on the incident. Archived (deleted) incidents aren't copied. Copied incidents don't raise "incident submitted" events, so AI Watch and notifications don't fire for old records.

**OSHA cases.** Each goes on the location its division maps to. 1.0 case numbers are kept (`7` becomes `2025-007`); when two cases on one log share a number, the one that happened first keeps it and the other is renumbered after the highest number on that log. Days away and restricted are capped at 180, as OSHA requires. A recordable case missing its outcome or type is copied as pending, to be completed. 2.0 flags privacy only on recordable cases, so a 1.0 privacy case copied as pending gets the name "Privacy Case" instead of the worker's; mark it private when completing it. A case linked to an incident by the incident's imported (Firebase) id is matched as 1.0 matches it, and takes that incident's division when it has none of its own. An archived case is kept as voided, with the reason. Cases with no injury date, or one in the future, aren't copied.

**Form 300A.** From the company's division settings, then the older per-site copies (the first for a location and year wins). A 300A that 1.0 shows as certified is certified again in 2.0, through 2.0's own certification, so the totals are 2.0's count of the copied cases. One missing details 2.0 needs is copied as a draft, with a note.

**Incident files.** 2.0 keeps 1.0's file storage, so files aren't copied: each file 1.0 shows on an incident is recorded as evidence on the 2.0 incident, pointing at the object 1.0 stored (`storage_bucket` `forge-1x-documents`, `storage_path` 1.0's object key). 2.0 only reads those objects; archiving the evidence in 2.0 leaves the object alone. The uploader is kept when they have a 2.0 login. Files 1.0 deleted, never finished uploading or flagged as malware aren't recorded, nor documents from another part of 1.0 that an incident names (1.0 serves only incident attachments from an incident), and neither are attachments older imports kept only by name or link; each gets a note. A file attached in 1.0 after the copy fails verify until `apply` is run again, which records just that file. 2.0 opens these files with the S3 storage driver (`FORGE_STORAGE_PROVIDER=s3`, `apps/web/src/lib/platform/storageS3.ts`), which reads them from `FORGE_1X_DOCUMENT_BUCKET`, 1.0's `S3_DOCUMENT_BUCKET`; with Supabase Storage they are listed but can't be downloaded.

**Corrective actions.** 1.0 wrote these from several places (the manual form, inspection completion, QR issue reports, sanitation, the Firebase import), each with its own words, all read as 1.0's own reports read them:
- **Status:** open words (`OPEN`, `ACTIVE`, which the manual form writes, `SUBMITTED`, `APPROVED` and so on) become open, `IN_PROGRESS` in progress, and cancelled ones canceled. `COMPLETED` (or `CLOSED`, `RESOLVED`, `VERIFIED`), or an unknown status with a completion date, becomes **closed**, dated when 1.0 completed it. 1.0 has no verification step, so copies aren't sent to 2.0's verifiers; the closure note says so and keeps 1.0's close-out notes and who closed it out. Any other status is copied as open, with a note.
- **Severity** comes from 1.0's priority: LOW, MEDIUM, HIGH, CRITICAL, and sanitation's MAJOR (high). Inspection CAPAs have none in 1.0 and become moderate, as 2.0's own inspection CAPAs do. An unknown priority becomes moderate, with a note.
- **Source:** inspection CAPAs show "Inspection in 1.0: <inspection title>". QR issue reports, sanitation and other 1.0 sources are recorded as Other, named the same way, and manual ones as Manual. 1.0 inspections aren't copied yet, so there's no link to the inspection itself.
- **Owner:** the 1.0 person's 2.0 record, with their login when they have one (reminders and "assigned to me" go by it). When they have no 2.0 record, their name is written into the description. A QR report's person is the one who reported it, so it's recorded as "Reported by", not as the owner.
- **Location** comes from the site, and the **division** from the department.
- **Due date:** the end of the due day, as for 2.0's inspection CAPAs. The required action becomes the action plan, and the finding goes in the description.
- **Numbering** goes in the order the CAPAs were raised (`CA-000001`…), skipping numbers 2.0 already uses, and 2.0's own numbering carries on after them.
- No linked Task is made. 1.0 had none, and the CAPA works without one; its workflow is started the first time it's opened.
- Archived (deleted) CAPAs aren't copied.
- Photos 1.0 kept inside the CAPA (inspection, QR and close-out photos) aren't copied: 1.0 stored them inline in the record, not as files. Each CAPA with photos gets a note, and they stay in the copied snapshot.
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
- **Photos aren't copied yet.** 1.0 kept them inside the answers, not as files, and 2.0 keeps photos as evidence files. Each submission with photos gets a note, and they stay in the copied snapshot.
- **Not carried over yet:** the policy text 1.0 adds to Producers Rice Mill's MVR consent form by code (`producers-mvr-policy.ts`). It is not part of the form in 1.0, so it has to be added to that form in 2.0 by hand.

**Safety supplies.** The catalog, the supply rooms and what is in them, PPE held by people, and the stock history:
- **Before the copy, finish open work in 1.0:** open supply requests, purchase orders, cycle counts, kits and recalls aren't copied. Close or receive them in 1.0 first, or recreate the open ones in 2.0 after the switch. Stock 1.0 had reserved for open requests is copied as on hand with nothing reserved, with a note, and 1.0's reservation history is left out.
- **Categories** match 2.0's built-in ones by code. Others are added.
- **Supply rooms** take their site's location. A room with no site isn't copied, and neither is its stock or history, with a note: 2.0 keeps every room at a location. A room whose code 2.0 already uses is copied as `<code>-1X`.
- **Vendors** keep their number. One whose name 2.0 already has isn't copied.
- **Items** keep their 1.0 number (`SSI-000001`) unless 2.0 already uses it; then it gets a suffix (`SSI-000001-1X-…`), with a note. Vendors do the same. 2.0 tracks lots or serial numbers, not both, and keeps expiry dates on lots. An item that tracked both keeps serial numbers. One that tracked expiry tracks lots too (a serialized one drops expiry). Each change gets a note. Required training is kept for the courses 2.0 finds by code. A maximum below the minimum is left empty. Short name, GL account and cost center go in the notes.
- **Sizes, stock, lots and serialized units** are copied per room. A lot number that appears twice in one room is merged into the first, with the quantities added.
- **PPE assignments:** assigned stays assigned. Returned and lost ones are copied as returned, a lost one with condition and disposition lost. The location comes from the unit, the lot, the person's site or the item's room.
- **Stock history:** each 1.0 transaction becomes a 2.0 movement with its quantities before and after, so the movements and usage reports cover 1.0's history. Counts, scrap, damage and expiry write-offs become adjustments with the 1.0 type as the reason ("Scrap in 1.0: wet").
- 2.0's item, unit and vendor numbering carries on after the copied numbers.
- 1.0's issue records (who signed for what, with the signature) aren't copied; each issue is in the stock history as a movement, and the signed record stays in 1.0.
- After the copy, **2.0's daily supply reminder** sends one digest of low stock, expiring lots and replacements due to each person who handles them. Copied PPE that is overdue for replacement is in it.

**Not copied yet:** the other modules, and their files (inspection photos, discipline documents, messaging attachments). Every copied 1.0 row is kept whole in `forge_legacy_links.snapshot`, so nothing 2.0 has no field for is lost. That table, the runs and the cutover records are readable only by the server.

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
- A 1.0 read-only login for the copy, e.g. `forge2_copy_reader`: `CONNECT`, `USAGE` on schema `public`, and `SELECT` on the tables the copy reads (`tenants`, `tenant_settings`, `users`, `persons`, `authentication_identities`, `user_tenant_memberships`, `membership_role_assignments`, `roles`, `forge_documents`, and the `industrial_*` tables of the copied modules). No `BYPASSRLS`: 1.0 forces row level security on these tables, and the copy reads as the company it is copying.

**IAM** (the task role; the execution role only pulls the image and writes the log):
- `secretsmanager:GetSecretValue` on the two secrets, and `kms:Decrypt` on their key through Secrets Manager (`kms:ViaService` = `secretsmanager.us-east-1.amazonaws.com`).
- `s3:GetObject` and `s3:PutObject` on `arn:aws:s3:::forge-<env>-documents-511343547817-us-east-1/forge2/migration-runs/*`, `s3:ListBucket` on the bucket with an `s3:prefix` condition of `forge2/migration-runs/*` (so a mapping file that isn't there yet reads as missing, not as forbidden), and `kms:GenerateDataKey` and `kms:Decrypt` on the bucket's key.
- Nothing else: the copy records 1.0's files where 1.0 keeps them and never reads them.

**Users on Aurora.** Users are created exactly as Cognito sign-in creates them, through `forge_identity_link_user`, keyed by the 1.0 user's Cognito subject. Each becomes a row in `forge2_auth.users`, with the subject in `cognito_sub`, a `forge2.users` directory row, and a `forge_identity_links` row. When the person first opens 2.0, sign-in finds that link and they are the same user. A 1.0 user who never signed in has no subject and isn't copied (as on Supabase).

## Testing it locally

```
node scripts/legacy-migration/dev-source-db.cjs
node --experimental-strip-types --test scripts/legacy-migration/forge1xMap.test.cjs
node --experimental-strip-types scripts/legacy-migration/legacy-migration-db.cjs
```

The first builds an empty 1.0 database (`forge1x_source`) in the local Supabase container from all of 1.0's migrations (about a minute). The second tests the field mapping. The third seeds a 1.0 company with the awkward cases real data has, runs inventory → plan → apply → apply again → verify → switch against a throwaway 2.0 company, checks the results, and removes both companies. Against your own local copy of a 1.0 company, pass `--source-db forge1x_source` instead of setting `FORGE_1X_DATABASE_URL`.

On an Aurora-shaped database (plain Postgres 15 with pgvector, no Supabase), with 1.0 and 2.0 in one database as in production:

```
docker run -d --name forge2-aurora-tools -e POSTGRES_PASSWORD=postgres pgvector/pgvector:pg15
node --experimental-strip-types scripts/aurora/aurora-tools-db.cjs
```

It builds 1.0's schema, applies the platform shim, runs `migrate-aurora` (dry run, a real run, a second run reading its connection from a Secrets Manager secret, a wrong login, a failing migration), then runs the whole test above on the `aurora` layout: reading 1.0 through a read-only login and writing 2.0 as `forge2_migrator`. CI runs both, and `scripts/aurora/connection.test.cjs`, on every pull request.
