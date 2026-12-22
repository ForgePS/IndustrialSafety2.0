import type { Metadata } from 'next'
import { notFound } from 'next/navigation'

import { FieldNotAllowed, FieldScreenHeader } from '@/components/field/ops/FieldBits'
import { ModuleBlocked } from '@/components/field/modules/ModuleBits'
import { FieldMachineInspection } from '@/components/field/modules/ModuleForms'
import { fieldPage } from '@/lib/forgeField'
import { fieldMachineRights } from '@/lib/forgeFieldModules'
import { companyPersonnel, companyTimeZone, loadInspectionItems, loadMachine, loadMachineSettings, loadSafeguards, personnelForUser, rightsAt } from '@/lib/forgeMachineAccess'
import { applicableItems, MACHINE_TYPES, todayIn } from '@/lib/forgeMachineRules'

export const metadata: Metadata = { title: 'Machine pre-use inspection' }

/** Field slice F8a: the pre-use inspection (checklist and every safeguard) with slice 21's form and action. Periodic inspections stay on the full site. */
const FieldMachineInspect = async ({ params }: { params: Promise<{ id: string }> }) => {
  const session = await fieldPage()
  const { organizationId, userId } = session
  const rights = await fieldMachineRights(session)
  const machine = rights ? await loadMachine(organizationId, rights, (await params).id) : null

  if (!rights || !machine) notFound()
  const here = rightsAt(rights, machine.asset.location_id)

  if (!here.inspect && !here.manage) return <FieldNotAllowed title='Pre-use inspection'>You don&apos;t have permission to inspect machines at this location.</FieldNotAllowed>
  const back = { href: `/field/machines/${machine.id}`, label: machine.asset.name }
  const retired = Boolean(machine.asset.retired_at) || machine.asset.status === 'retired'

  if (retired || machine.asset.status === 'out_of_service') {
    return (
      <div className='flex flex-col gap-4'>
        <FieldScreenHeader title='Pre-use inspection' back={back} />
        <ModuleBlocked title={retired ? 'This machine is retired.' : 'OUT OF SERVICE. Do not use this machine.'}>{retired ? null : 'A pre-use inspection can be done once it is returned to service.'}</ModuleBlocked>
      </div>
    )
  }

  const [items, safeguards, settings, own, people, timeZone] = await Promise.all([
    loadInspectionItems(organizationId),
    loadSafeguards(organizationId, [machine.id]),
    loadMachineSettings(organizationId),
    personnelForUser(organizationId, userId),
    here.manage ? companyPersonnel(organizationId) : Promise.resolve([]),
    companyTimeZone(organizationId)
  ])

  const today = todayIn(timeZone)

  return (
    <div className='flex flex-col gap-4'>
      <FieldScreenHeader title={`Pre-use inspection: ${machine.asset.name}`} back={back} description={`${machine.asset.asset_number} · ${MACHINE_TYPES[machine.machine_type] || machine.machine_type}`} />
      <FieldMachineInspection
        machineId={machine.id}
        items={applicableItems(items, 'pre_use', machine.machine_type)}
        safeguards={safeguards.map(guard => ({ id: guard.id, description: guard.description, safeguard_type: guard.safeguard_type }))}
        canPick={here.manage}
        own={own ? { id: own.id, name: own.name } : null}
        people={people.map(person => ({ id: person.id, name: person.name + (person.employeeNumber ? ` (${person.employeeNumber})` : '') }))}
        criticalOutOfService={settings.critical_defect_out_of_service}
        today={today}
        earliest={today}
      />
    </div>
  )
}

export default FieldMachineInspect
