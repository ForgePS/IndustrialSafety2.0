import type { Metadata } from 'next'

import { FieldEmpty, FieldListLink, FieldNotAllowed, FieldScreenHeader, FieldSection } from '@/components/field/ops/FieldBits'
import { findParam, ModuleFind } from '@/components/field/modules/ModuleBits'
import { companyTimeZone, latestShiftInspections, listCranes } from '@/lib/forgeCraneAccess'
import { craneSummary } from '@/lib/forgeCraneRules'
import { fieldPage } from '@/lib/forgeField'
import { byTone, lastCheckText, matchesWords, statusTone } from '@/lib/forgeFieldModuleRules'
import { fieldCraneRights, placeName } from '@/lib/forgeFieldModules'

export const metadata: Metadata = { title: 'Cranes' }

/** Field slice F8a: cranes at the chosen location, out-of-service ones first, each with its last shift inspection. */
const FieldCranes = async ({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) => {
  const session = await fieldPage()
  const rights = await fieldCraneRights(session)

  if (!rights) return <FieldNotAllowed title='Cranes'>You don&apos;t have access to cranes.</FieldNotAllowed>

  const query = findParam((await searchParams).q)
  const [cranes, timeZone] = await Promise.all([listCranes({ organizationId: session.organizationId, rights }), companyTimeZone(session.organizationId)])
  const here = cranes.filter(crane => !session.locationId || crane.asset.location_id === session.locationId)
  const shown = here.filter(crane => matchesWords(query, crane.asset.name, crane.asset.asset_number, craneSummary(crane)))

  const latest = await latestShiftInspections(
    session.organizationId,
    shown.map(crane => crane.id)
  )

  return (
    <div className='flex flex-col gap-6'>
      <FieldScreenHeader title='Cranes' description='Do the shift inspection before the first lift. A failed critical item takes the crane out of service.' />
      {here.length > 6 ? <ModuleFind query={query} label='Crane name or number' /> : null}
      <FieldSection title='Cranes' testId='field-cranes'>
        {shown.length ? (
          <ul className='flex flex-col gap-2'>
            {byTone(shown, crane => statusTone(crane.asset.status)).map(crane => {
              const out = crane.asset.status === 'out_of_service'
              const last = lastCheckText(latest.get(crane.id), timeZone)

              return (
                <li key={crane.id}>
                  <FieldListLink
                    href={`/field/cranes/${crane.id}`}
                    title={crane.asset.name}
                    detail={[out ? 'OUT OF SERVICE' : null, crane.asset.asset_number, craneSummary(crane), placeName(session, crane.asset.location_id), last.text].filter(Boolean).join(' · ')}
                    tone={statusTone(crane.asset.status)}
                    data-field-crane={crane.asset.asset_number}
                    data-checked-today={last.today ? 'true' : 'false'}
                    data-out-of-service={out ? 'true' : 'false'}
                  />
                </li>
              )
            })}
          </ul>
        ) : (
          <FieldEmpty>{query ? 'No cranes match.' : session.locationId ? 'No cranes at this location.' : 'No cranes.'}</FieldEmpty>
        )}
      </FieldSection>
      <FieldListLink href='/field/cranes/rigging' title='Rigging' detail='Slings, shackles and lifting devices: check one by its tag number.' data-field-rigging-link='true' />
    </div>
  )
}

export default FieldCranes
