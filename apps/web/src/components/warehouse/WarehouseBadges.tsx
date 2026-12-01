import Link from 'next/link'
import { Badge } from '@repo/ui/components/ui/badge'

import type { DueState, Severity } from '@/lib/forgeWarehouseRules'
import { DUE_STATE_LABELS, formatDate, RACK_STATUS_LABELS, SEVERITY_SHORT } from '@/lib/forgeWarehouseRules'

/** Port slice 24: tabs and badges for the Warehouse Safety section. */
const TABS = [
  { key: 'overview', label: 'Overview', href: '/warehouse' },
  { key: 'racks', label: 'Racks', href: '/warehouse/racks' },
  { key: 'docks', label: 'Docks', href: '/warehouse/docks' },
  { key: 'zones', label: 'Zones', href: '/warehouse/zones' },
  { key: 'collisions', label: 'Collisions', href: '/warehouse/collisions' },
  { key: 'settings', label: 'Settings', href: '/warehouse/settings', manage: true }
]

export const WarehouseTabs = ({ active, canManage }: { active: string; canManage: boolean }) => (
  <nav aria-label='Warehouse Safety' className='flex flex-wrap gap-1 border-b print:hidden'>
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

const SEVERITY_CLASSES: Record<Severity, string> = {
  green: 'bg-success/20 text-success',
  amber: 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-200',
  red: 'bg-destructive text-destructive-foreground'
}

export const SeverityBadge = ({ severity }: { severity: Severity }) => (
  <Badge size='sm' className={SEVERITY_CLASSES[severity]} data-severity={severity}>
    {SEVERITY_SHORT[severity]}
  </Badge>
)

export const RackStatusBadge = ({ status }: { status: string }) => (
  <Badge
    size='sm'
    variant={status === 'in_service' ? 'tonalSuccess' : status === 'out_of_service' ? 'destructive' : 'secondary'}
    className={status === 'restricted' ? SEVERITY_CLASSES.amber : undefined}
    data-rack-status={status}
  >
    {RACK_STATUS_LABELS[status as keyof typeof RACK_STATUS_LABELS] || status.replace(/_/g, ' ')}
  </Badge>
)

export const DueBadge = ({ state, dueOn, label }: { state: DueState; dueOn: string | null; label?: string }) => (
  <Badge size='sm' variant={state === 'overdue' ? 'destructive' : state === 'due_soon' ? 'secondary' : 'tonalSuccess'} data-due-state={state} data-due-label={label}>
    {label ? label + ': ' : ''}
    {DUE_STATE_LABELS[state]}
    {dueOn ? ` · ${formatDate(dueOn)}` : ''}
  </Badge>
)

export const DockResultBadge = ({ result, released }: { result: string; released: boolean }) => (
  <Badge size='sm' variant={result === 'safe' ? 'tonalSuccess' : 'destructive'} data-dock-result={result} data-released={released ? 'yes' : 'no'}>
    {result === 'safe' ? 'Safe' : 'Unsafe'}
    {released ? ' · released' : ''}
  </Badge>
)
