import type { Metadata } from 'next'

import { FieldEmpty, FieldListLink, FieldNotAllowed, FieldScreenHeader, FieldSection } from '@/components/field/ops/FieldBits'
import { findParam, ModuleFind } from '@/components/field/modules/ModuleBits'
import { fieldPage } from '@/lib/forgeField'
import { byTone, matchesWords, rackDueText, statusTone } from '@/lib/forgeFieldModuleRules'
import { fieldWarehouseRights, placeName } from '@/lib/forgeFieldModules'
import { companyTimeZone, listDockChecks, listDocks, listRacks, rackStandingFromDb, viewGrant } from '@/lib/forgeWarehouseAccess'
import { RACK_STATUS_LABELS, todayIn } from '@/lib/forgeWarehouseRules'
import type { RackStatus } from '@/lib/forgeWarehouseRules'

export const metadata: Metadata = { title: 'Warehouse' }

/** Field slice F8a: dock doors with the trailers at them, then racks, the ones not to be used first. */
const FieldWarehouse = async ({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) => {
  const session = await fieldPage()
  const rights = await fieldWarehouseRights(session)

  if (!rights) return <FieldNotAllowed title='Warehouse'>You don&apos;t have access to warehouse safety.</FieldNotAllowed>
  const { organizationId, locationId } = session
  const query = findParam((await searchParams).q)
  const grant = viewGrant(rights)

  const [racks, docks, standing, timeZone] = await Promise.all([
    listRacks({ organizationId, grant, locationId }),
    listDocks({ organizationId, grant, locationId }),
    rackStandingFromDb(organizationId),
    companyTimeZone(organizationId)
  ])

  const today = todayIn(timeZone)
  const foundRacks = racks.filter(rack => matchesWords(query, rack.rack_number, rack.label))
  const shownRacks = byTone(foundRacks, rack => statusTone(rack.status)).slice(0, 100)
  const shownDocks = docks.filter(dock => matchesWords(query, 'door', dock.door_number))
  const atDock = await listDockChecks({ organizationId, dockIds: shownDocks.map(dock => dock.id), atDock: true })

  return (
    <div className='flex flex-col gap-6'>
      <FieldScreenHeader title='Warehouse' description='Check the trailer before you load or unload. Report rack damage as soon as you see it.' />
      {racks.length + docks.length > 6 ? <ModuleFind query={query} label='Rack or door number' /> : null}
      <FieldSection title='Dock doors' testId='field-docks'>
        {shownDocks.length ? (
          <ul className='flex flex-col gap-2'>
            {shownDocks.map(dock => {
              const trailers = atDock.filter(check => check.dock_id === dock.id)
              const unsafe = trailers.some(check => check.result === 'unsafe')
              const out = dock.status === 'out_of_service'

              return (
                <li key={dock.id}>
                  <FieldListLink
                    href={`/field/warehouse/docks/${dock.id}`}
                    title={`Door ${dock.door_number}`}
                    detail={[
                      out ? 'OUT OF SERVICE' : null,
                      placeName(session, dock.location_id),
                      trailers.length ? trailers.map(check => `Trailer ${check.trailer_number}: ${check.result === 'unsafe' ? 'NOT SAFE' : 'safe'}`).join(', ') : 'No trailer checked in'
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                    tone={out || unsafe ? 'danger' : 'default'}
                    data-field-dock={dock.door_number}
                  />
                </li>
              )
            })}
          </ul>
        ) : (
          <FieldEmpty>{query ? 'No doors match.' : 'No dock doors here.'}</FieldEmpty>
        )}
      </FieldSection>
      <FieldSection title='Racks' testId='field-racks'>
        {shownRacks.length ? (
          <ul className='flex flex-col gap-2'>
            {shownRacks.map(rack => (
              <li key={rack.id}>
                <FieldListLink
                  href={`/field/warehouse/racks/${rack.id}`}
                  title={rack.label}
                  detail={[
                    rack.status === 'in_service' ? null : RACK_STATUS_LABELS[rack.status as RackStatus] || rack.status,
                    rack.rack_number,
                    placeName(session, rack.location_id),
                    rackDueText(standing.get(rack.id)?.internal_due_on, today)
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                  tone={statusTone(rack.status)}
                  data-field-rack={rack.rack_number}
                />
              </li>
            ))}
          </ul>
        ) : (
          <FieldEmpty>{query ? 'No racks match.' : 'No racks here.'}</FieldEmpty>
        )}
        {foundRacks.length > shownRacks.length ? (
          <p className='text-textSecondary text-sm'>
            Showing {shownRacks.length} of {foundRacks.length}. Search by rack number to find the rest.
          </p>
        ) : null}
      </FieldSection>
    </div>
  )
}

export default FieldWarehouse
