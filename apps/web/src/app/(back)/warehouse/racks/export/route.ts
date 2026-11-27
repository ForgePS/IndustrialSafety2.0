import { NextResponse } from 'next/server'

import { companyLocations, covers, listRacks, listZones, rackStandingFromDb, viewGrant } from '@/lib/forgeWarehouseAccess'
import { isUuid, RACK_STATUS_LABELS, RACK_TYPE_LABELS } from '@/lib/forgeWarehouseRules'
import type { RackStatus, RackType } from '@/lib/forgeWarehouseRules'
import { warehouseSession } from '@/lib/forgeWarehouseServer'

const csvCell = (value: unknown) => {
  const text = String(value ?? '')

  // Keep spreadsheet formulas out of exported cells.
  const safe = /^[=+\-@\t\r]/.test(text) ? "'" + text : text

  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe
}

/** Port slice 24: the racks the person can see, with their standing (due dates, open damage, problems), as CSV. */
export async function GET(request: Request) {
  const who = await warehouseSession()

  if (!who) return NextResponse.json({ error: 'Not found.' }, { status: 404 })
  const grant = viewGrant(who.rights)
  const params = new URL(request.url).searchParams
  const location = params.get('location')
  const zone = params.get('zone')
  const status = params.get('status')

  const [locations, zones, racks, standing] = await Promise.all([
    companyLocations(who.organizationId),
    listZones({ organizationId: who.organizationId, grant, includeArchived: true }),
    listRacks({
      organizationId: who.organizationId,
      grant,
      locationId: location && covers(grant, location) ? location : null,
      zoneId: isUuid(zone) ? zone : null,
      status: status && status in RACK_STATUS_LABELS ? status : null
    }),
    rackStandingFromDb(who.organizationId)
  ])

  const locationName = new Map(locations.map(item => [item.id, item.name]))
  const zoneName = new Map(zones.map(item => [item.id, item.name]))

  const header = [
    'Rack number',
    'Label',
    'Location',
    'Zone',
    'Type',
    'Status',
    'Beam capacity (lb)',
    'Bay capacity (lb)',
    'Plaque posted',
    'Anchored',
    'Last internal',
    'Internal due',
    'Last expert',
    'Expert due',
    'Open red',
    'Open amber',
    'Amber past repair date',
    'Red not offloaded',
    'Problems'
  ]

  const lines = [
    header,
    ...racks.map(rack => {
      const row = standing.get(rack.id)

      return [
        rack.rack_number,
        rack.label,
        locationName.get(rack.location_id) || '',
        rack.zone_id ? zoneName.get(rack.zone_id) || '' : '',
        RACK_TYPE_LABELS[rack.rack_type as RackType] || rack.rack_type,
        RACK_STATUS_LABELS[rack.status as RackStatus] || rack.status,
        rack.beam_capacity_lb ?? '',
        rack.bay_capacity_lb ?? '',
        rack.load_plaque_posted ? 'Yes' : 'No',
        rack.anchored ? 'Yes' : 'No',
        rack.last_internal_on || '',
        row?.internal_due_on || '',
        rack.last_expert_on || '',
        row?.expert_due_on || '',
        row?.open_red ?? '',
        row?.open_amber ?? '',
        row?.amber_overdue ?? '',
        row?.red_not_offloaded ?? '',
        (row?.problems || []).join(' ')
      ]
    })
  ].map(cells => cells.map(csvCell).join(','))

  return new NextResponse(lines.join('\r\n') + '\r\n', {
    headers: { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="warehouse-racks.csv"', 'Cache-Control': 'no-store' }
  })
}
