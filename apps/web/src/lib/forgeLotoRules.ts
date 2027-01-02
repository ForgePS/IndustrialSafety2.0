/**
 * Pure Lockout / Tagout rules shared by pages, server actions, the printable sheet and tests.
 * Ported from Industrial 1.0 (legacy/forge-platform/apps/industrial-web/src/lib/loto.ts,
 * loto-image-annotations.ts and apps/platform-api/src/modules/industrial/loto-print.ts).
 */

// ---------------------------------------------------------------------------
// Energy letters and colours
// ---------------------------------------------------------------------------

export type LotoEnergyLetter = 'E' | 'P' | 'H' | 'W' | 'C' | 'G' | 'M' | 'T' | 'CG'

export const LOTO_ENERGY_LETTER_META: Record<LotoEnergyLetter, { bg: string; fg: string; label: string }> = {
  E: { bg: '#dc2626', fg: '#ffffff', label: 'Electrical' },
  P: { bg: '#2563eb', fg: '#ffffff', label: 'Pneumatic' },
  C: { bg: '#ea580c', fg: '#ffffff', label: 'Chemical' },
  G: { bg: '#eab308', fg: '#111827', label: 'Gravity' },
  M: { bg: '#7c3aed', fg: '#ffffff', label: 'Mechanical' },
  T: { bg: '#111827', fg: '#ffffff', label: 'Thermal' },
  W: { bg: '#16a34a', fg: '#ffffff', label: 'Water' },
  CG: { bg: '#800000', fg: '#ffffff', label: 'Controlled Gravity' },
  H: { bg: '#92400e', fg: '#ffffff', label: 'Hydraulic' }
}

/** 2.0 energy-type lookup keys mapped to 1.0's letters. */
const ENERGY_TYPE_LETTER: Record<string, LotoEnergyLetter> = {
  electrical: 'E',
  pneumatic: 'P',
  hydraulic: 'H',
  water: 'W',
  chemical: 'C',
  gravity: 'G',
  controlled_gravity: 'CG',
  mechanical: 'M',
  thermal: 'T'
}

/**
 * The letter for an energy source. A tag code ("E-4 480V", "CG-1") wins; otherwise the energy type
 * (2.0 lookup key or 1.0 free-text name) decides.
 */
export const lotoEnergyLetter = (code?: string | null, energyType?: string | null): LotoEnergyLetter | null => {
  const cleanCode = typeof code === 'string' ? code.trim().toUpperCase() : ''

  if (cleanCode) {
    const match = cleanCode.match(/^(CG)(?=[\s\-_0-9]|$)/) || cleanCode.match(/^([EPHWGMT]|C)(?=[\s\-_0-9]|$)/)

    if (match?.[1]) return match[1] as LotoEnergyLetter
  }

  const name = typeof energyType === 'string' ? energyType.trim().toLowerCase() : ''

  if (!name) return null
  if (ENERGY_TYPE_LETTER[name]) return ENERGY_TYPE_LETTER[name]
  if (name.includes('controlled gravity') || name === 'cg') return 'CG'
  if (name.includes('electric')) return 'E'
  if (name.includes('pneumatic') || /\bair\b/.test(name)) return 'P'
  if (name.includes('hydraulic')) return 'H'
  if (name.includes('water')) return 'W'
  if (name.includes('chemical')) return 'C'
  if (name.includes('gravity')) return 'G'
  if (name.includes('mechanic')) return 'M'
  if (name.includes('thermal') || name.includes('heat') || name.includes('steam')) return 'T'

  return null
}

export const lotoEnergyBadge = (code?: string | null, energyType?: string | null) => {
  const letter = lotoEnergyLetter(code, energyType)

  if (!letter) return { letter: null, bg: '#475569', fg: '#ffffff', label: 'Energy' }

  return { letter, ...LOTO_ENERGY_LETTER_META[letter] }
}

// ---------------------------------------------------------------------------
// Procedure content defaults (1.0 text)
// ---------------------------------------------------------------------------

export type LotoPrecaution = { key: string; category: string; text: string }
export type LotoSequenceStep = { step: string; description: string }
export type LotoRestorationCheck = { key: string; label: string }

export const LOTO_DEFAULT_PRECAUTIONS: Array<LotoPrecaution & { shortName: string }> = [
  { key: 'machine-general', shortName: 'Machine / general', category: 'General', text: 'Ensure machine has come to a complete stop before proceeding.' },
  { key: 'capacitor', shortName: 'Capacitor', category: 'Electrical', text: 'This machine has internal capacitors. You must ensure they are fully discharged before proceeding.' },
  { key: 'chiller', shortName: 'Chiller', category: 'Thermal', text: 'This machine is capable of generating extremely cold temperatures. Allow it to return to room temperature before proceeding.' },
  { key: 'injection-molder', shortName: 'Injection Molder', category: 'Thermal', text: 'Machine generates extreme heat and pressure. Ensure pressure has vented and press is room temperature before proceeding.' },
  { key: 'piping-systems', shortName: 'Piping Systems', category: 'Hydraulic', text: 'Piping systems can store energy hydraulically. Ensure pressures are isolated and/or have been relieved before proceeding.' },
  { key: 'crane', shortName: 'Crane', category: 'Mechanical', text: 'Crane is suspended overhead. Unload and secure crane before proceeding.' },
  { key: 'pneumatic-equipment', shortName: 'Pneumatic Equipment', category: 'Pneumatic', text: 'Pneumatic equipment can store energy. Ensure pressures have bled off before proceeding.' },
  { key: 'steam-pressure-hazard', shortName: 'Steam Pressure Hazard', category: 'Thermal', text: 'Steam pressure and burn hazard. Ensure steam and heat have dissipated before proceeding.' },
  { key: 'thermal-energy-hazard', shortName: 'Thermal Energy Hazard', category: 'Thermal', text: 'Thermal energy and burn hazard. Ensure heat has dissipated before proceeding.' },
  { key: 'raised-load', shortName: 'Raised Load', category: 'Mechanical', text: 'Potential energy is stored with a raised load. Lower unit to lowest position or block in place before proceeding.' },
  { key: 'confined-space', shortName: 'Confined Space', category: 'General', text: 'Confined Space. Authorized personnel only. Permits are required before entering. Follow all Confined Space procedures.' },
  { key: 'fans', shortName: 'Fans', category: 'Mechanical', text: 'Ensure fan has come to a complete stop before proceeding.' },
  { key: 'chemical-hazards', shortName: 'Chemical hazards', category: 'Chemical', text: 'Chemical hazard - reference SDS. Wear proper PPE. Ensure ventilation is adequate and all chemicals are accounted for before proceeding.' },
  { key: 'hydraulic', shortName: 'Hydraulic', category: 'Hydraulic', text: 'Hydraulic equipment can store energy. Ensure to relieve pressure per manufacturers instruction.' },
  { key: 'hydraulic-pneumatic', shortName: 'Hydraulic pneumatic', category: 'Hydraulic', text: 'Hydraulic and pneumatic equipment can store energy. Ensure to relieve pressure per manufacturers instruction.' },
  { key: 'refrigeration', shortName: 'Refrigeration', category: 'Chemical', text: 'Refrigerant gas present. Authorized personnel only to service equipment.' },
  { key: 'radiation', shortName: 'Radiation', category: 'General', text: 'Radiation present. Authorized personnel only to service equipment.' },
  { key: 'flammable-gases-liquids', shortName: 'Flammable gases / liquids', category: 'Chemical', text: 'Flammable gases or liquids present. Ensure all lines have been purged prior to servicing.' },
  { key: 'working-at-heights', shortName: 'Working at heights', category: 'General', text: 'Proper use of mobile lift or ladder required.' },
  { key: 'pinch-point-hazard', shortName: 'Pinch Point Hazard', category: 'Mechanical', text: 'Pinch point hazard. Ensure equipment has come to a complete stop before proceeding. Shutdown adjacent equipment to avoid potential injury.' },
  { key: 'upstream-downstream', shortName: 'Upstream/Downstream', category: 'General', text: 'Upstream and downstream equipment may also require LOTO before performing service.' },
  { key: 'plc-controlled-equipment', shortName: 'PLC Controlled Equipment', category: 'Electrical', text: 'Electricity is controlled via PLC. Ensure with the operator that the equipment is switched OFF at the control system.' },
  { key: 'interconnected-equipment', shortName: 'Interconnected Equipment', category: 'Mechanical', text: 'Beware of pinch points. Nearby, interconnected, and adjacent machinery must also be de-energized and locked out.' }
]

export const LOTO_DEFAULT_PRINT_PURPOSE =
  'To protect authorized employees against unexpected or unplanned activation of equipment or energy while servicing equipment.'

export const LOTO_DEFAULT_PRINT_SCOPE =
  'Utilize this procedure for all scheduled PM shutdowns, any maintenance task that requires you to place your body in harms way of the equipment, or if you have to leave the area while the equipment is in service.'

export const LOTO_DEFAULT_PRINT_ENFORCEMENT =
  'Failure to properly follow lockout-tagout procedure may result in corrective action up to and including termination.'

export const LOTO_DEFAULT_SHUTDOWN_SEQUENCE: LotoSequenceStep[] = [
  { step: 'Notify Employees', description: 'Notify all affected employees that servicing or maintenance is required on a machine or equipment, and that the machine or equipment must be shut down and locked out to perform the servicing or maintenance.' },
  { step: 'Review Lockout Procedure', description: 'The authorized employee shall refer to the company procedure to identify the type and magnitude of the energy that the machine or equipment utilizes, shall understand the hazards of the energy, and shall know the methods to control the energy.' },
  { step: 'Perform Machine Stop', description: 'If the machine or equipment is operating, shut it down by the normal stopping procedure (depress stop button, open toggle switch, etc.).' },
  { step: 'Isolate Energy', description: 'De-activate the energy isolating device(s) so that the machine or equipment is isolated from the energy source(s).' },
  { step: 'Lockout Energy', description: 'Lock out the energy isolating device(s) with assigned individual lock(s).' },
  { step: 'Dissipate Energy', description: 'Stored or residual energy (such as that in capacitors, springs, elevated machine members, rotating flywheels, hydraulic systems, and air, gas, steam, or water pressure, etc.) must be dissipated or restrained by methods such as grounding, repositioning, blocking, bleeding down, etc.' },
  { step: 'Attempt Restart', description: 'Ensure that the equipment is disconnected from the energy source(s) by first checking that no personnel are exposed, then verify the isolation of the equipment by operating the push button or other normal operating control(s) or by testing to make certain the equipment will not operate. Caution: Return operating control(s) to neutral or "off" position after verifying the isolation of the equipment.' }
]

export const LOTO_DEFAULT_RESTORE_SEQUENCE: LotoSequenceStep[] = [
  { step: 'Check Machine', description: 'Check the machine or equipment and the immediate area around the machine or equipment to ensure that nonessential items have been removed and that the machine or equipment components are operationally intact.' },
  { step: 'Check Area', description: 'Check the work area to ensure that all employees have been safely positioned or removed from the area.' },
  { step: 'Verify Machine', description: 'Verify that the controls are in neutral.' },
  { step: 'Remove Lockout', description: 'Remove the lockout devices and reenergize the machine or equipment. Note: The removal of some forms of blocking may require reenergization of the machine before safe removal.' },
  { step: 'Notify Employees', description: 'Notify affected employees that the servicing or maintenance is completed and the machine or equipment is ready for use.' }
]

/** Used when a procedure lists no restoration checks; mirrors forge_loto_build_snapshot. */
export const LOTO_DEFAULT_RESTORATION_CHECK: LotoRestorationCheck = {
  key: 'area_clear',
  label: 'Restoration complete: tools removed, guards replaced, area clear and affected employees notified.'
}

const text = (value: unknown, max: number) => (typeof value === 'string' ? value.trim().slice(0, max) : '')

const slug = (value: string) =>
  value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)

/** Cleans precautions from a form: drops blanks and duplicates, keeps at most 40. */
export const normalizePrecautions = (input: unknown): LotoPrecaution[] => {
  if (!Array.isArray(input)) return []

  const seen = new Set<string>()
  const result: LotoPrecaution[] = []

  for (const item of input) {
    const body = text((item as any)?.text, 1000)

    if (!body) continue

    const key = text((item as any)?.key, 80) || 'custom-' + slug(body)

    if (seen.has(key)) continue
    seen.add(key)
    result.push({ key, category: text((item as any)?.category, 60) || 'General', text: body })
  }

  return result.slice(0, 40)
}

/** Cleans a shutdown or restore sequence: both fields required per row, at most 20 rows. */
export const normalizeSequence = (input: unknown): LotoSequenceStep[] => {
  if (!Array.isArray(input)) return []

  return input
    .map(item => ({ step: text((item as any)?.step, 120), description: text((item as any)?.description, 2000) }))
    .filter(item => item.step && item.description)
    .slice(0, 20)
}

/** Cleans restoration checks. Keys are derived from labels and kept unique. */
export const normalizeRestorationChecks = (input: unknown): LotoRestorationCheck[] => {
  if (!Array.isArray(input)) return []

  const seen = new Set<string>()
  const result: LotoRestorationCheck[] = []

  for (const item of input) {
    const label = text((item as any)?.label, 300)

    if (!label) continue

    let key = text((item as any)?.key, 80) || slug(label) || 'check'
    let n = 2

    while (seen.has(key)) key = slug(label) + '-' + n++
    seen.add(key)
    result.push({ key, label })
  }

  return result.slice(0, 20)
}

/** Content to print or show, with 1.0's defaults filling anything the procedure leaves empty. */
export const effectiveLotoContent = (procedure: {
  print_purpose?: string | null
  print_scope?: string | null
  print_enforcement?: string | null
  shutdown_sequence?: unknown
  restore_sequence?: unknown
  restoration_checks?: unknown
}) => {
  const shutdown = normalizeSequence(procedure.shutdown_sequence)
  const restore = normalizeSequence(procedure.restore_sequence)
  const checks = normalizeRestorationChecks(procedure.restoration_checks)

  return {
    purpose: procedure.print_purpose?.trim() || LOTO_DEFAULT_PRINT_PURPOSE,
    scope: procedure.print_scope?.trim() || LOTO_DEFAULT_PRINT_SCOPE,
    enforcement: procedure.print_enforcement?.trim() || LOTO_DEFAULT_PRINT_ENFORCEMENT,
    shutdownSequence: shutdown.length ? shutdown : LOTO_DEFAULT_SHUTDOWN_SEQUENCE,
    restoreSequence: restore.length ? restore : LOTO_DEFAULT_RESTORE_SEQUENCE,
    restorationChecks: checks.length ? checks : [LOTO_DEFAULT_RESTORATION_CHECK]
  }
}

// ---------------------------------------------------------------------------
// Photo arrows
// ---------------------------------------------------------------------------

/** One arrow on a photo. Coordinates are fractions of the image (0 to 1); x2/y2 is the tip. */
export type LotoArrow = { id: string; x1: number; y1: number; x2: number; y2: number }

export const LOTO_ARROW_COLOR = '#dc2626'
export const LOTO_MAX_ARROWS = 30
const MIN_ARROW_LENGTH_SQUARED = 0.00005

const clamp01 = (value: unknown) => {
  const n = typeof value === 'number' ? value : Number(value)

  if (!Number.isFinite(n)) return null

  return Math.min(1, Math.max(0, n))
}

/** Clamps coordinates into the image and drops broken or zero-length arrows (1.0 rule). */
export const normalizeLotoArrows = (input: unknown): LotoArrow[] => {
  if (!Array.isArray(input)) return []

  const result: LotoArrow[] = []

  for (const [index, item] of input.entries()) {
    const x1 = clamp01((item as any)?.x1)
    const y1 = clamp01((item as any)?.y1)
    const x2 = clamp01((item as any)?.x2)
    const y2 = clamp01((item as any)?.y2)

    if (x1 == null || y1 == null || x2 == null || y2 == null) continue
    if ((x2 - x1) ** 2 + (y2 - y1) ** 2 < MIN_ARROW_LENGTH_SQUARED) continue

    const rawId = typeof (item as any)?.id === 'string' ? (item as any).id.slice(0, 40) : ''

    result.push({ id: rawId || 'a' + index, x1, y1, x2, y2 })
  }

  return result.slice(0, LOTO_MAX_ARROWS)
}

/** Points of the filled arrow head at the tip, in the same 0..1 space, for an SVG polygon. */
export const lotoArrowHead = (arrow: LotoArrow, aspect = 1, size = 0.045) => {
  const dx = (arrow.x2 - arrow.x1) * aspect
  const dy = arrow.y2 - arrow.y1
  const length = Math.hypot(dx, dy) || 1
  const ux = dx / length
  const uy = dy / length
  const baseX = arrow.x2 * aspect - ux * size
  const baseY = arrow.y2 - uy * size
  const half = size * 0.55
  const left = [(baseX - uy * half) / aspect, baseY + ux * half]
  const right = [(baseX + uy * half) / aspect, baseY - ux * half]

  return [[arrow.x2, arrow.y2], left, right] as Array<[number, number]>
}

// ---------------------------------------------------------------------------
// Photo text labels (kept in the same list as the arrows)
// ---------------------------------------------------------------------------

export const LOTO_LABEL_SIZES = ['small', 'medium', 'large'] as const
export type LotoLabelSize = (typeof LOTO_LABEL_SIZES)[number]

/** One text label on a photo. x/y is its centre, as fractions of the image (0 to 1). */
export type LotoLabel = { id: string; text: string; x: number; y: number; size: LotoLabelSize }
export type LotoAnnotation = LotoArrow | LotoLabel

export const LOTO_MAX_LABELS = 30
export const LOTO_LABEL_MAX_LENGTH = 60

/** Letter height as a fraction of the photo's longer side, like the arrows' thickness. */
const LABEL_HEIGHT: Record<LotoLabelSize, number> = { small: 0.03, medium: 0.045, large: 0.07 }

/** Clamps positions into the image, tidies spaces and drops labels with no text. */
export const normalizeLotoLabels = (input: unknown): LotoLabel[] => {
  if (!Array.isArray(input)) return []

  const result: LotoLabel[] = []

  for (const [index, item] of input.entries()) {
    const raw = item as any
    const text = typeof raw?.text === 'string' ? raw.text.replace(/\s+/g, ' ').trim().slice(0, LOTO_LABEL_MAX_LENGTH).trim() : ''
    const x = clamp01(raw?.x)
    const y = clamp01(raw?.y)

    if (!text || x == null || y == null) continue

    const rawId = typeof raw.id === 'string' ? raw.id.slice(0, 40) : ''

    result.push({ id: rawId || 't' + index, text, x, y, size: LOTO_LABEL_SIZES.includes(raw.size) ? raw.size : 'medium' })
  }

  return result.slice(0, LOTO_MAX_LABELS)
}

/** Everything drawn on a photo, as it is stored: the arrows, then the labels. */
export const normalizeLotoAnnotations = (input: unknown): LotoAnnotation[] => [...normalizeLotoArrows(input), ...normalizeLotoLabels(input)]

// Arial Bold's own letter widths for the characters from space to ~, in thousandths of the letter height.
const ARIAL_BOLD = [
  278, 333, 474, 556, 556, 889, 722, 238, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 333, 333, 584, 584, 584, 611,
  975, 722, 722, 722, 722, 667, 611, 778, 722, 278, 556, 722, 611, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 333, 278, 333, 584, 556,
  333, 556, 611, 556, 611, 556, 333, 611, 611, 278, 278, 556, 278, 889, 611, 611, 611, 611, 389, 556, 333, 611, 556, 778, 556, 556, 500, 389, 280, 389, 584
]

/** How wide text is, in letter heights. Accented letters count as their base letter; anything else as a full square. */
const textWidth = (text: string) =>
  [...text.normalize('NFC')].reduce((sum, letter) => sum + (ARIAL_BOLD[letter.normalize('NFD').charCodeAt(0) - 32] ?? 1000), 0) / 1000

/** Where a label is drawn on a photo of w by h: its lines and its box, wrapped and kept inside the photo. */
export const lotoLabelBox = (label: LotoLabel, w: number, h: number) => {
  const pad = 0.35
  let fontSize = Math.max(w, h) * LABEL_HEIGHT[label.size]
  const limit = Math.max(1, (w * 0.7) / fontSize - pad * 2)
  const lines: string[] = []

  for (const word of label.text.split(' ')) {
    const joined = lines.length ? lines[lines.length - 1] + ' ' + word : word

    if (lines.length && textWidth(joined) <= limit) lines[lines.length - 1] = joined
    else lines.push(word)
  }

  const widest = Math.max(...lines.map(textWidth)) + pad * 2
  const tall = lines.length * 1.2 + pad

  // A long word, or many lines on a narrow photo: smaller letters rather than text outside the photo.
  fontSize = Math.min(fontSize, w / widest, h / tall)

  const width = widest * fontSize
  const height = tall * fontSize
  const left = Math.min(w - width, Math.max(0, label.x * w - width / 2))
  const top = Math.min(h - height, Math.max(0, label.y * h - height / 2))

  // lineWidths: the drawing holds each line to its width, so another font on the viewer's device can't spill out.
  return { lines, lineWidths: lines.map(line => textWidth(line) * fontSize), fontSize, left, top, width, height, lineTop: (pad / 2) * fontSize }
}

export const LOTO_PHOTO_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const
export const LOTO_PHOTO_MAX_BYTES = 10 * 1024 * 1024
export const LOTO_PHOTOS_PER_SLOT = 6

// ---------------------------------------------------------------------------
// Lockouts
// ---------------------------------------------------------------------------

export type LockoutStatus = 'in_progress' | 'verified' | 'completed' | 'canceled'

export const LOCKOUT_STATUS_LABELS: Record<LockoutStatus, string> = {
  in_progress: 'Issued',
  verified: 'Verified',
  completed: 'Returned to Service',
  canceled: 'Canceled'
}

export const isOpenLockout = (status: string) => status === 'in_progress' || status === 'verified'

type LockoutState = {
  status: string
  try_start_required: boolean
  step_checks: Record<string, unknown> | null
  procedure_snapshot: { steps?: Array<{ id: string }>; restoration_checks?: LotoRestorationCheck[] } | null
}

type LockRow = { removed_at: string | null }

/**
 * What stands between a lockout and its next stage. The database enforces the same rules
 * (forge_loto_verify_lockout / forge_loto_complete_lockout); this is for showing them.
 */
export const lockoutBlockers = (lockout: LockoutState, locks: LockRow[]) => {
  const steps = lockout.procedure_snapshot?.steps || []
  const checks = lockout.step_checks || {}
  const uncheckedSteps = steps.filter(step => !(step.id in checks)).length
  const activeLocks = locks.filter(lock => !lock.removed_at).length

  return {
    uncheckedSteps,
    activeLocks,
    canVerify: lockout.status === 'in_progress' && uncheckedSteps === 0 && activeLocks > 0,
    canComplete: lockout.status === 'verified' && activeLocks === 0,
    canCancel: isOpenLockout(lockout.status) && activeLocks === 0
  }
}

/** The calendar day (YYYY-MM-DD) it is in a time zone: LOTO records carry the company's day, not UTC's. */
export const dayIn = (timeZone: string, now = new Date()) =>
  new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now)

/** The same day a year on (YYYY-MM-DD), 28 February for a leap day: when an annual review next falls due. */
export const oneYearAfter = (dateIso: string) => {
  const [year, month, day] = dateIso.split('-').map(Number)
  const next = new Date(Date.UTC(year + 1, month - 1, day))

  if (next.getUTCMonth() !== month - 1) next.setUTCDate(0)

  return next.toISOString().slice(0, 10)
}

/**
 * The next review date to keep when a periodic review is recorded: the date entered, else a year after a satisfactory
 * review. Any other result sends the procedure back to Draft, and it keeps the date it had.
 */
export const nextLotoReviewDate = ({ entered, result, current, todayIso }: { entered: string | null; result: string; current: string | null; todayIso: string }) =>
  entered || (result === 'satisfactory' ? oneYearAfter(todayIso) : current)

/** Whether an approved procedure has no next review date, so it can never show as overdue. */
export const lotoReviewUnscheduled = (procedure: { status: string; next_review_date: string | null }) =>
  procedure.status === 'approved' && !procedure.next_review_date

/** Whether the procedure's periodic review is past due on the given day (YYYY-MM-DD). */
export const lotoReviewOverdue = (procedure: { status: string; next_review_date: string | null }, todayIso: string) =>
  procedure.status === 'approved' && Boolean(procedure.next_review_date) && String(procedure.next_review_date) < todayIso

/**
 * The warning on a LOTO procedure that a sticker opens although it isn't approved (a 1.0 sticker on that procedure), or
 * null for an approved one. People lock out equipment from this page, so any other status warns.
 */
export const lotoNotApprovedNotice = (status: string | null | undefined): { label: string; title: string; text: string } | null => {
  if (status === 'approved') return null

  const stop = 'Do not lock out or service this equipment from it alone. Contact your supervisor first.'

  if (status === 'draft') return { label: 'Draft', title: 'Draft – not approved', text: `This procedure is still a draft and has not been approved. ${stop}` }
  if (status === 'review') return { label: 'In review', title: 'In review – not approved', text: `This procedure is still being reviewed and has not been approved. ${stop}` }
  if (status === 'retired') return { label: 'Retired', title: 'Retired – no longer approved', text: `This procedure has been retired and is no longer approved for use. ${stop}` }

  return { label: 'Not approved', title: 'Not approved', text: `This procedure has not been approved. ${stop}` }
}
