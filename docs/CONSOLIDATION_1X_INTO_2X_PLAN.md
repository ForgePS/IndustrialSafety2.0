# Consolidating Forge Platform 1.0 into Industrial Safety 2.0

Status: phase 1 done (1.0 imported). Phase 3: every industrial module in the original matrix runs in 2.0, and six 1.0 features found on 2026-12-07 are still MISSING. Phase 4, data migration, in progress. This plan replaces `INTEGRATION_2X_INTO_1X_PLAN.md`, which went the other way.

## Decision (2026-11-15)

2.0 becomes the main platform. 1.0 comes into this repository and keeps running as it does today. Its modules are then rebuilt natively in 2.0, one at a time, until nothing depends on the legacy tree.

## Scope (2026-12-07)

Everything in 1.0 comes to 2.0. 2.0 may update how a feature works and adds features of its own, but no 1.0 feature is dropped or left running as a legacy app. A 1.0 feature with no 2.0 equivalent blocks retiring 1.0.

## Where things are

| What | Where |
|---|---|
| 1.0 inside 2.0 | `legacy/forge-platform/`, imported with full history by `git subtree` from Forge-Platform `master` at `ee7389cf` |
| Standalone copy of 1.0 | `C:\Users\jerem\Projects\forge-platform-copy`: every branch, remote `github` points at ForgePS/Forge-Platform |
| Original 1.0 checkout | `C:\Users\jerem\Projects\forge-platform`, unchanged |

The legacy tree is its own pnpm workspace (pnpm 10.12.1, Node ≥ 20). It is not part of 2.0's workspace (pnpm 9, `apps/*` and `packages/*`), turbo pipeline or prettier run. Use the root scripts:

```
pnpm legacy:install
pnpm legacy:build
pnpm legacy:typecheck
pnpm legacy:test
pnpm legacy:dev
```

Checked on 2026-11-15: `legacy:install` and `legacy:build` pass from the new location (53/53 turbo tasks). creator-console's static export needs `NEXT_PUBLIC_API_URL` set. Use an empty value for same-origin `/api`, as deploys do, e.g. `NEXT_PUBLIC_API_URL= pnpm legacy:build`. Without it the export fails, the same as in the original checkout.

To pull later 1.0 changes in while both are live:

```
git subtree pull --prefix=legacy/forge-platform https://github.com/ForgePS/Forge-Platform.git master
```

1.0's GitHub Actions now sit at `legacy/forge-platform/.github`, where GitHub does not run them. Its CI keeps running in the Forge-Platform repository until that repository is retired.

## What "all features combined" covers

1.0 is more than Industrial Safety:

| 1.0 app | What it is | Destination in 2.0 |
|---|---|---|
| industrial-web, field-web | Industrial Safety desktop + field PWA | Native 2.0 modules (parity matrix) |
| creator-console, tenant-admin | Configuration and tenant administration | Creator 2.0 + 2.0 admin |
| platform-api, worker-service, ai-narrative-api | NestJS API, SQS worker, AI service | 2.0 server actions/routes, a 2.0 job runner, 2.0 Forge AI |
| rms-web, department-portal, public-registration | Records management and public-safety portals | Port into 2.0 |
| academy-web, student-portal | Academy/LMS for public safety | Port into 2.0 (on the Training LMS from slice 3, or alongside it) |
| forge-printer-bridge | Local printer/Bluetooth bridge | Keep as-is; point it at 2.0 endpoints |
| infrastructure/cdk | AWS (ECS, Aurora, Cognito, S3, CloudFront) | Decide 2.0's hosting (below) |

## Phases

1. **Import (done).** 1.0 lives in `legacy/forge-platform` and builds and runs from there.
2. **Pick the shared foundation.** Decide hosting, identity and database for the combined product. Today 2.0 runs on Supabase (Auth, Postgres, Storage) and 1.0 on AWS (Cognito, Aurora, S3). The portability work already on this branch (phase 0, and phase 1's Cognito sign-in) is still useful if 2.0 is to run on AWS.
3. **Industrial parity, slice by slice.** Every original row of `INDUSTRIAL_1X_2X_PARITY_MATRIX.md` is FUNCTIONAL or COMPLETE, through slice 27 (Analytics). Safety Supplies is COMPLETE from slices 28a to 28d (docs/PORT_S28_SAFETY_SUPPLIES.md). Disciplinary Actions is COMPLETE in slice 29 (docs/PORT_S29_DISCIPLINARY_ACTIONS.md). Grain Facilities Sanitation is COMPLETE from slices 30a to 30e (docs/PORT_S30_SANITATION.md), including copying 1.0's sanitation records. Calendar is COMPLETE from slices 31a to 31c (docs/PORT_S31_CALENDAR.md), with reminders, the dashboard blocks and copying 1.0's calendar. Slice 34 adds workers' comp to the 1.0 copy (docs/PORT_S2_WORKERS_COMP.md). Slice 35a adds inspections and their templates to it, 35b observations and 1.0's risk register, and 35c JSAs as drafts for review. Slice 37a adds fleet vehicles with their meters, drivers, maintenance, documents and QRs, and 37b the company-driver roster with its MVR files and DVIRs. Slice 38 adds DOT: driver qualification files and the other DOT records. Slice 39a adds training content: course versions, sections, questions, materials and groups. Slice 39b adds quiz attempts, progress and kiosk links. Slice 40 adds Document Control and the documents linked to equipment. Slice 41 adds emergency alerts, with their templates and groups. Slice 42 adds Messaging's conversations. Slice 43 adds tasks, and gives 2.0's tasks subtasks and a checklist. Slice 44 keeps 1.0's forklift, crane and machine safety records to read in 2.0, and slice 45 those of its other 11 record modules (docs/DATA_MIGRATION_1X.md). Slice 46 does the same for closed lockouts, slice 47 brings the files on those records, and slice 48 copies Help Desk tickets. Labels & Printing is COMPLETE from slices 32a to 32e (docs/PORT_S32_LABELS_PRINTING.md), with printers, the bridge and print jobs in 32b, printing from records and print batches in 32c, routing, supplies, analytics, Bluetooth printing and HTML templates in 32d, and copying 1.0's printing set-up and print history in 32e. Executive Walkthrough is FUNCTIONAL from slice 33a (docs/PORT_S33_EXECUTIVE_WALKTHROUGH.md). The order the original rows went in:
   - P0/P1 FOUNDATION: Corrective Actions, Forms, Scan
   - P2: Document Control, Reporting, Emergency Response, Contractor Safety, DOT, Process Safety, Environmental
   - P2 high-risk work, on a shared Permit-to-Work engine: Confined Space, Hot Work, Heights, Electrical
   - P2 equipment: Fleet, Forklifts, Cranes & Rigging, Machine Safety, Chemical Safety
   - P3: Analytics, Messaging, Import Center, Warehouse, Manufacturing

   Each slice ports from the 1.0 source under `legacy/forge-platform` (services in `apps/platform-api/src/modules/industrial*`, schema in `packages/database`, UI in `apps/industrial-web`), and ships with its own 2.0 migration, DB tests, Playwright smoke and a `PORT_Sn_*.md` doc.
4. **Data migration (in progress).** Per tenant: copy each module's 1.0 records into 2.0 tables, check counts and spot-check them, then switch that tenant's module to 2.0. The procedure and tool are in [DATA_MIGRATION_1X.md](DATA_MIGRATION_1X.md).
   - Done: the copy tool (inventory, plan, apply, verify, switch), with run, link and cutover records in 2.0, for structure, users, personnel, incidents and OSHA (cases and Form 300A). OSHA logs move from 1.0 divisions to 2.0 locations through a reviewed mapping file.
   - Done: incident files. 2.0 keeps 1.0's file storage (S3), so files stay where 1.0 stored them and are recorded as evidence on the 2.0 incident.
   - Done: 2.0's S3 storage driver, which opens those files.
   - Done: corrective actions. 1.0's statuses, priorities and sources are mapped onto 2.0's CAPAs. Photos stored inline in 1.0 records and incident root-cause actions aren't copied yet.
   - Done: forms and their submissions, with the same mapping as 2.0's own forms import, recognising forms already imported that way.
   - To do before switching those modules: photos that 1.0 kept inside records (CAPAs and form submissions) need storing as 2.0 evidence files, and the Producers MVR consent policy text needs adding to that form.
   - Next: the other modules and their files, in parity-matrix order (Scan next).
   - No real company has been copied yet.
5. **Non-industrial products.** Port RMS, the department and public-registration portals, and the academy and student portal into 2.0.
6. **Retire legacy.** Once no tenant uses a 1.0 module, delete `legacy/forge-platform` and archive the Forge-Platform repository.

## Done means

A module is done when it reaches PARITY or better in the matrix, its tenants' data is migrated, and the 1.0 route for it redirects to 2.0.
