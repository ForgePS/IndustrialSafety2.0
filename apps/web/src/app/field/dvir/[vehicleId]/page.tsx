import type { Metadata } from 'next'
import { notFound } from 'next/navigation'

import FieldDvirRunner from '@/components/field/FieldDvirRunner'
import { FieldNotAllowed, FieldScreenHeader } from '@/components/field/ops/FieldBits'
import { fieldPage } from '@/lib/forgeField'
import { isFieldId } from '@/lib/forgeFieldOpsRules'
import { loadVehicle } from '@/lib/forgeFleetAccess'
import { canOnVehicle, memberIdentity } from '@/lib/forgeFleetDvirs'
import { isRemovedStatus, todayIso, vehicleDisplayName } from '@/lib/forgeFleetRules'

export const metadata: Metadata = { title: 'DVIR' }

/**
 * Field slice F6: a driver's DVIR for one vehicle, with slice 11's checklist and its in-app submit action (fleet.dvir
 * and the vehicle's scope are checked again there). The result screen shows defects and out-of-service, then goes
 * back to Fleet. Field slice F7b: it can be filled out and signed without a connection, and is sent later.
 */
const FieldDvir = async ({ params }: { params: Promise<{ vehicleId: string }> }) => {
  const session = await fieldPage()
  const { vehicleId } = await params

  if (!isFieldId(vehicleId) || !session.view.moduleRoutes.has('/fleet')) notFound()
  if (!session.view.permissions.has('fleet.dvir')) return <FieldNotAllowed title='DVIR'>You don&apos;t have permission to fill out DVIRs.</FieldNotAllowed>

  const vehicle = await loadVehicle({ organizationId: session.organizationId, vehicleId })

  if (!vehicle || !(await canOnVehicle({ access: session.access, key: 'fleet.dvir', organizationId: session.organizationId, userId: session.userId, vehicle }))) notFound()

  const back = { href: '/field/fleet', label: 'Fleet' }

  if (vehicle.archived_at || isRemovedStatus(vehicle.status)) {
    return (
      <div className='flex flex-col gap-4'>
        <FieldScreenHeader title={vehicleDisplayName(vehicle)} back={back} />
        <p className='text-textSecondary text-sm'>This vehicle has been removed from the fleet.</p>
      </div>
    )
  }

  const identity = await memberIdentity(session.organizationId, session.userId)

  return (
    <div className='flex flex-col gap-4'>
      <FieldScreenHeader title='DVIR' back={back} description='Answer every item, describe each defect and sign.' />
      {vehicle.status === 'out_of_service' ? (
        <p className='rounded-lg border-2 border-red-600 bg-red-50 p-3 text-sm font-semibold text-red-800 dark:bg-red-950/30 dark:text-red-200' data-testid='field-dvir-oos'>
          This vehicle is out of service{vehicle.out_of_service_reason ? `: ${vehicle.out_of_service_reason}` : '.'}
        </p>
      ) : null}
      <FieldDvirRunner
        organizationId={session.organizationId}
        userId={session.userId}
        vehicle={{ id: vehicle.id, name: vehicleDisplayName(vehicle), number: vehicle.vehicle_number, mileage: vehicle.mileage ?? null }}
        today={todayIso()}
        defaultDriverName={identity.name}
      />
    </div>
  )
}

export default FieldDvir
