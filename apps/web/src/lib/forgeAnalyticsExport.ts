import type { Overview, PerformanceReport } from '@/lib/forgeAnalytics'
import { TOTAL } from '@/lib/forgeAnalytics'
import { HOURS_SOURCE_NOTES, PERF_GROUP_BY, toCsv } from '@/lib/forgeAnalyticsRules'
import type { XlsxSheet } from '@/lib/forgeXlsxWrite'

/**
 * Port slice 27: the Analytics exports. Each export is a set of sheets: separate sheets in Excel, and one CSV with
 * the sheets one after another, each under its name (as 1.0's CSV export did). Numbers stay numbers.
 */

export const overviewSheets = (overview: Overview, meta: { company: string; periodLabel: string; locationName: string | null }): XlsxSheet[] => {
  const sheets: XlsxSheet[] = [
    {
      name: 'Summary',
      rows: [
        ['Item', 'Value'],
        ['Company', meta.company],
        ['Period', meta.periodLabel],
        ['From', overview.from],
        ['To', overview.to],
        ['Location', meta.locationName || 'All locations you can see'],
        ['Safety score', overview.score],
        ['Grade', overview.grade]
      ]
    },
    {
      name: 'Periods',
      rows: [
        ['Period', 'Safety score', 'Grade', 'Incidents', 'Inspections', 'Observations', 'Form submissions', 'All activity'],
        ...overview.cards.map(card => [card.label, card.score, card.grade, card.incidents, card.inspections, card.observations, card.forms, card.activity])
      ]
    },
    { name: 'KPIs', rows: [['KPI', 'Value', 'Detail'], ...overview.kpis.map(kpi => [kpi.label, /^\d+$/.test(kpi.value) ? Number(kpi.value) : kpi.value, kpi.detail || ''])] },
    { name: 'Insights', rows: [['Insight'], ...overview.insights.map(item => [item.text])] },
    { name: 'Activity', rows: [['Module', 'Records in period'], ...overview.activity.map(item => [item.label, item.count])] },
    {
      name: 'Trends',
      rows: [
        ['Month', ...(overview.incidentTrend ? ['Incidents', 'Injuries'] : []), ...(overview.observationTrend ? ['Observations'] : []), ...(overview.inspectionTrend ? ['Inspections'] : [])],
        ...overview.months.map((month, index) => [
          month,
          ...(overview.incidentTrend ? [overview.incidentTrend[index].count, overview.injuryTrend?.[index].count ?? null] : []),
          ...(overview.observationTrend ? [overview.observationTrend[index].count] : []),
          ...(overview.inspectionTrend ? [overview.inspectionTrend[index].count] : [])
        ])
      ]
    }
  ]

  const scoreSheet = (name: string, rows: Overview['locations']) =>
    rows
      ? sheets.push({
          name,
          rows: [
            ['Name', 'People', 'Incidents', 'Open incidents', 'Inspections', 'Training completions', 'Unsafe observations', 'Positive observations', 'Observation deduction', 'Observation credit', 'Score', 'Grade'],
            ...rows.map(row => [row.label, row.people, row.incidents, row.openIncidents, row.inspections, row.training, row.unsafe, row.positive, row.deduction, row.credit, row.score, row.grade])
          ]
        })
      : null

  scoreSheet('Departments', overview.departments)
  scoreSheet('Locations', overview.locations)

  return sheets
}

export const performanceSheets = (report: PerformanceReport, meta: { company: string; presetLabel: string; locationNames: string[] }): XlsxSheet[] => {
  const columns = [...report.groups, { key: TOTAL, label: 'All' }]

  const sheets: XlsxSheet[] = [
    {
      name: 'Report',
      rows: [
        ['Section', 'Metric', ...columns.map(group => group.label)],
        ...report.sections.flatMap(section =>
          section.metrics.map(metric => [section.label, metric.label + (metric.format === 'percent' ? ' (%)' : ''), ...columns.map(group => section.values[group.key]?.[metric.key] ?? null)])
        )
      ]
    },
    {
      name: 'About',
      rows: [
        ['Item', 'Value'],
        ['Company', meta.company],
        ['Period', meta.presetLabel],
        ['From', report.from],
        ['To', report.to],
        ['Grouped by', PERF_GROUP_BY[report.groupBy]],
        ['Locations', meta.locationNames.length ? meta.locationNames.join(', ') : 'All locations you can see'],
        ...(report.hoursSource ? [['Hours worked', HOURS_SOURCE_NOTES[report.hoursSource]]] : []),
        ...report.notes.map(note => ['Note', note]),
        ...(report.omitted.length ? [['Left out (no access)', report.omitted.join(', ')]] : [])
      ]
    }
  ]

  if (report.employees) {
    sheets.push({
      name: 'Employees',
      rows: [
        [PERF_GROUP_BY[report.groupBy], 'Employee', 'Employee number', 'Score', 'Why'],
        ...report.groups.flatMap(group => (report.employees?.[group.key] || []).map(line => [group.label, line.name, line.employeeNumber || '', line.score, line.reasons.join('; ')]))
      ]
    })
  }

  return sheets
}

/** One CSV holding every sheet, each under its name. */
export const sheetsToCsv = (sheets: XlsxSheet[]) =>
  toCsv(sheets.flatMap((sheet, index) => [...(index ? [[]] : []), [sheet.name], ...sheet.rows.map(row => row.map(cell => (typeof cell === 'boolean' ? (cell ? 'Yes' : 'No') : cell)))]))
