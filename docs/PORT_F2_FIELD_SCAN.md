# Field slice F2: Scan, location and equipment

The second slice of the Field app ([PORT_FIELD_APP_PLAN.md](PORT_FIELD_APP_PLAN.md)). It covers the scan pages of 1.0's field app (`/scan`, `/scan/equipment/[token]`), its location page (`/location/[locationId]`) and its equipment pages (`/equipment/[id]`, `/more/equipment`). It builds on F1 ([PORT_F1_FIELD_SHELL.md](PORT_F1_FIELD_SHELL.md)).

## What it does

- **Scanner (`/field/scan`):**
  - Same scanner as F1 (slice 10's `QrCameraScanner`), with manual entry.
  - A **Flashlight** button when the camera has a torch (Android Chrome; iPhone Safari doesn't offer one).
  - A **Camera** picker when the device has more than one camera.
- **Scan pages in the Field app:**
  - A signed-in member scanning their company's code gets every `/scan/<token>/...` page inside the Field frame (top bar, tabs, Scan tab lit). This needs `field.access` and that company active.
  - Employee-number scans, anonymous public-report scans and people signed in to another company keep the plain scan pages.
  - On equipment, **Equipment details** replaces "Open asset record" and opens `/field/equipment/<id>`. The person needs the assets module and `assets_equipment.view`; without them the menu is unchanged.
  - On a location code, **Location overview** opens `/field/location/<id>`.
  - Every other action (inspect, report an issue, LOTO, forms) still opens the slice 10 page, now inside the Field frame. F3–F6 replace those with Field screens.
- **Equipment (`/field/equipment`):**
  - The equipment the person can see (their `assets_equipment.view` scope), at the location picked in the top bar.
  - **All my locations** widens the list.
  - Out of service first, then by number. Search by number, name, serial or type. An **Out of service only** filter.
  - Needs the assets module and `assets_equipment.view`; otherwise the page sends the person to Home.
- **Equipment page (`/field/equipment/<id>`):**
  - **Header:** number, type, location, make / model / serial. Out of service shows in red with "DO NOT USE" and the reason.
  - **Mark out of service** (a reason is required) or **Return to service**. The rule is the scan menu's for signed-in members: `qr_management.service_status` or `assets_equipment.edit`, within that permission's asset scope. It uses the same database function (`forge_set_asset_service_status`), so the status and its history change together. The history row's source is the new `field_app`, shown as "Field app", and an asset activity row is written. Retired equipment can't change.
  - **Scan menu:** the equipment's active QR codes. Each one opens its scan menu.
  - **Lockout / Tagout:** approved procedures, with the LOTO module and `loto.view`.
  - **Open issues:** issues reported from a scan whose corrective action is still open.
  - **Recent inspections:** the last five on this equipment, with the inspections module.
  - **Service history:** the last ten status changes.
  - A link to the full record on the full site.
  - Equipment outside the person's scope is "not found".
- **Location page (`/field/location/<id>`):**
  - Only for locations the person can pick (the F1 location picker's list).
  - Counts, then lists: equipment locked out now, active permits (expired and suspended flagged), equipment out of service, open inspections, open corrective actions (overdue flagged), and incidents and observations from the last 7 days.
  - Each list uses its module's own scoped loader and view permission. A module the company doesn't have, or the person can't see, is left out. A list that fails to load is left out and logged.
  - **Work at this location** sets the Field location, for people with more than one location who have another one chosen.

## Database

`20270126100000_f2_field_scan.sql` adds `field_app` to the allowed sources of `forge_asset_status_history`. Slice 21's list is kept. No new permission: F2 uses `field.access` and each module's own keys.

## Differences from the plan

- **Location pre-fill:** the plan's "quick actions that pre-fill the location" isn't done. The create pages don't read a location yet. The location page offers **Work at this location**, and Report uses the chosen location once F3 builds the Field report forms.
- **Open CAPAs on the equipment page** are those raised from scan issue reports, the only CAPAs linked to an asset today.
- **Scan targets not ported in slice 10** (vehicles, supplies, SDS, JSAs, documents, training, emergency SMS) stay with their modules. Ported targets (vehicles, areas, warehouse, manufacturing, sanitation, pest devices) show their slice 10 pages inside the Field frame.

## Files

- `apps/web/src/components/field/FieldFrame.tsx`: the Field frame, moved out of `app/field/layout.tsx` so the scan pages can use it.
- `apps/web/src/components/scan/ScanPageShell.tsx`: renders inside `FieldFrame` for Field users.
- `apps/web/src/app/scan/[token]/page.tsx`: Field links on the scan menu (`fieldScanActions`).
- `apps/web/src/components/scan/QrCameraScanner.tsx`: the flashlight and camera picker.
- `apps/web/src/lib/forgeFieldRules.ts`: `fieldScanActions`, `serviceChangeFor`, `validateServiceChange`, `matchesEquipmentSearch`, `compareEquipment`; Scan tab for scan, equipment and location paths.
- `apps/web/src/lib/forgeField.ts`: `fieldSessionForScan`.
- `apps/web/src/lib/forgeFieldPlaces.ts`: equipment and location loaders.
- `apps/web/src/app/field/equipment/`: list, page and `setFieldEquipmentService`.
- `apps/web/src/app/field/location/[id]/page.tsx`, `apps/web/src/components/field/FieldUseLocationButton.tsx`, `apps/web/src/components/field/FieldServiceStatusForm.tsx`.
- `apps/web/src/lib/forgeQrDestination.ts`: the "Field app" history label.

## Tests

- `apps/web/tests/field-f2-rules.test.cjs`: the scan link rewrite, service change rules, search, sort and active tab.
- `apps/web/tests/field-f2-scan.spec.cjs`: as the admin on a phone, it checks:
  - a scanned equipment code in the Field frame, linking to Field equipment;
  - out of service with a reason, recorded as `field_app`;
  - the list's search and filter;
  - a location code to its overview, listing the equipment out of service;
  - return to service;
  - signed out, the plain scan page.
