import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound, redirect } from 'next/navigation'

import MachineInspectionForm from '@/components/machines/MachineInspectionForm'
import { companyPersonnel, companyTimeZone, loadInspectionItems, loadMachine, loadMachineSettings, loadSafeguards, machineRights, personnelForUser, rightsAt } from '@/lib/forgeMachineAccess'
import type { InspectionKind } from '@/lib/forgeMachineRules'
import { applicableItems, INSPECTION_KIND_LABELS, MACHINE_TYPES, todayIn } from '@/lib/forgeMachineRules'
import { requireTenantPermission } from '@/lib/forgeTenantAuth'

export const metadata: Metadata = { title: 'Machine inspection' }

/**
 * Port slice 21: record a machine inspection: the checklist for the machine's group plus every safeguard. Pre-use
 * inspections need machines.inspect and a machine in service; periodic inspections need machines.manage and may be
 * entered up to 30 days later, by a person in the company or an outside inspector.
 */
const InspectPage = async ({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) => {
  const { id } = await params
  const kind: InspectionKind = (await searchParams).kind === 'periodic' ? 'periodic' : 'pre_use'
  const context = await requireTenantPermission('machines.view')
  const organizationId = context.activeOrganization.id
  const userId = context.user.id
  const rights = await machineRights(organizationId, userId, context.access)
  const machine = await loadMachine(organizationId, rights, id)

  if (!machine) notFound()
  const here = rightsAt(rights, machine.asset.location_id)

  if (kind === 'pre_use' ? !here.inspect && !here.manage : !here.manage) redirect('/machines/' + machine.id)

  const [items, safeguards, settings, own, people, timeZone] = await Promise.all([
    loadInspectionItems(organizationId),
    loadSafeguards(organizationId, [machine.id]),
    loadMachineSettings(organizationId),
    personnelForUser(organizationId, userId),
    here.manage ? companyPersonnel(organizationId) : Promise.resolve([]),
    companyTimeZone(organizationId)
  ])

  const today = todayIn(timeZone)
  const earliest = new Date(Date.parse(today + 'T00:00:00Z') - 30 * 86400_000).toISOString().slice(0, 10)
  const outOfService = machine.asset.status === 'out_of_service'
  const retired = Boolean(machine.asset.retired_at) || machine.asset.status === 'retired'
  const blocked = retired || (kind === 'pre_use' && outOfService)

  return (
    <div className='flex flex-col gap-6'>
      <div>
        <Link href={'/machines/' + machine.id} className='text-primary text-sm hover:underline'>
          ← {machine.asset.name}
        </Link>
        <h1 className='text-textPrimary mt-1 text-3xl font-bold'>
          {INSPECTION_KIND_LABELS[kind]}: {machine.asset.name}
        </h1>
        <p className='text-textSecondary mt-2'>
          {machine.asset.asset_number} · {MACHINE_TYPES[machine.machine_type] || machine.machine_type}
        </p>
      </div>
      {blocked ? (
        <div className='border-error bg-error/10 text-error rounded-md border-2 p-4' data-inspection-blocked>
          <p className='text-lg font-bold'>{retired ? 'This machine is retired.' : 'OUT OF SERVICE. Do not use this machine.'}</p>
          {!retired ? <p className='mt-1 text-sm'>A pre-use inspection can be done once it is returned to service.</p> : null}
        </div>
      ) : (
        <MachineInspectionForm
          machineId={machine.id}
          kind={kind}
          items={applicableItems(items, kind, machine.machine_type)}
          safeguards={safeguards.map(guard => ({ id: guard.id, description: guard.description, safeguard_type: guard.safeguard_type }))}
          canPick={here.manage}
          own={own ? { id: own.id, name: own.name } : null}
          people={people.map(person => ({ id: person.id, name: person.name + (person.employeeNumber ? ` (${person.employeeNumber})` : '') }))}
          criticalOutOfService={settings.critical_defect_out_of_service}
          today={today}
          earliest={earliest}
        />
      )}
    </div>
  )
}

export default InspectPage
