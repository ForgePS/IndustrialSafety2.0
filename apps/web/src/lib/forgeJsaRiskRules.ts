/**
 * JSA risk assessment engine (pure logic, no I/O).
 *
 * Score = Likelihood x Severity on a 5 x 5 matrix. Bands come from tenant-configurable thresholds,
 * defaulting to Low 1-4, Moderate 5-9, High 10-16, Critical 17-25.
 *
 * Invariants:
 * - A score is only produced when both likelihood and severity are valid integers 1..5.
 *   An incomplete assessment returns null; it is never coerced to 0.
 * - Scores are always recomputed here (server-side); a client-supplied score is ignored.
 *
 * This file must stay importable with `node --experimental-strip-types` (no path aliases,
 * no runtime imports of other modules).
 */

export type RiskBandKey = 'low' | 'moderate' | 'high' | 'critical'

export type RiskLevel = { value: 1 | 2 | 3 | 4 | 5; key: string; label: string }

export const JSA_LIKELIHOOD_LEVELS: readonly RiskLevel[] = [
  { value: 1, key: 'rare', label: 'Rare' },
  { value: 2, key: 'unlikely', label: 'Unlikely' },
  { value: 3, key: 'possible', label: 'Possible' },
  { value: 4, key: 'likely', label: 'Likely' },
  { value: 5, key: 'almost_certain', label: 'Almost Certain' }
] as const

/**
 * Severity labels per the JSA module specification. The level keys are those of the Forge core
 * 5x5 matrix (forge.core.5x5) so JSA scores stay compatible with the shared risk matrix engine.
 */
export const JSA_SEVERITY_LEVELS: readonly RiskLevel[] = [
  { value: 1, key: 'insignificant', label: 'Negligible' },
  { value: 2, key: 'minor', label: 'Minor' },
  { value: 3, key: 'moderate', label: 'Serious' },
  { value: 4, key: 'major', label: 'Major' },
  { value: 5, key: 'catastrophic', label: 'Catastrophic' }
] as const

export type RiskThreshold = { band: RiskBandKey; label: string; min: number; max: number; color: string }

export const DEFAULT_JSA_RISK_THRESHOLDS: readonly RiskThreshold[] = [
  { band: 'low', label: 'Low', min: 1, max: 4, color: 'green' },
  { band: 'moderate', label: 'Moderate', min: 5, max: 9, color: 'yellow' },
  { band: 'high', label: 'High', min: 10, max: 16, color: 'orange' },
  { band: 'critical', label: 'Critical', min: 17, max: 25, color: 'red' }
] as const

export const RISK_BAND_ORDER: readonly RiskBandKey[] = ['low', 'moderate', 'high', 'critical']

/** Tailwind-friendly classes for each band (green / yellow / orange / red). */
export const RISK_BAND_CLASSES: Record<RiskBandKey, string> = {
  low: 'bg-green-100 text-green-900 border-green-300 dark:bg-green-950 dark:text-green-100',
  moderate: 'bg-yellow-100 text-yellow-900 border-yellow-300 dark:bg-yellow-950 dark:text-yellow-100',
  high: 'bg-orange-100 text-orange-900 border-orange-300 dark:bg-orange-950 dark:text-orange-100',
  critical: 'bg-red-100 text-red-900 border-red-300 dark:bg-red-950 dark:text-red-100'
}

/** Accepts an integer 1..5 (number or numeric string). Anything else is "missing" (null). */
export const toRiskLevel = (value: unknown): number | null => {
  if (value === null || value === undefined || value === '') return null
  const n = typeof value === 'number' ? value : Number(String(value).trim())
  if (!Number.isInteger(n) || n < 1 || n > 5) return null
  return n
}

/** Maps a matrix level key (e.g. 'almost_certain') or a numeric value to 1..5. */
export const likelihoodValue = (value: unknown): number | null => {
  const byKey = JSA_LIKELIHOOD_LEVELS.find(level => level.key === value)
  return byKey ? byKey.value : toRiskLevel(value)
}

export const severityValue = (value: unknown): number | null => {
  const byKey = JSA_SEVERITY_LEVELS.find(level => level.key === value)
  return byKey ? byKey.value : toRiskLevel(value)
}

export const likelihoodKey = (value: unknown) => {
  const n = likelihoodValue(value)
  return n ? JSA_LIKELIHOOD_LEVELS[n - 1].key : null
}

export const severityKey = (value: unknown) => {
  const n = severityValue(value)
  return n ? JSA_SEVERITY_LEVELS[n - 1].key : null
}

/** Likelihood x Severity, or null when either input is missing or invalid. Never 0. */
export const calculateRiskScore = (likelihood: unknown, severity: unknown): number | null => {
  const l = likelihoodValue(likelihood)
  const s = severityValue(severity)
  if (l === null || s === null) return null
  return l * s
}

export type ThresholdValidation = { ok: true } | { ok: false; error: string }

/** Thresholds must cover 1..25 contiguously, without gaps or overlap, in ascending band order. */
export const validateRiskThresholds = (thresholds: readonly RiskThreshold[]): ThresholdValidation => {
  if (!Array.isArray(thresholds) || thresholds.length === 0) {
    return { ok: false, error: 'At least one risk threshold is required.' }
  }

  const sorted = [...thresholds].sort((a, b) => a.min - b.min)
  let expected = 1

  for (const item of sorted) {
    if (!RISK_BAND_ORDER.includes(item.band)) return { ok: false, error: 'Unknown risk band: ' + String(item.band) }
    if (!Number.isInteger(item.min) || !Number.isInteger(item.max)) {
      return { ok: false, error: 'Risk thresholds must be whole numbers.' }
    }
    if (item.min !== expected) {
      return { ok: false, error: 'Risk thresholds must be contiguous; expected a band starting at ' + expected + '.' }
    }
    if (item.max < item.min) return { ok: false, error: 'Risk threshold for ' + item.band + ' ends before it starts.' }
    expected = item.max + 1
  }

  if (expected !== 26) return { ok: false, error: 'Risk thresholds must end at 25.' }

  const bandOrder = sorted.map(item => RISK_BAND_ORDER.indexOf(item.band))
  for (let i = 1; i < bandOrder.length; i++) {
    if (bandOrder[i] <= bandOrder[i - 1]) {
      return { ok: false, error: 'Risk bands must increase in severity as scores increase.' }
    }
  }

  return { ok: true }
}

/** Band for a score, or null when the score is missing. */
export const classifyRiskScore = (
  score: number | null | undefined,
  thresholds: readonly RiskThreshold[] = DEFAULT_JSA_RISK_THRESHOLDS
): RiskThreshold | null => {
  if (score === null || score === undefined || !Number.isInteger(score) || score < 1 || score > 25) return null
  return thresholds.find(item => score >= item.min && score <= item.max) ?? null
}

export type RiskAssessment = {
  likelihood: number | null
  severity: number | null
  score: number | null
  band: RiskBandKey | null
  bandLabel: string | null
  complete: boolean
}

export const assessRisk = (
  likelihood: unknown,
  severity: unknown,
  thresholds: readonly RiskThreshold[] = DEFAULT_JSA_RISK_THRESHOLDS
): RiskAssessment => {
  const l = likelihoodValue(likelihood)
  const s = severityValue(severity)
  const score = calculateRiskScore(l, s)
  const band = classifyRiskScore(score, thresholds)
  return {
    likelihood: l,
    severity: s,
    score,
    band: band?.band ?? null,
    bandLabel: band?.label ?? null,
    complete: score !== null
  }
}

export type HazardRiskInput = {
  initialLikelihood?: unknown
  initialSeverity?: unknown
  residualLikelihood?: unknown
  residualSeverity?: unknown
  validatedLikelihood?: unknown
  validatedSeverity?: unknown
}

export type HazardRiskResult = {
  initial: RiskAssessment
  residual: RiskAssessment
  validated: RiskAssessment
  /** Validated residual when recorded, otherwise the provisional residual. Null scores stay null. */
  effectiveResidual: RiskAssessment & { source: 'validated' | 'provisional' | 'missing' }
}

export const assessHazardRisk = (
  input: HazardRiskInput,
  thresholds: readonly RiskThreshold[] = DEFAULT_JSA_RISK_THRESHOLDS
): HazardRiskResult => {
  const initial = assessRisk(input.initialLikelihood, input.initialSeverity, thresholds)
  const residual = assessRisk(input.residualLikelihood, input.residualSeverity, thresholds)
  const validated = assessRisk(input.validatedLikelihood, input.validatedSeverity, thresholds)

  const effectiveResidual = validated.complete
    ? { ...validated, source: 'validated' as const }
    : residual.complete
      ? { ...residual, source: 'provisional' as const }
      : { ...residual, source: 'missing' as const }

  return { initial, residual, validated, effectiveResidual }
}

export type JsaRiskSummary = {
  hazardCount: number
  maxInitialScore: number | null
  maxInitialBand: RiskBandKey | null
  maxResidualScore: number | null
  maxResidualBand: RiskBandKey | null
  maxValidatedScore: number | null
  maxValidatedBand: RiskBandKey | null
  incompleteInitial: number
  incompleteResidual: number
  missingValidated: number
}

const maxOf = (values: (number | null)[]) => {
  const present = values.filter((value): value is number => value !== null)
  return present.length ? Math.max(...present) : null
}

/** Maximum JSA risk across hazards. Missing scores are counted, never treated as zero. */
export const summarizeJsaRisk = (
  hazards: readonly HazardRiskInput[],
  thresholds: readonly RiskThreshold[] = DEFAULT_JSA_RISK_THRESHOLDS
): JsaRiskSummary => {
  const results = hazards.map(hazard => assessHazardRisk(hazard, thresholds))
  const maxInitialScore = maxOf(results.map(r => r.initial.score))
  const maxResidualScore = maxOf(results.map(r => r.residual.score))
  const maxValidatedScore = maxOf(results.map(r => r.validated.score))

  return {
    hazardCount: hazards.length,
    maxInitialScore,
    maxInitialBand: classifyRiskScore(maxInitialScore, thresholds)?.band ?? null,
    maxResidualScore,
    maxResidualBand: classifyRiskScore(maxResidualScore, thresholds)?.band ?? null,
    maxValidatedScore,
    maxValidatedBand: classifyRiskScore(maxValidatedScore, thresholds)?.band ?? null,
    incompleteInitial: results.filter(r => !r.initial.complete).length,
    incompleteResidual: results.filter(r => !r.residual.complete).length,
    missingValidated: results.filter(r => !r.validated.complete).length
  }
}

export type MatrixCell = { likelihood: number; severity: number; score: number; band: RiskBandKey }

/** 5 x 5 grid for the visual risk matrix, likelihood rows from 5 (top) to 1. */
export const buildRiskMatrixGrid = (
  thresholds: readonly RiskThreshold[] = DEFAULT_JSA_RISK_THRESHOLDS
): MatrixCell[][] =>
  [5, 4, 3, 2, 1].map(likelihood =>
    [1, 2, 3, 4, 5].map(severity => {
      const score = likelihood * severity
      return { likelihood, severity, score, band: (classifyRiskScore(score, thresholds)?.band ?? 'critical') as RiskBandKey }
    })
  )

/** The grid with a company's own bands, from its risk matrix (getRiskMatrix). Cells the matrix lacks keep the default. */
export const riskMatrixGridFrom = (
  matrix: {
    likelihoodLevels: readonly { id: string; numeric_value: number }[]
    severityLevels: readonly { id: string; numeric_value: number }[]
    bands: readonly { id: string; band_key: string }[]
    cells: readonly { likelihood_level_id: string; severity_level_id: string; score: number; risk_band_id: string }[]
  } | null
): MatrixCell[][] => {
  const grid = buildRiskMatrixGrid()

  if (!matrix) return grid

  const likelihood = new Map(matrix.likelihoodLevels.map(l => [l.id, Number(l.numeric_value)]))
  const severity = new Map(matrix.severityLevels.map(l => [l.id, Number(l.numeric_value)]))
  const bands = new Map(matrix.bands.map(b => [b.id, b.band_key]))
  const stored = new Map(matrix.cells.map(c => [likelihood.get(c.likelihood_level_id) + 'x' + severity.get(c.severity_level_id), c]))

  return grid.map(row =>
    row.map(cell => {
      const own = stored.get(cell.likelihood + 'x' + cell.severity)
      const band = own ? bands.get(own.risk_band_id) : null

      return own && RISK_BAND_ORDER.includes(band as RiskBandKey) ? { ...cell, score: Number(own.score), band: band as RiskBandKey } : cell
    })
  )
}

export type RiskPhase = 'initial' | 'residual' | 'validated'

const PHASE_COLUMNS = {
  initial: ['likelihood_key', 'severity_key'],
  residual: ['residual_likelihood_key', 'residual_severity_key'],
  validated: ['validated_likelihood_key', 'validated_severity_key']
} as const

/** Stored hazards counted per matrix cell ("4x5" = likelihood x severity). Unrated ones are counted apart, never placed. */
export const countHazardsByCell = (hazards: readonly Record<string, unknown>[], phase: RiskPhase, grid: readonly (readonly MatrixCell[])[]) => {
  const [likelihoodColumn, severityColumn] = PHASE_COLUMNS[phase]
  const cells = new Map(grid.flat().map(cell => [cell.likelihood + 'x' + cell.severity, cell]))
  const counts = new Map<string, number>()
  let unrated = 0
  let highest: MatrixCell | null = null

  for (const hazard of hazards) {
    const key = likelihoodValue(hazard[likelihoodColumn]) + 'x' + severityValue(hazard[severityColumn])
    const cell = cells.get(key)

    if (!cell) {
      unrated += 1
      continue
    }

    counts.set(key, (counts.get(key) || 0) + 1)
    if (!highest || cell.score > highest.score) highest = cell
  }

  return { counts, unrated, highest: highest as MatrixCell | null }
}

/** Whether a residual band blocks operational approval under the given policy. */
export const residualBandBlocksApproval = (
  band: RiskBandKey | null,
  policy: { blockHighResidual: boolean; blockCriticalResidual: boolean } = {
    blockHighResidual: true,
    blockCriticalResidual: true
  }
) => {
  if (band === 'critical') return policy.blockCriticalResidual
  if (band === 'high') return policy.blockHighResidual
  return false
}
