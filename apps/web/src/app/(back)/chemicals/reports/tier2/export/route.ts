import { NextResponse } from 'next/server'

import { chemicalSession } from '@/lib/forgeChemicalServer'

import { stateText, storageText, tier2Report } from '../data'

const csvCell = (value: unknown) => {
  const text = String(value ?? '')

  // Keep spreadsheet formulas out of exported cells.
  const safe = /^[=+\-@\t\r]/.test(text) ? "'" + text : text

  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe
}

/** Port slice 22c: the Tier II report for one facility and year as CSV (?all=1 includes chemicals under the threshold). */
export async function GET(request: Request) {
  const who = await chemicalSession()

  if (!who) return NextResponse.json({ error: 'Not found.' }, { status: 404 })
  const params = new URL(request.url).searchParams
  const report = await tier2Report(who.organizationId, who.rights, { location: params.get('location') || '', year: params.get('year') || '', all: params.get('all') || '' })

  if (!report.location) return NextResponse.json({ error: 'Not found.' }, { status: 404 })

  const header = [
    'Facility',
    'Reporting year',
    'Chemical number',
    'Product',
    'Manufacturer',
    'CAS numbers',
    'Physical state',
    'EHS',
    'EHS CAS numbers',
    'Threshold (lb)',
    'Over threshold',
    'Maximum amount (lb)',
    'Maximum range code',
    'Average daily amount (lb)',
    'Average range code',
    'Days on site',
    'Hazard categories',
    'Storage',
    'Not counted'
  ]

  const lines = [
    header,
    ...report.shown.map(row => [
      report.location!.name,
      report.year,
      row.chemical_number,
      row.product_name,
      row.manufacturer,
      row.cas_numbers.join('; '),
      stateText(row.physical_state),
      row.ehs ? 'Yes' : 'No',
      row.ehs_cas.join('; '),
      row.threshold_lb,
      row.over_threshold ? 'Yes' : 'No',
      Math.round(row.max_lb),
      row.max_code,
      Math.round(row.avg_lb),
      row.avg_code,
      row.days_on_site,
      row.hazard_categories.join('; '),
      storageText(row.storage),
      row.skipped.join(' ')
    ])
  ].map(cells => cells.map(csvCell).join(','))

  return new NextResponse(lines.join('\r\n') + '\r\n', {
    headers: { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="tier2-${report.year}.csv"`, 'Cache-Control': 'no-store' }
  })
}
