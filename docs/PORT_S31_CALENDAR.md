# Port slice 31: Calendar

1.0's calendar (`industrial_calendar_*`, `/calendar` in the industrial app) held the company's safety meetings, training, inspections, deadlines and other events, in colored categories, with repeating events, a link to a task and reminders before them. It is coming to 2.0 in three parts:

- **31a:** categories, events (one-off and repeating), the month, week, day and agenda views with the tasks due, and a task for an event.
- **31b:** reminders before events, the Reminders page, and the dashboard's calendar and reminders blocks.
- **31c:** copying 1.0's categories, events and reminders into 2.0.

Menu: **System Tools** → Calendar (`/calendar`).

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

## Using it

- **Views:** Month (whole weeks, Sunday to Saturday, up to three items a day with "n more"), Week, Day and Agenda (the next 14 days, days with nothing left out). Previous, Today and Next move by the view's length. Filter by category and, with more than one location, by location; a location keeps the company's own events. Choosing a category hides tasks.
- **Events:** title (up to 500 characters), category, location or whole company, all day or start and end times, description. An all-day event can run over several days ("Last day"). An event can run up to 366 days.
- **Repeats:** every day, week or month, until a date and/or a number of times (up to 366). Changing a repeating event changes every time it happens, as in 1.0. A month or week shows up to 1,000 occurrences.
- **An event's page** opened from the calendar shows that time; it also shows when the series started, how it repeats, its category, location, task and who added it.
- **Cancel event** cancels every time it happens.
- **Categories** (`/calendar/categories`): name, color and order; names are unique among a company's active categories.

## Files

- **Database:** `20270110100000_s31_calendar.sql`:
  - `forge_calendar_categories` and `forge_calendar_events`, with checks on names, colors, times, length and repeats.
  - Guards: the location, category (an active one when chosen) and task must be the company's; records stay with their company; archiving a category takes it off its events.
  - `forge_calendar_default_categories(organization)`, adding 1.0's eight once per company.
  - RLS with no direct access, the `calendar.view` and `calendar.manage` permissions and grants, and the live menu entry.
- **Rules:** `src/lib/forgeCalendarRules.ts`: company time zone conversion, form checks, occurrences of repeating events, view ranges and titles, wording and category checks.
- **Server:** `src/lib/forgeCalendar.ts` (rights by location, the company time zone, loaders, events and tasks in a range).
- **Pages and components:** `src/app/(back)/calendar/` (the calendar, new, event, edit, categories and actions) and `src/components/calendar/`.

## Tests

Run from `apps/web`:

- **Rules:** `node --experimental-strip-types --test tests/port-s31-calendar-rules.test.cjs` (8 tests). Covers daylight saving in America/Chicago, the form checks, a weekly event across the change, monthly on the 31st, until, count and the cap, all-day events over several days, view ranges and titles, repeat wording and categories.
- **Database:** `node tests/port-s31-calendar-db.cjs` (6 groups). Covers the starting categories, names and colors, event checks, the company guards, archiving a category, and no direct access, permissions, grants and the menu.
- **Browser:** `SMOKE_BASE_URL=http://localhost:3000 npx playwright test tests/port-s31-calendar.spec.cjs --reporter=line --workers=1` (4 tests). Covers:
  - A category and a weekly event at 7:30 that shows three times in the month, agenda and week views, filtered by category, and opens at the time chosen.
  - An event that ends before it starts is refused.
  - Changing it to all day, a task for it (due when it starts, at its location) and cancelling it.
  - An employee sees the calendar and events but cannot add, change or manage categories.

## Not yet

- Reminders, the Reminders page and the dashboard blocks (31b).
- Copying 1.0's calendar (31c).
- Changing or cancelling one time of a repeating event (1.0 couldn't either).
