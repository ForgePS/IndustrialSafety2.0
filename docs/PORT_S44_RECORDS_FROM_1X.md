# Port slice 44: forklift, crane and machine safety records from 1.0

1.0 kept Forklifts, Cranes & Rigging and Machine Safety as titled rows: a title, a free-text category and status, a typed location and person, and whatever an import added. 2.0's registers need more, such as a truck's class or a crane's rated capacity. Guessing those would be unsafe, so 1.0's records are kept to read instead (decided 2026-12-23). What is copied, and what is left out: `DATA_MIGRATION_1X.md`.

## What it does

- **Records from 1.0** (`/forklifts/records`, `/cranes/records`, `/machines/records`): search, 25 to a page, newest change first. A record shows every copied field. The module's overview links to it when there are any.
- **A person's page** lists the records about them, as 1.0 listed forklift records with their qualifications.
- **Who sees them:** whoever may view the module, at their own locations. Records with no linked location need a company-wide right.
- Nothing can be changed, and 2.0's checks, standings and reminders don't use them.

## How it is built

- `20270419100000_s44_legacy_records.sql`: `forge_legacy_records`, server only. A trigger refuses changes, except clearing the link to a deleted location or person.
- `lib/forgeLegacyRecords.ts` and `components/legacy/`, shared by the three modules.
- `mapSafetyRecord` in `forge1xMap.ts` turns any 1.0 payload into labelled lines.

Another of 1.0's record modules needs its name in the table's `module` check and in the cutover check, its table in `RECORD_SOURCE`, its name in `LEGACY_MODULE_NAMES`, and two short pages.

## Tests

- `node apps/web/tests/port-s44-legacy-records-db.cjs`
- `port-s44-legacy-records.spec.cjs` (4 browser tests)
- The mapping: `scripts/legacy-migration/forge1xMap.test.cjs`. The copy: `scripts/legacy-migration/legacy-migration-db.cjs`.

## Remaining

- The other 11 record modules: hot work, confined space, working at heights, electrical, chemical, warehouse, manufacturing, contractor, process and environmental safety, and emergency response.
- Files attached to 1.0's records. The notes say which records had any.
