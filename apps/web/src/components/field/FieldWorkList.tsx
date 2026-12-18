import Link from 'next/link'
import { TbChevronRight } from 'react-icons/tb'

import { workBucket, WORK_KIND_LABELS, type WorkItem } from '@/lib/forgeFieldRules'

const formatDay = (iso: string) => new Date(`${iso}T12:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })

const dueLabel = (item: WorkItem, todayIso: string) => {
  if (!item.due) return null

  switch (workBucket(item, todayIso)) {
    case 'overdue':
      return { text: `Overdue · ${formatDay(item.due)}`, tone: 'text-red-600' }
    case 'today':
      return { text: 'Due today', tone: 'text-amber-600' }
    default:
      return { text: `Due ${formatDay(item.due)}`, tone: 'text-textSecondary' }
  }
}

/** Field slice F1: one row per piece of work, the whole row a large tap target. */
const FieldWorkList = ({ items, todayIso, showLocation = false }: { items: WorkItem[]; todayIso: string; showLocation?: boolean }) => (
  <ul className='bg-backgroundPaper divide-divider border-divider divide-y overflow-hidden rounded-lg border'>
    {items.map(item => {
      const due = dueLabel(item, todayIso)

      return (
        <li key={`${item.kind}:${item.id}`} data-work-item={item.kind}>
          <Link href={item.href} className='hover:bg-actionHover flex min-h-16 items-center gap-3 px-4 py-3'>
            <div className='min-w-0 flex-1'>
              <p className='text-textSecondary text-[11px] font-semibold uppercase tracking-wide'>{WORK_KIND_LABELS[item.kind]}</p>
              <p className='text-textPrimary truncate font-semibold'>{item.title}</p>
              <p className='text-textSecondary truncate text-sm'>
                {due ? <span className={'font-semibold ' + due.tone}>{due.text}</span> : null}
                {[due ? '' : null, item.detail, showLocation ? item.locationName : null].filter(part => part !== null && part !== undefined).join(' · ')}
              </p>
            </div>
            <TbChevronRight className='text-textSecondary shrink-0 text-xl' aria-hidden />
          </Link>
        </li>
      )
    })}
  </ul>
)

export default FieldWorkList
