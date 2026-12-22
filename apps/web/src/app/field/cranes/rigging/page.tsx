import type { Metadata } from 'next'

import { FieldEmpty, FieldListLink, FieldNotAllowed, FieldScreenHeader, FieldSection } from '@/components/field/ops/FieldBits'
import { findParam, ModuleFind } from '@/components/field/modules/ModuleBits'
import { listRigging } from '@/lib/forgeCraneAccess'
import { formatDate, formatLb, RIGGING_STATUS_LABELS, RIGGING_TYPES } from '@/lib/forgeCraneRules'
import { fieldPage } from '@/lib/forgeField'
import { byTone, matchesWords, statusTone } from '@/lib/forgeFieldModuleRules'
import { fieldCraneRights, placeName } from '@/lib/forgeFieldModules'

export const metadata: Metadata = { title: 'Rigging' }

/** Field slice F8a: rigging at the chosen location plus shared gear, found by tag number. Destroyed gear is not listed. */
const FieldRigging = async ({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) => {
  const session = await fieldPage()
  const rights = await fieldCraneRights(session)

  if (!rights) return <FieldNotAllowed title='Rigging'>You don&apos;t have access to rigging.</FieldNotAllowed>
  const query = findParam((await searchParams).q)
  const items = (await listRigging({ organizationId: session.organizationId, rights })).filter(item => !session.locationId || !item.location_id || item.location_id === session.locationId)
  const found = items.filter(item => matchesWords(query, item.tag_number, item.description, RIGGING_TYPES[item.item_type]?.label, item.serial_number))
  const shown = byTone(found, item => statusTone(item.status)).slice(0, 100)

  return (
    <div className='flex flex-col gap-6'>
      <FieldScreenHeader title='Rigging' back={{ href: '/field/cranes', label: 'Cranes' }} description='Check slings and hardware before use. Never use gear that is removed from service or has no readable tag.' />
      {items.length > 6 ? <ModuleFind query={query} label='Tag number or type' /> : null}
      <FieldSection title='Gear' testId='field-rigging'>
        {shown.length ? (
          <ul className='flex flex-col gap-2'>
            {shown.map(item => (
              <li key={item.id}>
                <FieldListLink
                  href={`/field/cranes/rigging/${item.id}`}
                  title={`${item.tag_number} · ${RIGGING_TYPES[item.item_type]?.label || item.item_type}`}
                  detail={[
                    item.status === 'removed' ? 'DO NOT USE' : null,
                    RIGGING_STATUS_LABELS[item.status],
                    `WLL ${formatLb(item.wll_lb)}`,
                    placeName(session, item.location_id),
                    item.last_inspected_on ? `Inspected ${formatDate(item.last_inspected_on)}` : 'Never inspected'
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                  tone={statusTone(item.status)}
                  data-field-rigging={item.tag_number}
                />
              </li>
            ))}
          </ul>
        ) : (
          <FieldEmpty>{query ? 'No rigging matches.' : 'No rigging here.'}</FieldEmpty>
        )}
        {found.length > shown.length ? <p className='text-textSecondary text-sm'>Showing {shown.length} of {found.length}. Search by tag number to find the rest.</p> : null}
      </FieldSection>
    </div>
  )
}

export default FieldRigging
