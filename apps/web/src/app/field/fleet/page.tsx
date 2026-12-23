import type { Metadata } from 'next'
import { createServiceRoleClient } from '@repo/supabase/server'

import { FieldEmpty, FieldListLink, FieldListRow, FieldNotAllowed, FieldScreenHeader, FieldSection } from '@/components/field/ops/FieldBits'
import { fieldPage } from '@/lib/forgeField'
import { statusWords } from '@/lib/forgeFieldOpsRules'
import { ownPersonnelIds } from '@/lib/forgeFleetAccess'
import { dvirVehicleOptions, grantOf } from '@/lib/forgeFleetDvirs'
import { DVIR_TRIP_LABELS, VEHICLE_STATUS_LABELS, vehicleDisplayName } from '@/lib/forgeFleetRules'
import type { DvirTripType, VehicleStatus } from '@/lib/forgeFleetRules'

export const metadata: Metadata = { title: 'Fleet' }

/**
 * Field slice F6: Fleet for drivers. Vehicles assigned to the person first, then every other vehicle their fleet.dvir
 * scope reaches; each opens the DVIR. Then the DVIRs they signed. Defects follow slice 11's rules on submit.
 */
const FieldFleet = async ({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) => {
  const session = await fieldPage()
  const grant = session.view.moduleRoutes.has('/fleet') ? grantOf(session.access, 'fleet.dvir') : null

  if (!grant) return <FieldNotAllowed title='Fleet'>You don&apos;t have permission to fill out DVIRs.</FieldNotAllowed>

  const { organizationId, userId } = session

  const query = String((await searchParams).q || '')
    .trim()
    .toLowerCase()
    .slice(0, 60)

  const db = createServiceRoleClient() as any

  const [options, personnelIds, dvirs] = await Promise.all([
    dvirVehicleOptions({ organizationId, userId, scope: grant.scope ?? null }),
    ownPersonnelIds(organizationId, userId),
    db
      .from('forge_fleet_dvirs')
      .select('id, dvir_number, trip_type, inspection_date, status, condition_satisfactory, vehicle:forge_fleet_vehicles!forge_fleet_dvirs_vehicle_id_fkey(vehicle_number, unit_number, year, make, model)')
      .eq('organization_id', organizationId)
      .eq('driver_user_id', userId)
      .is('archived_at', null)
      .order('created_at', { ascending: false })
      .limit(10)
      .then((result: any) => (result.data || []) as any[])
  ])

  const { data: assigned } = personnelIds.length
    ? await db.from('forge_fleet_vehicles').select('id').eq('organization_id', organizationId).in('assigned_driver_personnel_id', personnelIds).is('archived_at', null)
    : { data: [] }

  const mineIds = new Set(((assigned || []) as { id: string }[]).map(row => row.id))
  const matches = (vehicle: (typeof options)[number]) => !query || vehicleDisplayName(vehicle).toLowerCase().includes(query) || String(vehicle.vehicle_number).toLowerCase().includes(query)
  const mine = options.filter(vehicle => mineIds.has(vehicle.id) && matches(vehicle))
  const others = options.filter(vehicle => !mineIds.has(vehicle.id) && matches(vehicle))
  const canOpenDvir = session.view.permissions.has('fleet.view')

  const vehicleRow = (vehicle: (typeof options)[number]) => (
    <li key={vehicle.id}>
      <FieldListLink
        href={`/field/dvir/${vehicle.id}`}
        tone={vehicle.status === 'out_of_service' ? 'danger' : 'default'}
        title={vehicleDisplayName(vehicle)}
        detail={[vehicle.status !== 'active' ? VEHICLE_STATUS_LABELS[vehicle.status as VehicleStatus] || vehicle.status : null, vehicle.dot_regulated ? null : 'Not DOT-regulated', 'Start a DVIR'].filter(Boolean).join(' · ')}
        data-field-vehicle={vehicle.vehicle_number}
      />
    </li>
  )

  return (
    <div className='flex flex-col gap-6'>
      <FieldScreenHeader title='Fleet' description="Pick the vehicle you're driving to fill out its DVIR." />

      {options.length > 6 ? (
        <form className='flex gap-2' role='search'>
          <input
            type='search'
            name='q'
            defaultValue={query}
            placeholder='Vehicle or unit number'
            aria-label='Find a vehicle'
            className='bg-background border-divider min-h-12 min-w-0 flex-1 rounded-md border px-3 text-base'
          />
          <button type='submit' className='border-divider min-h-12 rounded-md border px-4 text-sm font-semibold'>
            Find
          </button>
        </form>
      ) : null}

      {mine.length ? (
        <FieldSection title='Your vehicles' testId='field-fleet-mine'>
          <ul className='flex flex-col gap-2'>{mine.map(vehicleRow)}</ul>
        </FieldSection>
      ) : null}

      <FieldSection title={mine.length ? 'Other vehicles' : 'Vehicles'} testId='field-fleet-vehicles'>
        {others.length ? <ul className='flex flex-col gap-2'>{others.map(vehicleRow)}</ul> : <FieldEmpty>{query ? 'No vehicles match.' : 'No other vehicles are available to you.'}</FieldEmpty>}
      </FieldSection>

      <FieldSection title='Your recent DVIRs' testId='field-fleet-dvirs'>
        {dvirs.length ? (
          <ul className='flex flex-col gap-2'>
            {dvirs.map((dvir: any) => {
              const props = {
                title: `${dvir.dvir_number} · ${DVIR_TRIP_LABELS[dvir.trip_type as DvirTripType] || dvir.trip_type}`,
                detail: [dvir.vehicle ? vehicleDisplayName(dvir.vehicle) : null, dvir.inspection_date, statusWords(dvir.status), dvir.condition_satisfactory ? 'No defects' : 'Defects reported'].filter(Boolean).join(' · '),
                'data-field-dvir': dvir.dvir_number
              }

              return <li key={dvir.id}>{canOpenDvir ? <FieldListLink href={`/fleet/dvirs/${dvir.id}`} {...props} /> : <FieldListRow {...props} />}</li>
            })}
          </ul>
        ) : (
          <FieldEmpty>You haven&apos;t filled out a DVIR yet.</FieldEmpty>
        )}
      </FieldSection>
    </div>
  )
}

export default FieldFleet
