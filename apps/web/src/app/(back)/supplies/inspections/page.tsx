import type { Metadata } from 'next'
import Link from 'next/link'
import { Card, CardContent, CardHeader, CardTitle } from '@repo/ui/components/ui/card'

import { DueBadge, ResultBadge, SupplyHeader, SupplyTabs, UnitStatusBadge } from '@/components/supplies/SupplyBadges'
import { companyTimeZone, covers, listUnits, loadSupplySettings, nameMaps } from '@/lib/forgeSupplyAccess'
import { listInspections } from '@/lib/forgeSupplyPurchasing'
import type { InspectionType } from '@/lib/forgeSupplyRules'
import { dueState, formatDate, INSPECTION_TYPE_LABELS, todayIn } from '@/lib/forgeSupplyRules'
import { supplyPage } from '@/lib/forgeSupplyServer'

import { itemLabel } from '../purchasingData'

export const metadata: Metadata = { title: 'Inspections' }

const ACTIVE = ['available', 'issued', 'assigned', 'out_of_service']

/** Port slice 28c: serialized units due or overdue for inspection, and the inspections done lately. */
const InspectionsPage = async () => {
  const page = await supplyPage()

  const [units, inspections, names, settings, timeZone] = await Promise.all([
    listUnits(page.organizationId, page.grant, { statuses: ACTIVE }),
    listInspections(page.organizationId, page.grant, { limit: 50 }),
    nameMaps(page.organizationId),
    loadSupplySettings(page.organizationId),
    companyTimeZone(page.organizationId)
  ])

  const today = todayIn(timeZone)

  const due = units
    .map(unit => ({ unit, state: dueState(unit.next_inspection_on, today, settings.inspection_warning_days) }))
    .filter(row => row.state === 'overdue' || row.state === 'due_soon')
    .sort((a, b) => (a.unit.next_inspection_on || '').localeCompare(b.unit.next_inspection_on || ''))

  const unitName = new Map(units.map(unit => [unit.id, unit.asset_number]))

  const canInspect = (locationId: string | null) =>
    covers(page.rights.inspect, locationId) || covers(page.rights.stock, locationId)

  return (
    <div className='flex flex-col gap-6'>
      <SupplyHeader
        title='Inspections'
        description={`Harnesses, lanyards, detectors and other serialized units. Due soon means within ${settings.inspection_warning_days} days.`}
      />
      <SupplyTabs active='inspections' canManage={page.canCatalog} />
      <Card>
        <CardHeader>
          <CardTitle className='text-lg'>Due and overdue ({due.length})</CardTitle>
        </CardHeader>
        <CardContent className='overflow-x-auto p-0'>
          {due.length ? (
            <table className='w-full text-sm'>
              <thead className='text-textSecondary border-b text-left text-xs uppercase'>
                <tr>
                  <th className='px-3 py-2'>Unit</th>
                  <th className='px-3 py-2'>Item</th>
                  <th className='px-3 py-2'>Where</th>
                  <th className='px-3 py-2'>Last inspected</th>
                  <th className='px-3 py-2'>Due</th>
                  <th className='px-3 py-2' />
                </tr>
              </thead>
              <tbody>
                {due.map(({ unit, state }) => (
                  <tr key={unit.id} className='border-b last:border-0' data-due-unit={unit.asset_number}>
                    <td className='px-3 py-2'>
                      <Link href={'/supplies/items/' + unit.item_id} className='font-medium hover:underline'>
                        {unit.asset_number}
                      </Link>
                      <span className='ml-2'>
                        <UnitStatusBadge status={unit.status} />
                      </span>
                    </td>
                    <td className='px-3 py-2'>{itemLabel(names, unit.item_id, unit.variant_id)}</td>
                    <td className='px-3 py-2'>
                      {unit.assigned_personnel_id ? (
                        <Link href={'/personnel/' + unit.assigned_personnel_id} className='hover:underline'>
                          {names.people.get(unit.assigned_personnel_id)}
                        </Link>
                      ) : (
                        names.rooms.get(unit.supply_location_id || '')
                      )}
                    </td>
                    <td className='px-3 py-2'>{formatDate(unit.last_inspected_on)}</td>
                    <td className='px-3 py-2'>
                      <DueBadge state={state} label={formatDate(unit.next_inspection_on)} />
                    </td>
                    <td className='px-3 py-2 text-right'>
                      {canInspect(unit.location_id) ? (
                        <Link
                          href={'/supplies/inspections/new?unit=' + unit.id}
                          className='text-primary hover:underline'
                          data-inspect-link
                        >
                          Inspect
                        </Link>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <p className='text-textSecondary p-4 text-sm' data-nothing-due>
              Nothing is due for inspection.
            </p>
          )}
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle className='text-lg'>Recent inspections</CardTitle>
        </CardHeader>
        <CardContent className='overflow-x-auto p-0'>
          {inspections.length ? (
            <table className='w-full text-sm'>
              <thead className='text-textSecondary border-b text-left text-xs uppercase'>
                <tr>
                  <th className='px-3 py-2'>Date</th>
                  <th className='px-3 py-2'>Unit</th>
                  <th className='px-3 py-2'>Kind</th>
                  <th className='px-3 py-2'>Inspector</th>
                  <th className='px-3 py-2'>Result</th>
                  <th className='px-3 py-2'>Next</th>
                </tr>
              </thead>
              <tbody>
                {inspections.map(inspection => (
                  <tr key={inspection.id} className='border-b last:border-0' data-inspection-row>
                    <td className='px-3 py-2'>
                      <Link href={'/supplies/inspections/' + inspection.id} className='hover:underline'>
                        {formatDate(inspection.inspected_on)}
                      </Link>
                    </td>
                    <td className='px-3 py-2'>
                      {unitName.get(inspection.serial_id) || itemLabel(names, inspection.item_id, null)}
                    </td>
                    <td className='px-3 py-2'>
                      {INSPECTION_TYPE_LABELS[inspection.inspection_type as InspectionType] ||
                        inspection.inspection_type}
                    </td>
                    <td className='px-3 py-2'>
                      {inspection.inspector_personnel_id
                        ? names.people.get(inspection.inspector_personnel_id)
                        : inspection.inspector_name}
                    </td>
                    <td className='px-3 py-2'>
                      <ResultBadge result={inspection.result} />
                    </td>
                    <td className='px-3 py-2'>{formatDate(inspection.next_inspection_on)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <p className='text-textSecondary p-4 text-sm'>No inspections yet.</p>
          )}
        </CardContent>
      </Card>
    </div>
  )
}

export default InspectionsPage
