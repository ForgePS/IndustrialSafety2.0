'use client'

import { useState } from 'react'

import { FieldAction, FieldEmpty, FieldListLink, FieldSection } from '@/components/field/ops/FieldBits'
import type { OfflineEquipment } from '@/lib/fieldOffline/types'
import { matchesWords } from '@/lib/forgeFieldModuleRules'
import { EQUIPMENT_STATUS_LABELS, fieldProblemPath } from '@/lib/forgeFieldRules'

const SHOWN = 50

/** Field slice F7b: which equipment has the problem: scan its QR code, or pick it from the equipment the person may see. */
const FieldProblemPicker = ({ equipment }: { equipment: OfflineEquipment['equipment'] | null }) => {
  const [query, setQuery] = useState('')
  const found = (equipment || []).filter(item => matchesWords(query, item.name, item.number, item.type, item.locationName))

  return (
    <div className='flex flex-col gap-6'>
      <FieldAction href='/field/scan' label='Scan its QR code' description='The quickest way to report on the right equipment' primary data-problem-scan='true' />
      {equipment?.length ? (
        <FieldSection title='Or pick the equipment' testId='field-problem-equipment'>
          <input type='search' value={query} onChange={event => setQuery(event.target.value)} placeholder='Name, number or type' aria-label='Find equipment' className='bg-background border-divider min-h-12 rounded-lg border px-3 text-base' />
          {found.length ? (
            <ul className='flex flex-col gap-2'>
              {found.slice(0, SHOWN).map(item => (
                <li key={item.id}>
                  <FieldListLink
                    href={fieldProblemPath({ assetId: item.id })}
                    title={item.name}
                    detail={[item.number, item.locationName, item.status === 'active' ? null : EQUIPMENT_STATUS_LABELS[item.status] || item.status].filter(Boolean).join(' · ')}
                    data-problem-asset={item.number}
                  />
                </li>
              ))}
            </ul>
          ) : (
            <FieldEmpty>No equipment matches.</FieldEmpty>
          )}
          {found.length > SHOWN ? <p className='text-textSecondary text-sm'>Showing the first {SHOWN}. Type to narrow the list.</p> : null}
        </FieldSection>
      ) : (
        <FieldEmpty>No QR code on it? Report a hazard instead, and say which equipment it is.</FieldEmpty>
      )}
    </div>
  )
}

export default FieldProblemPicker
