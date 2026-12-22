# Field slice F4: LOTO, JSAs and permits in the Field app

The fourth slice of the Field app ([PORT_FIELD_APP_PLAN.md](PORT_FIELD_APP_PLAN.md)). It replaces 1.0's field screens for lockout/tagout, JSAs and work permits (`legacy/forge-platform/apps/field-web`: `/loto/[machineId]`, `/more/loto`, `/more/loto/new`, `/jsa`, `/jsa/[jsaId]` and `/more/permits`). It builds on F1's frame ([PORT_F1_FIELD_SHELL.md](PORT_F1_FIELD_SHELL.md)), slice 4's lockouts ([PORT_S4_LOTO.md](PORT_S4_LOTO.md)), the JSA module's runs, and slice 18's permits ([PORT_S18_PERMITS.md](PORT_S18_PERMITS.md)).

## What it does

### Screens

| 1.0 field route | 2.0 Field route | What it does |
| --- | --- | --- |
| `/more/loto` | `/field/loto` | Lockouts open now at the chosen location, then the approved procedures, searchable by machine, number or location. Locked-out machines come first. |
| `/loto/[machineId]` | `/field/loto/[id]` | One procedure, step by step (details below). |
| `/more/loto/new`, the lockout part of `/loto/[machineId]` | `/field/loto/lockouts/[id]` | Runs a lockout with slice 4's lockout runner. |
| `/jsa` | `/field/jsa` | Open JSA runs. Runs the person is on the crew of come first, and those waiting for their signature are at the top. Below them, other open runs their JSA view scope reaches. |
| `/jsa/[jsaId]` | `/field/jsa/[id]` | One JSA run (details below). |
| `/more/permits` | `/field/permits` | Today's permits at the chosen location, by type (details below). |
| (none) | `/field/permits/[id]` | One permit at the job (details below). |

**LOTO procedure (`/field/loto/[id]`)** shows:
- the machine's photos with their arrows;
- "Before you start": PPE and precautions;
- each energy source, with where to isolate, the device, how to release stored energy and how to verify, plus its isolation-point photos;
- the numbered steps, with warnings and checks;
- the shutdown, restore and restoration checks, folded away.

Below that:
- the person's sign-off for this revision;
- "Start a lockout", for people with `loto.execute`;
- a link to the company's LOTO policy form when one is published and the person may fill forms (F5 brings that form into the Field app).

**JSA run (`/field/jsa/[id]`)** shows:
- the JSA's steps with their hazards (risk band) and controls;
- the PPE;
- the crew, and who has signed;
- the person's own signature;
- a red banner when work is stopped;
- **Stop work**.

**Today's permits (`/field/permits`)** lists permits that are waiting for approval, approved, active or suspended, and that start within 24 hours. Open permits past their end time stay listed, because they still need closing. Permits the person is named on come first, with their role. Drafts and raising a permit stay on the full site.

**Permit at the job (`/field/permits/[id]`)** shows:
- the status and the time left;
- a red banner when the permit is suspended;
- **Stop work**;
- the work and its details;
- the people and who has signed;
- the person's own signature;
- the gas tests, and the form to record one;
- the confined space entry log;
- approve, issue, resume, "Work complete" and close, for those who hold them;
- a link to the full site for the people, the checklist and the history.

### Home and My Work

- Home's **LOTO**, **JSAs** and **Permits** quick actions open these screens. LOTO now also needs `loto.view`, because the screen needs it.
- A JSA sign-off in My Work opens `/field/jsa/<run>`.

### Signatures

The app already had one shared drawn-signature component, `components/common/SignaturePad`, used by Forms, DVIRs, sanitation, safety supplies, workers' comp forms, medical refusals and form sign links. So no new pad was built.

F4 adds `components/field/FieldSignBlock`. It shows a statement of what signing means, the shared pad and a Sign button.

Every Field signature is kept as record evidence in `forge_record_acknowledgements`:
- `signature_method` = `drawn`;
- the PNG in `signature_metadata.image`;
- the signer's login and personnel record.

| What is signed | `resource_type` / `acknowledgement_type` | Who may sign | When |
| --- | --- | --- | --- |
| LOTO procedure: "I have read this procedure" | `loto_procedure` / `procedure_read`, kept per revision (`rev N`) | Anyone who can see the procedure (`loto.view` in scope) | Approved procedures. A new revision needs a new signature, and the screen says so. |
| JSA run: the crew briefing | `jsa` / `execution_briefing`, kept per run (the JSA's own crew acknowledgment, now with a drawn signature) | The person's own crew row, matched by login or, when the row has no login, by their personnel record. Needs `jsa_jha.acknowledge`. | Until the run is completed or canceled |
| Permit | `permit` / `permit_briefing` | People named on the permit (by personnel record, not removed) | Approved, active or suspended, before the end time |

- A JSA signature also marks the crew row acknowledged and writes the JSA history.
- A permit signature writes the permit history ("signed").
- Each signature can be made once.
- A signed acknowledgment can't be changed afterwards. The database refuses it.

### Stop work

- **JSA:** anyone on the crew may stop work while the run is under way, as may the person running it (`jsa_jha.execute` in scope). The run's own transition function records who stopped it and why. Before F4, stopping needed `jsa_jha.execute`, which employees don't hold.
- **Permit:** anyone named on an active permit may stop the work. So may anyone who could suspend it on the full site (`permits.request` or `permits.approve` at its location). This is slice 18's stop-work rule; its desktop page only offered it to requesters and approvers. Suspending notifies the requester and approvers as before.

### Lockouts, gas tests, entry log, approvals

These call the desktop modules' server actions unchanged, so the rules and permissions are the same as on the full site:
- **Lockouts:** slice 4's issue form and lockout runner. That covers add and remove locks (a note when removing someone else's), check steps, verify zero energy and try-start, return to service, cancel, and a CAPA. They need `loto.execute` in scope. People who can only view see the lockout read-only.
- **Gas tests:** need `permits.request` or `permits.approve`. A failing test on an active permit suspends it and says to get everyone out.
- **Confined space entry log:** sign in and sign out. The same permissions as gas tests.
- **Approve, issue, resume, work complete (hot work) and close:** as offered by slice 18's `permitActions`.

The F4 actions that are new (sign, stop work) load the record through the same loader as the page, so they are refused for anyone the page would refuse.

### The posted permit's QR code

- The printed permit (`/permits/<type>/<id>/print`) now carries a QR code. It opens `/field/permits/<id>`.
- The code is made with the app's own QR encoder from `QR_BASE_URL` or `NEXT_PUBLIC_APP_URL`.
- If the base URL is too long for the encoder, the sheet prints without the code.

## Permissions

No new permission. Each screen checks its module, as F1 does: the module's menu entry must be visible to the person.

| Screen | Needs |
| --- | --- |
| LOTO | `loto.view`. Starting and running a lockout also needs `loto.execute` in scope. |
| JSAs | Any of `jsa_jha.view`, `jsa_jha.acknowledge`, `jsa_jha.execute`. A run opens for its crew, or when the JSA is in the person's `jsa_jha.view` scope. |
| Permits | Any permits permission. A permit opens when the person's grants reach its location, as on the full site. |

With the default role templates:
- an employee reads procedures and signs them, reads and signs the JSAs they are crew on, stops JSA work, and signs and stops the permits they are named on;
- a supervisor also runs lockouts, records gas tests and keeps the entry log at their locations;
- approvers approve, issue, resume and close.

## Database

Migration: `20270128143000_f4_field_safety.sql`.

| Object | Purpose |
| --- | --- |
| `forge_signature_image_ok(text)` | A PNG data URL from the pad, 200 to 400,000 characters. Matches the DVIR signature rule. |
| `forge_record_acknowledgements_drawn_image` | Check constraint: a `drawn` acknowledgment must carry such an image. Added `not valid`, so older rows are left as they are. |
| `forge_record_ack_signature_guard` | Trigger: a drawn acknowledgment's signer, record, version, time and image can't be changed. |
| `forge_field_signer` | The signer's personnel record in the company. |
| `forge_field_acknowledge_loto` | Signs an approved procedure, once per person per revision. |
| `forge_field_acknowledge_jsa` | Signs the person's own crew row on an open run, once. Marks the row acknowledged and writes the JSA history. |
| `forge_permit_acknowledge` | Signs a permit the person is named on, once, while approved, active or suspended and before its end time. Writes the permit history. |

- The functions are service role only, like the modules' workflow functions.
- They raise plain-language errors, which the screens show as written.

## Changes from 1.0

- **LOTO:**
  - 1.0's field LOTO runner kept the step checklist in the phone's session storage and issued one lockout per person.
  - The Field app uses slice 4's lockouts: one lockout per job with any number of locks, steps checked on the server, and the procedure frozen at issue.
  - Viewers can follow a lockout but can't act on it.
- **Procedure sign-off is new.** 1.0's field app had no "I have read this procedure" signature. The plan asks for one ("acknowledge procedures"). It is kept per revision.
- **JSA:**
  - 1.0 let any field user add an acknowledgment by typed name and signature to a JSA record.
  - 2.0 signs a run, and only the crew row that is the signer's own.
  - Stop-work is new in the field.
- **Permits:**
  - 1.0's field permit screen let any field user acknowledge, start or close any permit, with an optional gas reading and no rules.
  - The Field app uses slice 18's engine: only named people sign, gas tests follow the company limits and a failure suspends, and issue and close stay with approvers.
- **Admin screens stay on desktop:**
  - procedure authoring, review and approval;
  - JSA authoring and starting a run;
  - raising, editing and the checklist of a permit;
  - archiving or printing a procedure, which 1.0's field app offered.

## Not yet

- **Offline (F7):** all F4 actions need a connection. The plan lists LOTO apply/remove, permit steps and gas tests as online only. Procedures are not cached for offline reading yet.
- **QR into LOTO:** a machine's QR code still opens slice 10's scan menu. Its LOTO action opens the public procedure page until F2 moves the scan menu into the Field app.
- **Desktop views of the drawn signatures:** the JSA run and permit pages on the full site show who acknowledged, but not the drawn image yet.
- **A Field "start a JSA run" screen:** runs are started on the full site.
- **Starting a lockout from a permit's linked LOTO procedure** in the Field app.

## Code

- **Rules:** `apps/web/src/lib/forgeFieldSafetyRules.ts`, which is pure:
  - the signature image check;
  - the LOTO list filter and order;
  - the per-revision sign-off version;
  - JSA run actions and order;
  - today's permits;
  - the person's roles on a permit;
  - permit actions in the field.
- **Server:** `apps/web/src/lib/forgeFieldSafety.ts`, the loaders for each screen.
- **Actions:** `apps/web/src/app/field/safety-actions.ts`:
  - `signLotoProcedure`
  - `signJsaRun`
  - `stopJsaWork`
  - `signPermit`
  - `stopPermitWork`
- **Pages:** `apps/web/src/app/field/loto/`, `jsa/` and `permits/`.
- **Components:** `apps/web/src/components/field/`:
  - `FieldSignBlock`
  - `FieldStopWork`
  - `FieldLotoStart`
  - `FieldPermitControls`, with the gas test form, the entry log and the workflow steps.
- **Full site:**
  - `LotoIssueLockoutForm` takes where to open the new lockout;
  - the permit print page has the QR code.
- **F1:**
  - Home's quick actions point at the new screens (`forgeFieldRules.ts`);
  - My Work's JSA items open the Field run (`forgeField.ts`).

## Tests

| File | What |
| --- | --- |
| `tests/field-f4-safety-rules.test.cjs` (10) | Signature images and shown errors, the LOTO list, the revision key, JSA run actions and order, today's permits, roles on a permit, permit actions for a worker, a requester and an approver, and the Home quick actions. |
| `tests/field-f4-safety-db.cjs` (43 checks) | The image rule and table check; LOTO: approved only, once per revision, a new revision signs again, evidence can't be changed; JSA: no run on a draft, the fixture reaches active through the signed reviews (no lifecycle bypass), crew only, by login or personnel, once, not after completion, crew row and history; permits: named only, not removed, once, not draft or expired, history; members can't call the functions. |
| `tests/field-f4-safety.spec.cjs` (5) | On an iPhone: the employee finds a machine, reads its steps and signs; admin starts a lockout from the Field app and runs it to return to service; the employee signs a JSA run and stops the work; the entrant signs a permit, then admin records a passing gas test, signs the entrant in, records a failing test (the permit is suspended) and signs them out; the printed permit's QR points at the Field page; on a tablet, the rail. |

```bash
node --experimental-strip-types --test apps/web/tests/field-f4-safety-rules.test.cjs
node apps/web/tests/field-f4-safety-db.cjs
SMOKE_BASE_URL=http://localhost:3000 npx playwright test apps/web/tests/field-f4-safety.spec.cjs --reporter=line --workers=1
```
