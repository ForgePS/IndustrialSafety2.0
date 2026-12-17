import Link from 'next/link'
import { Badge } from '@repo/ui/components/ui/badge'

import { VERSION_STATUS_LABELS } from '@/lib/forgeLabelRules'

/** Port slice 32a: the Labels & Printing heading, tabs, badges and label preview. */

export const field = 'bg-background w-full rounded-md border px-3 py-2 text-sm'

const TABS = [
  { key: 'templates', label: 'Label templates', href: '/printing' },
  { key: 'media', label: 'Media profiles', href: '/printing/media' }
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
