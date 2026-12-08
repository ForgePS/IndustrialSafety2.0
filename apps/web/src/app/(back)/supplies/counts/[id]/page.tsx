import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { Card, CardContent } from '@repo/ui/components/ui/card'

import { ActivityCard } from '@/components/supplies/ActivityCard'
import { CountReviewButtons, CountSheet } from '@/components/supplies/CountForms'
import { CountStatusBadge, Fact, SupplyHeader, SupplyTabs } from '@/components/supplies/SupplyBadges'
import {
  companyTimeZone,
  covers,
  listCategories,
  loadSupplySettings,
  nameMaps,
  supplyActivity,
  unitAndLotLabels,
  userNames
} from '@/lib/forgeSupplyAccess'
import { countLines, loadCount } from '@/lib/forgeSupplyPurchasing'
import type { CountType } from '@/lib/forgeSupplyRules'
import { COUNT_TYPE_LABELS, countAllows, countProgress, formatDate, isUuid } from '@/lib/forgeSupplyRules'
import { supplyPage } from '@/lib/forgeSupplyServer'

import { itemLabel } from '../../purchasingData'

export const metadata: Metadata = { title: 'Count' }

/** Port slice 28c: one count: the sheet to fill in while counting, then the differences for whoever approves it. */
const CountPage = async ({ params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params
  const page = await supplyPage()

  if (!isUuid(id)) notFound()
  const count = await loadCount(page.organizationId, id)

  if (!count || !covers(page.grant, count.location_id)) notFound()

  const [lineMap, names, settings, categories, activity, timeZone] = await Promise.all([
    countLines([count.id]),
    nameMaps(page.organizationId),
    loadSupplySettings(page.organizationId),
    listCategories(page.organizationId),
    supplyActivity(page.organizationId, 'count', count.id),
    companyTimeZone(page.organizationId)
  ])

  const lines = lineMap.get(count.id) || []

  const [labels, users] = await Promise.all([
    unitAndLotLabels(page.organizationId, [], lines.map(line => line.lot_id || '').filter(Boolean)),
    userNames(
      [count.started_by, count.submitted_by, count.approved_by, ...activity.map(row => row.actor_user_id)].filter(
        Boolean
      ) as string[]
    )
  ])

  const canStock = covers(page.rights.stock, count.location_id)
  const canApprove = covers(page.rights.manage, count.location_id)
  const progress = countProgress(lines)

  // A blind count under way keeps what is expected, and so how many lines differ, on the server.
  const hidden = count.blind && count.status === 'in_progress'

  return (
    <div className='flex flex-col gap-6'>
      <SupplyHeader
        title={count.count_number}
        description={`${COUNT_TYPE_LABELS[count.count_type as CountType] || 'Count'} of ${names.rooms.get(count.supply_location_id) || 'a supply room'}`}
      >
        <CountStatusBadge status={count.status} />
        <CountReviewButtons
          countId={count.id}
          status={count.status}
          canApprove={canApprove}
          canCancel={canStock || canApprove}
        />
      </SupplyHeader>
      <SupplyTabs active='counts' canManage={page.canCatalog} />
      <Card>
        <CardContent className='pt-6'>
          <dl className='grid gap-4 sm:grid-cols-4' data-count-details>
            <Fact label='Started'>{`${formatDate(count.started_at)}${count.started_by ? ' by ' + (users.get(count.started_by) || 'someone') : ''}`}</Fact>
            <Fact label='Category'>
              {count.category_id ? categories.find(category => category.id === count.category_id)?.name : 'Everything'}
            </Fact>
            <Fact label='Blind'>{count.blind ? 'Yes, expected quantities are hidden while counting' : null}</Fact>
            <Fact label='Progress'>{`${progress.counted} of ${progress.total} counted${!hidden && progress.differences ? `, ${progress.differences} different` : ''}`}</Fact>
            <Fact label='Submitted'>
              {count.submitted_at
                ? `${formatDate(count.submitted_at)} by ${users.get(count.submitted_by || '') || 'someone'}`
                : null}
            </Fact>
            <Fact label='Completed'>
              {count.completed_at
                ? `${formatDate(count.completed_at)}${count.approved_by ? ' · approved by ' + (users.get(count.approved_by) || 'someone') : ''}`
                : null}
            </Fact>
            <Fact label='Cancelled'>
              {count.cancelled_at
                ? `${formatDate(count.cancelled_at)}${count.cancel_reason ? ': ' + count.cancel_reason : ''}`
                : null}
            </Fact>
          </dl>
          {count.note ? <p className='mt-4 whitespace-pre-wrap text-sm'>{count.note}</p> : null}
          {count.review_note ? <p className='text-textSecondary mt-2 text-sm'>Review: {count.review_note}</p> : null}
        </CardContent>
      </Card>
      <Card>
        <CardContent className='pt-6'>
          <CountSheet
            countId={count.id}
            lines={lines.map(line => ({
              id: line.id,
              label: itemLabel(names, line.item_id, line.variant_id),
              lot: line.lot_id ? labels.lots.get(line.lot_id) || null : null,
              unit_of_measure: names.items.get(line.item_id)?.unit_of_measure || '',
              expected: hidden ? null : line.expected,
              counted: line.counted,
              note: line.note
            }))}
            blind={hidden}
            editable={canStock && countAllows(count.status, 'record')}
            needsApproval={settings.require_count_approval}
          />
        </CardContent>
      </Card>
      <ActivityCard rows={activity} users={users} timeZone={timeZone} />
    </div>
  )
}

export default CountPage
