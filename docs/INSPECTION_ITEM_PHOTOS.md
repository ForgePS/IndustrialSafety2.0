# Inspection item photos

When an inspection question is answered **No** (or **Fail**, or any answer the template says raises a finding), the inspector can attach photos to that question: **Take photo** opens the phone's camera, **Upload** picks files. Works in the three places an inspection is filled in:

| Where | Page | Who |
| --- | --- | --- |
| Full site | `/inspections/[id]` | Anyone who can edit the inspection and has `records.evidence.upload` |
| Field app | `/field/inspections/[id]` | The same; photos taken without a connection wait on the phone and send later |
| QR scan | `/scan/[token]/inspect/[frequency]` | The person inspecting, including an employee without an account |

## Behaviour

- **Optional.** A No can be saved and submitted without a photo.
- **Several per question:** up to 10, 10 MB each, JPG, PNG or WebP. The type is checked from the file's first bytes.
- **Saved at once** against that question, shown as thumbnails, and removable until the inspection is submitted. People remove their own; `records.evidence.manage` removes anyone's. Removing archives the photo.
- **If the answer changes from No, the photos stay.** They remain on the question, visible and removable; only the add buttons go away. Nothing is deleted without someone choosing to.
- **A returned inspection** can have photos added and removed again. A submitted, approved or closed one can't.
- The Field app keeps its earlier behaviour of offering photos on every answer, not only No.
- On a computer, **Take photo** opens the file chooser; browsers only open the camera directly on phones and tablets.

## Where they show

On the question of the completed inspection (full site and Field app), on the finding, on the corrective action raised from it (full site and Field app), and in the inspection's Evidence list. Someone who can see the corrective action and has `records.evidence.view` sees its photos even without access to the inspection. Inspections have no printout in 2.0; a future one should include them.

## How it is stored

Photos are ordinary evidence (`forge_record_evidence`, resource type `inspection`, private `forge-evidence` bucket through the platform storage adapter). Migration `20270712100000_inspection_item_photos.sql` adds:

- `inspection_item_id`: the question. Cleared if the question is deleted; the photo stays on the inspection.
- `uploaded_by_name`: the employee's name for a photo from a QR scan, who has no account. Only inspections may have a name instead of an uploader.

It also fills `inspection_item_id` for photos the Field app stored earlier, which carried the question's id in their description. A phone with the old app version open still sends that description; the server reads it the same way.

**Release order:** the web app reads the new columns, so apply the migration before, or with, the web release.

## Files and tests

- `apps/web/src/lib/forgeInspectionPhotoRules.ts` (rules), `forgeInspectionPhotos.ts` (upload, view, remove)
- `apps/web/src/components/inspections/` (controls and read-only thumbnails)
- `apps/web/src/app/(back)/inspections/photos/`, `apps/web/src/app/scan/[token]/inspect/photos/` (routes)
- `tests/inspection-item-photos.test.cjs` (rules), `inspection-item-photos-db.cjs` (database), `inspection-item-photos.spec.cjs` (browser: full site, phone and QR scan)
