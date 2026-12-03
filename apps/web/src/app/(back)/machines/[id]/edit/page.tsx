import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound, redirect } from 'next/navigation'

import MachineForm from '@/components/machines/MachineForm'
import { companyLocations, companyTimeZone, covers, loadMachine, loadMachineSettings, machineRights, rightsAt } from '@/lib/forgeMachineAccess'
import { todayIn } from '@/lib/forgeMachineRules'
import { requireTenantPermission } from '@/lib/forgeTenantAuth'

export const metadata: Metadata = { title: 'Edit machine' }

const str = (value: unknown) => (value === null || value === undefined ? '' : String(value))

/** Port slice 21: edit a machine's descriptive profile and its equipment record. */
const EditMachinePage = async ({ params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params
  const context = await requireTenantPermission('machines.view')
  const organizationId = context.activeOrganization.id
  const rights = await machineRights(organizationId, context.user.id, context.access)
  const machine = await loadMachine(organizationId, rights, id)

  if (!machine) notFound()
  if (!rightsAt(rights, machine.asset.location_id).manage || machine.asset.retired_at) redirect('/machines/' + machine.id)

  const [locations, timeZone, settings] = await Promise.all([companyLocations(organizationId), companyTimeZone(organizationId), loadMachineSettings(organizationId)])

  return (
    <div className='flex flex-col gap-6'>
      <div>
        <Link href={'/machines/' + machine.id} className='text-primary text-sm hover:underline'>
          ← {machine.asset.name}
        </Link>
        <h1 className='text-textPrimary mt-1 text-3xl font-bold'>Edit {machine.asset.name}</h1>
      </div>
      <MachineForm
        mode='edit'
        machineId={machine.id}
        locations={locations.filter(location => covers(rights.manage, location.id))}
        companyDays={settings.periodic_inspection_days}
        today={todayIn(timeZone)}
        initial={{
          asset_id: machine.asset_id,
          name: machine.asset.name,
          location_id: str(machine.asset.location_id),
          manufacturer: str(machine.asset.manufacturer),
          model: str(machine.asset.model),
          serial_number: str(machine.asset.serial_number),
          in_service_date: str(machine.asset.in_service_date),
          machine_type: machine.machine_type,
          energy_sources: machine.energy_sources,
          hazards: machine.hazards,
          inspection_interval_days: str(machine.inspection_interval_days),
          operating_instructions: str(machine.operating_instructions),
          notes: str(machine.notes)
        }}
      />
    </div>
  )
}

export default EditMachinePage
