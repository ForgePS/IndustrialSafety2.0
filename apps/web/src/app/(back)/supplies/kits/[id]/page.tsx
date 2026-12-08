import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { Button } from '@repo/ui/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@repo/ui/components/ui/card'

import { ActivityCard } from '@/components/supplies/ActivityCard'
import { KitCheckDialog, KitRestockDialog, KitStatusButtons } from '@/components/supplies/KitForms'
import {
  DueBadge,
  ExpiryBadge,
  Fact,
  KitStatusBadge,
  SupplyHeader,
  SupplyTabs
} from '@/components/supplies/SupplyBadges'
import {
  companyTimeZone,
  covers,
  listItems,
  loadSupplySettings,
  nameMaps,
  supplyActivity,
  userNames
} from '@/lib/forgeSupplyAccess'
import { kitChecks, kitContents, loadKit } from '@/lib/forgeSupplyPurchasing'
import type { KitContentState, KitType } from '@/lib/forgeSupplyRules'
import {
  dueState,
  formatDate,
  formatQuantity,
  isUuid,
  KIT_TYPE_LABELS,
  kitContentState,
  kitStatusFor,
  todayIn
} from '@/lib/forgeSupplyRules'
import { supplyPage } from '@/lib/forgeSupplyServer'

import { itemLabel, roomChoices } from '../../purchasingData'

export const metadata: Metadata = { title: 'Kit' }

const CONTENT_LABELS: Record<KitContentState, string> = {
  expired: 'Expired',
  short: 'Short',
  expiring: 'Expiring soon',
  ok: 'OK'
}

/** Port slice 28c: one kit: what should be in it against what is, checks and restocks, and its status. */
const KitPage = async ({ params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params
  const page = await supplyPage()

  if (!isUuid(id)) notFound()
  const kit = await loadKit(page.organizationId, id)

  if (!kit || !covers(page.grant, kit.location_id)) notFound()

  const [contentMap, checks, names, items, settings, activity, timeZone] = await Promise.all([
    kitContents([kit.id]),
    kitChecks(kit.id, 25),
    nameMaps(page.organizationId),
    listItems(page.organizationId),
    loadSupplySettings(page.organizationId),
    supplyActivity(page.organizationId, 'kit', kit.id),
    companyTimeZone(page.organizationId)
  ])

  const contents = contentMap.get(kit.id) || []
  const today = todayIn(timeZone)
  const warning = settings.inspection_warning_days
  const lotTracked = new Set(items.filter(item => item.lot_tracking || item.expiration_tracking).map(item => item.id))
  const canCheck = covers(page.rights.inspect, kit.location_id) || covers(page.rights.stock, kit.location_id)
  const canRestock = covers(page.rights.stock, kit.location_id)
  const canManage = covers(page.rights.manage, kit.location_id)
  const active = kit.status !== 'archived'

  const [users, rooms] = await Promise.all([
    userNames([...checks.map(check => check.checked_by || ''), ...activity.map(row => row.actor_user_id || '')]),
    canRestock && active ? roomChoices(page.organizationId, page.rights.stock, names) : Promise.resolve([])
  ])

  const lines = contents.map(content => ({
    id: content.id,
    label: itemLabel(names, content.item_id, content.variant_id),
    expected_quantity: content.expected_quantity,
    current_quantity: content.current_quantity,
    expires_on: content.expires_on,
    lot_tracking: lotTracked.has(content.item_id)
  }))

  const contentLabel = new Map(lines.map(line => [line.id, line.label]))

  return (
    <div className='flex flex-col gap-6'>
      <SupplyHeader
        title={kit.name}
        description={`${kit.kit_number} · ${KIT_TYPE_LABELS[kit.kit_type as KitType] || kit.kit_type}`}
      >
        <KitStatusBadge status={kitStatusFor(kit.status, contents, today)} />
        {active && canCheck && kit.status !== 'out_of_service' ? (
          <KitCheckDialog kitId={kit.id} lines={lines} today={today} />
        ) : null}
        {active && canRestock && rooms.length ? (
          <KitRestockDialog kitId={kit.id} lines={lines} rooms={rooms} homeRoomId={kit.supply_location_id} />
        ) : null}
        {active && (canManage || canCheck) ? (
          <KitStatusButtons kitId={kit.id} status={kit.status} canArchive={canManage} />
        ) : null}
        {active && canManage ? (
          <Button asChild variant='outline'>
            <Link href={'/supplies/kits/' + kit.id + '/edit'}>Edit</Link>
          </Button>
        ) : null}
      </SupplyHeader>
      <SupplyTabs active='kits' canManage={page.canCatalog} />
      <Card>
        <CardContent className='pt-6'>
          <dl className='grid gap-4 sm:grid-cols-4' data-kit-details>
            <Fact label='Supply room'>{names.rooms.get(kit.supply_location_id)}</Fact>
            <Fact label='Where it is'>{kit.placement}</Fact>
            <Fact label='Location'>{names.locations.get(kit.location_id)}</Fact>
            <Fact label='Checked every'>{kit.check_interval_days ? `${kit.check_interval_days} days` : null}</Fact>
            <Fact label='Last checked'>{formatDate(kit.last_checked_on)}</Fact>
            <Fact label='Next check'>
              {kit.next_check_on ? (
                <DueBadge state={dueState(kit.next_check_on, today, warning)} label={formatDate(kit.next_check_on)} />
              ) : null}
            </Fact>
            <Fact label='Status note'>{kit.status_note}</Fact>
          </dl>
          {kit.notes ? <p className='mt-4 whitespace-pre-wrap text-sm'>{kit.notes}</p> : null}
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle className='text-lg'>Contents</CardTitle>
        </CardHeader>
        <CardContent className='overflow-x-auto p-0'>
          {contents.length ? (
            <table className='w-full text-sm'>
              <thead className='text-textSecondary border-b text-left text-xs uppercase'>
                <tr>
                  <th className='px-3 py-2'>Item</th>
                  <th className='px-3 py-2 text-right'>Should have</th>
                  <th className='px-3 py-2 text-right'>Has</th>
                  <th className='px-3 py-2'>Expires</th>
                  <th className='px-3 py-2'>State</th>
                </tr>
              </thead>
              <tbody>
                {contents.map(content => {
                  const state = kitContentState(content, today, warning)

                  return (
                    <tr
                      key={content.id}
                      className='border-b last:border-0'
                      data-kit-content={contentLabel.get(content.id)}
                      data-content-state={state}
                    >
                      <td className='px-3 py-2'>
                        <Link href={'/supplies/items/' + content.item_id} className='hover:underline'>
                          {contentLabel.get(content.id)}
                        </Link>
                      </td>
                      <td className='px-3 py-2 text-right'>{formatQuantity(content.expected_quantity)}</td>
                      <td className='px-3 py-2 text-right'>{formatQuantity(content.current_quantity)}</td>
                      <td className='px-3 py-2'>{formatDate(content.expires_on)}</td>
                      <td className='px-3 py-2'>
                        {state === 'ok' ? (
                          <span className='text-textSecondary'>OK</span>
                        ) : state === 'short' ? (
                          <ExpiryBadge
                            state='expiring'
                            label={`Short ${formatQuantity(content.expected_quantity - content.current_quantity)}`}
                          />
                        ) : (
                          <ExpiryBadge state={state} label={CONTENT_LABELS[state]} />
                        )}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          ) : (
            <p className='text-textSecondary p-4 text-sm'>No contents listed.</p>
          )}
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle className='text-lg'>Checks and restocks</CardTitle>
        </CardHeader>
        <CardContent className='flex flex-col gap-3'>
          {checks.length ? (
            checks.map(check => (
              <div key={check.id} className='rounded-md border p-3 text-sm' data-kit-check={check.kind}>
                <p className='font-medium'>
                  {check.kind === 'check' ? 'Checked' : 'Restocked'} {formatDate(check.checked_on)}
                  {check.checked_by ? ` · ${users.get(check.checked_by) || 'someone'}` : ''}
                  {check.kind === 'restock' && check.supply_location_id
                    ? ` · from ${names.rooms.get(check.supply_location_id) || 'a supply room'}`
                    : ''}
                  <span className='ml-2'>
                    <KitStatusBadge status={check.status_after} />
                  </span>
                </p>
                <ul className='text-textSecondary mt-1'>
                  {check.lines.map((line, index) =>
                    check.kind === 'check' ? (
                      <li key={index}>
                        {contentLabel.get(line.content_id) || itemLabel(names, line.item_id, line.variant_id)}: found{' '}
                        {formatQuantity(Number(line.found))} of {formatQuantity(Number(line.expected))}
                      </li>
                    ) : (
                      <li key={index}>
                        {contentLabel.get(line.content_id) || itemLabel(names, line.item_id, line.variant_id)}: added{' '}
                        {formatQuantity(Number(line.quantity))}
                        {line.expires_on ? `, expires ${formatDate(line.expires_on)}` : ''}
                      </li>
                    )
                  )}
                </ul>
                {check.notes ? <p className='mt-1'>{check.notes}</p> : null}
              </div>
            ))
          ) : (
            <p className='text-textSecondary text-sm'>Not checked yet.</p>
          )}
        </CardContent>
      </Card>
      <ActivityCard rows={activity} users={users} timeZone={timeZone} />
    </div>
  )
}

export default KitPage
