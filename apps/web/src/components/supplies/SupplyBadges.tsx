import Link from 'next/link'
import { Badge } from '@repo/ui/components/ui/badge'

import type { ExpiryState, RequestPriority, RequestStatus, SerialStatus, StockState } from '@/lib/forgeSupplyRules'
import {
  EXPIRY_STATE_LABELS,
  REQUEST_LINE_STATUS_LABELS,
  REQUEST_PRIORITY_LABELS,
  REQUEST_STATUS_LABELS,
  SERIAL_STATUS_LABELS,
  STOCK_STATE_LABELS
} from '@/lib/forgeSupplyRules'

/** Port slice 28: tabs and badges for the Safety Supplies section. */
const TABS = [
  { key: 'overview', label: 'Overview', href: '/supplies' },
  { key: 'items', label: 'Items', href: '/supplies/items' },
  { key: 'rooms', label: 'Supply rooms', href: '/supplies/rooms' },
  { key: 'requests', label: 'Requests', href: '/supplies/requests' },
  { key: 'issues', label: 'Issues', href: '/supplies/issues' },
  { key: 'assignments', label: 'PPE assigned', href: '/supplies/assignments' },
  { key: 'movements', label: 'Movements', href: '/supplies/movements' },
  { key: 'stations', label: 'Request stations', href: '/supplies/stations' },
  { key: 'settings', label: 'Settings', href: '/supplies/settings', manage: true }
]

export const SupplyTabs = ({ active, canManage }: { active: string; canManage: boolean }) => (
  <nav aria-label='Safety Supplies' className='flex flex-wrap gap-1 border-b print:hidden'>
    {TABS.filter(tab => !tab.manage || canManage).map(tab => (
      <Link
        key={tab.key}
        href={tab.href}
        aria-current={active === tab.key ? 'page' : undefined}
        className={
          '-mb-px border-b-2 px-3 py-2 text-sm font-medium ' +
          (active === tab.key
            ? 'border-primary text-primary'
            : 'text-textSecondary hover:text-textPrimary border-transparent')
        }
      >
        {tab.label}
      </Link>
    ))}
  </nav>
)

const AMBER = 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-200'

const STOCK_CLASSES: Record<StockState, string> = {
  out: 'bg-destructive text-destructive-foreground',
  low: AMBER,
  ok: 'bg-success/20 text-success'
}

export const StockStateBadge = ({ state }: { state: StockState }) => (
  <Badge size='sm' className={STOCK_CLASSES[state]} data-stock-state={state}>
    {STOCK_STATE_LABELS[state]}
  </Badge>
)

const EXPIRY_CLASSES: Record<ExpiryState, string> = {
  expired: 'bg-destructive text-destructive-foreground',
  expiring: AMBER,
  ok: 'bg-success/20 text-success',
  none: 'bg-muted text-textSecondary'
}

export const ExpiryBadge = ({ state, label }: { state: ExpiryState; label?: string }) => (
  <Badge size='sm' className={EXPIRY_CLASSES[state]} data-expiry-state={state}>
    {label || EXPIRY_STATE_LABELS[state]}
  </Badge>
)

const UNIT_CLASSES: Record<SerialStatus, string> = {
  available: 'bg-success/20 text-success',
  issued: 'bg-primary/15 text-primary',
  assigned: 'bg-primary/15 text-primary',
  out_of_service: 'bg-destructive text-destructive-foreground',
  lost: AMBER,
  retired: 'bg-muted text-textSecondary'
}

export const UnitStatusBadge = ({ status }: { status: string }) => (
  <Badge size='sm' className={UNIT_CLASSES[status as SerialStatus] || 'bg-muted'} data-unit-status={status}>
    {SERIAL_STATUS_LABELS[status as SerialStatus] || status}
  </Badge>
)

export const QuarantineBadge = () => (
  <Badge size='sm' className='bg-destructive text-destructive-foreground' data-lot-quarantined>
    Quarantined
  </Badge>
)

/** A page heading with an optional action on the right. */
export const SupplyHeader = ({
  title,
  description,
  children
}: {
  title: string
  description?: string
  children?: React.ReactNode
}) => (
  <div className='flex flex-wrap items-start justify-between gap-3'>
    <div>
      <h1 className='text-textPrimary text-3xl font-bold'>{title}</h1>
      {description ? <p className='text-textSecondary mt-2'>{description}</p> : null}
    </div>
    {children ? <div className='flex flex-wrap gap-2 print:hidden'>{children}</div> : null}
  </div>
)

// Port slice 28b: requests

const REQUEST_CLASSES: Record<RequestStatus, string> = {
  submitted: AMBER,
  in_review: AMBER,
  backordered: AMBER,
  approved: 'bg-primary/15 text-primary',
  ready: 'bg-primary/15 text-primary',
  partially_fulfilled: 'bg-primary/15 text-primary',
  fulfilled: 'bg-success/20 text-success',
  denied: 'bg-destructive text-destructive-foreground',
  cancelled: 'bg-muted text-textSecondary'
}

export const RequestStatusBadge = ({ status }: { status: string }) => (
  <Badge size='sm' className={REQUEST_CLASSES[status as RequestStatus] || 'bg-muted'} data-request-status={status}>
    {REQUEST_STATUS_LABELS[status as RequestStatus] || status}
  </Badge>
)

export const RequestLineStatusBadge = ({ status }: { status: string }) => (
  <Badge
    size='sm'
    className={REQUEST_CLASSES[(status === 'pending' ? 'submitted' : status) as RequestStatus] || 'bg-muted'}
    data-line-status={status}
  >
    {REQUEST_LINE_STATUS_LABELS[status] || status}
  </Badge>
)

export const PriorityBadge = ({ priority }: { priority: string }) =>
  priority === 'routine' ? null : (
    <Badge
      size='sm'
      className={priority === 'urgent' ? 'bg-destructive text-destructive-foreground' : AMBER}
      data-priority={priority}
    >
      {REQUEST_PRIORITY_LABELS[priority as RequestPriority] || priority}
    </Badge>
  )
