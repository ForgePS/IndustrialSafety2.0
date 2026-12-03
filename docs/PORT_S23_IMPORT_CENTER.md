# Port slice 23: Import Center

1.0 had a universal import platform (`legacy/forge-platform`: `packages/imports`, `apps/platform-api/src/modules/imports`, `apps/worker-service/src/adapters`, migrations 0022–0027). A file went through upload, malware scan, mapping, validation, preview, approval, queued batch execution and rollback. Every row had a journal entry, duplicate candidates, errors, retries and a rollback classification. Authorized adapters covered personnel, fleet vehicles, departments, sites, positions, employment types and training records.

2.0 keeps that model: the job, its rows and the state machine live in the database, and the adapters run in the app. It adds chemicals and chemical containers, which brings in 1.0's sanitation chemical list (the data migration left over from slice 22). Slice 23c adds Excel workbooks, the malware scan of every upload and background runs. Slice 23e lists a workbook's sheets on upload and lets someone take over a run whose person can no longer continue it. Slice 24c adds storage racks and dock doors (Warehouse Safety).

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
| Storage racks (24c) | Rack number (company-wide), else label + location | Through `forge_warehouse_rack_save`; needs `warehouse.manage` (company-wide). Location required (name or code); zone by name at that location. Rack type, yes/no and capacity columns accept the rack CSV export's own headings and labels ("Beam capacity (lb)", "Plaque posted", "Push-back"). A rack number only matches an existing rack; new racks are numbered. The bay capacity can't be less than one beam level's; set-up limits as on the rack form. Last internal and expert inspection dates are taken for new racks only (never in the future); on an update they are ignored with a warning, since inspections set them. |
| Dock doors (24c) | Door number + location | Through `forge_warehouse_dock_save`; needs `warehouse.manage` (company-wide). Leveler, restraint and status accept labels and common names ("Hydraulic leveler", "Wheel chocks"); plate capacity 1–200,000 lb, and needed unless the leveler type is none. |

### Steps

1. **Upload** (`/imports/new`): choose the type and a CSV or Excel workbook (.xlsx; up to 10 MB, private bucket `forge-imports`), optionally a saved mapping and, for a workbook, the sheet. A template CSV is offered for each type. Every file is scanned for malware before it is kept (see below). The file's SHA-256 is kept; a file already imported for the same type gets a warning on the preview.
2. **Map**: each column to a field, recognised from the field's key, label and aliases (including 1.0 column names). Required fields are flagged; a field takes one column. A mapping can be saved per type.
3. **Preview**: every row is cleaned (dates in ISO or US form, numbers, emails, lists as `a; b` or 1.0 JSON arrays, enum aliases such as "Gallons" → gal) and checked. Rows show problems (not imported), warnings, a match with an existing record or an earlier row of the file, and the planned operation: create, update or skip. Duplicates are skipped or updated (option); an update writes only the cells the row gives and never clears a value.
4. **Approval**: an import that would create or update at least the threshold of rows (100) needs approval by someone other than the uploader. Sent back needs a note and returns it to validation.
5. **Run**: rows are applied in batches of 50. Each row takes its result once (`forge_import_record_row` refuses a second), so an interrupted run resumes where it stopped. A failing row is recorded with its error and the run continues. Failed rows can be retried (5 attempts), and the errors download as CSV. A run (or a rollback) can be left to run in the background instead of keeping the page open (see below).
6. **Rollback** (`imports.manage`), within the rollback window (30 days), with a reason. Rows are reversed newest first:
   - a created record is removed unless something now depends on it (for example a person with training records, a location with people, a chemical with containers, an uploaded SDS or exposures, a vehicle with inspections, a rack with inspections, damage, a QR code or record links, a dock door with dock checks or a QR code);
   - an updated record is restored only if it still matches what the import wrote.

   A row that can't be reversed is kept, with the reason, and the job ends **partly rolled back**. An import whose records a later import changed can't be rolled back until that one is.
7. **History**: every job, its counts, who ran and approved it, and its journal (upload, validation, approval, run, retries, rollback), which can't be changed.

### File formats (23c)

| Format | How it is read |
|---|---|
| CSV | UTF-8 text, RFC 4180 (quoted fields, doubled quotes, CRLF or LF, a leading BOM). Blank lines are dropped. |
| Excel (.xlsx) | One sheet: the one chosen on upload, else the first visible sheet. The first row is the headings, the rest are rows exactly as a CSV's. Shared and inline strings, numbers (without float noise), TRUE/FALSE, cached formula results (formulas are never evaluated) and date-formatted cells as YYYY-MM-DD (1900 and 1904 date systems). |

- **Choosing the sheet (23e):** choosing a workbook on `/imports/new` sends it to `POST /imports/sheets`, which reads only its sheet list (nothing is stored or scanned; the same size and container limits apply) and returns the names, which are hidden, and the first visible one. The form shows them in a **Sheet** select with the first visible sheet chosen. If the list can't be read, the form falls back to typing the name.
- The job keeps the format and the sheet read (`file_format`, `sheet_name`); the job page shows them, and every later read of the stored file (the mapping sample, validation) uses that sheet. Workbooks are stored as `<org>/<uuid>.xlsx` with the spreadsheet content type, CSVs as `<org>/<uuid>.csv`.
- A sheet name that isn't in the workbook is refused with the sheets it has. A workbook that is too large is refused rather than cut short (the reader stops two rows past the largest file).
- Refused: old Excel (.xls), macro-enabled and binary workbooks (.xlsm, .xltm, .xlsb), password-protected workbooks, a file named .xlsx that isn't one, and anything that is neither CSV text nor a workbook.
- The reader (`src/lib/forgeXlsx.ts`) has no dependency; it refuses ZIP64, encrypted entries, unsafe paths, too many parts and zip-bomb ratios.
- The templates stay CSV; they open in Excel and can be saved as either.

### Malware scan (23c)

Port of 1.0 `packages/imports/src/security` (`malware.ts`, `gate.ts`). Every upload is scanned before it is stored (`src/lib/forgeImportScan.ts`), and the job keeps the result (`scan_verdict`, `scan_engine`, `scan_detail`, `scanned_at`):

- **Built-in checks** (always, engine `forge-builtin-1`): the EICAR anti-virus test signature anywhere in the file or in any unpacked part of a workbook → infected; a program (Windows, Linux or macOS executable) or binary content in a CSV → suspicious; a workbook with macros, embedded objects, ActiveX controls or links to other workbooks → suspicious; an unsafe workbook container → suspicious.
- **ClamAV** (when `FORGE_CLAMAV_HOST` is set): the file is streamed to clamd (INSTREAM). FOUND → infected. A timeout, refused connection or unexpected reply → **failed** (fail closed). The worse of the two verdicts wins; the engine is `forge-builtin-1+clamav`.

| Verdict | What happens |
|---|---|
| Clean | The job goes on as before. |
| Infected / suspicious | The file is **not stored**. The job is still created, **Quarantined**, as evidence (file name, size, SHA-256, the scan result), with an audit entry (`import.quarantined`). A quarantined job can't be mapped, validated, run, canceled or released, and has no file to download. |
| Failed | The file is stored but closed: the job page says **Waiting for a scan review**. Someone with `imports.manage` other than the uploader releases it with a note (`forge_import_scan_override`, audit `import.scan_override`); the verdict becomes **Released after review** and the import goes on. |

The job page shows the verdict, the engine and when it was scanned (and who released it, with the note). Jobs from before 23c are marked clean by `legacy-upload-check`.

### Background runs (23c)

A running import, or a rollback in progress, can be left to the scheduled worker:

- **Run in the background** next to the run button starts the import and hands it over at once; on a running import or a rollback, the **Run in the background** checkbox hands it over or takes it back. While it is in the background the page doesn't run batches (it shows what is left and the worker's last pass).
- `/api/imports/cron` (every few minutes, job `imports` in the frequent cadence of `scripts/run-forge-crons.mjs`) takes each such job (a lease, so two calls never apply the same rows), acts as the person who started the run (`run_by`, recorded on start) or asked for the rollback, and applies batches until the job is finished or about 40 seconds have passed; the next call carries on. Each pass marks a heartbeat. Finishing is the same as in the browser (status, counts, audit entry); background is turned off when the job leaves running or rolling back.
- Before each pass the worker checks that person again: still active in the company, `imports.run` and the type's permission for a run, `imports.manage` and the type's permission for a rollback. If not, or if a batch fails, it turns background off and writes the reason to the journal ("Background run stopped: ..."); the job stays running for someone to continue.

### Taking over a run (23e)

A running import, or a rollback in progress, whose person (`run_by`, or who asked for the rollback) can no longer continue it (left the company or lost `imports.run` / `imports.manage` or the type's permission) shows **Take over the run** on its page, with the reason. Someone who could continue it themselves takes it over with a note (`forge_import_take_over`, migration `20261203100000_s23e_import_take_over.sql`): they become the person it runs as, the journal gets a `taken_over` entry with the note, and the audit log `import.taken_over`. They then continue it in the browser or leave it to the background, where the worker acts as them. Nobody can take over a run whose person can still continue it, or their own.

### Settings (`/imports/settings`)

| Setting | Default | Range |
|---|---|---|
| Approval needed from | 100 rows | 1–100,000 |
| Rollback window | 30 days | 0–365 |
| Largest file | 5,000 rows | 1–50,000 |

Saved mappings can be removed here.

Environment (server):

| Variable | Default | Meaning |
|---|---|---|
| `FORGE_CLAMAV_HOST` | unset | clamd host; unset = built-in checks only |
| `FORGE_CLAMAV_PORT` | 3310 | clamd port |
| `FORGE_CLAMAV_TIMEOUT_MS` | 30000 | no reply in this time → scan failed (waits for review) |
| `FORGE_CRON_SECRET` | | bearer secret for `/api/imports/cron` |

## Permissions

| Permission | Lets you |
|---|---|
| `imports.view` | See imports, rows, results and history |
| `imports.run` | Upload, map, validate and run imports, for types whose records you may also change |
| `imports.approve` | Approve large imports uploaded by someone else |
| `imports.manage` | Roll back, manage saved mappings, change settings, and release a file whose scan didn't finish (not one you uploaded) |

All are company-wide. Running a type also needs that module's own write permission (for example `chemicals.manage`). Defaults: safety manager view, run and approve; company admin, company administrator and owner all four.

## Schema

`20261130110000_s23_import_center.sql`:
- **Tables:** `forge_import_settings`, `forge_import_profiles` (saved mappings), `forge_import_jobs` (`IMP-2026-0001`), `forge_import_rows` (raw and mapped cells, problems, warnings, planned operation, duplicate, outcome, target record, before and after images, rollback class), `forge_import_journal`.
- **Status:** uploaded → validated → (awaiting approval → approved) → running → completed / completed with errors / failed → rolling back → rolled back / partly rolled back; canceled before running.
- **Workflow functions** (service role only): `forge_import_create_job`, `forge_import_stage`, `forge_import_transition` (submit, approve, reject, start, finish, fail, cancel), `forge_import_record_row`, `forge_import_retry_row`, `forge_import_begin_rollback`, `forge_import_record_rollback`, `forge_import_finish_rollback`.
- **Guards:** jobs and rows change only inside those functions; an applied row's data and result are fixed and it can only move on to rolled back or refused; the journal is append-only.

`20261130120000_s23b_import_rollback.sql`: `forge_import_dependents`, `forge_import_rolling_back_target`, and `forge_chemical_remove_imported` / `forge_chemical_container_remove_imported`, which remove an imported chemical or container only while its import is rolling back and nothing depends on it.

`20261201100000_s23c_import_security.sql`:
- **Jobs** gain `file_format` (csv, xlsx), `sheet_name`, `scan_verdict` (clean, infected, suspicious, failed, overridden), `scan_engine`, `scan_detail`, `scanned_at`, `scan_override_by` / `_at` / `_note`, `run_by`, `run_in_background`, `background_heartbeat_at`; status **quarantined**.
- `forge_import_create_job` requires `scan_verdict` and `scan_engine` (and takes `file_format`, `sheet_name`, `scan_detail`); infected or suspicious → quarantined with no storage path. Journal entry `scanned`.
- `forge_import_scan_override` (only a failed scan, not by the uploader, note required), `forge_import_set_background` (on only while running or rolling back), `forge_import_heartbeat`.
- **Triggers:** no validating, approving or running a job whose scan isn't clean or released; no staging rows for one; a quarantined job stays quarantined; background is cleared when a job leaves running or rolling back; `run_by` is the actor of the start.

`20261201110000_s23d_import_followups.sql`: `background_lease_until`, `forge_import_claim_background` (lease a job for one worker pass), `forge_import_release_background`, `forge_import_stop_background` (hand back with the reason in the journal).

`20261203100000_s23e_import_take_over.sql`: `forge_import_take_over` (only a running import or rollback, a note required, not the person it already runs as; journal `taken_over`).

`20261203110000_s24c_warehouse_imports.sql`: the `warehouse_racks` and `warehouse_docks` types in `forge_import_type_valid`, the rack and dock tables in `forge_import_dependents`, and `forge_warehouse_rack_remove_imported` / `forge_warehouse_dock_remove_imported`. These remove an imported rack or door only while its import is rolling back and it has no inspections, damage, dock checks, QR code or record links; the warehouse history is kept, with a "removed: its import was rolled back" entry.

App: `src/lib/forgeImportRules.ts` (fields and aliases, mapping, row checks, match keys, state machine mirror), `forgeImportAccess.ts`, `forgeImportServer.ts` (23c: `readImportTable`, the scan in `startImport`, `runBackgroundImports`), `forgeImportAdapters.ts`, `forgeXlsx.ts`, `forgeImportScan.ts`; pages under `src/app/(back)/imports/`, components under `src/components/imports/`; the worker at `src/app/api/imports/cron/route.ts`.

## Tests

- **Unit:** `node --experimental-strip-types --test apps/web/tests/port-s23-import-rules.test.cjs` (10) and `apps/web/tests/port-s23c-xlsx-scan.test.cjs` (7: workbook reading, dates, unsafe containers, format detection, the built-in scan, ClamAV replies and an unreachable ClamAV failing closed).
- **Database:** `node apps/web/tests/port-s23-imports-db.cjs` (needs Docker): state machine, approval by someone else, once-only row results, retry limit, rollback window and the later-import block, rollback helpers, guards, no direct access, permissions, menu and bucket; 23c: a job needs a scan result; infected and suspicious land quarantined with no file and nothing moves them (stage, cancel, start, release, background; the triggers refuse it even inside the workflow); a failed scan blocks staging until someone other than the uploader releases it with a note; background only while running, `run_by` on start, the worker's lease and hand-back, cleared on finish.
- **Cron:** `node apps/web/tests/port-s23c-imports-cron.cjs` (dev server running, `FORGE_CRON_SECRET`): a wrong secret is refused; a job left in the background is finished as the person who started it; a job whose runner can't run imports is stopped with a journal entry; a rollback left in the background is finished.
- **Unit (24c):** `node --experimental-strip-types --test apps/web/tests/port-s24c-warehouse-imports.test.cjs` (6): rack and dock fields, headings from the rack export, option labels, match keys, row and record problems.
- **Database (24c):** `node apps/web/tests/port-s24c-warehouse-imports-db.cjs` (4 groups): the import types and dependents; the remove-imported functions refuse outside a rollback and with inspections, damage, dock checks or a QR code, and remove otherwise with the history kept; no direct access. It also covers the 24d collision fields.
- **Playwright:** `port-s23-imports.spec.cjs` (3): a personnel CSV with a bad row and a duplicate through preview, run and rollback; a chemicals CSV with 1.0 columns restricted to the listed location; approval above the threshold refused for the uploader, and a view-only user can't run. `port-s23c-imports.spec.cjs` (9): locations, training records, fleet vehicles and chemical containers through preview, run and rollback; an .xlsx workbook built in the test with two sheets, the chosen sheet read and its date cell landing as the hire date (and a missing sheet refused); a file carrying the EICAR test string quarantined (assembled at run time and posted from memory, never written to disk); the background toggle and the cron finishing the run; 23e: choosing a two-sheet workbook lists its sheets from `/imports/sheets` in the select, and the sheet picked there is the one read; a run started by the demo user, who can't import departments, shows "Take over the run", and the admin takes it over (`run_by`, journal `taken_over`, audit entry) and finishes it. Rack and dock imports through the Import Center are in `port-s24c-warehouse.spec.cjs`.
- **Clean-up:** each run removes only its own tagged records, as `supabase_admin` in replica mode, children first.

## Remaining

- ClamAV is covered by unit tests (replies, a fake clamd over a socket, an unreachable scanner) and the database contract, not end to end against a real clamd through the app (the dev server can't take new environment variables).
- ClamAV runs once, at upload; files kept before a scanner was configured are not rescanned.
