import { Badge } from '@repo/ui/components/ui/badge'

import type { DueStanding, RiskLevel } from '@/lib/forgeMachineRules'
import { ASSESSMENT_STATUS_LABELS, DUE_LABELS, dueTone, formatDate, RISK_LABELS, riskTone } from '@/lib/forgeMachineRules'

/** Port slice 21: a machine's service status (the asset's status). */
export const MACHINE_STATUS_LABELS: Record<string, string> = { active: 'In service', out_of_service: 'Out of service', retired: 'Retired' }

const MachineStatusBadge = ({ status }: { status: string }) => (
  <Badge size='sm' variant={status === 'active' ? 'tonalSuccess' : status === 'out_of_service' ? 'destructive' : 'secondary'} data-machine-status={status}>
    {MACHINE_STATUS_LABELS[status] || status.replace(/_/g, ' ')}
  </Badge>
)

/** Where a periodic inspection or an assessment review stands, with the due date. */
export const DueBadge = ({ standing, dueOn }: { standing: DueStanding; dueOn: string | null }) => (
  <Badge size='sm' variant={dueTone(standing)} data-due-standing={standing}>
    {DUE_LABELS[standing]}
    {dueOn ? ` · due ${formatDate(dueOn)}` : ''}
  </Badge>
)

/** A risk level (ANSI B11.0), or a dash when it isn't rated yet. */
export const RiskBadge = ({ level, name }: { level: RiskLevel | null | undefined; name?: string }) => (
  <Badge size='sm' variant={riskTone(level)} data-risk={level || 'none'} data-risk-name={name}>
    {level ? RISK_LABELS[level] : 'Not rated'}
  </Badge>
)

export const AssessmentStatusBadge = ({ status }: { status: string }) => (
  <Badge size='sm' variant={status === 'completed' ? 'tonalSuccess' : status === 'draft' ? 'secondary' : 'outline'} data-assessment-status={status}>
    {ASSESSMENT_STATUS_LABELS[status] || status}
  </Badge>
)

export default MachineStatusBadge
