import type { Metadata } from 'next'
import { notFound } from 'next/navigation'

import { FieldAction, FieldEmpty, FieldSection } from '@/components/field/ops/FieldBits'
import { ModuleHeader, ModuleResult, oneParam } from '@/components/field/modules/ModuleBits'
import { FieldOffload } from '@/components/field/modules/ModuleForms'
import { fieldPage } from '@/lib/forgeField'
import { rackDueText, statusTone } from '@/lib/forgeFieldModuleRules'
import { fieldRack } from '@/lib/forgeFieldModules'
import { companyTimeZone, listDamage, loadRackInspection, rackStandingFromDb } from '@/lib/forgeWarehouseAccess'
import { COMPONENT_LABELS, RACK_STATUS_LABELS, SEVERITY_LABELS, todayIn } from '@/lib/forgeWarehouseRules'
import type { Component, RackStatus } from '@/lib/forgeWarehouseRules'

export const metadata: Metadata = { title: 'Rack' }

const lb = (value: number | null) => (value ? `${value.toLocaleString('en-US')} lb` : null)

/** Field slice F8a: one rack: whether it may be loaded, its open damage, and the inspection and damage report. */
const FieldRackPage = async ({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) => {
  const session = await fieldPage()
  const { organizationId, userId } = session
  const found = await fieldRack(session, (await params).id)

  if (!found) notFound()
  const { rack, here } = found
  const query = await searchParams
  const damageId = oneParam(query.damage)

  const [damage, standing, done, timeZone] = await Promise.all([
    listDamage({ organizationId, rackIds: [rack.id] }),
    rackStandingFromDb(organizationId, rack.id),
    loadRackInspection(organizationId, oneParam(query.done)),
    companyTimeZone(organizationId)
  ])

  const open = damage.filter(item => item.status === 'open')
  const inspection = done && done.rack_id === rack.id && done.created_by === userId ? done : null
  const reported = damage.find(item => item.id === damageId && item.reported_by_user_id === userId)
  const status = RACK_STATUS_LABELS[rack.status as RackStatus] || rack.status

  const outcome =
    rack.status === 'out_of_service'
      ? 'The rack is OUT OF SERVICE. Offload the damaged bays and keep people clear.'
      : rack.status === 'restricted'
        ? 'The rack is restricted until the amber damage is repaired.'
        : 'The rack stays in service.'

  const load = [rack.beam_capacity_lb ? `Beam level ${lb(rack.beam_capacity_lb)}` : null, rack.bay_capacity_lb ? `bay ${lb(rack.bay_capacity_lb)}` : null].filter(Boolean).join(', ')

  return (
    <div className='flex flex-col gap-6'>
      <ModuleHeader
        back={{ href: '/field/warehouse', label: 'Warehouse' }}
        title={rack.label}
        detail={['Rack', rack.rack_number].join(' ')}
        status={rack.status}
        statusLabel={rack.status === 'out_of_service' ? 'OUT OF SERVICE — DO NOT LOAD' : status}
        tone={statusTone(rack.status)}
        reason={load ? `Most it may carry: ${load}` : null}
      />
      {inspection || reported ? (
        <ModuleResult tone={rack.status === 'out_of_service' ? 'bad' : rack.status === 'restricted' ? 'warning' : 'good'} title={inspection ? 'Inspection recorded' : 'Damage reported'} result={rack.status}>
          {outcome}
        </ModuleResult>
      ) : null}
      <div className='flex flex-col gap-3'>
        {here.report || here.inspect || here.manage ? <FieldAction href={`/field/warehouse/racks/${rack.id}/damage`} label='Report damage' description='Bent, torn or out-of-place parts.' primary data-field-check='damage' /> : null}
        {here.inspect || here.manage ? (
          <FieldAction href={`/field/warehouse/racks/${rack.id}/inspect`} label='Inspect this rack' description={rackDueText(standing.get(rack.id)?.internal_due_on, todayIn(timeZone)) || undefined} data-field-check='inspect' />
        ) : null}
      </div>
      <FieldSection title='Open damage' testId='field-rack-damage'>
        {open.length ? (
          <ul className='flex flex-col gap-2'>
            {open.map(item => (
              <li key={item.id} className={'bg-backgroundPaper flex flex-col gap-3 rounded-lg border p-3 ' + (item.severity === 'red' ? 'border-red-600' : 'border-divider')} data-field-damage={item.severity}>
                <div>
                  <p className='text-textPrimary font-bold'>
                    {SEVERITY_LABELS[item.severity]} · {COMPONENT_LABELS[item.component as Component] || item.component}
                  </p>
                  <p className='text-textSecondary text-sm'>{[item.bay ? `Bay ${item.bay}` : null, item.level ? `level ${item.level}` : null, item.description].filter(Boolean).join(' · ')}</p>
                  {item.offloaded_at ? <p className='text-sm font-semibold'>Offloaded and isolated</p> : null}
                </div>
                {item.severity === 'red' && !item.offloaded_at && (here.inspect || here.manage) ? <FieldOffload damageId={item.id} /> : null}
              </li>
            ))}
          </ul>
        ) : (
          <FieldEmpty>No open damage.</FieldEmpty>
        )}
      </FieldSection>
    </div>
  )
}

export default FieldRackPage
