# Port slice 27: Analytics

1.0's Analytics module had two parts: the **Safety Intelligence Center** (safety score, period cards, insights, trends, department and location scores, DOT and LOTO panels, injury hotspots) and the **Performance Report** (a configurable table by location, division or department with OSHA rates and the employees who need support). Both are ported here, and a cross-module **Monthly safety statistics** report is added to Reporting.

Menu: **System Tools** → Analytics (`/analytics`). The Performance Report is at `/analytics/performance`.

Analytics has no tables, as in 1.0: every number is computed when the page loads.

## What changed from 1.0

- **Each number counts only what the viewer can see.** Each module is read through its own scoped loader, with the viewer's own permission and scope for that module (organization, location or division). A module the viewer can't see is left out (and named in the Performance Report), never shown as 0. 1.0 showed company-wide numbers to anyone with Industrial access.
- **Own and assigned scopes are skipped.** A person who can see only their own records in a module gets no count for that module, so a company total can't be inferred from them.
- **Real dates and zero-filled months.** 1.0 had hard-coded zeros in some trends, a training rate that divided by itself, and drill-down links that ignored their filters. Trends here cover every month of the period, including empty ones.
- **Drill-downs** go to the matching Reporting report with the same dates and location (when the viewer has `reporting.view`), otherwise to the module's list.
- **Exports:** Excel (`.xlsx`) and CSV with the same numbers as the page, and print or save as PDF. 1.0 exported CSV only. Excel files are written by `forgeXlsxWrite.ts` with no spreadsheet library: text is stored as inline strings, so Excel never runs it as a formula, and CSV cells starting with `= + - @` are prefixed with `'`.

## Safety Intelligence Center

- **Periods:** last 3, 6 or 12 whole months (6 by default), with a card for each showing its score and counts. **Location filter:** any location, or all the viewer can see.
- **Safety score and grade:** the dashboard's Safety Index (slice 7), so the two pages agree.
- **Insights:** rules, as in 1.0, not AI: open incidents, injuries, incidents up or down 20% on the previous period, overdue corrective actions and training, high-risk unsafe observations, inspections under 80% complete, the share of positive observations, DOT file compliance. People with `forge_ai.view_analytics` also get a link to the Forge AI analytics summary.
- **Tabs:**
  - **Overview:** KPIs, incident and observation trends, department and location scores.
  - **Safety Performance:** incidents and injuries by month, incidents by status, observations by type, location scores.
  - **Operations:** LOTO procedures, inspections by month, observations by status, and records per module in the period: incidents, observations, inspections, form submissions, JSAs and 11 more modules (permits, forklift checks, crane inspections, lift plans, machine inspections, chemical exposure samples, contractor visits, MOC, environmental events, rack inspections, line safety stops).
  - **DOT Compliance:** driver file compliance, drivers, and open and overdue records.
  - **Injury Hotspots:** the body map from Incidents.
- **Department and location scores** (1.0's observation impact): the Safety Index for the group's records, less points for each unsafe observation by risk band (critical 10, high 6, medium 3, low 1; half once closed), fading to 2/3, 1/3 and nothing after 30, 60 and 90 days without an unsafe observation or incident, plus 1 for each positive observation (at most 5). Records are placed by the employee they name.

## Performance Report

- **Period:** this or last month or quarter, year to date, last year, last 12 months, or custom (at most three years).
- **Break down by** location, division or department, with an "All" column. Optionally limited to chosen locations.
- **Sections:** incidents, OSHA recordables (TRIR and DART), workers' comp, observations, inspections, training, corrective actions, JSAs, LOTO, safety score, and employees to support. Each needs that module's view permission; personnel is needed for employees.
- **Hours worked**, for TRIR and DART: typed in for the report (shared out by headcount), else each location's OSHA Form 300A hours prorated to the period, else 2,000 a year per active employee. The report says which was used.
- **Employees to support:** the lowest scores per group (1 to 25, 5 by default). The score is 1.0's: 100, less 12 per open incident, 8 per recordable case, 6 per overdue training, 5 per expired and 2 per expiring certification, 4 per open workers' comp claim, plus 2 per completed training (at most 10). Certifications use each person's latest completion of each course.
- Settings live in the URL, so a report can be linked to, saved as a bookmark, printed or exported.

## Monthly safety statistics (Reporting)

`analytics.monthly_stats` in the Report library: one row per month and location with incidents, injuries, OSHA recordables, observations, unsafe observations, inspections (and completed), corrective actions opened and closed, training completions and JSAs. It can be grouped by month or location with totals, exported, saved and **scheduled** like any report, which covers 1.0's monthly safety pack. Each column uses the viewer's own permission for that module; a module they can't see is blank. To make this possible, a report's `load` now also receives the viewer's full access (`ReportLoadContext.access`).

## Access

| Permission | Lets people | Default roles |
|---|---|---|
| `analytics.view` | Open Analytics and the Performance Report, and export them | Supervisor, location administrator, company administrator, owner, read-only |

`analytics.view` isn't scopable: it opens the pages only. What is counted depends on the viewer's permission for each module. The feature is on the internal-demo and enterprise plans.

## Files

- **Database:** `20261207100000_s27_analytics.sql` (feature, plans, menu, permission and grants; no tables)
- **Rules:** `src/lib/forgeAnalyticsRules.ts` (periods, scores, insights, ranges, hours, rates, employee score, monthly statistics, CSV)
- **Excel writer:** `src/lib/forgeXlsxWrite.ts`
- **Server:** `src/lib/forgeAnalytics.ts` (loading through the modules' scoped loaders), `src/lib/forgeAnalyticsExport.ts` (export sheets)
- **Pages:** `src/app/(back)/analytics/` (page, Performance Report, both export routes), `src/components/analytics/`
- **Reporting:** `forgeReportCatalog.ts` (the new report, and `access` on the load context), `forgeReportRun.ts`

## Tests

From `apps/web`:

- **Rules and Excel writer:** `node --experimental-strip-types --test tests/port-s27-analytics-rules.test.cjs` (13). The writer's workbooks are read back with the Import Center's reader.
- **Database:** `node tests/port-s27-analytics-db.cjs` (feature, plans, menu, permission, grants, no employee access, rerunning the migration changes nothing)
- **Browser:** `tests/port-s27-analytics.spec.cjs` (6): the page, tabs, periods and filter; both exports; the Performance Report, its validation and exports; the monthly report in Reporting; an employee refused the pages and exports; no sideways scrolling at phone width. It only reads the demo data.

## Remaining

- **Not ported from 1.0:** the sanitation section (2.0 has no such module yet; the discipline section came with slice 29), area grouping (2.0 has no areas), and observations in the employee score.
- Scores are computed on each page load. For very large companies the page may need caching or a nightly summary.
- The Excel export has no charts; the trends are tables.
