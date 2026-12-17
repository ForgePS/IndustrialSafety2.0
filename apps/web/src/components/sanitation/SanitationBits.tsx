import Link from 'next/link'
import { Badge } from '@repo/ui/components/ui/badge'

import type { AreaStatus, ComplianceStatus, FindingStatus, Severity } from '@/lib/forgeSanitationRules'
import { AREA_STATUS_LABELS, COMPLIANCE_LABELS, FINDING_STATUS_LABELS, SEVERITY_LABELS } from '@/lib/forgeSanitationRules'

/** Port slice 30a: the Sanitation section's heading, tabs and badges. */

export const field = 'bg-background w-full rounded-md border px-3 py-2 text-sm'

const TABS = [
  { key: 'overview', label: 'Overview', href: '/sanitation' },
  { key: 'inspections', label: 'Inspections', href: '/sanitation/inspections' },
  { key: 'findings', label: 'Findings', href: '/sanitation/findings' },
  { key: 'dust', label: 'Dust', href: '/sanitation/dust' },
  { key: 'areas', label: 'Zones & areas', href: '/sanitation/areas' },
  { key: 'templates', label: 'Checklists', href: '/sanitation/templates' },
  { key: 'settings', label: 'Facility profiles', href: '/sanitation/settings' }
]

export const SanitationTabs = ({ active }: { active: string }) => (
  <nav aria-label='Sanitation' className='flex flex-wrap gap-1 border-b print:hidden'>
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

export const SanitationHeader = ({ title, description, children }: { title: string; description?: string; children?: React.ReactNode }) => (
  <div className='flex flex-wrap items-start justify-between gap-3'>
    <div>
      <h1 className='text-textPrimary text-3xl font-bold'>{title}</h1>
      {description ? <p className='text-textSecondary mt-2'>{description}</p> : null}
    </div>
    {children ? <div className='flex flex-wrap gap-2 print:hidden'>{children}</div> : null}
  </div>
)

const AMBER = 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-200'
const RED = 'bg-destructive text-destructive-foreground'
const GREEN = 'bg-success/20 text-success'
const MUTED = 'bg-muted text-textSecondary'

const SEVERITY_CLASSES: Record<Severity, string> = { critical: RED, major: AMBER, minor: 'bg-primary/15 text-primary', observation: MUTED }

export const SeverityBadge = ({ severity }: { severity: string }) => (
  <Badge size='sm' className={SEVERITY_CLASSES[severity as Severity] || MUTED} data-severity={severity}>
    {SEVERITY_LABELS[severity as Severity] || severity}
  </Badge>
)

const COMPLIANCE_CLASSES: Record<ComplianceStatus, string> = {
  pass: GREEN,
  released: GREEN,
  fail: AMBER,
  critical_fail: RED,
  production_hold: RED
}

export const ComplianceBadge = ({ status }: { status: string | null }) =>
  status ? (
    <Badge size='sm' className={COMPLIANCE_CLASSES[status as ComplianceStatus] || MUTED} data-compliance={status}>
      {COMPLIANCE_LABELS[status as ComplianceStatus] || status}
    </Badge>
  ) : null

const INSPECTION_STATUS: Record<string, [string, string]> = {
  in_progress: ['In progress', 'bg-primary/15 text-primary'],
  completed: ['Completed', GREEN],
  discarded: ['Discarded', MUTED]
}

export const InspectionStatusBadge = ({ status }: { status: string }) => (
  <Badge size='sm' className={(INSPECTION_STATUS[status] || [status, MUTED])[1]} data-inspection-status={status}>
    {(INSPECTION_STATUS[status] || [status])[0]}
  </Badge>
)

const FINDING_CLASSES: Record<FindingStatus, string> = { open: AMBER, in_progress: 'bg-primary/15 text-primary', closed: GREEN }

export const FindingStatusBadge = ({ status }: { status: string }) => (
  <Badge size='sm' className={FINDING_CLASSES[status as FindingStatus] || MUTED} data-finding-status={status}>
    {FINDING_STATUS_LABELS[status as FindingStatus] || status}
  </Badge>
)

const AREA_CLASSES: Record<AreaStatus, string> = { critical: RED, major: AMBER, attention: 'bg-primary/15 text-primary', good: GREEN }

export const AreaStatusBadge = ({ status }: { status: AreaStatus }) => (
  <Badge size='sm' className={AREA_CLASSES[status]} data-area-status={status}>
    {AREA_STATUS_LABELS[status]}
  </Badge>
)

export const DustBadge = ({ exceeds, priority }: { exceeds: boolean; priority: boolean }) =>
  exceeds ? (
    <Badge size='sm' className={RED} data-dust-exceeds>
      Over the action level
    </Badge>
  ) : priority ? (
    <Badge size='sm' className={GREEN}>
      Within the action level
    </Badge>
  ) : (
    <Badge size='sm' className={MUTED}>
      Not a priority area
    </Badge>
  )

/** A link to one stored photo, opened through the access check. */
export const photoHref = (path: string) => '/sanitation/photo?path=' + encodeURIComponent(path)

export const PhotoStrip = ({ photos }: { photos: string[] }) =>
  photos?.length ? (
    <div className='flex flex-wrap gap-2'>
      {photos.map((path, index) => (
        <a key={path} href={photoHref(path)} target='_blank' rel='noreferrer' className='block'>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={photoHref(path)} alt={`Photo ${index + 1}`} className='h-20 w-20 rounded-md border object-cover' />
        </a>
      ))}
    </div>
  ) : null

export const formatDateTime = (value: string | null | undefined, timeZone?: string) =>
  value ? new Date(value).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short', timeZone }) : ''

export const formatDate = (value: string | null | undefined, timeZone?: string) =>
  value ? new Date(value).toLocaleDateString('en-US', { dateStyle: 'medium', timeZone }) : ''
