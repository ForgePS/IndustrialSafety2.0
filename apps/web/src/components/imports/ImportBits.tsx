import Link from 'next/link'
import { Badge } from '@repo/ui/components/ui/badge'

import { IMPORT_STATUS_LABELS, ROW_STATUS_LABELS } from '@/lib/forgeImportRules'

/** Port slice 23: Import Center tabs and status badges. */

const TABS = [
  { key: 'history', label: 'Imports', href: '/imports' },
  { key: 'new', label: 'New import', href: '/imports/new', run: true },
  { key: 'settings', label: 'Settings', href: '/imports/settings', manage: true }
]

export const ImportTabs = ({ active, canRun, canManage }: { active: string; canRun: boolean; canManage: boolean }) => (
  <nav aria-label='Import Center' className='flex flex-wrap gap-1 border-b' data-import-tabs>
    {TABS.filter(tab => (!tab.run || canRun) && (!tab.manage || canManage)).map(tab => (
      <Link
        key={tab.key}
        href={tab.href}
        aria-current={active === tab.key ? 'page' : undefined}
        data-import-tab={tab.key}
        className={
          '-mb-px border-b-2 px-3 py-2 text-sm font-medium ' + (active === tab.key ? 'border-primary text-primary' : 'text-textSecondary hover:text-textPrimary border-transparent')
        }
      >
        {tab.label}
      </Link>
    ))}
  </nav>
)

const jobTone = (status: string) =>
  status === 'completed' || status === 'rolled_back'
    ? 'tonalSuccess'
    : status === 'failed' || status === 'canceled' || status === 'quarantined'
      ? 'destructive'
      : status === 'completed_with_errors' || status === 'partially_rolled_back' || status === 'awaiting_approval'
        ? 'secondary'
        : 'tonalPrimary'

export const ImportStatusBadge = ({ status }: { status: string }) => (
  <Badge size='sm' variant={jobTone(status) as any} data-import-status={status}>
    {IMPORT_STATUS_LABELS[status as keyof typeof IMPORT_STATUS_LABELS] || status}
  </Badge>
)

const rowTone = (status: string) =>
  status === 'created' || status === 'updated' || status === 'rolled_back' ? 'tonalSuccess' : status === 'invalid' || status === 'failed' ? 'destructive' : status === 'rollback_refused' ? 'secondary' : 'outline'

export const RowStatusBadge = ({ status }: { status: string }) => (
  <Badge size='sm' variant={rowTone(status) as any} data-row-status={status}>
    {ROW_STATUS_LABELS[status] || status}
  </Badge>
)

export const formatWhen = (value: string | null | undefined) =>
  value ? new Date(value).toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' }) : ''
