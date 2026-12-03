import { Badge } from '@repo/ui/components/ui/badge'

import type { DueStanding } from '@/lib/forgeCraneRules'
import { DUE_LABELS, dueTone, formatDate, RIGGING_STATUS_LABELS } from '@/lib/forgeCraneRules'

/** Port slice 20: a crane's service status (the asset's status). */
export const CRANE_STATUS_LABELS: Record<string, string> = { active: 'In service', out_of_service: 'Out of service', retired: 'Retired' }

const CraneStatusBadge = ({ status }: { status: string }) => (
  <Badge size='sm' variant={status === 'active' ? 'tonalSuccess' : status === 'out_of_service' ? 'destructive' : 'secondary'} data-crane-status={status}>
    {CRANE_STATUS_LABELS[status] || status.replace(/_/g, ' ')}
  </Badge>
)

/** A rigging item's status. */
export const RiggingStatusBadge = ({ status }: { status: string }) => (
  <Badge size='sm' variant={status === 'in_service' ? 'tonalSuccess' : status === 'removed' ? 'destructive' : 'secondary'} data-rigging-status={status}>
    {RIGGING_STATUS_LABELS[status] || status}
  </Badge>
)

/** Where a periodic inspection stands (current, due soon, overdue, none on record), with the due date. */
export const DueBadge = ({ standing, dueOn }: { standing: DueStanding; dueOn: string | null }) => (
  <Badge size='sm' variant={dueTone(standing)} data-due-standing={standing}>
    {DUE_LABELS[standing]}
    {dueOn ? ` · due ${formatDate(dueOn)}` : ''}
  </Badge>
)

export default CraneStatusBadge
