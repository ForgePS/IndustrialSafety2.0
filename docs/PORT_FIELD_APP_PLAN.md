# Field app plan: Forge Safety field version in 2.0

**Status:** plan approved. F1 built ([PORT_F1_FIELD_SHELL.md](PORT_F1_FIELD_SHELL.md)). F2 built ([PORT_F2_FIELD_SCAN.md](PORT_F2_FIELD_SCAN.md)). F3 built ([PORT_F3_FIELD_INSPECT_REPORT.md](PORT_F3_FIELD_INSPECT_REPORT.md)). F4 built ([PORT_F4_FIELD_SAFETY.md](PORT_F4_FIELD_SAFETY.md)). F5 built ([PORT_F5_FIELD_FORMS_TRAINING.md](PORT_F5_FIELD_FORMS_TRAINING.md)). F6 built ([PORT_F6_FIELD_OPS.md](PORT_F6_FIELD_OPS.md)). F7a built ([PORT_F7_FIELD_OFFLINE.md](PORT_F7_FIELD_OFFLINE.md)); F7b (more queued writes) to come. **Written:** 2026-12-17.
**Status:** plan approved. F1 built ([PORT_F1_FIELD_SHELL.md](PORT_F1_FIELD_SHELL.md)). F2 built ([PORT_F2_FIELD_SCAN.md](PORT_F2_FIELD_SCAN.md)). F3 built ([PORT_F3_FIELD_INSPECT_REPORT.md](PORT_F3_FIELD_INSPECT_REPORT.md)). F4 built ([PORT_F4_FIELD_SAFETY.md](PORT_F4_FIELD_SAFETY.md)). F5 built ([PORT_F5_FIELD_FORMS_TRAINING.md](PORT_F5_FIELD_FORMS_TRAINING.md)). F6 built ([PORT_F6_FIELD_OPS.md](PORT_F6_FIELD_OPS.md)). F8a, the module screens of F8, built ([PORT_F8A_FIELD_MODULES.md](PORT_F8A_FIELD_MODULES.md)). **Written:** 2026-12-17.

1.0 had a separate phone app for people on the floor: "Forge Safety - Field Version" (`legacy/forge-platform/apps/field-web`). 2.0 has no equivalent. 2.0 is a superset of 1.0, so this is a parity blocker. The parity matrix also requires every module to "work cleanly on field/mobile" before it can reach VALIDATED.

Several port slices already list their field part as waiting on this app:
- Forms offline fill (S9)
- the Permits / Confined Space field flow and signatures (S18)
- the "offline field workflow" for Inspections in the parity matrix.

This doc maps every 1.0 field screen to 2.0 and splits the work into field slices **F1–F8**. They are numbered apart from the port slices (S0–S29) so the two series don't collide.

## 1.0 reference

Under `legacy/forge-platform`:
- **Status and history:**
  - `FORGE_SAFETY_FIELD_AUDIT.md`: the phase 0 audit
  - `FORGE_SAFETY_FIELD_REMODEL_STATUS.md`: phases 1–12, all complete as of 2026-09-11
  - `FORGE_SAFETY_FIELD_CHANGELOG.md`
- **App:** `apps/field-web`, a Next.js static-export PWA with Cognito sign-in and custom `ff-*` CSS.
- **Offline:** `src/lib/offline/` (classification, bounded cache, mutation queue, conflict policy, sync), with Dexie/IndexedDB.
- **Permissions:** `packages/contracts` (`field.ts`), the `FIELD_PERMISSIONS` set and `field.access`.
- **API:** `platform-api` `/api/v1/industrial/*`, the same endpoints as the desktop app, opened to field roles.

What it did:

| Area | 1.0 field feature |
| --- | --- |
| Shell | Bottom tabs Home \| My Work \| Scan \| Alerts \| Me; tablet layout; Location / Division context; module gating; error boundary; update banner |
| Home / My Work | Assigned work, due-today and overdue items across modules; task detail |
| Scan | Camera scanner (flashlight, camera picker), manual entry, resolver for equipment, vehicle, forklift, location, division, department, form, document, training, supplies, SDS, permits and emergency |
| Report | Incident, near miss, observation, hazard, equipment issue, security; guided runner with photos, drafts and an anonymous option; equipment issues create a corrective action |
| Inspections | Hub with Assigned / Due today / Upcoming / Overdue / Completed; runner with template picker, critical findings, signature, photos, drafts; out of service on failure |
| Forms | Mobile renderer with conditions, Yes/No notes, signature, photo, Location/Division/Department fields; autosave drafts |
| Safety workflows | JSA list and acknowledgment with signature; permits (hot work, confined space with gas readings, heights, electrical); SDS search; LOTO by machine; sanitation |
| Operations | Equipment browser and profile, fleet, forklifts, DOT/DVIR runner, safety supplies issue (signature) and request |
| Emergency | Plant number, procedures (EAP, evacuation, weather, fire, chemical, contacts, drills), active alerts with acknowledge |
| Me | Training list and runner, certifications, calendar, reminders, My Forge hub, notifications, push toggle, Location/Division preferences |
| Offline | Cached forms, procedures and alerts; queued form submissions, observations, hazard and equipment reports, sanitation; incidents online only |

## 2.0 today

- **One app:** `apps/web`, with the back office in `(back)` (sidebar layout, `currentUser()` + `getTenantContext()` + `getEffectiveExperience()` for the menu).
- **Phone pages that already exist** have no app chrome and are reached by link or QR:
  - `/q/[token]` → `/scan/[token]`: the slice 10 scan menu (inspect, report issue, out of service, history, LOTO, linked forms), with employee-number sessions.
  - `/scan`: the camera scanner (browser QR detector, manual entry).
  - `/sign/[token]`: form signatures.
  - `/training-portal/[token]`: the training kiosk.
  - The public LOTO page and the corrective action closeout link.
- **Reusable components:** `components/scan/*` (`QrCameraScanner`, `ScanInspectionRunner`, `ScanIssueForm`, `ScanPageShell`).
- **Not in 2.0:** a field shell, field navigation, PWA manifest or service worker, an offline store, and push notifications. The public folder has the icons but no `manifest.webmanifest`.
- **Modules behind the screens:** all ported except those noted under "Gaps outside this plan".

## Decisions

Confirmed 2026-12-17, as written below. They shape every slice.

1. **Same app, own folder.** Build `apps/web/src/app/field/...`, served at `/field`, beside the `/scan` and `/q` pages, rather than a second app like 1.0's `field-web`. It shares sign-in, data, permissions, audit and deploy. It needs no new API, because the field pages call the same server actions and `lib/forge*` code as the desktop pages.
2. **Permissions: reuse module permissions.** Every field screen checks the same permission and scope as its desktop page (for example `inspections.create`, `incidents.create`, `loto.*`). One new permission, `field.access`, controls whether the Field app shows at all. It is on by default for every member role. There is no separate `field.*` permission per feature as in 1.0, because two permission sets for one action drift apart.
3. **Employee-number access stays on QR codes.** Slice 10's employee-number sessions remain limited to a QR's own menu. The Field app itself needs a real sign-in. People without a login keep using stickers and the kiosk.
4. **Getting there.**
   - Phones that open `/dashboard` get a "Switch to Field app" banner, dismissable and remembered per user. There is no forced redirect, because supervisors use the full app on tablets.
   - The user menu has "Field app" and Field has "Full site".
   - Installing to the home screen opens `/field`.
5. **Terminology:** as in 2.0 today, Location and Division. 1.0's phase 0 blocker is already settled.
6. **Tabs:** Home | My Work | Scan | Report | Me, with Alerts as the header bell. This differs from 1.0's last target, which had Alerts as a tab and Report under Home. Reporting is the most used field action, and 2.0 already has a notification bell.
7. **Offline is its own slice (F7)**, built after the online flows work. It uses IndexedDB through a small wrapper (Dexie, as 1.0 did) and a service worker for the shell only. It has no offline sign-in.

## Screen map

"F" is the field slice that builds the screen. "Backed by" is the 2.0 module code it calls.

| 1.0 field route | 2.0 field route | Backed by | F |
| --- | --- | --- | --- |
| `/` Home | `/field` | Dashboard attention items (S7), Tasks | F1 |
| `/tasks`, `/tasks/item/[id]` | `/field/work`, `/field/work/[kind]/[id]` | Tasks, inspections, CAPA, training, form assignments, JSA acks | F1 |
| `/me`, `/my-forge` | `/field/me` | My profile, my training, preferences | F1 |
| `/alerts` | header bell → `/field/alerts` | Notifications | F1 |
| `/scan`, `/scan/[token]`, `/scan/equipment/[token]` | `/field/scan` → existing `/scan/[token]` menu, in Field chrome when signed in | Scan (S10) | F2 |
| `/location/[locationId]` | `/field/location/[id]` | Location QR targets (S10), location-scoped lists | F2 |
| `/equipment/[id]`, `/more/equipment` | `/field/equipment`, `/field/equipment/[id]` | Assets, status history (S10) | F2 |
| `/inspections`, `/inspection/[id]` | `/field/inspections`, `/field/inspections/[id]` | Inspections, CAPA (S8), `ScanInspectionRunner` | F3 |
| `/report`, `/report/[type]`, `/incident/new` | `/field/report`, `/field/report/[type]` | Incidents, Observations, Corrective Actions, scan issues | F3 |
| `/corrective/[id]` | `/field/actions/[id]` | Corrective Actions (S8) | F3 |
| `/loto/[machineId]`, `/more/loto`, `/more/loto/new` | `/field/loto`, `/field/loto/[id]` | LOTO (S4): procedures, lockouts, acknowledgments | F4 |
| `/jsa`, `/jsa/[id]` | `/field/jsa`, `/field/jsa/[id]` | JSAs: crew acknowledgment, stop-work | F4 |
| `/more/permits` | `/field/permits`, `/field/permits/[id]` | Permits (S18): gas tests, sign-in/out, signatures | F4 |
| `/forms`, `/forms/[formId]` | `/field/forms`, `/field/forms/[id]` | Forms (S9): fill, submissions, signatures | F5 |
| `/training`, `/training/[assignmentId]` | `/field/training`, `/field/training/[id]` | Training LMS (S3/S6) | F5 |
| `/fleet`, `/dot`, `/dvir/[vehicleId]` | `/field/fleet`, `/field/dvir/[vehicleId]` | Fleet (S11), DOT (S5) | F6 |
| `/forklifts` | `/field/forklifts` | Forklifts (S19): pre-shift checklist | F6 |
| `/more/safety-supplies` | `/field/supplies` | Safety Supplies (S28): issue with signature, request | F6 |
| `/more/sds` | `/field/sds` | Chemical Safety (S22) | F6 |
| `/more/emergency` | `/field/emergency` | Emergency (S14): procedures, alerts, acknowledge | F6 |
| `/messaging`, `/messaging/[threadId]` | `/field/messages` | Messaging (S26) | F6 |
| `/more/records`, `/more/print` | `/field/me/records` | My records; printing stays on desktop | F6 |
| `/sanitation`, sanitation scan routes | `/field/sanitation` | Sanitation (S30): inspections, cleaning, spills, concerns, pest checks, area and pest-device QRs | F6 |
| `/calendar`, `/reminders` | `/field/calendar`, `/field/reminders` | Calendar (S31, in progress on `feat/s31-calendar`) | after S31 |
| `/workflows` | Folded into Home quick actions | Module enablement | F1 |
| `/more` | `/field/me` → More section | — | F1 |
| (none in 1.0) | Cranes shift inspection, warehouse, manufacturing, machine checks | S20, S21, S24, S25 | F8a |

## Slices

Each slice gets its own `docs/PORT_F<n>_*.md` and PR, and updates the parity matrix and manifest like a port slice. Each ships:
- rules tests (`.test.cjs`);
- Playwright specs (`.spec.cjs`) run at a phone viewport (390×844) and a tablet viewport (820×1180).

### F1: Shell, Home, My Work, Me

- **Shell:**
  - `(field)` layout that checks sign-in and `field.access`
  - top bar with company, Location picker and the notification bell
  - bottom tabs, with a rail on tablets
  - large touch targets
  - an error boundary
- **Module gating:** a tab, tile or quick action shows only when the company has the module enabled (`getEffectiveExperience`) and the person has its permission.
- **Home:**
  - what needs attention today, from the S7 attention items filtered to the person
  - quick actions (Report, Scan, Start inspection, LOTO and others, per module)
  - active emergency alerts at the top
- **My Work:** one list with Overdue / Today / Upcoming / Done, covering assigned tasks, inspections, CAPAs, training, form assignments and JSA acknowledgments. Each item opens its field screen, or the desktop page until that field screen exists.
- **Me:** profile, my training summary, certifications and wallet cards, Location / Division preference, "Full site" link, sign out.
- **Entry:** the phone banner on `/dashboard`, the user menu link and the PWA manifest (`start_url: /field`, the existing icons). No service worker yet.
- **Permission:** add `field.access` to the registry and to every member role template.
- **Done when:** a worker on a phone signs in, lands on `/field`, sees only their enabled modules, and opens each My Work item.

### F2: Scan, location and equipment

- **Scanner:** `/field/scan` reuses `QrCameraScanner`, adds a flashlight and camera picker where the browser supports them, and keeps manual entry.
- **Scan menu:** a signed-in member scanning a sticker gets the slice 10 menu inside Field chrome. Its actions open Field screens (inspect, report, LOTO, forms) instead of the desktop pages. Employee-number scans are unchanged.
- **Location hub:** what's at this location: open inspections, CAPAs, active permits and lockouts, recent reports, plus quick actions that pre-fill the location.
- **Equipment:** a list filtered by Location, and a profile with status, QR codes, last inspections, open CAPAs, status history, and out of service / return to service (slice 10 rules).
- **Done when:** every QR target 2.0 supports (asset, location, form) resolves to a working Field screen for a signed-in member.

### F3: Inspections, reporting, corrective actions

- **Inspections hub:** Assigned / Due today / Upcoming / Overdue / Completed, filtered by Location.
- **Inspection runner:**
  - template picker for new inspections
  - one question per card or a scrolling list (to decide on the first build)
  - photos per item, notes required on findings, critical findings flagged
  - inspector signature
  - autosaved answers
- **Inspection completion** uses the existing desktop completion code: findings become CAPAs and the equipment can go out of service. The result screen lists CA numbers.
- **Report hub:** Incident, Near miss, Observation, Hazard, Equipment issue, Security.
  - It is a guided runner with Location / Division / Department pre-filled from context, photos, and a local draft.
  - Observations allow an anonymous report (existing reporter isolation).
  - Injury reports take the operational OSHA handoff fields, and the case is classified on desktop.
  - Equipment issues create a CAPA, as on the scan menu.
- **Corrective actions:** a list of mine, and a detail page to add an update, attach photos and complete. Verification stays on desktop unless the person has verify permission.
- **Done when:** a worker can start, answer and complete an inspection, and file each report type, on a phone. Every record also appears correctly on the desktop.

### F4: LOTO, JSAs, permits

- **LOTO:**
  - find a machine (search or QR) and see its approved procedure with photos, step by step
  - apply and remove locks with the S4 rules (authorized employee, verification, group lockout)
  - acknowledge procedures
  - this is also the form the LOTO kiosk waits on
- **JSA:** a list for my location and crew, read, acknowledge with a drawn signature, and stop-work.
- **Permits:** hot work, confined space, heights and electrical, as enabled.
  - Today's permits at my location, sign in and out of a confined space entry, and record gas tests (a failing test suspends, as on desktop).
  - Acknowledge with a signature.
  - Issue, approve and close stay with the people who hold those permissions, on either app.
  - The posted permit's QR opens its Field page.
- **Signatures:** one shared drawn-signature component, replacing the per-slice ones where they exist. It stores the image as record evidence.
- **Done when:** a lockout, a JSA acknowledgment and a confined space entry with a gas test can each be done start to finish on a phone.

### F5: Forms and training

- **Forms:**
  - a library of forms I may fill, plus assigned forms
  - a mobile renderer for every S9 field type (conditions, Yes/No notes, signature, photo, the Employee # subject)
  - autosaved drafts
  - submit
  - form QRs and linked forms open here
- **Training:** my assignments, and the existing LMS runner (video, documents, quiz) fitted to Field chrome. Certifications and wallet cards come from Me.
- **Done when:** every published form can be filled on a phone with the same result as on desktop, and a training assignment can be completed.

### F6: Operations, emergency, messages

- **Fleet / DOT:** my vehicles and the DVIR runner. Defects follow the S5/S11 rules.
- **Forklifts:** the pre-shift checklist by truck (search or QR). Failures take the truck out of service (S19).
- **Safety supplies:** request, and issue with the receiver's signature (S28).
- **SDS:** search, and the critical fields (hazards, PPE, first aid) on one screen.
- **Emergency:** plant number, procedures by type, active alerts, acknowledge.
- **Sanitation:** today's inspections, cleaning and pest checks at my location; spill and concern reports; area and pest-device QRs open here (S30 rules).
- **Messages:** inbox and thread view.
- **My records:** my inspections, reports, acknowledgments and submissions.
- **Done when:** each screen works on a phone with the module's own rules and permissions.

### F7: Offline and install

Built in two parts ([PORT_F7_FIELD_OFFLINE.md](PORT_F7_FIELD_OFFLINE.md)). **F7a** (built) is everything below except four queued writes. **F7b** (to come) queues those: DVIR, forklift checklists, supply requests and equipment problem reports, which need a connection until then.

- **Service worker:** caches the shell and static assets, and shows an update banner that never drops queued items.
- **IndexedDB store** (Dexie):
  - read cache: forms, emergency procedures and plant number, SDS critical fields, my LOTO procedures, and my assigned inspections with their templates
  - write queue: form submissions, inspection answers and completion, observations, hazard and equipment reports, supply requests, DVIR and forklift checklists
- **Online only**, where a stale write is unsafe or must be checked against live state:
  - incidents (as in 1.0)
  - LOTO lock apply and remove
  - permit issue / approve / close
  - gas tests
  - out of service / return to service
- **Sync:**
  - The queue sends items in order with an idempotency key per item, so a resend never creates a duplicate.
  - Server rejections are kept and shown to the person ("couldn't send: inspection was cancelled").
  - A banner shows the pending count.
- **Server side:** the actions that accept queued writes take a client-generated id and ignore a repeat.
- **Done when:** a worker can fill a form and an inspection in airplane mode and they arrive once when back online, and the online-only actions say clearly that they need a connection.

### F8: Remaining modules and push

F8 is built in two parts: F8a (the module screens, built) and F8b (web push and the validation pass, after F7).

- **Field screens (F8a)** for the 2.0 modules 1.0 never had in the field: crane shift inspections (S20), machine safety checks (S21), warehouse (S24) and manufacturing (S25) checks.
- **Web push**, a new feature: subscriptions per device, a toggle on Me, and sends for alerts, assignments and emergency. It needs VAPID keys in the deploy environment.
- **Validation:** a field/mobile pass over every module, recorded in the parity matrix so modules can move to VALIDATED.

## Gaps outside this plan

These 1.0 field features have no 2.0 module yet. Each needs a port slice before its Field screen:

- **Calendar and reminders:** 1.0's field calendar (agenda, 3-day, week and month views) and reminders hub (snooze, dismiss). Port slice 31 (`feat/s31-calendar`, not yet on main) is building them; their Field screens follow it.
- **Scan targets** not ported in S10: vehicles, supplies, SDS, JSAs, documents, training and emergency SMS sign-up. Add them in F2 where the module exists, and otherwise with the module.

## Order and size

| Slice | Depends on | Rough size |
| --- | --- | --- |
| F1 Shell / Home / My Work / Me | — | large |
| F2 Scan / location / equipment | F1 | medium |
| F3 Inspections / reporting / CAPA | F1 | large |
| F4 LOTO / JSA / permits | F1, signature component | large |
| F5 Forms / training | F1 | medium |
| F6 Operations / emergency / messages | F1 | medium |
| F7 Offline / install | F3, F5 (the main queued flows) | large |
| F8 Remaining modules / push | F1–F6 | medium |

After F1, slices F2–F6 touch separate routes and can be built in parallel. F7 comes after the flows it queues.

## Not in scope

- A native iOS or Android app. The PWA covers install, camera and push.
- Admin and setup screens (templates, QR setup, roles, settings): these stay desktop only.
- Offline sign-in, and offline access to data outside the person's own work.
