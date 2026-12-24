import type { ReactNode } from 'react'

import Link from 'next/link'
import { Button } from '@repo/ui/components/ui/button'
import { Card, CardContent } from '@repo/ui/components/ui/card'
import { Input } from '@repo/ui/components/ui/input'

import { formatDate } from '@/components/permits/format'
import type { LegacyGrant, LegacyModule } from '@/lib/forgeLegacyRecords'
import { LEGACY_PAGE_SIZE, legacyPerson, legacyPlace, legacyRecordsPath, listLegacyRecords } from '@/lib/forgeLegacyRecords'

/** Port slice 44: a module's 1.0 records, searchable and read-only. */
const LegacyRecordsList = async ({
  module,
  organizationId,
  grant,
  searchParams,
  tabs
}: {
  module: LegacyModule
  organizationId: string
  grant: LegacyGrant
  searchParams: Record<string, string | string[] | undefined>
  tabs: ReactNode
}) => {
  const search = typeof searchParams.q === 'string' ? searchParams.q.trim().slice(0, 200) : ''
  const { records, total, page } = await listLegacyRecords({ organizationId, module, grant, search, page: Math.trunc(Number(searchParams.page)) || 1 })
  const pages = Math.ceil(total / LEGACY_PAGE_SIZE)
  const href = (to: number) => legacyRecordsPath(module) + '?' + new URLSearchParams({ ...(search ? { q: search } : {}), page: String(to) })

  return (
    <div className='flex flex-col gap-6'>
      <div>
        <h1 className='text-textPrimary text-3xl font-bold'>Records from 1.0</h1>
        <p className='text-textSecondary mt-2'>What this module held in Forge 1.0, to read. These records can&apos;t be changed, and 2.0&apos;s checks and reminders don&apos;t use them.</p>
      </div>
      {tabs}
      <form className='flex flex-wrap gap-2' role='search'>
        <Input name='q' defaultValue={search} aria-label='Search records' placeholder='Search records' className='max-w-md' />
        <Button type='submit' variant='outline'>
          Search
        </Button>
      </form>
      <Card>
        <CardContent className='flex flex-col gap-3 pt-6'>
          <p className='text-textSecondary text-sm' data-legacy-total={total}>
            {total ? `${total.toLocaleString('en-US')} ${total === 1 ? 'record' : 'records'}` : search ? 'No records match.' : 'No records from Forge 1.0.'}
          </p>
          <ul className='flex flex-col divide-y'>
            {records.map(record => (
              <li key={record.id} className='flex flex-col gap-1 py-3 text-sm' data-legacy-record={record.title}>
                <Link href={legacyRecordsPath(module, record.id)} className='text-primary font-medium break-words hover:underline'>
                  {record.title}
                </Link>
                <span className='text-textSecondary break-words'>
                  {[record.category, record.status && `Status in 1.0: ${record.status}`, legacyPlace(record), legacyPerson(record), formatDate(record.record_date || record.created_at)].filter(Boolean).join(' · ')}
                </span>
              </li>
            ))}
          </ul>
          {pages > 1 ? (
            <nav className='flex items-center gap-4 text-sm' aria-label='Pages'>
              {page > 1 ? (
                <Link href={href(page - 1)} className='text-primary hover:underline'>
                  Previous
                </Link>
              ) : null}
              <span>
                Page {page} of {pages}
              </span>
              {page < pages ? (
                <Link href={href(page + 1)} className='text-primary hover:underline'>
                  Next
                </Link>
              ) : null}
            </nav>
          ) : null}
        </CardContent>
      </Card>
    </div>
  )
}

export default LegacyRecordsList
