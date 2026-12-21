import type { Metadata } from 'next'

import { Pictograms, SignalWordBadge } from '@/components/chemicals/ChemicalBadges'
import { FieldEmpty, FieldListLink, FieldNotAllowed, FieldScreenHeader } from '@/components/field/ops/FieldBits'
import { chemicalRights, currentSdsByChemical, listChemicals, viewGrant } from '@/lib/forgeChemicalAccess'
import { fieldPage } from '@/lib/forgeField'
import { FIELD_SDS_STATUSES, sdsAllowedHere, sdsMatches } from '@/lib/forgeFieldOpsRules'

export const metadata: Metadata = { title: 'SDS' }

const SHOWN = 60

/**
 * Field slice F6: look up a chemical's safety data sheet. Approved and restricted chemicals only; restricted ones say
 * whether they're allowed at the chosen location. Needs a chemical permission, as on the full site.
 */
const FieldSds = async ({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) => {
  const session = await fieldPage()
  const rights = session.view.moduleRoutes.has('/chemicals') ? await chemicalRights(session.organizationId, session.userId, session.access) : null

  if (!rights || !viewGrant(rights)) return <FieldNotAllowed title='SDS'>You don&apos;t have access to the chemical list. Ask your safety team for the safety data sheet.</FieldNotAllowed>

  const params = await searchParams
  const query = (typeof params.q === 'string' ? params.q : '').trim().slice(0, 100)
  const all = (await listChemicals(session.organizationId)).filter(chemical => FIELD_SDS_STATUSES.includes(chemical.status))
  const matches = query ? all.filter(chemical => sdsMatches(chemical, query)) : all
  const shown = matches.slice(0, SHOWN)

  const sds = await currentSdsByChemical(
    session.organizationId,
    shown.map(chemical => chemical.id)
  )

  return (
    <div className='flex flex-col gap-4'>
      <FieldScreenHeader title='SDS' description='Search by product, manufacturer, product code or chemical number.' />
      <form className='flex gap-2' role='search'>
        <input
          type='search'
          name='q'
          defaultValue={query}
          placeholder='Search chemicals'
          aria-label='Search chemicals'
          autoComplete='off'
          className='bg-background border-divider min-h-12 min-w-0 flex-1 rounded-md border px-3 text-base'
          data-testid='field-sds-search'
        />
        <button type='submit' className='bg-primary min-h-12 rounded-md px-4 text-sm font-bold text-white'>
          Search
        </button>
      </form>
      {shown.length ? (
        <ul className='flex flex-col gap-2' data-field-sds-results={matches.length}>
          {shown.map(chemical => {
            const here = sdsAllowedHere(chemical, session.locationId)

            return (
              <li key={chemical.id}>
                <FieldListLink
                  href={`/field/sds/${chemical.id}`}
                  tone={here === false ? 'warning' : 'default'}
                  title={chemical.product_name}
                  detail={
                    <span className='flex flex-col gap-1'>
                      <span>
                        {[chemical.manufacturer, chemical.chemical_number, sds.has(chemical.id) ? null : 'No SDS on file', here === false ? 'Not allowed at this location' : null].filter(Boolean).join(' · ')}
                      </span>
                      <span className='flex flex-wrap items-center gap-2'>
                        <SignalWordBadge word={chemical.signal_word} />
                        <Pictograms pictograms={chemical.pictograms} size={28} />
                      </span>
                    </span>
                  }
                  data-field-chemical={chemical.product_name}
                />
              </li>
            )
          })}
        </ul>
      ) : (
        <FieldEmpty>{query ? 'No chemicals match. Check the spelling, or search by manufacturer.' : 'No chemicals are on the list yet.'}</FieldEmpty>
      )}
      {matches.length > SHOWN ? <p className='text-textSecondary text-sm'>Showing the first {SHOWN} of {matches.length}. Search to narrow it down.</p> : null}
    </div>
  )
}

export default FieldSds
