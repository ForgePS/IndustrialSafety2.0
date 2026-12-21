/**
 * Field slice F4 (docs/PORT_F4_FIELD_SAFETY.md): the rules of the Field app's LOTO, JSA and permit screens. Pure, so
 * the tests can load them without a server. The modules' own rules (forgeLotoRules, forgePermitRules) still decide
 * lockouts and permits; these only add what the Field screens show and offer.
 */

import { permitActions, type PermitForActions, type PermitRights, type PermitSettings } from './forgePermitRules.ts'

// ---------------------------------------------------------------------------------------------------------------------
// Signatures
// ---------------------------------------------------------------------------------------------------------------------

/** Mirrors forge_signature_image_ok: a PNG data URL from the signature pad, not empty and not huge. */
export const SIGNATURE_MIN_CHARS = 200
export const SIGNATURE_MAX_CHARS = 400000

export const signatureImageOk = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length >= SIGNATURE_MIN_CHARS &&
  value.length <= SIGNATURE_MAX_CHARS &&
  /^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/.test(value)

/** The image of a drawn acknowledgment, or null. Only data URLs are shown, never a link. */
export const signatureImageOf = (metadata: unknown) => {
  const image = metadata && typeof metadata === 'object' ? (metadata as Record<string, unknown>).image : null

  return signatureImageOk(image) ? image : null
}

/** Database errors come back as "...ERROR: message"; the functions raise plain language, so show only that. */
export const plainDbError = (error: { message?: string } | null | undefined, fallback = 'Something went wrong.') =>
  (error?.message || fallback).replace(/^.*?ERROR:\s*/, '')

// ---------------------------------------------------------------------------------------------------------------------
// LOTO
// ---------------------------------------------------------------------------------------------------------------------

export type FieldLotoProcedure = {
  id: string
  procedureNumber: string | null
  title: string
  status: string
  revision: number | null
  assetNumber: string | null
  assetName: string | null
  locationId: string | null
  locationName: string | null
  lockedOut: boolean
}

const fold = (value: unknown) => String(value ?? '').toLowerCase()

/**
 * The procedures a worker may follow: approved only (drafts and retired ones are not for the floor), matching the
 * search on number, title or equipment, and at the chosen location (or tied to none). Locked-out equipment first.
 */
export const fieldLotoProcedures = (rows: FieldLotoProcedure[], query: string, locationId: string | null) => {
  const terms = fold(query).split(/\s+/).filter(Boolean)

  return rows
    .filter(row => row.status === 'approved')
    .filter(row => !locationId || !row.locationId || row.locationId === locationId)
    .filter(row => {
      const haystack = [row.procedureNumber, row.title, row.assetNumber, row.assetName, row.locationName].map(fold).join(' ')

      return terms.every(term => haystack.includes(term))
    })
    .sort((a, b) => Number(b.lockedOut) - Number(a.lockedOut) || String(a.assetName || a.title).localeCompare(String(b.assetName || b.title)) || a.id.localeCompare(b.id))
}

/** The revision a LOTO sign-off is kept against: a new revision needs a new signature. */
export const lotoAckVersion = (revision: number | null | undefined) => `rev ${revision || 1}`

// ---------------------------------------------------------------------------------------------------------------------
// JSAs
// ---------------------------------------------------------------------------------------------------------------------

export const JSA_RUN_STATUS_LABELS: Record<string, string> = {
  planned: 'Planned',
  briefing: 'Briefing',
  active: 'Work under way',
  stopped: 'Work stopped',
  completed: 'Completed',
  canceled: 'Canceled'
}

/** Runs still open on the floor. Stopped runs stay listed: the crew needs to see that work is stopped. */
export const FIELD_JSA_OPEN_STATUSES = ['planned', 'briefing', 'active', 'stopped']

export type FieldJsaRunAccess = {
  status: string

  /** The person's own crew row, when they're on the crew. */
  participant: { acknowledgedAt: string | null; requiresAcknowledgement: boolean } | null

  /** jsa_jha.execute reaching this JSA: runs the briefing, can stop work without being on the crew. */
  canExecute: boolean
}

/**
 * What the Field screen offers on a JSA run. Signing is for the person's own crew row while the run is open; stop
 * work is anyone on the crew (stop-work authority) or the person running it, while work is under way.
 */
export const fieldJsaRunActions = (run: FieldJsaRunAccess) => {
  const open = !['completed', 'canceled'].includes(run.status)

  return {
    sign: open && Boolean(run.participant) && !run.participant!.acknowledgedAt,
    signed: Boolean(run.participant?.acknowledgedAt),
    stopWork: run.status === 'active' && (Boolean(run.participant) || run.canExecute)
  }
}

export type FieldJsaRun = { id: string; status: string; locationId: string | null; mine: boolean; needsMySignature: boolean; startedAt: string | null; title: string }

/** Mine first (those waiting on my signature at the top), then work stopped, then the rest by start time. */
export const sortFieldJsaRuns = <T extends FieldJsaRun>(runs: T[]) =>
  [...runs].sort(
    (a, b) =>
      Number(b.needsMySignature) - Number(a.needsMySignature) ||
      Number(b.mine) - Number(a.mine) ||
      Number(b.status === 'stopped') - Number(a.status === 'stopped') ||
      String(a.startedAt || '9999').localeCompare(String(b.startedAt || '9999')) ||
      a.title.localeCompare(b.title) ||
      a.id.localeCompare(b.id)
  )

// ---------------------------------------------------------------------------------------------------------------------
// Permits
// ---------------------------------------------------------------------------------------------------------------------

/** Permits a field screen lists: waiting for approval, approved, active or suspended. Drafts stay on desktop. */
export const FIELD_PERMIT_STATUSES = ['requested', 'approved', 'active', 'suspended']

/**
 * Today's permits: in a field status and starting within the next 24 hours. Open permits past their end time stay
 * listed (they still need closing), as on the desktop board.
 */
export const isFieldPermitNow = (permit: { status: string; valid_from: string; valid_until: string }, now = new Date()) =>
  FIELD_PERMIT_STATUSES.includes(permit.status) && new Date(permit.valid_from).getTime() <= now.getTime() + 24 * 3600_000

export type FieldPermitPerson = { id: string; role: string; personnelId: string | null; removedAt: string | null }

/** The person's roles on the permit (by their personnel record), and their crew rows. */
export const myPermitRoles = (people: FieldPermitPerson[], myPersonnelId: string | null) => {
  const rows = myPersonnelId ? people.filter(person => !person.removedAt && person.personnelId === myPersonnelId) : []

  return { rows, roles: [...new Set(rows.map(row => row.role))].sort() }
}

/**
 * What the Field permit screen offers. The desktop rules (permitActions) decide the workflow buttons; the Field app
 * adds two for the people named on the permit:
 * - sign: acknowledge the permit with a drawn signature, once, while it is approved, active or suspended and not past
 *   its end time;
 * - stop work: anyone on the permit may suspend active work (S18's stop-work rule), with or without permits.request.
 */
export const fieldPermitActions = (
  permit: PermitForActions & { valid_from?: string },
  rights: PermitRights,
  userId: string,
  settings: PermitSettings,
  me: { onPermit: boolean; signed: boolean },
  insideCount = 0,
  now = new Date()
) => {
  const base = permitActions(permit, rights, userId, settings, insideCount, now)
  const expired = new Date(permit.valid_until) <= now

  return {
    ...base,
    sign: me.onPermit && !me.signed && ['approved', 'active', 'suspended'].includes(permit.status) && !expired,
    signed: me.signed,
    stopWork: permit.status === 'active' && (base.suspend || me.onPermit)
  }
}
