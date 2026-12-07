import type { Metadata } from 'next'
import { notFound, redirect } from 'next/navigation'

import { FulfilForm } from '@/components/supplies/FulfilForm'
import { SupplyHeader } from '@/components/supplies/SupplyBadges'
import {
  companyTimeZone,
  covers,
  listItems,
  listLots,
  listUnits,
  loadSupplySettings,
  nameMaps
} from '@/lib/forgeSupplyAccess'
import { lineLabel, requestDetail } from '@/lib/forgeSupplyRequests'
import { isUuid, lineOutstanding, requestAllows, todayIn } from '@/lib/forgeSupplyRules'
import { supplyPage } from '@/lib/forgeSupplyServer'

export const metadata: Metadata = { title: 'Hand over supplies' }

/** Port slice 28b: hand over what was approved on a request, through an issue the person signs for. */
const FulfilPage = async ({ params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params
  const page = await supplyPage()

  if (!isUuid(id)) notFound()
  const detail = await requestDetail(page.organizationId, id)

  if (!detail || !covers(page.grant, detail.request.location_id)) notFound()
  const { request } = detail

  if (!covers(page.rights.issue, request.location_id) || !requestAllows(request.status, 'fulfil'))
    redirect('/supplies/requests/' + request.id)

  const [timeZone, names, items, lots, units, settings] = await Promise.all([
    companyTimeZone(page.organizationId),
    nameMaps(page.organizationId),
    listItems(page.organizationId),
    listLots(page.organizationId, page.rights.issue, { roomId: request.supply_location_id }),
    listUnits(page.organizationId, page.rights.issue, { roomId: request.supply_location_id, statuses: ['available'] }),
    loadSupplySettings(page.organizationId)
  ])

  const itemMap = new Map(items.map(item => [item.id, item]))

  const lines = detail.lines
    .filter(line => line.status === 'approved' && lineOutstanding(line) > 0)
    .map(line => {
      const item = line.item_id ? itemMap.get(line.item_id) : undefined

      return {
        id: line.id,
        line_number: line.line_number,
        label: lineLabel(line, names),
        outstanding: lineOutstanding(line),
        item_id: line.item_id,
        variant_id: line.variant_id,
        serial_tracking: Boolean(item?.serial_tracking),
        lot_tracking: Boolean(item?.lot_tracking),
        assign_to_employee: Boolean(item?.assign_to_employee) && request.requester_kind === 'employee'
      }
    })

  return (
    <div className='flex flex-col gap-6'>
      <SupplyHeader
        title={`Hand over ${request.request_number}`}
        description={`To ${request.requester_name}, from ${names.rooms.get(request.supply_location_id) || 'the supply room'}.`}
      />
      {lines.length ? (
        <FulfilForm
          requestId={request.id}
          recipient={request.requester_name}
          lines={lines}
          lots={lots.map(lot => ({
            id: lot.id,
            item_id: lot.item_id,
            variant_id: lot.variant_id,
            lot_number: lot.lot_number,
            quantity: lot.quantity,
            expires_on: lot.expires_on,
            received_on: lot.received_on,
            status: lot.status
          }))}
          units={units.map(unit => ({
            id: unit.id,
            item_id: unit.item_id,
            variant_id: unit.variant_id,
            asset_number: unit.asset_number
          }))}
          requireSignature={settings.require_signature}
          canOverride={settings.allow_training_override && covers(page.rights.manage, request.location_id)}
          today={todayIn(timeZone)}
        />
      ) : (
        <p className='text-textSecondary text-sm'>Everything approved has been handed over.</p>
      )}
    </div>
  )
}

export default FulfilPage
