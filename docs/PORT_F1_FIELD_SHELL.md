# Field slice F1: Field app frame, Home, My Work, Me

The first slice of the Field app ([PORT_FIELD_APP_PLAN.md](PORT_FIELD_APP_PLAN.md)). It replaces the frame of 1.0's field app (`legacy/forge-platform/apps/field-web`): the shell, bottom navigation, Home, My Work (`/tasks`), alerts and Me. Later slices put Field screens behind the links. Until then, a link opens the module's page on the full site.

## What it does

- **Where:** `/field`, in the same app as the full site. It uses the same sign-in, data, permissions and audit. There is no separate field API.
- **Frame:**
  - **Top bar:** the company, the location picker and the alerts bell. The bell counts unread notifications plus emergency alerts waiting for a response.
  - **Tabs:** **Home | My Work | Scan | Report | Me**. On phones they form a bottom bar; from tablet width (768 px) up, a rail down the left side.
  - **Layout:** large touch targets, safe-area padding for notched phones, and a skip link.
- **Home:**
  - Emergency alerts waiting on the person, in red, at the top.
  - A count of overdue and due-today items, with the first five.
  - Quick actions:
    - **Report** and **Scan** always show.
    - Every other action shows only when the company has the module and the person can see its menu entry. Some also need an action permission: Start an inspection needs `inspections.create`, Forms needs `forms.submit`, and Safety supplies needs `supplies.request`.
- **My Work:** one list of everything assigned to the person or waiting on them, grouped Overdue / Today / Upcoming / No due date, with a filter by kind.

  | Kind | Shows when | Opens |
  | --- | --- | --- |
  | Task | Assigned to them, open / in progress / blocked (`tasks.view`) | `/tasks/<id>` |
  | Corrective action | Assigned to them, open / in progress (`corrective_actions.view`) | `/corrective-actions/<id>` |
  | Inspection | They're the inspector or the assignee, draft / in progress / returned, and their `inspections.view` scope reaches it | `/inspections/<id>` |
  | Training | Their assignments: assigned / in progress / overdue | `/my-training/<id>` |
  | Form | Their open form assignments on published, active forms (`forms.submit`) | The draft, or the fill page |
  | JSA sign-off | JSA runs (planned / briefing / active) they're on that still need their acknowledgment | The run's page |
  | Document to read | Published documents distributed to them that they haven't acknowledged (`documents.view`) | The document |

  A module the company doesn't have, or whose menu entry the person can't see, adds nothing. A source that fails to load is left out, and the page says which one.
- **Location:**
  - The picker offers the locations the person is placed at, or every active location if they're placed at none.
  - Choosing one shows work at that location plus work tied to no location. "All my locations" shows everything.
  - The choice is kept in a cookie and dropped if the location is no longer offered.
- **Scan:** slice 10's camera scanner and manual entry. A code still opens the scan menu; F2 moves that menu into the Field app.
- **Report:** Incident or injury, Safety observation and Corrective action, each shown only with its create permission. **Equipment problem** goes to Scan, because the issue belongs on the equipment's QR code. F3 replaces these links with guided Field forms, and F7b gives Equipment problem its own screen.
- **Alerts:** emergency alerts waiting for a response, then the notification inbox (mark read, mark all read).
- **Me:**
  - Name, employee number and company.
  - Training: open assignments, and the newest passed completion per course, marked current, expiring within 30 days, expired, or no expiry.
  - Company switch, for people in more than one company.
  - Links to My profile and the full site.
  - How to add the app to the home screen.
  - Sign out.
- **Getting there:**
  - **Phone banner:** on a phone, the dashboard shows "Switch to the Field app". There is no redirect. Tablets and desktops don't get the banner. Dismissing it is remembered per person on that device.
  - **User menu:** the full site's user menu has a **Field app** link.
  - **Install:** the site now has a web app manifest (`/manifest.webmanifest`) that opens `/field` when added to a home screen. There is no service worker yet; that comes in F7.

## Permission

| Permission | What it allows | Granted to |
| --- | --- | --- |
| `field.access` | Open the Field app. It opens no records: each screen checks its module's own permission. | Every role template and every company role |

- **Feature:** it belongs to the new `field_app` feature, which needs no entitlement, so every company has it.
- **Taking it away:** a company can remove it from a role or deny it to a person. They then go to the full site from `/field`, and get neither the banner nor the menu link.

Migration: `20270125100000_f1_field_app.sql`.

## Changes from 1.0

- **One app, not two:** 1.0's field app was a separate static PWA with its own `field.*` permission set beside the desktop's. F1 is part of 2.0's app, and each screen uses the module's own permission, so the two can't disagree.
- **Module gating:** 1.0's audit found its field app ignored which modules a company had (`activeModules`). F1 gates every link on the module and the person's menu.
- **Tabs:** Home | My Work | Scan | Report | Me, with alerts on the bell. 1.0's last design had an Alerts tab and Report under Home.
- **My Work:** besides tasks, it collects corrective actions, inspections, training, form assignments, JSA sign-offs and documents to read.

## Not yet

- Field screens behind the links: F2–F6.
- Offline, the service worker and push notifications: F7–F8.
- A division preference (1.0's Me had one): only location is offered.

## Code

- **Rules:** `apps/web/src/lib/forgeFieldRules.ts`, which is pure:
  - tabs, quick actions and report types with their gating
  - My Work buckets and sorting
  - inspection scope
  - phone detection
  - certifications
- **Server:** `apps/web/src/lib/forgeField.ts`:
  - session and access, once per request
  - locations
  - My Work sources
  - alerts
- **Pages:** `apps/web/src/app/field/`, with the layout, `page.tsx` (Home), `work/`, `scan/`, `report/`, `alerts/`, `me/` and `actions.ts` (location choice).
- **Components:** `apps/web/src/components/field/`: `FieldTabs`, `FieldLocationPicker`, `FieldWorkList`, `FieldMeControls`, `FieldPhoneBanner`.
- **Full site:**
  - the dashboard banner (`(back)/dashboard/page.tsx`)
  - the user menu link (`(back)/layout.tsx` → `Header` → `UserDropdown`)
  - `apps/web/src/app/manifest.ts`

## Tests

| File | What |
| --- | --- |
| `tests/field-f1-rules.test.cjs` | Tabs and the active tab, link gating, due buckets and sorting, location filter, inspection scope, phone detection, remembered location, certifications. |
| `tests/field-f1-shell.spec.cjs` | As an employee on an iPhone: the dashboard banner and its dismissal; the five tabs; an overdue task on Home and in My Work's Overdue group; the kind filter; Report types against the employee's permissions; Me; the tablet rail; and with `field.access` denied, `/field` goes to the dashboard with no banner or menu link. |
