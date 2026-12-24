# Port slices 44 to 47: safety records from 1.0

1.0 kept 14 modules as titled rows. Slice 44 copied Forklifts, Cranes & Rigging and Machine Safety; slice 45 the other 11: Hot Work, Confined Space, Working at Heights, Electrical, Chemical, Warehouse, Manufacturing, Contractor, Process and Environmental Safety, and Emergency Response. A row had a title, a free-text category and status, a typed location and person, and whatever an import added. 2.0's registers need more, such as a truck's class or a crane's rated capacity. Guessing those would be unsafe, so 1.0's records are kept to read instead (decided 2026-12-23). What is copied, and what is left out: `DATA_MIGRATION_1X.md`.

## What it does

- **Records from 1.0** (`/forklifts/records`, `/chemicals/records` and so on; the four high-risk work modules at `/permits/<type>/records`; emergency response at `/emergency/records`): search, 25 to a page, newest change first. A record shows every copied field. The module's overview links to it when there are any.
- **A person's page** lists the records about them, from the modules the viewer may see.
- **Who sees them:** whoever may view the module, at their own locations. Records with no linked location need a company-wide right.
- Nothing can be changed, and 2.0's checks, standings and reminders don't use them.

**Lockouts (slice 46)** are read the same way at `/loto/records`, linked from the Lockouts page. A lockout was issued to typed names on 1.0's own steps, so it can't become a 2.0 lockout. One still open in 1.0 blocks switching LOTO until it is closed there. Someone who sees only equipment in their own care doesn't see them, since they aren't linked to 2.0's equipment.

**Files (slice 47)** a record had in 1.0 are listed on it, to download. A person needs to see the record and to have `records.evidence.view` there for the company, a location or a division, as for other records' files. Which files come across: `DATA_MIGRATION_1X.md`. The same slice puts 1.0's workers' comp files on their 2.0 cases, for people with the medical permission.

## How it is built

- `20270419100000_s44_legacy_records.sql`: `forge_legacy_records`, server only. A trigger refuses changes, except clearing the link to a deleted location or person. `20270426100000_s45_legacy_records_modules.sql` allows slice 45's modules, and `20270510100000_s46_lockout_records.sql` lockouts.
- `lib/forgeLegacyRecords.ts` (`LEGACY_MODULES`) and `components/legacy/`, shared by every module. `lib/forgeLegacyAccess.ts` says who may read each module's.
- `20270517100000_s47_record_files.sql`: `forge_record_evidence.view_permission`, a permission a file needs besides its record's. A record's files are evidence with resource type `legacy_record`, which isn't in the resource registry: `lib/forgeLegacyFiles.ts` and `/api/legacy-records/files/<id>` are the only way to them, and nothing can be added.
- `mapSafetyRecord` in `forge1xMap.ts` turns any 1.0 payload into labelled lines; `mapLotoLockout` does it for a lockout, in the order it happened.

## Tests

- `node apps/web/tests/port-s44-legacy-records-db.cjs`
- `port-s44-legacy-records.spec.cjs` (4 browser tests) and `port-s45-legacy-records.spec.cjs` (3, over the 11 modules of slice 45)
- `port-s46-lockout-records.spec.cjs` (2 browser tests)
- `port-s47-record-files.spec.cjs` (3 browser tests)
- The mapping: `scripts/legacy-migration/forge1xMap.test.cjs`. The copy: `scripts/legacy-migration/legacy-migration-db.cjs`.

## Remaining

- Certificate templates and their images, and 1.0's LOTO revision records and procedure attachments.
