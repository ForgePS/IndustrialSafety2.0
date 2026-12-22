import type { Metadata } from 'next'

import { FieldEmpty, FieldListLink, FieldNotAllowed, FieldScreenHeader, FieldSection } from '@/components/field/ops/FieldBits'
import { findParam, ModuleFind } from '@/components/field/modules/ModuleBits'
import { fieldPage } from '@/lib/forgeField'
import { byTone, lastCheckText, matchesWords, statusTone } from '@/lib/forgeFieldModuleRules'
import { fieldMachineRights, placeName } from '@/lib/forgeFieldModules'
import { companyTimeZone, latestPreUseInspections, listMachines } from '@/lib/forgeMachineAccess'
import { MACHINE_TYPES } from '@/lib/forgeMachineRules'

export const metadata: Metadata = { title: 'Machines' }

/** Field slice F8a: machines at the chosen location, out-of-service ones first, each with its last pre-use inspection. */
const FieldMachines = async ({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) => {
  const session = await fieldPage()
  const rights = await fieldMachineRights(session)

  if (!rights) return <FieldNotAllowed title='Machines'>You don&apos;t have access to machines.</FieldNotAllowed>

  const query = findParam((await searchParams).q)
  const [machines, timeZone] = await Promise.all([listMachines({ organizationId: session.organizationId, rights }), companyTimeZone(session.organizationId)])
  const here = machines.filter(machine => !session.locationId || machine.asset.location_id === session.locationId)
  const shown = here.filter(machine => matchesWords(query, machine.asset.name, machine.asset.asset_number, MACHINE_TYPES[machine.machine_type]))

  const latest = await latestPreUseInspections(
    session.organizationId,
    shown.map(machine => machine.id)
  )

  return (
    <div className='flex flex-col gap-6'>
      <FieldScreenHeader title='Machines' description='Do the pre-use inspection before you run a machine. A failed safeguard or critical item takes it out of service.' />
      {here.length > 6 ? <ModuleFind query={query} label='Machine name or number' /> : null}
      <FieldSection title='Machines' testId='field-machines'>
        {shown.length ? (
          <ul className='flex flex-col gap-2'>
            {byTone(shown, machine => statusTone(machine.asset.status)).map(machine => {
              const out = machine.asset.status === 'out_of_service'
              const last = lastCheckText(latest.get(machine.id), timeZone)

              return (
                <li key={machine.id}>
                  <FieldListLink
                    href={`/field/machines/${machine.id}`}
                    title={machine.asset.name}
                    detail={[out ? 'OUT OF SERVICE' : null, machine.asset.asset_number, MACHINE_TYPES[machine.machine_type], placeName(session, machine.asset.location_id), last.text].filter(Boolean).join(' · ')}
                    tone={statusTone(machine.asset.status)}
                    data-field-machine={machine.asset.asset_number}
                    data-checked-today={last.today ? 'true' : 'false'}
                    data-out-of-service={out ? 'true' : 'false'}
                  />
                </li>
              )
            })}
          </ul>
        ) : (
          <FieldEmpty>{query ? 'No machines match.' : session.locationId ? 'No machines at this location.' : 'No machines.'}</FieldEmpty>
        )}
      </FieldSection>
    </div>
  )
}

export default FieldMachines
