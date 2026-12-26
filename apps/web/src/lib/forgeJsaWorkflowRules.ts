/**
 * JSA workflow rules (pure logic, no I/O).
 *
 * The database is authoritative: forge_jsa_approval_blockers() and the forge_jsas lifecycle trigger
 * enforce every gate. This module mirrors those rules so the UI can show readiness before a user
 * acts, and so the rules are unit-testable. Keep the two in step.
 *
 * Importable with `node --experimental-strip-types` (no path aliases, no runtime imports).
 */

/** "OSHA 29 CFR 1910.147", or just "NFPA 660" when the standard number already starts with its authority. */
export const regulatoryReferenceLabel = (authority: unknown, standardNumber: unknown) => {
  const name = String(authority ?? '').trim()
  const number = String(standardNumber ?? '').trim()

  return !name || (number.toLowerCase() + ' ').startsWith(name.toLowerCase() + ' ') ? number : (name + ' ' + number).trim()
}

export type JsaStatus =
  | 'draft'
  | 'site_validation'
  | 'supervisor_review'
  | 'safety_manager_review'
  | 'changes_requested'
  | 'rejected'
  | 'in_review'
  | 'approved'
  | 'active'
  | 'suspended'
  | 'superseded'
  | 'retired'
  | 'archived'

export const JSA_STATUS_LABELS: Record<JsaStatus, string> = {
  draft: 'Draft',
  site_validation: 'Site Validation',
  supervisor_review: 'Supervisor Review',
  safety_manager_review: 'Safety Manager Review',
  changes_requested: 'Changes Requested',
  rejected: 'Rejected',
  in_review: 'In Review (legacy)',
  approved: 'Approved',
  active: 'Active',
  suspended: 'Suspended',
  superseded: 'Superseded',
  retired: 'Retired',
  archived: 'Archived'
}

/** Ordered main path, for progress displays. */
export const JSA_WORKFLOW_PATH: readonly JsaStatus[] = [
  'draft',
  'site_validation',
  'supervisor_review',
  'safety_manager_review',
  'approved',
  'active'
]

export const JSA_EDITABLE_STATUSES: readonly JsaStatus[] = ['draft', 'changes_requested']
export const JSA_REVIEW_STATUSES: readonly JsaStatus[] = ['site_validation', 'supervisor_review', 'safety_manager_review']
export const JSA_OPEN_REVISION_STATUSES: readonly JsaStatus[] = [
  'draft',
  'site_validation',
  'supervisor_review',
  'safety_manager_review',
  'changes_requested',
  'in_review'
]

export const statusLabel = (status: string | null | undefined) =>
  (status && JSA_STATUS_LABELS[status as JsaStatus]) || status || 'Unknown'

export const isContentEditable = (status: string | null | undefined) =>
  JSA_EDITABLE_STATUSES.includes(status as JsaStatus)

/** Validation fields (validated risk, control verification, checklist) are editable during site validation. */
export const isValidationEditable = (status: string | null | undefined) => status === 'site_validation'

/** A revision may only be represented as an approved field-use document when this is true. */
export const isAuthorizedForFieldUse = (jsa: {
  status: string | null | undefined
  validation_status?: string | null
  archived_at?: string | null
}) => jsa.status === 'active' && jsa.validation_status === 'validated' && !jsa.archived_at

export const DRAFT_BANNER = 'DRAFT - NOT APPROVED FOR OPERATIONAL USE'

/** Banner text for printed / exported documents. Null only for field-authorized revisions. */
export const documentBanner = (jsa: {
  status: string | null | undefined
  validation_status?: string | null
  archived_at?: string | null
}) => {
  if (isAuthorizedForFieldUse(jsa)) return null
  if (jsa.status === 'superseded') return 'SUPERSEDED - NOT FOR OPERATIONAL USE'
  if (jsa.status === 'suspended') return 'SUSPENDED - NOT FOR OPERATIONAL USE'
  if (jsa.status === 'retired' || jsa.status === 'archived') return 'RETIRED - NOT FOR OPERATIONAL USE'
  if (jsa.status === 'approved') return 'APPROVED - NOT YET EFFECTIVE FOR OPERATIONAL USE'
  if (jsa.status === 'active') return 'NOT SITE-VALIDATED - NOT APPROVED FOR OPERATIONAL USE'
  return DRAFT_BANNER
}

// ---------------------------------------------------------------------------
// Site-specific validation checklist (keys match forge_jsa_validation_checklist_keys()).
// ---------------------------------------------------------------------------
export const VALIDATION_CHECKLIST_ITEMS = [
  { key: 'equipment_inspection', label: 'Equipment inspection', help: 'Equipment covered by this JSA was inspected at this site.' },
  { key: 'sop_verification', label: 'SOP verification', help: 'Steps match the site standard operating procedure.' },
  { key: 'exposure_assessment', label: 'Exposure assessment', help: 'Noise, dust, chemical, heat or atmospheric exposures assessed on site.' },
  { key: 'control_verification', label: 'Control verification', help: 'Required controls exist and work as described.' },
  { key: 'rescue_capability', label: 'Rescue capability', help: 'Rescue and emergency response is available and adequate for this task.' },
  { key: 'employee_qualifications', label: 'Employee qualifications', help: 'Training, certification and authorization requirements confirmed.' },
  { key: 'required_documentation', label: 'Required documentation', help: 'Procedures, permits, SDS and manuals are available.' },
  { key: 'supporting_evidence', label: 'Supporting evidence', help: 'Photos, measurements or records are attached.' },
  { key: 'permit_identification', label: 'Permit identification', help: 'All required and conditional permits are identified.' }
] as const

export type ValidationItemKey = (typeof VALIDATION_CHECKLIST_ITEMS)[number]['key']
export type ValidationItem = { status?: string | null; notes?: string | null; completed_by?: string | null; completed_at?: string | null }
export type ValidationChecklist = Partial<Record<string, ValidationItem>>

export const VALIDATION_ITEM_STATUSES = ['pending', 'complete', 'not_applicable'] as const

export const checklistItemComplete = (item: ValidationItem | null | undefined) => {
  if (!item) return false
  if (item.status === 'complete') return true
  return item.status === 'not_applicable' && Boolean(item.notes && item.notes.trim())
}

export const checklistProgress = (checklist: ValidationChecklist | null | undefined) => {
  const total = VALIDATION_CHECKLIST_ITEMS.length
  const done = VALIDATION_CHECKLIST_ITEMS.filter(item => checklistItemComplete(checklist?.[item.key])).length
  return { done, total, complete: done === total }
}

// ---------------------------------------------------------------------------
// Approval readiness (mirror of forge_jsa_approval_blockers).
// ---------------------------------------------------------------------------
export type ReadinessHazard = {
  step_id: string
  risk_score: number | null
  residual_score: number | null
  validated_score: number | null
  validated_band_key: string | null
}

export type ReadinessControl = {
  hazard_id: string
  mandatory: boolean
  verification_required: boolean
  control_status: string
}

export type ReadinessSnapshot = {
  riskMatrixId: string | null
  emergencyProcedures: string | null
  stopWorkCriteria: string | null
  validationStatus: string | null
  checklist: ValidationChecklist | null
  steps: { id: string }[]
  hazards: (ReadinessHazard & { id: string })[]
  controls: ReadinessControl[]
  permits: { required: boolean; verification_requirements: string | null }[]
  approvals: { approval_stage: string; decision: string }[]
}

export type ApprovalPolicy = {
  blockHighResidual: boolean
  blockCriticalResidual: boolean
  additionalApprovalStages: string[]
}

export const DEFAULT_APPROVAL_POLICY: ApprovalPolicy = {
  blockHighResidual: true,
  blockCriticalResidual: true,
  additionalApprovalStages: []
}

export type Blocker = { code: string; message: string; count?: number; item?: string; stage?: string }

const blank = (value: string | null | undefined) => !value || !value.trim()

export const approvalBlockers = (
  snapshot: ReadinessSnapshot,
  target: 'validation_complete' | 'approved',
  policy: ApprovalPolicy = DEFAULT_APPROVAL_POLICY
): Blocker[] => {
  const issues: Blocker[] = []
  const add = (code: string, message: string, extra: Partial<Blocker> = {}) => issues.push({ code, message, ...extra })
  const counted = (code: string, count: number, message: string) => {
    if (count > 0) add(code, count + ' ' + message, { count })
  }

  if (!snapshot.riskMatrixId) add('no_risk_matrix', 'A risk matrix must be assigned.')
  if (snapshot.steps.length === 0) add('no_steps', 'At least one job step is required.')

  const hazardSteps = new Set(snapshot.hazards.map(h => h.step_id))
  counted('step_without_hazard', snapshot.steps.filter(s => !hazardSteps.has(s.id)).length, 'job step(s) have no hazard assessment.')
  counted('initial_risk_missing', snapshot.hazards.filter(h => h.risk_score == null).length, 'hazard(s) are missing an initial risk assessment.')
  counted('residual_risk_missing', snapshot.hazards.filter(h => h.residual_score == null).length, 'hazard(s) are missing a provisional residual risk assessment.')
  counted('validated_risk_missing', snapshot.hazards.filter(h => h.validated_score == null).length, 'hazard(s) are missing a validated residual risk assessment.')

  const controlled = new Set(snapshot.controls.map(c => c.hazard_id))
  counted('hazard_without_control', snapshot.hazards.filter(h => !controlled.has(h.id)).length, 'hazard(s) have no safety control.')

  counted(
    'mandatory_control_unverified',
    snapshot.controls.filter(
      c => c.mandatory && (c.control_status === 'not_verified' || (c.verification_required && c.control_status !== 'verified'))
    ).length,
    'mandatory safeguard(s) are not verified in place.'
  )

  counted(
    'residual_risk_unacceptable',
    snapshot.hazards.filter(
      h =>
        (h.validated_band_key === 'critical' && policy.blockCriticalResidual) ||
        (h.validated_band_key === 'high' && policy.blockHighResidual)
    ).length,
    'hazard(s) have a High or Critical validated residual risk. Add controls before approval.'
  )

  counted(
    'permit_verification_missing',
    snapshot.permits.filter(p => p.required && blank(p.verification_requirements)).length,
    'required permit(s) have no verification requirement.'
  )

  if (blank(snapshot.emergencyProcedures)) add('emergency_procedures_missing', 'Emergency procedures are required.')
  if (blank(snapshot.stopWorkCriteria)) add('stop_work_criteria_missing', 'Stop-work criteria are required.')

  for (const item of VALIDATION_CHECKLIST_ITEMS) {
    if (!checklistItemComplete(snapshot.checklist?.[item.key])) {
      add('validation_item_incomplete', 'Site validation item incomplete: ' + item.label.toLowerCase() + '.', { item: item.key })
    }
  }

  if (target === 'approved') {
    if (snapshot.validationStatus !== 'validated') add('not_validated', 'Site-specific validation has not been completed.')
    for (const stage of ['supervisor_review', 'safety_manager_review', ...policy.additionalApprovalStages]) {
      if (!snapshot.approvals.some(a => a.approval_stage === stage && a.decision === 'approved')) {
        add('signature_missing', 'Signed approval missing: ' + stage.replace(/_/g, ' ') + '.', { stage })
      }
    }
  }

  return issues
}

// ---------------------------------------------------------------------------
// Review decisions available per stage.
// ---------------------------------------------------------------------------
export type ReviewStage = 'site_validation' | 'supervisor_review' | 'safety_manager_review'

export const REVIEW_STAGE_LABELS: Record<ReviewStage, string> = {
  site_validation: 'Site validation',
  supervisor_review: 'Supervisor review',
  safety_manager_review: 'Safety manager review'
}

export const REVIEW_STAGE_PERMISSION: Record<ReviewStage, string> = {
  site_validation: 'jsa_jha.validate',
  supervisor_review: 'jsa_jha.review',
  safety_manager_review: 'jsa_jha.approve'
}

export const reviewDecisions = (stage: ReviewStage) =>
  stage === 'site_validation'
    ? ([
        { decision: 'validated', label: 'Complete validation and sign', signed: true, needsComment: false },
        { decision: 'changes_requested', label: 'Return for changes', signed: false, needsComment: true }
      ] as const)
    : ([
        { decision: 'approved', label: 'Approve and sign', signed: true, needsComment: false },
        { decision: 'changes_requested', label: 'Request changes', signed: false, needsComment: true },
        { decision: 'rejected', label: 'Reject', signed: false, needsComment: true }
      ] as const)

export type DecisionInput = {
  stage: string
  decision: string
  comments?: string | null
  signatureName?: string | null
  signatureMethod?: string | null
  signatureData?: string | null
}

/** Input validation for a review decision; the RPC re-checks everything. */
export const validateDecisionInput = (input: DecisionInput, additionalStages: readonly string[] = []) => {
  const knownStages = ['site_validation', 'supervisor_review', 'safety_manager_review', ...additionalStages]
  if (!knownStages.includes(input.stage)) return 'Unknown approval stage.'
  const allowed =
    input.stage === 'site_validation'
      ? ['validated', 'changes_requested']
      : additionalStages.includes(input.stage)
        ? ['approved']
        : ['approved', 'changes_requested', 'rejected']
  if (!allowed.includes(input.decision)) return 'Invalid decision for this stage.'
  const signed = input.decision === 'approved' || input.decision === 'validated'
  if (signed) {
    if (!input.signatureName || input.signatureName.trim().length < 2) return 'Type your full name to sign.'
    if (!['typed_name', 'drawn', 'click_confirm'].includes(input.signatureMethod || '')) return 'Choose a signature method.'
    if (input.signatureMethod === 'drawn' && !(input.signatureData || '').startsWith('data:image/')) {
      return 'Draw your signature to sign.'
    }
    if (input.signatureData && input.signatureData.length > 400_000) return 'Signature image is too large.'
  } else if (!input.comments || !input.comments.trim()) {
    return 'A comment is required to return or reject a JSA.'
  }
  return null
}

/** Canonical text that a signature reference (hash) is computed over. */
export const signaturePayload = (parts: {
  organizationId: string
  jsaId: string
  rowVersion: number | string
  stage: string
  decision: string
  signerUserId: string
  signatureName: string
  signedAt: string
}) =>
  [
    'forge-jsa-signature-v1',
    parts.organizationId,
    parts.jsaId,
    String(parts.rowVersion),
    parts.stage,
    parts.decision,
    parts.signerUserId,
    parts.signatureName.trim(),
    parts.signedAt
  ].join('|')

// ---------------------------------------------------------------------------
// Review scheduling.
// ---------------------------------------------------------------------------
const DAY = 24 * 60 * 60 * 1000

export const nextReviewDate = (effectiveAt: string | Date | null | undefined, frequencyDays: number | null | undefined) => {
  if (!effectiveAt || !frequencyDays || frequencyDays < 1) return null
  const start = new Date(effectiveAt)
  if (Number.isNaN(start.getTime())) return null
  return new Date(start.getTime() + frequencyDays * DAY).toISOString()
}

export type ReviewState = 'none' | 'current' | 'due_soon' | 'overdue'

export const reviewState = (
  reviewDueAt: string | null | undefined,
  now: Date = new Date(),
  dueSoonDays = 30
): ReviewState => {
  if (!reviewDueAt) return 'none'
  const due = new Date(reviewDueAt).getTime()
  if (Number.isNaN(due)) return 'none'
  if (due < now.getTime()) return 'overdue'
  if (due - now.getTime() <= dueSoonDays * DAY) return 'due_soon'
  return 'current'
}

export type JsaReviewRow = { id: string; jsa_number: string; title: string; revision_label: string | null; review_due_at: string | null }

/** The review reminder an active JSA needs now, or null. The dedupe key changes with the review date and the kind. */
export const jsaReviewNotice = (jsa: JsaReviewRow, now: Date, dueSoonDays: number) => {
  const state = reviewState(jsa.review_due_at, now, dueSoonDays)

  if (state !== 'due_soon' && state !== 'overdue') return null

  const due = new Date(jsa.review_due_at as string).toISOString().slice(0, 10)
  const label = jsa.jsa_number + ' ' + jsa.title + ' (Rev ' + (jsa.revision_label ?? '') + ')'

  return {
    kind: state === 'overdue' ? ('jsa_review_overdue' as const) : ('jsa_review_due' as const),
    dedupeKey: 'jsa-review:' + jsa.id + ':' + due + ':' + state,
    title: (state === 'overdue' ? 'JSA review overdue: ' : 'JSA review due: ') + jsa.jsa_number,
    body: state === 'overdue' ? label + ' was due for review on ' + due + '. Review it against current site conditions.' : label + ' is due for review by ' + due + '.'
  }
}

// ---------------------------------------------------------------------------
// Pre-job briefing verification.
// ---------------------------------------------------------------------------
export const BRIEFING_VERIFICATION_ITEMS = [
  { key: 'ppe', label: 'Required PPE is available, inspected and worn' },
  { key: 'permits', label: 'Required permits are issued and posted' },
  { key: 'equipment', label: 'Equipment is safe to use (inspection current, guards in place)' },
  { key: 'controls', label: 'JSA safety controls are in place' },
  { key: 'additional_hazards', label: 'Site conditions reviewed for hazards not covered by the JSA' },
  { key: 'qualifications', label: 'Crew training and qualifications confirmed' },
  { key: 'emergency', label: 'Emergency arrangements confirmed (rescue, communication, first aid)' }
] as const

export type BriefingState = {
  jsaAuthorizedForFieldUse: boolean
  verification: Partial<Record<string, boolean>>
  requiredPermitTypes: string[]
  permitVerification: { permit_type_key: string; verified: boolean }[]
  openHazardReports: number
  reassessmentRequired: boolean
  participants: { requires_acknowledgement: boolean; acknowledged_at: string | null }[]
}

/** Why a briefing cannot be authorized yet (empty list means it can). */
export const briefingAuthorizationBlockers = (state: BriefingState): string[] => {
  const blockers: string[] = []
  if (!state.jsaAuthorizedForFieldUse) blockers.push('The JSA revision is not active and site-validated.')
  for (const item of BRIEFING_VERIFICATION_ITEMS) {
    if (!state.verification[item.key]) blockers.push('Not verified: ' + item.label + '.')
  }
  for (const type of state.requiredPermitTypes) {
    if (!state.permitVerification.some(p => p.permit_type_key === type && p.verified)) {
      blockers.push('Required permit not verified: ' + type.replace(/_/g, ' ') + '.')
    }
  }
  if (state.openHazardReports > 0 || state.reassessmentRequired) {
    blockers.push('Additional hazards were reported and must be reassessed before work is authorized.')
  }
  if (state.participants.length === 0) blockers.push('Add the work crew.')
  const missing = state.participants.filter(p => p.requires_acknowledgement && !p.acknowledged_at).length
  if (missing > 0) blockers.push(missing + ' crew member(s) have not acknowledged the briefing.')
  return blockers
}

// ---------------------------------------------------------------------------
// Acknowledgment status of assigned employees against the current effective revision.
// ---------------------------------------------------------------------------
export type AckAssignment = { personnel_id: string; due_date: string | null; completion_status: string }
export type AckRecord = { personnel_id: string; jsa_id: string }

export type AckStatus = 'acknowledged' | 'outstanding' | 'overdue' | 'previous_revision'

export const acknowledgmentStatus = (
  assignment: AckAssignment,
  acknowledgments: readonly AckRecord[],
  currentRevisionId: string | null,
  today: string = new Date().toISOString().slice(0, 10)
): AckStatus => {
  const mine = acknowledgments.filter(a => a.personnel_id === assignment.personnel_id)
  if (currentRevisionId && mine.some(a => a.jsa_id === currentRevisionId)) return 'acknowledged'
  if (assignment.due_date && assignment.due_date < today) return 'overdue'
  if (mine.length > 0) return 'previous_revision'
  return 'outstanding'
}
