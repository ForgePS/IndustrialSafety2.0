import type { Metadata } from 'next'
import Link from 'next/link'
import { Card, CardContent, CardHeader, CardTitle } from '@repo/ui/components/ui/card'

import { StartCountForm } from '@/components/supplies/CountForms'
import { CountStatusBadge, FilterLinks, SupplyHeader, SupplyTabs } from '@/components/supplies/SupplyBadges'
import { listCategories, loadSupplySettings, nameMaps, userNames } from '@/lib/forgeSupplyAccess'
import { countLines, listCounts } from '@/lib/forgeSupplyPurchasing'
import type { CountStatus, CountType } from '@/lib/forgeSupplyRules'
import {
  COUNT_STATUS_LABELS,
  COUNT_STATUSES,
  COUNT_TYPE_LABELS,
  countProgress,
  formatDate
} from '@/lib/forgeSupplyRules'
import { supplyPage } from '@/lib/forgeSupplyServer'

import { roomChoices } from '../purchasingData'

export const metadata: Metadata = { title: 'Counts' }

const OPEN = ['in_progress', 'submitted']

/** Port slice 28c: cycle and full counts of supply rooms: start one, and the counts under way or waiting for approval. */
const CountsPage = async ({
  searchParams
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) => {
  const params = await searchParams
  const page = await supplyPage()
  const status = COUNT_STATUSES.includes(params.status as CountStatus) ? (params.status as CountStatus) : null
  const all = params.status === 'all'

  const [counts, names, settings, categories] = await Promise.all([
    listCounts(page.organizationId, page.grant, status ? { statuses: [status] } : all ? {} : { statuses: OPEN }),
    nameMaps(page.organizationId),
    loadSupplySettings(page.organizationId),
    listCategories(page.organizationId)
  ])

  const [lines, users, rooms] = await Promise.all([
    countLines(counts.map(count => count.id)),
    userNames(counts.map(count => count.started_by || '')),
    page.rights.stock ? roomChoices(page.organizationId, page.rights.stock, names) : Promise.resolve([])
  ])

  const categoryName = new Map(categories.map(category => [category.id, category.name]))

  return (
    <div className='flex flex-col gap-6'>
      <SupplyHeader
        title='Counts'
        description='Count what is on the shelf; differences adjust stock once the count is posted.'
      />
      <SupplyTabs active='counts' canManage={page.canCatalog} />
      {rooms.length ? (
        <Card>
          <CardHeader>
            <CardTitle className='text-lg'>Start a count</CardTitle>
          </CardHeader>
          <CardContent>
            <StartCountForm
              rooms={rooms}
              categories={categories.map(category => ({ id: category.id, name: category.name }))}
              blindDefault={settings.blind_counts}
            />
          </CardContent>
        </Card>
      ) : null}
      <FilterLinks
        name='count'
        active={all ? 'all' : status || 'open'}
        links={[
          { key: 'open', label: 'Open', href: '/supplies/counts' },
          ...COUNT_STATUSES.map(key => ({
            key,
            label: COUNT_STATUS_LABELS[key],
            href: '/supplies/counts?status=' + key
          })),
          { key: 'all', label: 'All', href: '/supplies/counts?status=all' }
        ]}
      />
      <Card>
        <CardContent className='overflow-x-auto p-0'>
          {counts.length ? (
            <table className='w-full text-sm'>
              <thead className='text-textSecondary border-b text-left text-xs uppercase'>
                <tr>
                  <th className='px-3 py-2'>Count</th>
                  <th className='px-3 py-2'>Supply room</th>
                  <th className='px-3 py-2'>Kind</th>
                  <th className='px-3 py-2'>Started</th>
                  <th className='px-3 py-2'>Progress</th>
                  <th className='px-3 py-2'>Status</th>
                </tr>
              </thead>
              <tbody>
                {counts.map(count => {
                  const progress = countProgress(lines.get(count.id) || [])

                  return (
                    <tr key={count.id} className='border-b last:border-0' data-count-row={count.count_number}>
                      <td className='px-3 py-2'>
                        <Link href={'/supplies/counts/' + count.id} className='font-medium hover:underline'>
                          {count.count_number}
                        </Link>
                      </td>
                      <td className='px-3 py-2'>{names.rooms.get(count.supply_location_id)}</td>
                      <td className='px-3 py-2'>
                        {COUNT_TYPE_LABELS[count.count_type as CountType] || count.count_type}
                        {count.category_id ? (
                          <span className='text-textSecondary block text-xs'>
                            {categoryName.get(count.category_id)}
                          </span>
                        ) : null}
                        {count.blind ? <span className='text-textSecondary block text-xs'>Blind</span> : null}
                      </td>
                      <td className='px-3 py-2'>
                        {formatDate(count.started_at)}
                        <span className='text-textSecondary block text-xs'>{users.get(count.started_by || '')}</span>
                      </td>
                      <td className='px-3 py-2'>
                        {progress.counted} of {progress.total}
                        {progress.differences && !(count.blind && count.status === 'in_progress') ? (
                          <span className='text-textSecondary block text-xs'>{progress.differences} different</span>
                        ) : null}
                      </td>
                      <td className='px-3 py-2'>
                        <CountStatusBadge status={count.status} />
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          ) : (
            <p className='text-textSecondary p-4 text-sm'>No counts here.</p>
          )}
        </CardContent>
      </Card>
    </div>
  )
}

export default CountsPage
