# Port slice 23: Import Center

1.0 had a universal import platform (`legacy/forge-platform`: `packages/imports`, `apps/platform-api/src/modules/imports`, `apps/worker-service/src/adapters`, migrations 0022–0027). A file went through upload, malware scan, mapping, validation, preview, approval, queued batch execution and rollback. Every row had a journal entry, duplicate candidates, errors, retries and a rollback classification. Authorized adapters covered personnel, fleet vehicles, departments, sites, positions, employment types and training records.

2.0 keeps that model: the job, its rows and the state machine live in the database, and the adapters run in the app. It adds chemicals and chemical containers, which brings in 1.0's sanitation chemical list (the data migration left over from slice 22).

Menu: **System Tools** → Import Center (`/imports`).

## What it does

### Import types

| Type | Matched on | Notes |
|---|---|---|
| Personnel | Employee number, else email | Location, department, position by name or code; supervisor by email. A row with neither key is always created (warning). |
| Locations | Code, else name | Needs `tenant.settings.manage`; written directly with an audit entry (2.0 has no other create path). |
| Departments | Name + location | Blank location = company-wide. |
| Positions | Name + department | |
| Training records | Person + course + completion date | Person by employee number or email, course by code or name. A completion is never updated; the same one again is skipped. |
| Fleet vehicles | VIN, else unit number | Reuses the fleet CSV import (slice 11) and its header recognition; the mapping is shown read-only. |
| Chemicals | Product name + manufacturer (case-insensitive) | Through `forge_chemical_save` / `_review` / `_add_sds`. 1.0 columns map directly: `approved_areas` → restricted to those locations, `restricted_areas` / concentration → conditions of use, `ppe_required` → PPE, `status`. If approval would be refused for want of an SDS, the chemical stays requested (warning). |
| Chemical containers | Product + location + area + lot | Through `forge_chemical_container_save`, so storage problems are checked as usual. |

### Steps

1. **Upload** (`/imports/new`): choose the type and a CSV (up to 10 MB, private bucket `forge-imports`), optionally a saved mapping. A template CSV is offered for each type. The file's SHA-256 is kept; a file already imported for the same type gets a warning on the preview.
2. **Map**: each column to a field, recognised from the field's key, label and aliases (including 1.0 column names). Required fields are flagged; a field takes one column. A mapping can be saved per type.
3. **Preview**: every row is cleaned (dates in ISO or US form, numbers, emails, lists as `a; b` or 1.0 JSON arrays, enum aliases such as "Gallons" → gal) and checked. Rows show problems (not imported), warnings, a match with an existing record or an earlier row of the file, and the planned operation: create, update or skip. Duplicates are skipped or updated (option); an update writes only the cells the row gives and never clears a value.
4. **Approval**: an import that would create or update at least the threshold of rows (100) needs approval by someone other than the uploader. Sent back needs a note and returns it to validation.
5. **Run**: rows are applied in batches of 50. Each row takes its result once (`forge_import_record_row` refuses a second), so an interrupted run resumes where it stopped. A failing row is recorded with its error and the run continues. Failed rows can be retried (5 attempts), and the errors download as CSV.
6. **Rollback** (`imports.manage`), within the rollback window (30 days), with a reason. Rows are reversed newest first:
   - a created record is removed unless something now depends on it (for example a person with training records, a location with people, a chemical with containers, an uploaded SDS or exposures, a vehicle with inspections);
   - an updated record is restored only if it still matches what the import wrote.

   A row that can't be reversed is kept, with the reason, and the job ends **partly rolled back**. An import whose records a later import changed can't be rolled back until that one is.
7. **History**: every job, its counts, who ran and approved it, and its journal (upload, validation, approval, run, retries, rollback), which can't be changed.

### Settings (`/imports/settings`)

| Setting | Default | Range |
|---|---|---|
| Approval needed from | 100 rows | 1–100,000 |
| Rollback window | 30 days | 0–365 |
| Largest file | 5,000 rows | 1–50,000 |

Saved mappings can be removed here.

## Permissions

| Permission | Lets you |
|---|---|
| `imports.view` | See imports, rows, results and history |
| `imports.run` | Upload, map, validate and run imports, for types whose records you may also change |
| `imports.approve` | Approve large imports uploaded by someone else |
| `imports.manage` | Roll back, manage saved mappings and change settings |

All are company-wide. Running a type also needs that module's own write permission (for example `chemicals.manage`). Defaults: safety manager view, run and approve; company admin, company administrator and owner all four.

## Schema

`20261130110000_s23_import_center.sql`:
- **Tables:** `forge_import_settings`, `forge_import_profiles` (saved mappings), `forge_import_jobs` (`IMP-2026-0001`), `forge_import_rows` (raw and mapped cells, problems, warnings, planned operation, duplicate, outcome, target record, before and after images, rollback class), `forge_import_journal`.
- **Status:** uploaded → validated → (awaiting approval → approved) → running → completed / completed with errors / failed → rolling back → rolled back / partly rolled back; canceled before running.
- **Workflow functions** (service role only): `forge_import_create_job`, `forge_import_stage`, `forge_import_transition` (submit, approve, reject, start, finish, fail, cancel), `forge_import_record_row`, `forge_import_retry_row`, `forge_import_begin_rollback`, `forge_import_record_rollback`, `forge_import_finish_rollback`.
- **Guards:** jobs and rows change only inside those functions; an applied row's data and result are fixed and it can only move on to rolled back or refused; the journal is append-only.

`20261130120000_s23b_import_rollback.sql`: `forge_import_dependents`, `forge_import_rolling_back_target`, and `forge_chemical_remove_imported` / `forge_chemical_container_remove_imported`, which remove an imported chemical or container only while its import is rolling back and nothing depends on it.

App: `src/lib/forgeImportRules.ts` (fields and aliases, mapping, row checks, match keys, state machine mirror), `forgeImportAccess.ts`, `forgeImportServer.ts`, `forgeImportAdapters.ts`; pages under `src/app/(back)/imports/`, components under `src/components/imports/`.

## Tests

- **Unit:** `node --experimental-strip-types --test apps/web/tests/port-s23-import-rules.test.cjs` (10)
- **Database:** `node apps/web/tests/port-s23-imports-db.cjs` (needs Docker): state machine, approval by someone else, once-only row results, retry limit, rollback window and the later-import block, rollback helpers, guards, no direct access, permissions, menu and bucket.
- **Playwright:** `port-s23-imports.spec.cjs` (3): a personnel CSV with a bad row and a duplicate through preview, run and rollback; a chemicals CSV with 1.0 columns restricted to the listed location; approval above the threshold refused for the uploader, and a view-only user can't run.
- **Clean-up:** each run removes only its own tagged records, as `supabase_admin` in replica mode, children first.

## Remaining

- Excel (.xlsx) files; CSV only for now.
- Large files run in batches from the browser; 1.0's background worker and malware scan of uploads aren't ported.
- Locations, training records, vehicles and containers have database and adapter coverage but no browser test.
