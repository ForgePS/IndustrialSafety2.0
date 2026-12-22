# Field slice F6: Operations, emergency, messages

The sixth slice of the Field app ([PORT_FIELD_APP_PLAN.md](PORT_FIELD_APP_PLAN.md)). It builds the Field screens for 1.0's field operations, emergency and messaging screens (`legacy/forge-platform/apps/field-web`): `/fleet`, `/dot`, `/dvir/[vehicleId]`, `/forklifts`, `/more/safety-supplies`, `/more/sds`, `/more/emergency`, `/messaging`, `/more/records` and `/sanitation`. Each screen sits in the F1 frame and uses its module's own permissions, reads and actions. There is no separate field API.

## Screens

| 1.0 field route | 2.0 Field route | Backed by | Needs |
| --- | --- | --- | --- |
| `/more/emergency` | `/field/emergency`, `/field/emergency/[id]`, `/field/emergency/alerts/[id]` | Emergency (S14) and the new emergency numbers | Everyone: numbers and their own alerts. Procedures: `emergency_management.view` |
| `/messaging`, `/messaging/[threadId]` | `/field/messages`, `/field/messages/[id]` | Messaging (S26) | Messaging on for the company. Conversations: `messaging.use` |
| `/more/sds` | `/field/sds`, `/field/sds/[id]` | Chemical Safety (S22) | Any chemical permission, as on the full site |
| `/fleet`, `/dot`, `/dvir/[vehicleId]` | `/field/fleet`, `/field/dvir/[vehicleId]` | Fleet (S11) | `fleet.dvir`, within its scope |
| `/forklifts` | `/field/forklifts`, `/field/forklifts/[id]` | Forklifts (S19) | `forklifts.view`; the check needs `forklifts.check` at the truck's location |
| `/more/safety-supplies` | `/field/supplies`, `/field/supplies/request`, `/field/supplies/issue` | Safety Supplies (S28, S28b) | `supplies.request` to ask; `supplies.issue` to issue |
| `/sanitation` | `/field/sanitation`, `/field/sanitation/spill`, `/field/sanitation/concern`, `/field/sanitation/pests/[id]` | Sanitation (S30) | `sanitation.view`; each list follows its own right (below) |
| `/more/records` | `/field/me/records` (from Me) | The modules' own records | Field access; links need the module's view permission |
| `/more/print` | — | Printing stays on the full site | — |

Every screen also needs the module's menu entry to be visible to the person (the company has the module, and the person can see it), the same gate F1 uses for quick actions. A screen the person can't use says why and links home.

## What each screen does

- **Emergency:**
  - **Emergency numbers:** the main number for the chosen location, large and red, with a tap-to-call link. Then the location's other numbers and the company-wide ones. An extension is dialed after a pause (`tel:5550199,4`). "Call 911 first" heads the screen.
  - **Active alerts:** active alerts sent to the person, newest first. Each says "Respond now" or how they answered. An alert's page shows its message and instructions and the slice 14 **I'm safe / I need help** panel. Roll call, updates and all-clear stay on the full site, which the page links to for people who can see them.
  - **Procedures:** active plans, scenario procedures and response teams, and drills still to come, grouped as 1.0's field tabs were: Emergency action plans, Evacuation, Fire, Severe weather, Shelter in place, Chemical release, Medical, Security, Utility failure, Other, Response teams and contacts, Upcoming drills.
    - With a location chosen, they're that location's and the company-wide ones, the location's own first.
    - A procedure opens with its summary and steps. A team lists its members, with tap-to-call phones.
    - Drafts and retired procedures stay on the full site.
- **Messages:**
  - **Announcements:** unread ones and ones waiting for an acknowledgment first, then the last five. Each opens slice 26's announcement page, where it's read and acknowledged.
  - **Conversations:** unread counts, search once there are more than five, and **New conversation**. A conversation opens in the Field app with slice 26's thread panel: send, reply, files, mute and leave. Leaving goes back to Field Messages.
- **SDS:**
  - **Search:** every word must match the number, name, manufacturer, product code or synonyms. Only approved and restricted chemicals are listed, the first 60 at a time. A restricted chemical not allowed at the chosen location is marked.
  - **One chemical:** a button opening the full SDS (slice 22's link), the chemical emergency number to call, then hazards (signal word, pictograms, hazard statements, NFPA), PPE (with glove and respirator types), first aid (one line per instruction) and precautions.
- **Fleet:**
  - Vehicles assigned to the person come first, then every other vehicle their `fleet.dvir` scope reaches, with a search when there are many.
  - A vehicle opens slice 11's DVIR checklist. Submit goes through slice 11's in-app DVIR action, which checks the permission and scope again. Defects take the unit out of service and open a repair, as on the full site.
  - The result screen shows the DVIR number, defects and out of service, then **Back to Fleet**.
  - The person's ten latest DVIRs are listed. They link to the DVIR page when the person has `fleet.view`.
  - DOT driver files stay on the full site (1.0's field `/dot` only linked to the DVIR).
- **Forklifts:**
  - Trucks at the chosen location, each with its last check in the past 14 days.
  - A truck opens slice 19's pre-shift check when the person may check there. The operator-authorization rule runs first: an operator who isn't authorized can't submit, unless the company has turned that rule off.
  - A failed critical item takes the truck out of service. Out-of-service and retired trucks can't be opened.
  - After a check, the list shows its result at the top.
- **Safety supplies:**
  - **Request supplies:** slice 28b's request form for yourself. Supply rooms at the chosen location come first. Like the full site's My supply requests, it needs only `supplies.request`, not the Supplies menu (`supplies.view`), so the Home quick action is keyed on that permission.
  - **My requests:** with their status.
  - **Issue supplies:** slice 28's issue form, with the receiver's drawn signature and the training checks. It needs `supplies.issue`. If the chosen location has exactly one supply room, it's picked.
- **Sanitation:**
  - **Cleaning due today or overdue:** needs `sanitation.clean`.
  - **Pest checks due:** needs `sanitation.inspect`. The check form opens in the Field app.
  - **Sanitation inspections in progress:** needs `sanitation.inspect`.
  - **Open spills.**
  - **Report a spill** and **Report a concern:** slice 30c's forms, with the chosen location filled in.
  - Cleaning tasks, inspections and spills open their slice 30 pages, which work on a phone.
  - Area and pest-device QR codes open their slice 10 scan pages inside the Field app (F2).
- **My records:**
  - What the person did themselves, newest first, with a filter by kind: inspections (as inspector, past draft), incident reports and named observations they filed, form submissions, JSA and document acknowledgments, DVIRs, forklift checks, spill reports and sanitation concerns.
  - Anonymous observations are never listed. Their reporter is kept apart, as before.
  - A record links to its page only when the person may open it.
  - A source that fails to load is left out, and the page says which.
- **Home:** the quick actions for Emergency, Messages, SDS, Fleet, Forklifts, Safety supplies and Sanitation now open these screens. Emergency shows for everyone, because its numbers and alerts are for everyone. Alerts on Home and the bell open the Field alert page.

## Emergency numbers (new)

1.0 kept a "plant emergency number" in its emergency alert settings (`plantEmergencyNumber`, `emergencyPhone`). 2.0 had no equivalent, so F6 adds one:

- **Places:** a company can keep up to 20 numbers company-wide and up to 20 per location. Each number has a name ("Plant emergency line", "Security", "Nurse"), the phone number, an order, and whether it's the main number. Each place has at most one main number.
- **Which number shows:** on a phone, the main number is the location's main number. If the location has none, it's the company-wide one; if that's missing too, it's the first listed.
- **Phone format:** digits and `( ) - . /`, an optional leading `+`, and an optional extension (`x12`, `ext. 12`). A number has between 3 and 20 digits.
- **Where they're kept:** on the full site, **Emergency Plans → Emergency numbers** (`/emergency/numbers`).
  - Everyone with `emergency_management.view` sees them.
  - People with `emergency_management.edit` keep them within their scope: a company-wide grant covers every place; a location grant covers that location's numbers only.
  - Changes are audited (`emergency_number.created`, `.updated`, `.deleted`).

Migration: `20270145100000_f6_field_ops.sql` (`forge_emergency_numbers`, service role only, with checks on the phone, the label and the order, one main number per place, at most 20 per place, and numbers staying in their company).

## Changes to shared pieces

The desktop components the Field screens reuse take a return path. Their defaults are unchanged, so the full site behaves as before:
- `DvirForm` / `DvirScanResult`: `menuLabel`.
- Forklifts `CheckForm`: `resultHref`.
- Supplies `IssueForm`: `doneHref`.
- Sanitation `SpillForm`, `ConcernForm`, `PestCheckForm`: `doneHref`.
- Messaging `ThreadPanel` / `ThreadControls`: `listHref`; `NewConversation`: `threadHref`.

## Changes from 1.0

- **Permissions:** 1.0's field app had its own `field.*` permissions for these screens. 2.0 uses each module's own permission and scope, so the Field app and the full site can't disagree. Examples: drivers only see vehicles their `fleet.dvir` scope reaches, and only people with `supplies.issue` can issue.
- **Emergency:**
  - 1.0's field alert acknowledgment was free text from anyone who could view alerts. 2.0 uses slice 14's recipients-only I'm safe / I need help.
  - 1.0's plant number was a loose settings value. 2.0 keeps numbers per location with a company-wide fallback.
- **SDS:** 1.0's field SDS search showed every catalog entry. Field shows approved and restricted chemicals only, and flags restricted ones not allowed at the location.
- **Forklifts:** the pre-shift check now enforces slice 19's operator authorization in the field too.
- **My records:** besides 1.0's inspections and submissions, it covers reports, acknowledgments, DVIRs, forklift checks and sanitation reports.

## Not yet

- **Offline:** the read cache of procedures, numbers and SDS critical fields, and queued DVIRs, forklift checks and supply requests, come in F7. DVIRs and forklift checks are online only until then.
- **Sanitation in the Field frame:** cleaning-task completion and sanitation inspections open their slice 30 pages rather than Field screens.
- **Announcements in the Field frame:** they open slice 26's page.
- **DOT driver qualification files:** these stay on the full site.

## Code

- **Rules:** `apps/web/src/lib/forgeFieldOpsRules.ts`, which is pure:
  - emergency number checks, tel links and which number is main
  - procedure groups
  - SDS search and restrictions
  - sanitation due dates
  - My records ordering
- **Server:**
  - `apps/web/src/lib/forgeFieldOps.ts`: the person's active alerts, and My records.
  - `apps/web/src/lib/forgeEmergencyNumbers.ts`: emergency number reads.
- **Pages:** `apps/web/src/app/field/` `emergency/`, `messages/`, `sds/`, `fleet/`, `dvir/`, `forklifts/`, `supplies/`, `sanitation/`, `me/records/`.
- **Components:** `apps/web/src/components/field/ops/FieldBits.tsx`: headers, sections and list rows.
- **Full site:**
  - `apps/web/src/app/(back)/emergency/numbers/` (page and actions)
  - `apps/web/src/components/emergency/EmergencyNumberForm.tsx`
  - the Emergency numbers tab (`components/emergency/tabs.ts`)
- **F1 files:**
  - the quick-action links (`forgeFieldRules.ts`)
  - the alert links on Home and the bell
  - the My records link on Me

## Tests

| File | What |
| --- | --- |
| `tests/field-f6-rules.test.cjs` | Quick-action links and gating, no tab for F6 screens, safe return paths, emergency number checks, tel links, which number is main, procedure groups and order, SDS search and restrictions, first aid lines, sanitation due dates and location, My records order and labels. |
| `tests/field-f6-ops-db.cjs` | `forge_emergency_numbers`: phone, label and order checks; trimming; one main number per place; numbers stay in their company; at most 20 per place; no direct access for signed-in users. |
| `tests/field-f6-ops.spec.cjs` | As the employee on an iPhone: Home quick actions; the location's main number and the company-wide one as call links; an active alert answered "I'm safe"; a fire procedure's steps; the admin adding a number on the full site (and a bad number refused), then the employee seeing it; a conversation's unread count, opening it and replying; SDS search and the critical fields; a DVIR on the assigned vehicle and back to Fleet; the forklift operator rule, then a passing check and its result; an out-of-service truck that can't be opened; supplies request but not issue (the admin can issue); a spill report; My records with the DVIR, the check and the spill; and Emergency beside the rail on a tablet. |
