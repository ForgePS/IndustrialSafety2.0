import type { Metadata } from 'next'
import Link from 'next/link'

import FieldWorkList from '@/components/field/FieldWorkList'
import { fieldPage, loadMyWork } from '@/lib/forgeField'
import { groupWork, matchesFieldLocation, WORK_BUCKETS, WORK_KIND_LABELS, type WorkKind } from '@/lib/forgeFieldRules'

export const metadata: Metadata = { title: 'My Work' }

/**
 * Field slice F1: My Work. Everything assigned to the person or waiting on them, across modules, by when it's due.
 * Each row opens the record's page (a Field screen once its slice is built; the full site until then).
 */
const FieldWork = async ({ searchParams }: { searchParams: Promise<{ kind?: string }> }) => {
  const session = await fieldPage()
  const { kind } = await searchParams
  const work = await loadMyWork(session)
  const atLocation = work.items.filter(item => matchesFieldLocation(item, session.locationId))
  const kinds = (Object.keys(WORK_KIND_LABELS) as WorkKind[]).filter(key => atLocation.some(item => item.kind === key))
  const filter = kinds.includes(kind as WorkKind) ? (kind as WorkKind) : null
  const items = filter ? atLocation.filter(item => item.kind === filter) : atLocation
  const groups = groupWork(items, session.todayIso)

  const chip = (active: boolean) =>
    'inline-flex min-h-10 items-center whitespace-nowrap rounded-full border px-3 text-sm font-semibold ' +
    (active ? 'border-primary bg-primary text-white' : 'bg-backgroundPaper border-divider text-textPrimary')

  return (
    <div className='flex flex-col gap-5'>
      <div>
        <h1 className='text-textPrimary text-2xl font-extrabold'>My Work</h1>
        <p className='text-textSecondary text-sm'>Assigned to you or waiting on you{session.locationId ? ', at this location and anywhere' : ''}.</p>
      </div>

      {kinds.length > 1 ? (
        <nav aria-label='Filter my work' className='-mx-4 flex gap-2 overflow-x-auto px-4 pb-1'>
          <Link href='/field/work' className={chip(!filter)} aria-current={!filter ? 'true' : undefined}>
            All ({atLocation.length})
          </Link>
          {kinds.map(key => (
            <Link key={key} href={`/field/work?kind=${key}`} className={chip(filter === key)} aria-current={filter === key ? 'true' : undefined}>
              {WORK_KIND_LABELS[key]} ({atLocation.filter(item => item.kind === key).length})
            </Link>
          ))}
        </nav>
      ) : null}

      {items.length ? (
        WORK_BUCKETS.filter(bucket => groups[bucket.key].length).map(bucket => (
          <section key={bucket.key} aria-labelledby={`work-${bucket.key}`} data-work-bucket={bucket.key}>
            <h2 id={`work-${bucket.key}`} className={'mb-2 text-sm font-bold uppercase tracking-wide ' + (bucket.key === 'overdue' ? 'text-red-600' : 'text-textSecondary')}>
              {bucket.label} ({groups[bucket.key].length})
            </h2>
            <FieldWorkList items={groups[bucket.key]} todayIso={session.todayIso} showLocation={!session.locationId && session.locations.length > 1} />
          </section>
        ))
      ) : (
        <p className='bg-backgroundPaper border-divider text-textSecondary rounded-lg border p-6 text-center' data-testid='field-work-empty'>
          You&apos;re all caught up.
        </p>
      )}

      {work.failed.length ? (
        <p role='status' className='text-textSecondary text-xs'>
          Some work couldn&apos;t be loaded ({work.failed.join(', ')}). Try again shortly, or open the full site.
        </p>
      ) : null}
    </div>
  )
}

export default FieldWork
