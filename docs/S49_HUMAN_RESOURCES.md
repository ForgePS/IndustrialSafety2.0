# Slice 49: Human Resources

HR on top of the personnel files 2.0 already had. Menu: **People & Training** → Human Resources (`/hr`), My Team (`/my-team`) and My HR (`/my-hr`).

## What it reuses

| Need | Where it stays |
| --- | --- |
| People, departments, positions, supervisors, employment history | Personnel |
| Warnings, suspensions, terminations | Personnel → Disciplinary actions. Attendance only says a step is due and opens that form filled in. |
| Policies to read and sign | Document Control. A checklist step finishes when the current version is acknowledged. |
| Courses | Training. Starting onboarding makes the assignment; the step finishes when the course is passed. |
| Issued equipment | Safety Supplies and Assets. Offboarding lists what is still out. |

## What it does

- **Overview:** what needs attention (overdue new hire forms, I-9 rechecks, attendance steps, expiring files, late reviews, new cases), requests to decide, who is out, who is joining or leaving, holidays and anniversaries.
- **People:** each person's HR file: overview, time off, attendance, reviews and goals, files, pay and benefits. A tab shows only to people whose right reaches that person.
- **Hiring:** jobs, an applicant board, interviews, offers. Hiring makes the personnel file, the starting pay and the onboarding checklist in one step.
- **Onboarding and offboarding:** checklists split between HR, the supervisor and the employee. Ending employment needs every step finished or skipped with a reason, and the last day to have come; it updates the personnel file and ends benefits.
- **Time off:** kinds, yearly or monthly earning by years of service, waiting periods, caps, carryover, holidays, requests, balances and leaves of absence.
- **Attendance:** points that drop off after a set number of months, with a step at each threshold.
- **Reviews and goals:** self-review → supervisor writes → employee signs → complete. Someone without a sign-in signs on the reviewer's screen.
- **Cases:** questions, complaints, investigations and accommodations, with a kept record and replies the employee reads in My HR. Employees can also write without their name.
- **Pay and benefits:** pay history, plans and enrollments.
- **Payroll:** a run gathers scheduled hours less time off and holidays, time off by kind, pay and deductions. HR corrects hours, locks it and downloads a CSV with one row per employee and earning or deduction. Forge doesn't work out taxes or pay anyone. The columns are generic: match them to the provider's import once.
- **Reports:** headcount, hires, turnover, and nine CSV downloads.

## Access

| Permission | Lets people | Default roles |
| --- | --- | --- |
| `hr.self` | Use My HR | Everyone |
| `hr.team` | Use My Team for the people under them in the supervisor chain | Supervisor, location administrator, company administrator, owner, HR Manager |
| `hr.view`, `hr.manage`, `hr.time_off`, `hr.hiring` | Open HR; run onboarding and files; time off and attendance; hiring (sees offers) | Location administrator (their locations), company administrator, owner, HR Manager |
| `hr.performance` | Everyone's reviews and goals | Company administrator, owner, HR Manager |
| `hr.cases`, `hr.pay.view`, `hr.pay.manage` | Cases; pay and benefits; changing them and payroll | **Owner and HR Manager only** |

**HR Manager** is a new role added to someone's other roles. Every HR permission is marked sensitive, so a Forge Support session never gets one.

Rules held in the database, whoever writes:

- Nobody decides their own time off, changes their own pay, reviews themselves, removes their own attendance entry, or works a case about them. A case about someone in HR doesn't show to that person, and isn't counted for them.
- The time-off ledger, pay history, case notes, applicant history and locked payroll runs can't be edited or deleted. Mistakes are adjusted, voided or removed with a reason.
- A day of approved protected leave, or a continuous protected leave of absence, never earns points. For leave taken on and off, HR ticks "Covered by protected leave".
- An anonymous report holds no reporter, sign-in or location, and isn't in the audit log. The web host's own request logs are outside Forge.
- Every linked record belongs to the same company, and there is no direct table access.

Forge keeps dates for the I-9, W-4 and other forms, never Social Security, ID or bank numbers. I-9, tax and medical files show only to people with `hr.manage`, apart from the general file, and opening one is audited. Audit entries leave out pay amounts and what a case says.

## Starting setup

Made the first time HR is opened, and all of it can be changed under Settings: seven kinds of time off, one onboarding and one offboarding checklist, two review forms, and attendance points. Time off starts being earned the next January 1; enter current balances under Time off → Balances. **These are starting points, not legal advice.** Check them against the company's handbook, any union contract and state law.

## Daily job

`/api/hr/cron` (daily, `FORGE_CRON_SECRET`, listed in `scripts/forge-cron-jobs.json`): adds earned time, finishes steps done elsewhere, and tells people once about overdue steps and files expiring within 30 days.

## Files

- **Database:** `20270628100000_s49_human_resources.sql` (31 `forge_hr_*` tables, workflow functions, guards, permissions, roles, menu, private `forge-hr` bucket). Demo data: `seeds/47_human_resources.sql`.
- **Rules:** `src/lib/forgeHrRules.ts`. **Access and reads:** `forgeHr.ts`. **Actions:** `forgeHrAction.ts` and `src/app/(back)/hr/actions/`. **Notices, reports, daily job, dashboard:** `forgeHrNotify.ts`, `forgeHrReports.ts`, `forgeHrCron.ts`, `forgeHrDashboard.ts`.
- **Pages:** `src/app/(back)/hr`, `my-team`, `my-hr`. **Components:** `src/components/hr`.

## Tests

- **Rules:** `node --experimental-strip-types --test apps/web/tests/s49-hr-rules.test.cjs` (10)
- **Database:** `node apps/web/tests/s49-hr-db.cjs` (71 checks, rolled back)
- **Browser:** from `apps/web`, `SMOKE_BASE_URL=http://localhost:3000 npx playwright test tests/s49-hr.spec.cjs --workers=1` (9)

## Not in this slice

- A public job page where applicants apply themselves.
- Forge AI reading HR records. Left out on purpose, given what they hold.
- Time clocks. Hours start from schedules and are corrected on the run.
- My HR in the Field app. It works in a phone browser.
- Copying HR records from 1.0. 1.0 had none beyond personnel and discipline.
