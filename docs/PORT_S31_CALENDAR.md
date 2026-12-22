# Port slice 31: Calendar

1.0's calendar (`industrial_calendar_*`, `/calendar` in the industrial app) held the company's safety meetings, training, inspections, deadlines and other events, in colored categories, with repeating events, a link to a task and reminders before them. It is coming to 2.0 in three parts:

- **31a:** categories, events (one-off and repeating), the month, week, day and agenda views with the tasks due, and a task for an event.
- **31b:** reminders before events, the Reminders page, and the dashboard's calendar and reminders blocks.
- **31c:** copying 1.0's categories, events and reminders into 2.0.

Menu: **System Tools** → Calendar (`/calendar`) and Reminders (`/reminders`).

## What changed from 1.0

- **Rights per location.** 1.0 let anyone with industrial access add, change and cancel any event. 2.0 has two rights, **View calendar** and **Manage calendar**, each by location:
  - An event is at a location or is for the **whole company**. Everyone who can view the calendar sees the company's events; location events show to the people whose view right covers that location.
  - Managers change events at the locations they manage. Only company-wide managers add or change company events and the categories.
  - By default: employees and standard users view at their locations; supervisors and location administrators view and manage at theirs; company administrators, owners and safety managers view and manage everywhere; read-only users view everywhere. Administrators can give employees **Manage calendar** under Roles.
- **Times are the company's.** 1.0 worked out repeats in the server's time zone, so a weekly 9:00 meeting moved an hour across daylight saving time. 2.0 works in the company's time zone (Company settings): a weekly 9:00 meeting stays at 9:00. A time that doesn't exist on the day clocks go forward moves to the next real time; a time that happens twice when they go back takes the first.
- **Monthly repeats keep their day.** 1.0 added a month to the last occurrence, so an event on the 31st slid to the 28th after February and stayed there. 2.0 keeps the 31st and uses the last day of shorter months.
- **The starting categories come once.** 1.0 added its eight categories again whenever a company had none active, so archiving them all brought them back. 2.0 adds them the first time the calendar is opened and never again.
- **Archiving a category** leaves its events without one, as in 1.0, and they keep showing.
- **The task made for an event** goes through 2.0's Tasks (its form, rights and numbering): due when the event starts, at its location, with the event as its source. The person needs **Create tasks**.
- **Tasks due on the calendar** follow the person's Tasks right (their own, their locations or the company's), not just tasks with a due date.
- **Reminders come before every time a repeating event happens** (31b). 1.0 worked out one time, before the first, so a weekly meeting was reminded once.
- **Reminders move with their event.** Changing an event's time moves the reminders before it; 1.0 left them at the old time. Cancelling the event cancels them, as in 1.0.
- **Reminders are sent every five minutes** by the platform scheduler. 1.0 sent due reminders only when someone opened the reminders. One missed while nothing ran is still sent until the event is over, but not after.
- **Reminding other people takes Manage calendar**, and they must be in the company. Anyone with the calendar reminds themselves. A reminder is sent only to people who can still see its event.
- **A reminder can stand on its own** with a title, as well as about an event or a task.

## Using it

- **Views:** Month (whole weeks, Sunday to Saturday, up to three items a day with "n more"), Week, Day and Agenda (the next 14 days, days with nothing left out). Previous, Today and Next move by the view's length. Filter by category and, with more than one location, by location; a location keeps the company's own events. Choosing a category hides tasks.
- **Events:** title (up to 500 characters), category, location or whole company, all day or start and end times, description. An all-day event can run over several days ("Last day"). An event can run up to 366 days.
- **Repeats:** every day, week or month, until a date and/or a number of times (up to 366). Changing a repeating event changes every time it happens, as in 1.0. A month or week shows up to 1,000 occurrences.
- **An event's page** opened from the calendar shows that time; it also shows when the series started, how it repeats, its category, location, task and who added it.
- **Cancel event** cancels every time it happens.
- **Categories** (`/calendar/categories`): name, color and order; names are unique among a company's active categories.

## Reminders (31b)

- **Adding an event** reminds the person adding it, in the app, 15 minutes before by default (as in 1.0). They can choose other times or none: at the start, 5, 15 or 30 minutes, 1 or 2 hours, 1 or 2 days, or 1 week before.
- **On an event's page**, "Your reminders" lists the person's reminders for it, and **Remind me** adds one: when, and in the app, by email or both. The same reminder twice is refused.
- **The Reminders page** (`/reminders`) lists the reminders the person set and the ones that remind them (pending, sent, cancelled or all), and sets a reminder at a set time: a title, a task they can see, or both, a day and time in the company's time zone, and how. Calendar managers can choose who to remind.
- **Cancel** is for the person who set a reminder; anyone else it reminds can **Stop reminding me**.
- **The notice** is "Reminder: <title>", with when the event starts ("Starts in 15 minutes: Toolbox talk, March 1, 2027, 9:00 AM – 9:30 AM") or the task, and a link to that time of the event, the task or the Reminders page. Email goes through 2.0's notification email.
- **The dashboard** has two new blocks: **Upcoming Events** (the calendar's next seven days) and **My Reminders** (the next five reminding you). They can be hidden, moved and resized like the others.

## Copying 1.0's calendar (31c)

The 1.0 copy (`scripts/legacy-migration/migrate-tenant.cjs`) has a `calendar` module: categories (matched by name to 2.0's), events at their site's location in the company's time zone (all-day ones midnight to midnight; cancelled ones cancelled), and reminders (pending ones before each time their event happens; sent and cancelled ones kept; late ones cancelled rather than sent). Links to 1.0 tasks are reported, since 1.0's tasks aren't copied yet. See `docs/DATA_MIGRATION_1X.md`.

## Files

- **Database:** `20270110100000_s31_calendar.sql`:
  - `forge_calendar_categories` and `forge_calendar_events`, with checks on names, colors, times, length and repeats.
  - Guards: the location, category (an active one when chosen) and task must be the company's; records stay with their company; archiving a category takes it off its events.
  - `forge_calendar_default_categories(organization)`, adding 1.0's eight once per company.
  - RLS with no direct access, the `calendar.view` and `calendar.manage` permissions and grants, and the live menu entry.
- **Rules:** `src/lib/forgeCalendarRules.ts`: company time zone conversion, form checks, occurrences of repeating events, view ranges and titles, wording and category checks.
- **Server:** `src/lib/forgeCalendar.ts` (rights by location, the company time zone, loaders, events and tasks in a range).
- **Pages and components:** `src/app/(back)/calendar/` (the calendar, new, event, edit, categories and actions) and `src/components/calendar/`.
- **31b database:** `20270111100000_s31b_calendar_reminders.sql`: `forge_calendar_reminders` (before an event or at a set time, about an event, a task or on its own; in the app, email or both; up to 50 people), guards (the event and task must be the company's, a reminder stays with what it is about, sent and cancelled ones are kept as they were), cancelling an event's pending reminders with it, RLS with no direct access, and the live Reminders menu entry.
- **31b rules and server:** the reminder section of `forgeCalendarRules.ts` (minutes, the next reminder before an event, when a late one is still sent, the form check and the notice) and `src/lib/forgeCalendarReminders.ts` (lists, adding and moving reminders, the sweep, the dashboard blocks).
- **31b pages:** `src/app/(back)/reminders/`, the reminders section of the event page, `src/components/calendar/ReminderForms.tsx`, the Upcoming Events and My Reminders blocks in `src/components/dashboard/DashboardBlocks.tsx`, and `src/app/api/calendar/cron/route.ts`, listed in `scripts/forge-cron-jobs.json` (every five minutes).

- **31c:** `20270112100000_s31c_calendar_1x_copy.sql` (the cutover table accepts `calendar`); `mapCalendarCategory`, `mapCalendarEvent` and `mapCalendarReminder` in `scripts/legacy-migration/forge1xMap.ts`; the calendar section of `migrate-tenant.cjs`.

## Tests

Run from `apps/web`:

- **Rules:** `node --experimental-strip-types --test tests/port-s31-calendar-rules.test.cjs` (12 tests). Covers daylight saving in America/Chicago, the form checks, a weekly event across the change, monthly on the 31st, until, count and the cap, all-day events over several days, view ranges and titles, repeat wording and categories; for 31b, reminder minutes, reminders before each time a weekly event happens, late reminders, and reminders at a set time with their notice.
- **Database:** `node tests/port-s31-calendar-db.cjs` (10 groups). Covers the starting categories, names and colors, event checks, the company guards, archiving a category, and no direct access, permissions, grants and the menu; for 31b, what a reminder needs, the guards, cancelling with the event, and the Reminders menu.
- **Browser:** `SMOKE_BASE_URL=http://localhost:3000 npx playwright test tests/port-s31-calendar.spec.cjs --reporter=line --workers=1` (4 tests). Covers:
  - A category and a weekly event at 7:30 that shows three times in the month, agenda and week views, filtered by category, and opens at the time chosen.
  - An event that ends before it starts is refused.
  - Changing it to all day, a task for it (due when it starts, at its location) and cancelling it.
  - An employee sees the calendar and events but cannot add, change or manage categories.
- **Browser, 31b:** `SMOKE_BASE_URL=http://localhost:3000 npx playwright test tests/port-s31b-calendar-reminders.spec.cjs --reporter=line --workers=1` (4 tests; the sweep test needs `FORGE_CRON_SECRET` in `.env.local`). Covers:
  - A new event's reminders, Remind me (and a repeat refused), cancelling one, and moving the event moving them.
  - A reminder at a set time on the Reminders page, with the choice of people for an administrator.
  - The sweep: refused without the secret, in-app notices with the event's time and link, a weekly reminder moved on, a set-time one sent, nothing sent twice; and both dashboard blocks.
  - An employee reminds only themselves; cancelling the event cancels its reminders.
- The dashboard spec (`tests/port-s7-dashboard.spec.cjs`) expects the two new blocks after Tasks Due.
- **31c:** `node tests/port-s31c-calendar-db.cjs` (the cutover module, and sent or cancelled reminders accepted only under the copy's setting); from the repository root, `node --experimental-strip-types --test scripts/legacy-migration/forge1xMap.test.cjs` (3 calendar tests: colors, all-day events across daylight saving, repeats, cancelled events; reminders before each time, sent, cancelled and late) and `node --experimental-strip-types scripts/legacy-migration/legacy-migration-db.cjs` (the end-to-end copy, with a matched category, a weekly and an all-day event, a cancelled event linked to a task, five reminders, and switching `calendar`).

## Not yet

- Links from events and reminders to 1.0 tasks, until 1.0's tasks are copied.
- Reminders before a task's due date set from the task's own page (a reminder about a task is set on the Reminders page).
- Changing or cancelling one time of a repeating event (1.0 couldn't either).
