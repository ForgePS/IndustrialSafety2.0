'use client'

import { useState, type ComponentProps } from 'react'

import type { CheckSubmission } from '@/app/(back)/forklifts/actions'
import { DefectOffline, KeepOpen } from '@/components/field/offline/SafetyNotice'
import { FixNote, useQueuedForm } from '@/components/field/offline/useQueuedForm'
import CheckForm from '@/components/forklifts/CheckForm'
import { newId } from '@/lib/fieldOffline/client'
import type { OfflineScope } from '@/lib/fieldOffline/rules'

/** Field slice F7b: a forklift's pre-shift check through the phone's queue. */
const FieldForkliftRunner = ({
  organizationId,
  userId,
  truckName,
  ...form
}: OfflineScope & { truckName: string } & Omit<ComponentProps<typeof CheckForm>, 'submit' | 'initial' | 'defectNotice' | 'resultHref'>) => {
  const { fix, send, waiting } = useQueuedForm({ organizationId, userId }, 'forklift.check', 'Your check')
  const [checkId, setCheckId] = useState(newId)

  const submit = async (forkliftId: string, input: CheckSubmission) => {
    const labels = new Map(form.items.map(item => [item.id, item.label]))
    const defects = input.answers.filter(answer => answer.answer === 'defect')

    const outcome = await send([
      {
        kind: 'forklift.check',
        group: `forklift-check:${checkId}`,
        label: `Pre-shift check: ${truckName}`,
        href: `/field/forklifts/${forkliftId}`,
        payload: {
          checkId,
          forkliftId,
          input,
          unsafe: defects.length ? 'forklift' : null,
          entered: [...defects.map(answer => `${labels.get(answer.item_id) || 'Item'}: ${answer.note || ''}`), ...(input.notes?.trim() ? [`Notes: ${input.notes.trim()}`] : [])]
        }
      }
    ])

    if (!outcome) return null
    if ('result' in outcome) return outcome.result

    setCheckId(newId())

    return { error: outcome.error }
  }

  if (waiting) return waiting

  return (
    <div className='flex flex-col gap-4'>
      <FixNote item={fix} />
      <KeepOpen what='this check' />
      <CheckForm key={fix?.id || 'new'} {...form} submit={submit} initial={fix?.payload.input} defectNotice={<DefectOffline what='forklift' />} resultHref='/field/forklifts?done=' />
    </div>
  )
}

export default FieldForkliftRunner
