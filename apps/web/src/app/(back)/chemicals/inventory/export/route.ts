import { NextResponse } from 'next/server'

import { companyLocations, covers, viewGrant } from '@/lib/forgeChemicalAccess'
import { chemicalSession } from '@/lib/forgeChemicalServer'

import { hazcomRows } from '../hazcomRows'

const csvCell = (value: unknown) => {
  const text = String(value ?? '')

  // Keep spreadsheet formulas out of exported cells.
  const safe = /^[=+\-@\t\r]/.test(text) ? "'" + text : text

  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe
}

/** Port slice 22: the chemical inventory (one row per chemical and storage area) as CSV, for the locations the person can see. */
export async function GET(request: Request) {
  const who = await chemicalSession()

  if (!who) return NextResponse.json({ error: 'Not found.' }, { status: 404 })
  const grant = viewGrant(who.rights)
  const location = new URL(request.url).searchParams.get('location')
  const locations = await companyLocations(who.organizationId)
  const locationId = location && covers(grant, location) ? location : null
  const rows = await hazcomRows(who.organizationId, grant, locationId)
  const names = new Map(locations.map(item => [item.id, item.name]))

  const header = ['Location', 'Area', 'Chemical number', 'Product', 'Manufacturer', 'Status', 'Signal word', 'Pictograms', 'Hazard classes', 'Stored in', 'Containers', 'Quantity', 'SDS revision']

  const lines = [
    header,
    ...rows.map(row => [names.get(row.locationId) || '', row.area, row.chemicalNumber, row.productName, row.manufacturer, row.status, row.signalWord, row.pictograms, row.hazards, row.storage, row.containers, row.quantity, row.sdsRevision])
  ].map(cells => cells.map(csvCell).join(','))

  return new NextResponse(lines.join('\r\n') + '\r\n', {
    headers: { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="chemical-inventory.csv"`, 'Cache-Control': 'no-store' }
  })
}
