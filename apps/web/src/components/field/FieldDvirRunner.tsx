'use client'

import { useState } from 'react'

import { DefectOffline, KeepOpen } from '@/components/field/offline/SafetyNotice'
import { FixNote, useQueuedForm } from '@/components/field/offline/useQueuedForm'
import DvirForm, { type DvirFormInput } from '@/components/fleet/DvirForm'
import { newId } from '@/lib/fieldOffline/client'
import type { OfflineScope } from '@/lib/fieldOffline/rules'
import type { SubmitDvirResult } from '@/lib/forgeFleetDvirs'
import { DVIR_ITEMS, DVIR_SECTION_LABELS, DVIR_TRIP_LABELS, type DvirTripType } from '@/lib/forgeFleetRules'

const LABELS = new Map(DVIR_ITEMS.map(item => [item.id, `${DVIR_SECTION_LABELS[item.section]}: ${item.label}`]))

/** Field slice F7b: a driver's DVIR, signature included, through the phone's queue. */
const FieldDvirRunner = ({
  organizationId,
  userId,
  vehicle,
  today,
  defaultDriverName
}: OfflineScope & { vehicle: { id: string; name: string; number: string; mileage: number | null }; today: string; defaultDriverName: string }) => {
  const { fix, send, waiting } = useQueuedForm({ organizationId, userId }, 'dvir.submit', 'Your DVIR')
  const [dvirId, setDvirId] = useState(newId)

  const submit = async (input: DvirFormInput): Promise<SubmitDvirResult | null> => {
    const defects = input.items.filter(item => item.answer === 'no')

    const outcome = await send([
      {
        kind: 'dvir.submit',
        group: `dvir:${dvirId}`,
        label: `${DVIR_TRIP_LABELS[input.tripType as DvirTripType] || 'DVIR'} DVIR: ${vehicle.name}`,
        href: `/field/dvir/${vehicle.id}`,
        payload: {
          dvirId,
          vehicleId: vehicle.id,
          input,
          unsafe: defects.length ? 'vehicle' : null,
          entered: [...defects.map(item => `${LABELS.get(item.id) || item.id}: ${item.notes || ''}`), ...(input.remarks.trim() ? [`Remarks: ${input.remarks.trim()}`] : [])]
        }
      }
    ])

    if (!outcome) return null
    if ('result' in outcome) return outcome.result

    setDvirId(newId())

    return { ok: false, error: outcome.error, errors: outcome.detail?.errors }
  }

  if (waiting) return waiting

  return (
    <div className='flex flex-col gap-4'>
      <FixNote item={fix}>Sign it again, too.</FixNote>
      <KeepOpen what='this DVIR' />
      <DvirForm
        key={fix?.id || 'new'}
        mode='scan'
        submit={submit}
        vehicle={vehicle}
        today={today}
        defaultDriverName={defaultDriverName}
        menuHref='/field/fleet'
        menuLabel='Back to Fleet'
        initial={fix?.payload.input}
        defectNotice={<DefectOffline what='vehicle' />}
      />
    </div>
  )
}

export default FieldDvirRunner
