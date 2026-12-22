# Field slice F8a: Crane, machine, warehouse and production line checks

The first half of slice F8 of the Field app ([PORT_FIELD_APP_PLAN.md](PORT_FIELD_APP_PLAN.md)): phone screens for cranes and rigging ([S20](PORT_S20_CRANES_RIGGING.md)), machine safety ([S21](PORT_S21_MACHINE_SAFETY.md)), warehouse safety ([S24](PORT_S24_WAREHOUSE_SAFETY.md)) and manufacturing safety ([S25](PORT_S25_MANUFACTURING_SAFETY.md)). 1.0 had no field version of these modules, so the screens cover what someone on the floor does during a shift. Web push and the field/mobile validation pass are F8b.

There are no new tables, SQL functions or permissions. The screens reuse each module's forms and server actions, so the out-of-service and safety-hold rules are the same rows and functions as on the full site.

## Screens

| Field route | What it's for | Needs, at the record's location |
| --- | --- | --- |
| `/field/cranes`, `/field/cranes/[id]` | Cranes, out of service first, with the last shift inspection and open defects | `cranes.view` |
| `/field/cranes/[id]/inspect` | Shift (frequent) inspection | `cranes.inspect` |
| `/field/cranes/[id]/defect` | Report a defect between inspections | `cranes.inspect` or `cranes.manage` |
| `/field/cranes/rigging`, `/field/cranes/rigging/[id]` | Find a sling or other rigging by tag and inspect it | `cranes.view`; the inspection needs `cranes.inspect` |
| `/field/machines`, `/field/machines/[id]`, `.../inspect`, `.../defect` | Machines, the pre-use inspection and defects | `machines.view`; `machines.inspect` for the inspection |
| `/field/warehouse` | Dock doors with the trailers at them, and racks | `warehouse.view` |
| `/field/warehouse/docks/[id]`, `.../check` | Trailers at a door, releasing them, and the dock check | `warehouse.inspect` to check or release |
| `/field/warehouse/racks/[id]`, `.../damage`, `.../inspect` | A rack's status and open damage, a damage report, a rack inspection, and marking red damage offloaded | `warehouse.report`, `inspect` or `manage` to report; `inspect` or `manage` for the rest |
| `/field/manufacturing`, `/field/manufacturing/[id]` | Lines, held ones first, today's startup checks and open safety stops | `manufacturing.view` |
| `/field/manufacturing/[id]/startup`, `.../changeover` | Startup check, changeover | `manufacturing.operate` |
| `/field/manufacturing/[id]/stop` | Report a safety stop | `manufacturing.report` |

Every screen also needs the module's menu entry to be visible to the person, the same gate as the other Field screens. A list without access says so. A record at a location the person isn't placed at, or in another company, is "not found". The module's action checks permission and location again on every write.

## Rules that must not differ from the full site

- **Cranes and machines:** a failed critical item, or a defect marked critical, takes the asset out of service. An out-of-service crane or machine can't be inspected for use until the defect is signed off on the full site.
- **Rigging:** a removal finding fails the item and removes it from service. Returning it is not offered in the Field app.
- **Racks:** red damage takes the rack out of service, amber restricts it. Marking red damage offloaded doesn't return the rack to service; the repair does, on the full site.
- **Dock doors:** a door out of service takes no checks. An unsafe result stays on the door until the trailer is released.
- **Lines:** a failed critical startup item puts the line on safety hold, and a passing check releases that hold. A stop that holds the line (such as an injury) is released only by someone with `manufacturing.manage`. A changeover is refused while the line is held.
- **Crew training:** untrained crew block the startup check when the company's setting says so.

## Where the screens connect

- **Home:** four quick actions, shown only to people with the module.
- **Scan menu:** a rack, dock door or line QR gets a tile that opens its Field page. The check tiles still open the scan pages, so a check from a QR code keeps its QR source and scan log.
- **Equipment page:** a piece of equipment that is a crane or a machine links to its checks.
- **My records:** crane, machine, warehouse and production line checks, rack damage and safety stops the person recorded.
- **My Work:** nothing new. None of the four modules assigns checks to a person. Rack and line walkthroughs assigned through Inspections already appear there.

## Stays on the full site

Setup (cranes, machines, safeguards, racks, zones, docks, lines, settings), periodic crane and machine inspections, operator qualifications, lift plans, load charts, machine assessments, defect and damage repair sign-off, returning or destroying rigging, stop review, corrective actions, hazard reviews, imports and reports.

## Offline

These checks need a connection. The screen says so when the phone has none, a submit without one sends nothing, and the answers stay on the screen. If the connection drops while sending, the message says that the check may or may not have been saved, and to look at the record before sending again.

Writes F7's queue could take later. Each needs a client-generated id that the action or SQL function ignores on a repeat, which none has today:

| Write | Suits a queue? |
| --- | --- |
| Crane shift inspection, machine pre-use inspection, rigging inspection | Yes. The phone must say at once "do not use" on a critical failure, because the asset isn't out of service for others until it sends. |
| Crane and machine defect report, rack damage report, safety stop report | Yes, with photos queued as well. The same warning applies. |
| Rack inspection | Yes. |
| Dock check, startup check | Only with care. The result decides whether work may start, and depends on the door, crew training and line status at that moment. |
| Mark offloaded, release a trailer, resume a line, changeover | No. They change a shared status that others rely on, so they should stay online only. |

## Changes to shared pieces

Defaults are unchanged, so the full site and scan pages behave as before:

- `InspectionForm` (cranes), `MachineInspectionForm`: `doneHref` may contain `{id}`.
- `ScanMachineDefectForm`: `doneLabel`, `noun`.
- `DockCheckForm`, `RackInspectionForm`, `ReportDamageForm`, `StartupCheckForm`, `ReportStopForm`, `ChangeoverForm`: optional `submit` and `doneHref`.
- Rack and stop photo uploads say there's no connection instead of failing without a message.
- `reportCraneDefect` and `reportMachineDefect` also return whether the asset went out of service.

## Code

- **Rules (pure):** `apps/web/src/lib/forgeFieldModuleRules.ts`
- **Server:** `apps/web/src/lib/forgeFieldModules.ts`
- **Components:** `apps/web/src/components/field/modules/`
- **Pages:** `apps/web/src/app/field/` `cranes/`, `machines/`, `warehouse/`, `manufacturing/`
- **Shared Field files, small additions:** `forgeFieldRules.ts`, `forgeFieldOpsRules.ts`, `forgeFieldOps.ts`, `field/equipment/[id]/page.tsx`

## Tests

| File | What |
| --- | --- |
| `tests/field-f8a-rules.test.cjs` | Last check by the company's day, due dates, search, order, sending without a connection, Home tiles, scan links, record names. |
| `tests/field-f8a-modules.spec.cjs` | On a phone and a tablet, as the employee and the admin: each check and its out-of-service or hold result, no connection and a dropped connection, a photo, scan and equipment links, My records, no sideways scrolling, a person without the modules, and records at another location. |

There is no database test, because the slice adds no SQL.

From `apps/web`:

```
node --experimental-strip-types --test tests/field-f8a-rules.test.cjs
SMOKE_BASE_URL=http://localhost:3000 npx playwright test tests/field-f8a-modules.spec.cjs --reporter=line --workers=1
```
