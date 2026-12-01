import Link from 'next/link'
import { Badge } from '@repo/ui/components/ui/badge'

import type { DueState, RiskBand, StartupResult } from '@/lib/forgeManufacturingRules'
import { DUE_STATE_LABELS, formatDate, LINE_STATUS_LABELS, RISK_BAND_LABELS, STARTUP_RESULT_LABELS, STOP_STATUS_LABELS } from '@/lib/forgeManufacturingRules'

/** Port slice 25: tabs and badges for the Manufacturing Safety section. */
const TABS = [
  { key: 'overview', label: 'Overview', href: '/manufacturing' },
  { key: 'lines', label: 'Production lines', href: '/manufacturing/lines' },
  { key: 'settings', label: 'Settings', href: '/manufacturing/settings', manage: true }
]

export const MfgTabs = ({ active, canManage }: { active: string; canManage: boolean }) => (
  <nav aria-label='Manufacturing Safety' className='flex flex-wrap gap-1 border-b print:hidden'>
    {TABS.filter(tab => !tab.manage || canManage).map(tab => (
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

const AMBER = 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-200'

export const LineStatusBadge = ({ status }: { status: string }) => (
  <Badge size='sm' variant={status === 'active' ? 'tonalSuccess' : status === 'safety_hold' ? 'destructive' : 'secondary'} data-line-status={status}>
    {LINE_STATUS_LABELS[status as keyof typeof LINE_STATUS_LABELS] || status.replace(/_/g, ' ')}
  </Badge>
)

const BAND_CLASSES: Record<RiskBand, string> = {
  low: 'bg-success/20 text-success',
  medium: AMBER,
  high: 'bg-orange-200 text-orange-900 dark:bg-orange-900/50 dark:text-orange-100',
  critical: 'bg-destructive text-destructive-foreground'
}

export const RiskBadge = ({ band, label }: { band: RiskBand | null; label?: string }) =>
  band ? (
    <Badge size='sm' className={BAND_CLASSES[band]} data-risk-band={band}>
      {label ? label + ': ' : ''}
      {RISK_BAND_LABELS[band]}
    </Badge>
  ) : null

export const StartupResultBadge = ({ result }: { result: StartupResult }) => (
  <Badge size='sm' variant={result === 'pass' ? 'tonalSuccess' : result === 'hold' ? 'destructive' : undefined} className={result === 'conditional' ? AMBER : undefined} data-startup-result={result}>
    {STARTUP_RESULT_LABELS[result]}
  </Badge>
)

export const StopStatusBadge = ({ status, holds }: { status: string; holds?: boolean }) => (
  <Badge size='sm' variant={status === 'reviewed' ? 'tonalSuccess' : status === 'open' ? 'destructive' : 'secondary'} data-stop-status={status}>
    {STOP_STATUS_LABELS[status as keyof typeof STOP_STATUS_LABELS] || status}
    {status === 'open' && holds ? ' · line held' : ''}
  </Badge>
)

export const DueBadge = ({ state, dueOn, label }: { state: DueState; dueOn: string | null; label?: string }) => (
  <Badge size='sm' variant={state === 'overdue' ? 'destructive' : state === 'due_soon' ? 'secondary' : 'tonalSuccess'} data-due-state={state} data-due-label={label}>
    {label ? label + ': ' : ''}
    {DUE_STATE_LABELS[state]}
    {dueOn ? ` · ${formatDate(dueOn)}` : ''}
  </Badge>
)
