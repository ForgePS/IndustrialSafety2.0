import { NextResponse } from 'next/server'

import { covers, viewGrant } from '@/lib/forgeManufacturingAccess'
import { isUuid, ROOT_CAUSE_LABELS, STOP_CATEGORY_LABELS, STOP_STATUS_LABELS } from '@/lib/forgeManufacturingRules'
import type { RootCause, StopCategory } from '@/lib/forgeManufacturingRules'
import { companyLocations, incidentSummaries, listLines, listStops, mfgSession, userNameMap } from '@/lib/forgeManufacturingServer'

const csvCell = (value: unknown) => {
  const text = String(value ?? '')

  // Keep spreadsheet formulas out of exported cells.
  const safe = /^[=+\-@\t\r]/.test(text) ? "'" + text : text

  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe
}

/** Port slice 25: the safety stops on the lines the person can see (optionally one location or line, and since a date), as CSV. */
export async function GET(request: Request) {
  const who = await mfgSession()

  if (!who) return NextResponse.json({ error: 'Not found.' }, { status: 404 })
  const grant = viewGrant(who.rights)
  const params = new URL(request.url).searchParams
  const location = params.get('location')
  const lineId = params.get('line')
  const since = params.get('since')

  const [locations, lines] = await Promise.all([
    companyLocations(who.organizationId),
    listLines({ organizationId: who.organizationId, grant, locationId: location && isUuid(location) && covers(grant, location) ? location : null, includeArchived: true })
  ])

  const shown = lineId && isUuid(lineId) ? lines.filter(line => line.id === lineId) : lines
  const stops = await listStops({ organizationId: who.organizationId, lineIds: shown.map(line => line.id), since: since && /^\d{4}-\d{2}-\d{2}$/.test(since) ? since : undefined })
  const [names, incidents] = await Promise.all([userNameMap(stops.flatMap(stop => [stop.stopped_by_user_id, stop.resumed_by, stop.reviewed_by])), incidentSummaries(who.organizationId, stops.map(stop => stop.incident_id))])
  const lineById = new Map(shown.map(line => [line.id, line]))
  const locationName = new Map(locations.map(item => [item.id, item.name]))

  const header = [
    'Stop number',
    'Line number',
    'Line',
    'Location',
    'Occurred at',
    'Reason',
    'Injury',
    'Held the line',
    'Station',
    'What happened',
    'Stopped by',
    'Reported from',
    'Status',
    'Resumed at',
    'Resumed by',
    'Minutes stopped',
    'Reviewed at',
    'Reviewed by',
    'Root cause',
    'Review note',
    'Incident'
  ]

  const rows = [
    header,
    ...stops.map(stop => {
      const line = lineById.get(stop.line_id)

      return [
        stop.stop_number,
        line?.line_number || '',
        line?.name || '',
        line ? locationName.get(line.location_id) || '' : '',
        stop.occurred_at,
        STOP_CATEGORY_LABELS[stop.category as StopCategory] || stop.category,
        stop.injury ? 'Yes' : 'No',
        stop.holds_line ? 'Yes' : 'No',
        stop.station || '',
        stop.description,
        stop.stopped_by_name || (stop.stopped_by_user_id ? names.get(stop.stopped_by_user_id) : '') || '',
        stop.reported_via === 'qr' ? 'Line QR' : 'App',
        STOP_STATUS_LABELS[stop.status] || stop.status,
        stop.resumed_at || '',
        stop.resumed_by ? names.get(stop.resumed_by) || '' : '',
        stop.duration_minutes ?? '',
        stop.reviewed_at || '',
        stop.reviewed_by ? names.get(stop.reviewed_by) || '' : '',
        stop.root_cause ? ROOT_CAUSE_LABELS[stop.root_cause as RootCause] || stop.root_cause : '',
        stop.review_note || '',
        stop.incident_id ? incidents.get(stop.incident_id)?.incident_number || '' : ''
      ]
    })
  ].map(cells => cells.map(csvCell).join(','))

  return new NextResponse(rows.join('\r\n') + '\r\n', {
    headers: { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="safety-stops.csv"', 'Cache-Control': 'no-store' }
  })
}
