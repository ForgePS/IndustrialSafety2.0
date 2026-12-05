import type { ReactNode } from 'react'

import Link from 'next/link'
import { TbToolsKitchen2 } from 'react-icons/tb'
import { Card, CardContent } from '@repo/ui/components/ui/card'

import EmergencyTabs from '@/components/emergency/EmergencyTabs'

/** Slice 16: shared layout pieces for the Food Safety pages. */

export const foodTabs = (rights: { settings: boolean }) => [
  { key: 'overview', label: 'Overview', href: '/food-safety' },
  { key: 'plans', label: 'Plans', href: '/food-safety/plans' },
  { key: 'monitoring', label: 'Monitoring', href: '/food-safety/monitoring' },
  { key: 'deviations', label: 'Deviations', href: '/food-safety/deviations' },
  { key: 'lots', label: 'Lots & trace', href: '/food-safety/lots' },
  { key: 'programs', label: 'Programs', href: '/food-safety/programs' },
  { key: 'suppliers', label: 'Suppliers & products', href: '/food-safety/suppliers' },
  { key: 'changes', label: 'Change control', href: '/food-safety/changes' },
  ...(rights.settings ? [{ key: 'settings', label: 'Settings', href: '/food-safety/settings' }] : [])
]

export const FoodHeader = ({
  title,
  description,
  current,
  rights,
  actions
}: {
  title: string
  description?: string
  current: string
  rights: { settings: boolean }
  actions?: ReactNode
}) => (
  <>
    <div className='flex flex-wrap items-start justify-between gap-4'>
      <div>
        <h1 className='text-textPrimary flex items-center gap-3 text-3xl font-bold'>
          <TbToolsKitchen2 className='text-primary shrink-0' aria-hidden />
          {title}
        </h1>
        {description ? <p className='text-textSecondary mt-2 max-w-3xl'>{description}</p> : null}
      </div>
      {actions ? <div className='flex flex-wrap gap-2'>{actions}</div> : null}
    </div>
    <EmergencyTabs tabs={foodTabs(rights)} current={current} label='Food Safety' />
  </>
)

export const Section = ({
  title,
  children,
  actions,
  name,
  id
}: {
  title: string
  children: ReactNode
  actions?: ReactNode
  name?: string
  id?: string
}) => (
  <Card data-section={name} id={id} className={id ? 'scroll-mt-4' : undefined}>
    <CardContent className='flex flex-col gap-4 p-5'>
      <div className='flex flex-wrap items-center justify-between gap-2'>
        <h2 className='text-textPrimary text-lg font-semibold'>{title}</h2>
        {actions}
      </div>
      {children}
    </CardContent>
  </Card>
)

const TONES: Record<string, string> = {
  good: 'bg-success/10 text-success',
  warn: 'bg-warning/10 text-warning',
  bad: 'bg-error/10 text-error',
  info: 'bg-primary/10 text-primary',
  muted: 'bg-textSecondary/10 text-textSecondary'
}

const STATUS_TONE: Record<string, string> = {
  approved: 'good',
  released: 'good',
  closed: 'good',
  verified: 'good',
  negative: 'good',
  ok: 'good',
  scheduled: 'good',
  conditional: 'warn',
  in_review: 'info',
  submitted: 'info',
  corrected: 'info',
  implemented: 'info',
  pending: 'muted',
  draft: 'muted',
  never: 'warn',
  due_soon: 'warn',
  on_hold: 'bad',
  open: 'bad',
  overdue: 'bad',
  positive: 'bad',
  rejected: 'bad',
  suspended: 'bad',
  disapproved: 'bad',
  destroyed: 'muted',
  superseded: 'muted',
  retired: 'muted',
  voided: 'muted',
  canceled: 'muted'
}

export const Pill = ({ status, label, tone }: { status?: string; label: string; tone?: string }) => (
  <span
    className={
      'inline-flex rounded-full px-2 py-0.5 text-xs font-semibold whitespace-nowrap ' +
      TONES[tone || STATUS_TONE[status || ''] || 'muted']
    }
    data-status={status}
  >
    {label}
  </span>
)

export const Empty = ({ children }: { children: ReactNode }) => <p className='text-textSecondary text-sm'>{children}</p>

export const Table = ({ head, children, name }: { head: string[]; children: ReactNode; name?: string }) => (
  <div className='overflow-x-auto'>
    <table className='w-full border-collapse text-sm' data-table={name}>
      <thead>
        <tr className='border-b text-left'>
          {head.map(item => (
            <th key={item} className='px-3 py-2 font-semibold'>
              {item}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>{children}</tbody>
    </table>
  </div>
)

export const Td = ({ children, className = '' }: { children?: ReactNode; className?: string }) => (
  <td className={'px-3 py-2 align-top ' + className}>{children}</td>
)

export const RecordLink = ({ href, children }: { href: string; children: ReactNode }) => (
  <Link href={href} className='text-primary font-medium hover:underline'>
    {children}
  </Link>
)

export const Facts = ({ items }: { items: [string, ReactNode][] }) => (
  <dl className='grid gap-x-6 gap-y-2 text-sm md:grid-cols-3'>
    {items.map(([label, value]) => (
      <div key={label}>
        <dt className='text-textSecondary text-xs'>{label}</dt>
        <dd className='font-medium whitespace-pre-wrap'>{value ?? '—'}</dd>
      </div>
    ))}
  </dl>
)

export const fmtDate = (value: string | null | undefined) =>
  value
    ? new Date(value.length === 10 ? value + 'T12:00:00Z' : value).toLocaleDateString('en-US', {
        year: 'numeric',
        month: 'short',
        day: 'numeric'
      })
    : '—'

/** A time in the company's time zone (organizations.timezone; America/Chicago is the platform default). */
export const fmtTime = (value: string | null | undefined, timeZone = 'America/Chicago') =>
  value
    ? new Date(value).toLocaleString('en-US', {
        month: 'short',
        day: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
        timeZone,
        timeZoneName: 'short'
      })
    : '—'

export const ActivityList = ({
  items,
  timeZone
}: {
  items: { id: string; message: string; actor: string; created_at: string }[]
  timeZone?: string
}) =>
  items.length ? (
    <ol className='flex flex-col gap-2 text-sm' data-activity>
      {items.map(item => (
        <li key={item.id} className='border-l-2 pl-3'>
          <span className='text-textSecondary text-xs'>
            {fmtTime(item.created_at, timeZone)} · {item.actor}
          </span>
          <p>{item.message}</p>
        </li>
      ))}
    </ol>
  ) : (
    <Empty>No activity yet.</Empty>
  )
