'use client'

import { useState } from 'react'

import { KeepOpen } from '@/components/field/offline/SafetyNotice'
import { FixNote, useQueuedForm } from '@/components/field/offline/useQueuedForm'
import { RequestForm, type RequestFormValues, type RequestRoomOption } from '@/components/supplies/RequestForm'
import { newId } from '@/lib/fieldOffline/client'
import type { OfflineScope } from '@/lib/fieldOffline/rules'
import type { OfferedItem } from '@/lib/forgeSupplyRequests'
import type { StockDisplay } from '@/lib/forgeSupplyRules'

/** Field slice F7b: asking for supplies through the phone's queue. */
const FieldSupplyRunner = ({
  organizationId,
  userId,
  rooms,
  itemsByRoom,
  stockDisplay,
  forName,
  initialRoomId
}: OfflineScope & { rooms: RequestRoomOption[]; itemsByRoom: Record<string, OfferedItem[]>; stockDisplay: StockDisplay; forName: string; initialRoomId?: string }) => {
  const { fix, send, waiting } = useQueuedForm({ organizationId, userId }, 'supply.request', 'Your request')
  const [requestId, setRequestId] = useState(newId)
  const [error, setError] = useState('')

  const submit = async (values: RequestFormValues) => {
    setError('')
    const items = new Map((itemsByRoom[values.supply_location_id] || []).map(item => [item.item_id, item]))

    const entered = values.lines.map(line => {
      const item = line.item_id ? items.get(line.item_id) : null
      const size = item?.variants.find(variant => variant.id === line.variant_id)?.name

      return `${line.quantity} × ${item ? item.name + (size ? ` (${size})` : '') : line.custom_name || 'Item'}`
    })

    const outcome = await send([
      {
        kind: 'supply.request',
        group: `supply-request:${requestId}`,
        label: `Supply request: ${entered[0]}${entered.length > 1 ? ` and ${entered.length - 1} more` : ''}`.slice(0, 200),
        href: '/field/supplies/request',
        payload: { requestId, values, entered }
      }
    ])

    if (!outcome) return null
    if ('result' in outcome) return outcome.result

    setRequestId(newId())
    setError(outcome.error)

    return { error: outcome.error }
  }

  if (waiting) return waiting

  return (
    <div className='flex flex-col gap-4'>
      <FixNote item={fix} />
      <KeepOpen what='this request' />
      <RequestForm key={fix?.id || 'new'} mode='self' rooms={rooms} itemsByRoom={itemsByRoom} stockDisplay={stockDisplay} station={null} forName={forName} initialRoomId={initialRoomId} submit={submit} doneHref='/field/supplies?requested=' initial={fix?.payload.values} />
      {error ? (
        <p role='alert' className='rounded-lg border-2 border-red-600 p-3 text-sm font-semibold text-red-700' data-testid='field-supply-error'>
          {error}
        </p>
      ) : null}
    </div>
  )
}

export default FieldSupplyRunner
