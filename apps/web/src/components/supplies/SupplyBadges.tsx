import Link from 'next/link'
import { Badge } from '@repo/ui/components/ui/badge'

import type {
  CountStatus,
  DueState,
  ExpiryState,
  KitStatus,
  PoStatus,
  PrStatus,
  RequestPriority,
  RequestStatus,
  SerialStatus,
  StockState
} from '@/lib/forgeSupplyRules'
import {
  COUNT_STATUS_LABELS,
  DUE_STATE_LABELS,
  EXPIRY_STATE_LABELS,
  KIT_STATUS_LABELS,
  PO_STATUS_LABELS,
  PR_STATUS_LABELS,
  RECALL_MATCH_STATUS_LABELS,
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
  { key: 'orders', label: 'Purchasing', href: '/supplies/orders' },
  { key: 'vendors', label: 'Vendors', href: '/supplies/vendors' },
  { key: 'counts', label: 'Counts', href: '/supplies/counts' },
  { key: 'inspections', label: 'Inspections', href: '/supplies/inspections' },
  { key: 'kits', label: 'Kits', href: '/supplies/kits' },
  { key: 'recalls', label: 'Recalls', href: '/supplies/recalls' },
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

// Port slice 28c: purchasing, counts, inspections, kits and recalls

const BLUE = 'bg-primary/15 text-primary'
const GREEN = 'bg-success/20 text-success'
const RED = 'bg-destructive text-destructive-foreground'
const GREY = 'bg-muted text-textSecondary'

const PO_CLASSES: Record<PoStatus, string> = {
  draft: GREY,
  approved: BLUE,
  ordered: BLUE,
  partially_received: AMBER,
  received: GREEN,
  closed: GREY,
  cancelled: GREY
}

export const PoStatusBadge = ({ status }: { status: string }) => (
  <Badge size='sm' className={PO_CLASSES[status as PoStatus] || GREY} data-po-status={status}>
    {PO_STATUS_LABELS[status as PoStatus] || status}
  </Badge>
)

const PR_CLASSES: Record<PrStatus, string> = {
  submitted: AMBER,
  approved: BLUE,
  rejected: RED,
  ordered: GREEN,
  cancelled: GREY
}

export const PrStatusBadge = ({ status }: { status: string }) => (
  <Badge size='sm' className={PR_CLASSES[status as PrStatus] || GREY} data-pr-status={status}>
    {PR_STATUS_LABELS[status as PrStatus] || status}
  </Badge>
)

const COUNT_CLASSES: Record<CountStatus, string> = {
  in_progress: BLUE,
  submitted: AMBER,
  completed: GREEN,
  cancelled: GREY
}

export const CountStatusBadge = ({ status }: { status: string }) => (
  <Badge size='sm' className={COUNT_CLASSES[status as CountStatus] || GREY} data-count-status={status}>
    {COUNT_STATUS_LABELS[status as CountStatus] || status}
  </Badge>
)

const KIT_CLASSES: Record<KitStatus, string> = {
  ready: GREEN,
  needs_restock: AMBER,
  expired: RED,
  out_of_service: RED,
  archived: GREY
}

export const KitStatusBadge = ({ status }: { status: string }) => (
  <Badge size='sm' className={KIT_CLASSES[status as KitStatus] || GREY} data-kit-status={status}>
    {KIT_STATUS_LABELS[status as KitStatus] || status}
  </Badge>
)

const DUE_CLASSES: Record<DueState, string> = { overdue: RED, due_soon: AMBER, ok: GREEN, none: GREY }

export const DueBadge = ({ state, label }: { state: DueState; label?: string }) => (
  <Badge size='sm' className={DUE_CLASSES[state]} data-due-state={state}>
    {label || DUE_STATE_LABELS[state]}
  </Badge>
)

export const ResultBadge = ({ result }: { result: string }) => (
  <Badge size='sm' className={result === 'pass' ? GREEN : RED} data-inspection-result={result}>
    {result === 'pass' ? 'Passed' : 'Failed'}
  </Badge>
)

export const RecallMatchBadge = ({ status }: { status: string }) => (
  <Badge size='sm' className={status === 'open' ? RED : status === 'cleared' ? GREEN : GREY} data-match-status={status}>
    {RECALL_MATCH_STATUS_LABELS[status] || status}
  </Badge>
)

export const RecallStatusBadge = ({ status }: { status: string }) => (
  <Badge size='sm' className={status === 'open' ? RED : GREY} data-recall-status={status}>
    {status === 'open' ? 'Open' : 'Closed'}
  </Badge>
)

/** A row of filter links (status tabs on the lists). */
export const FilterLinks = ({
  links,
  active,
  name
}: {
  links: { key: string; label: string; href: string; count?: number }[]
  active: string
  name: string
}) => (
  <div className='flex flex-wrap gap-2'>
    {links.map(link => (
      <Link
        key={link.key}
        href={link.href}
        aria-current={active === link.key ? 'page' : undefined}
        className='aria-[current=page]:bg-primary aria-[current=page]:text-primary-foreground rounded-full border px-3 py-1 text-sm'
        data-filter={name + ':' + link.key}
      >
        {link.label}
        {link.count ? ` (${link.count})` : ''}
      </Link>
    ))}
  </div>
)

/** A label and value in a details list. */
export const Fact = ({ label, children }: { label: string; children: React.ReactNode }) =>
  children === null || children === undefined || children === '' ? null : (
    <div>
      <dt className='text-textSecondary text-xs uppercase'>{label}</dt>
      <dd className='text-sm'>{children}</dd>
    </div>
  )
