import type { Metadata } from 'next'
import Link from 'next/link'
import { Button } from '@repo/ui/components/ui/button'
import { Card, CardContent } from '@repo/ui/components/ui/card'

import { FilterLinks, RecallStatusBadge, SupplyHeader, SupplyTabs } from '@/components/supplies/SupplyBadges'
import { nameMaps } from '@/lib/forgeSupplyAccess'
import { listRecalls, recallMatches } from '@/lib/forgeSupplyPurchasing'
import { formatDate } from '@/lib/forgeSupplyRules'
import { supplyPage } from '@/lib/forgeSupplyServer'

export const metadata: Metadata = { title: 'Recalls' }

/** Quarantined is settled: the recall can close with units held for the vendor. */
const UNRESOLVED = ['open']

/** Port slice 28c: manufacturer recalls, and how much of what each found at the person's locations is still to deal with. */
const RecallsPage = async ({
  searchParams
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) => {
  const params = await searchParams
  const page = await supplyPage()
  const closed = params.status === 'closed'

  const [recalls, names] = await Promise.all([
    listRecalls(page.organizationId, { status: closed ? 'closed' : 'open' }),
    nameMaps(page.organizationId)
  ])

  const matches = await recallMatches(
    recalls.map(recall => recall.id),
    page.grant
  )

  return (
    <div className='flex flex-col gap-6'>
      <SupplyHeader
        title='Recalls'
        description='Find recalled lots and units in stock and with people, quarantine them and track them to the end.'
      >
        {page.rights.manage ? (
          <Button asChild>
            <Link href='/supplies/recalls/new'>New recall</Link>
          </Button>
        ) : null}
      </SupplyHeader>
      <SupplyTabs active='recalls' canManage={page.canCatalog} />
      <FilterLinks
        name='recalls'
        active={closed ? 'closed' : 'open'}
        links={[
          { key: 'open', label: 'Open', href: '/supplies/recalls' },
          { key: 'closed', label: 'Closed', href: '/supplies/recalls?status=closed' }
        ]}
      />
      <Card>
        <CardContent className='overflow-x-auto p-0'>
          {recalls.length ? (
            <table className='w-full text-sm'>
              <thead className='text-textSecondary border-b text-left text-xs uppercase'>
                <tr>
                  <th className='px-3 py-2'>Recall</th>
                  <th className='px-3 py-2'>Item</th>
                  <th className='px-3 py-2'>Notice</th>
                  <th className='px-3 py-2'>Found here</th>
                  <th className='px-3 py-2'>Status</th>
                </tr>
              </thead>
              <tbody>
                {recalls.map(recall => {
                  const found = matches.get(recall.id) || []
                  const open = found.filter(match => UNRESOLVED.includes(match.status)).length

                  return (
                    <tr key={recall.id} className='border-b last:border-0' data-recall-row={recall.recall_number}>
                      <td className='px-3 py-2'>
                        <Link href={'/supplies/recalls/' + recall.id} className='font-medium hover:underline'>
                          {recall.title}
                        </Link>
                        <span className='text-textSecondary block text-xs'>
                          {recall.recall_number}
                          {recall.manufacturer ? ` · ${recall.manufacturer}` : ''}
                        </span>
                      </td>
                      <td className='px-3 py-2'>{names.items.get(recall.item_id)?.name}</td>
                      <td className='px-3 py-2'>{formatDate(recall.notice_date || recall.created_at)}</td>
                      <td className='px-3 py-2'>
                        {found.length ? `${found.length} records` : 'Nothing'}
                        {open ? (
                          <span className='text-destructive block text-xs'>{open} still to deal with</span>
                        ) : null}
                      </td>
                      <td className='px-3 py-2'>
                        <RecallStatusBadge status={recall.status} />
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          ) : (
            <p className='text-textSecondary p-4 text-sm'>{closed ? 'No closed recalls.' : 'No open recalls.'}</p>
          )}
        </CardContent>
      </Card>
    </div>
  )
}

export default RecallsPage
