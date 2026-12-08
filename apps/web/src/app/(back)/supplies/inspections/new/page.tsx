import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound, redirect } from 'next/navigation'
import { Card, CardContent } from '@repo/ui/components/ui/card'

import { InspectionForm } from '@/components/supplies/InspectionForm'
import { Fact, SupplyHeader, UnitStatusBadge } from '@/components/supplies/SupplyBadges'
import { companyTimeZone, covers, loadItem, loadUnit, nameMaps, personnelChoices } from '@/lib/forgeSupplyAccess'
import { formatDate, isUuid, todayIn } from '@/lib/forgeSupplyRules'
import { supplyPage } from '@/lib/forgeSupplyServer'

import { itemLabel } from '../../purchasingData'

export const metadata: Metadata = { title: 'Inspect unit' }

/** Port slice 28c: record an inspection of one serialized unit (?unit=). */
const NewInspectionPage = async ({
  searchParams
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) => {
  const params = await searchParams
  const page = await supplyPage()

  if (!isUuid(params.unit)) redirect('/supplies/inspections')
  const unit = await loadUnit(page.organizationId, params.unit as string)

  if (!unit || !covers(page.grant, unit.location_id)) notFound()
  if (!covers(page.rights.inspect, unit.location_id) && !covers(page.rights.stock, unit.location_id))
    redirect('/supplies/items/' + unit.item_id)
  if (unit.status === 'lost' || unit.status === 'retired') redirect('/supplies/items/' + unit.item_id)

  const [item, names, people, timeZone] = await Promise.all([
    loadItem(page.organizationId, unit.item_id),
    nameMaps(page.organizationId),
    personnelChoices(page.organizationId),
    companyTimeZone(page.organizationId)
  ])

  return (
    <div className='flex flex-col gap-6'>
      <SupplyHeader
        title={`Inspect ${unit.asset_number}`}
        description={itemLabel(names, unit.item_id, unit.variant_id)}
      />
      <Card>
        <CardContent className='pt-6'>
          <dl className='grid gap-4 sm:grid-cols-4'>
            <Fact label='Status'>
              <UnitStatusBadge status={unit.status} />
            </Fact>
            <Fact label='Manufacturer serial'>{unit.manufacturer_serial}</Fact>
            <Fact label='With'>
              {unit.assigned_personnel_id ? (
                <Link href={'/personnel/' + unit.assigned_personnel_id} className='text-primary hover:underline'>
                  {names.people.get(unit.assigned_personnel_id)}
                </Link>
              ) : (
                names.rooms.get(unit.supply_location_id || '')
              )}
            </Fact>
            <Fact label='Last inspected'>{formatDate(unit.last_inspected_on)}</Fact>
            <Fact label='Due'>{formatDate(unit.next_inspection_on)}</Fact>
            <Fact label='Interval'>
              {item?.inspection_interval_days ? `Every ${item.inspection_interval_days} days` : null}
            </Fact>
          </dl>
        </CardContent>
      </Card>
      <InspectionForm
        unitId={unit.id}
        assetNumber={unit.asset_number}
        status={unit.status}
        today={todayIn(timeZone)}
        intervalDays={item?.inspection_interval_days ?? null}
        people={people.map(person => ({
          id: person.id,
          name: person.name + (person.employee_number ? ` (${person.employee_number})` : '')
        }))}
      />
    </div>
  )
}

export default NewInspectionPage
