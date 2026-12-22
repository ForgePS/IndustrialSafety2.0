import type { Metadata } from 'next'
import { notFound } from 'next/navigation'

import { FieldAction, FieldEmpty, FieldListRow, FieldSection } from '@/components/field/ops/FieldBits'
import { ModuleHeader, ModuleResult, oneParam } from '@/components/field/modules/ModuleBits'
import { fieldPage } from '@/lib/forgeField'
import { lastCheckText, statusTone } from '@/lib/forgeFieldModuleRules'
import { fieldMachineRights } from '@/lib/forgeFieldModules'
import { companyTimeZone, latestPreUseInspections, latestStatusChanges, listMachineDefects, loadInspection, loadMachine, rightsAt } from '@/lib/forgeMachineAccess'
import { MACHINE_TYPES } from '@/lib/forgeMachineRules'

export const metadata: Metadata = { title: 'Machine' }

/** Field slice F8a: one machine: whether it may be used, its last pre-use inspection, its open defects, and the checks. */
const FieldMachine = async ({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) => {
  const session = await fieldPage()
  const { organizationId, userId } = session
  const rights = await fieldMachineRights(session)
  const machine = rights ? await loadMachine(organizationId, rights, (await params).id) : null

  if (!rights || !machine) notFound()

  const [latest, defects, changes, done, timeZone] = await Promise.all([
    latestPreUseInspections(organizationId, [machine.id]),
    listMachineDefects({ organizationId, machineIds: [machine.id], openOnly: true }),
    latestStatusChanges(organizationId, [machine.asset_id]),
    loadInspection(organizationId, oneParam((await searchParams).done)),
    companyTimeZone(organizationId)
  ])

  const here = rightsAt(rights, machine.asset.location_id)
  const canCheck = here.inspect || here.manage
  const retired = Boolean(machine.asset.retired_at) || machine.asset.status === 'retired'
  const out = machine.asset.status === 'out_of_service'
  const result = done && done.machine_id === machine.id && done.performed_by_user_id === userId ? done : null

  return (
    <div className='flex flex-col gap-6'>
      <ModuleHeader
        back={{ href: '/field/machines', label: 'Machines' }}
        title={machine.asset.name}
        detail={`${machine.asset.asset_number} · ${MACHINE_TYPES[machine.machine_type] || machine.machine_type}`}
        status={retired ? 'retired' : machine.asset.status}
        statusLabel={retired ? 'Retired' : out ? 'OUT OF SERVICE — DO NOT USE' : 'In service'}
        tone={retired ? 'danger' : statusTone(machine.asset.status)}
        reason={out ? changes.get(machine.asset_id)?.reason : null}
      />
      {result ? (
        <ModuleResult tone={result.result === 'pass' ? 'good' : 'bad'} title={result.result === 'pass' ? 'Inspection passed' : 'Inspection failed'} result={result.result}>
          {result.took_out_of_service ? 'The machine is now OUT OF SERVICE. Do not use it.' : result.result === 'pass' ? 'OK to use.' : 'The defects were reported. Follow your supervisor’s direction before using it.'}
        </ModuleResult>
      ) : null}
      {canCheck && !retired ? (
        <div className='flex flex-col gap-3'>
          {out ? null : <FieldAction href={`/field/machines/${machine.id}/inspect`} label='Pre-use inspection' description={lastCheckText(latest.get(machine.id), timeZone).text} primary data-field-check='inspect' />}
          <FieldAction href={`/field/machines/${machine.id}/defect`} label='Report a defect' description='A guard, control or other hazard.' data-field-check='defect' />
        </div>
      ) : (
        <FieldEmpty>{retired ? 'This machine is retired.' : `${lastCheckText(latest.get(machine.id), timeZone).text}. You don’t have permission to inspect machines here.`}</FieldEmpty>
      )}
      <FieldSection title='Open defects' testId='field-machine-defects'>
        {defects.length ? (
          <ul className='flex flex-col gap-2'>
            {defects.map(defect => (
              <li key={defect.id}>
                <FieldListRow title={defect.item_label} detail={[defect.critical ? 'Critical' : null, defect.description].filter(Boolean).join(' · ')} data-field-defect={defect.item_label} />
              </li>
            ))}
          </ul>
        ) : (
          <FieldEmpty>No open defects.</FieldEmpty>
        )}
      </FieldSection>
    </div>
  )
}

export default FieldMachine
