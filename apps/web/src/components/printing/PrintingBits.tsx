import Link from 'next/link'
import { Badge } from '@repo/ui/components/ui/badge'

import { VERSION_STATUS_LABELS } from '@/lib/forgeLabelRules'

/** Port slice 32a: the Labels & Printing heading, tabs, badges and label preview. */

export const field = 'bg-background w-full rounded-md border px-3 py-2 text-sm'

const TABS = [
  { key: 'templates', label: 'Label templates', href: '/printing' },
  { key: 'jobs', label: 'Print jobs', href: '/printing/jobs' },
  { key: 'printers', label: 'Printers', href: '/printing/printers' },
  { key: 'routing', label: 'Routing', href: '/printing/routing' },
  { key: 'supplies', label: 'Supplies', href: '/printing/supplies' },
  { key: 'bridges', label: 'Bridges', href: '/printing/bridges' },
  { key: 'media', label: 'Media profiles', href: '/printing/media' },
  { key: 'analytics', label: 'Analytics', href: '/printing/analytics' }
]

export const PrintingTabs = ({ active }: { active: string }) => (
  <nav aria-label='Labels & Printing' className='flex flex-wrap gap-1 border-b print:hidden'>
    {TABS.map(tab => (
      <Link
        key={tab.key}
        href={tab.href}
        aria-current={active === tab.key ? 'page' : undefined}
        className={
          '-mb-px border-b-2 px-3 py-2 text-sm font-medium ' +
          (active === tab.key ? 'border-primary text-primary' : 'text-textSecondary hover:text-textPrimary border-transparent')
        }
      >
        {tab.label}
      </Link>
    ))}
  </nav>
)

export const PrintingHeader = ({ title, description, children }: { title: string; description?: string; children?: React.ReactNode }) => (
  <div className='flex flex-wrap items-start justify-between gap-3 print:hidden'>
    <div>
      <h1 className='text-textPrimary text-3xl font-bold'>{title}</h1>
      {description ? <p className='text-textSecondary mt-2'>{description}</p> : null}
    </div>
    {children ? <div className='flex flex-wrap gap-2'>{children}</div> : null}
  </div>
)

const STATUS_CLASSES: Record<string, string> = {
  draft: 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-200',
  published: 'bg-success/20 text-success',
  archived: 'bg-muted text-textSecondary'
}

export const VersionBadge = ({ status }: { status: string }) => (
  <Badge size='sm' className={STATUS_CLASSES[status] || STATUS_CLASSES.archived} data-version-status={status}>
    {VERSION_STATUS_LABELS[status as keyof typeof VERSION_STATUS_LABELS] || status}
  </Badge>
)

/**
 * A rendered label on screen, scaled to fit its box (the SVG carries its real size in inches for printing). The SVG
 * comes from forgeLabelRender, which escapes every text it draws.
 */
export const LabelImage = ({ svg, maxWidth = 480, className = '' }: { svg: string; maxWidth?: number; className?: string }) => (
  <div
    className={'label-image inline-block max-w-full rounded border bg-white shadow-sm [&>svg]:h-auto [&>svg]:w-full ' + className}
    style={{ width: maxWidth }}
    data-label-preview
    dangerouslySetInnerHTML={{ __html: svg }}
  />
)

const JOB_CLASSES: Record<string, string> = {
  COMPLETED: 'bg-success/20 text-success',
  SENT_TO_PRINTER: 'bg-success/20 text-success',
  FAILED: 'bg-destructive text-destructive-foreground',
  EXPIRED: 'bg-destructive/15 text-destructive',
  PRINT_RESULT_UNKNOWN: 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-200',
  CANCELLED: 'bg-muted text-textSecondary'
}

export const JobStatusBadge = ({ status, label }: { status: string; label: string }) => (
  <Badge size='sm' className={JOB_CLASSES[status] || 'bg-primary/15 text-primary'} data-job-status={status}>
    {label}
  </Badge>
)

const BATCH_STATUS: Record<string, { label: string; className: string }> = {
  QUEUED: { label: 'Waiting', className: 'bg-primary/15 text-primary' },
  PRINTING: { label: 'Printing', className: 'bg-primary/15 text-primary' },
  COMPLETED: { label: 'Printed', className: 'bg-success/20 text-success' },
  PARTIAL: { label: 'Partly printed', className: 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-200' },
  FAILED: { label: 'Failed', className: 'bg-destructive text-destructive-foreground' },
  CANCELLED: { label: 'Cancelled', className: 'bg-muted text-textSecondary' }
}

/** Slice 32c: a print batch's status. */
export const BatchStatusBadge = ({ status }: { status: string }) => (
  <Badge size='sm' className={BATCH_STATUS[status]?.className || 'bg-primary/15 text-primary'} data-batch-status={status}>
    {BATCH_STATUS[status]?.label || status}
  </Badge>
)

export const OnlineBadge = ({ online, label }: { online: boolean; label?: string }) => (
  <Badge size='sm' className={online ? 'bg-success/20 text-success' : 'bg-muted text-textSecondary'} data-online={online ? 'yes' : 'no'}>
    {label || (online ? 'Online' : 'Offline')}
  </Badge>
)

/** "3 min ago" for a time, or "never". */
export const since = (value: string | null, now = Date.now()) => {
  if (!value) return 'never'
  const seconds = Math.max(0, Math.round((now - Date.parse(value)) / 1000))

  if (seconds < 60) return 'just now'
  if (seconds < 3600) return Math.round(seconds / 60) + ' min ago'
  if (seconds < 86400) return Math.round(seconds / 3600) + ' h ago'

  return new Date(value).toLocaleDateString('en-US', { dateStyle: 'medium' })
}
