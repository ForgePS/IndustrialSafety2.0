/**
 * Port slice 33: the Executive Walkthrough script and its rules, in plain TypeScript (no imports), so the player, the
 * studio, the public link and the tests share one source.
 *
 * The script is 1.0's "Forge Industrial Safety – Complete Platform Overview" (legacy/forge-platform
 * packages/contracts/src/walkthrough-studio.ts): 22 chapters of one scene each, with 1.0's narration. Routes point at
 * 2.0's pages. Each scene names the permission its page needs; in the app a scene the viewer can't open is skipped, as
 * 1.0 skipped modules that weren't available. A company changes narration, length or hides scenes in the studio
 * (1.0 scene_overrides); the database checks the same limits (forge_walkthrough_overrides_ok).
 */

export type WalkthroughCard = 'opening' | 'closing'

export type WalkthroughScene = {
  id: string
  chapter: string
  name: string

  /** The 2.0 page shown behind the narration in the app. */
  route: string

  /** The page's permission; null when anyone signed in can open it. */
  permission: string | null
  durationMs: number
  narration: string

  /** Opening and closing scenes show a title card with the company logo. */
  card?: WalkthroughCard
}

export type SceneOverride = { narrationText?: string; durationMs?: number; hidden?: boolean }

export type WalkthroughSettings = {
  enabled: boolean
  voiceProfile: VoiceProfileId
  narrationSpeed: number
  captionsDefault: boolean
  includeIntro: boolean
  includeOutro: boolean
  closingText: string | null
  sceneOverrides: Record<string, SceneOverride>
}

export const WALKTHROUGH_TITLE = 'Forge Industrial Safety – Complete Platform Overview'
export const WALKTHROUGH_DESCRIPTION =
  'A guided demonstration of the Forge Industrial Safety platform across personnel, training, incidents, compliance, operations, communication, and reporting.'
export const WALKTHROUGH_TAGLINE = 'One Platform. Total Safety Visibility.'
export const WALKTHROUGH_CLOSING_TAGLINE = 'Connected Safety. One Platform.'

/** 1.0's runtime monitor: green to 9:15, yellow to 9:30, orange to 9:45, red beyond. */
export const RUNTIME_GREEN_MS = (9 * 60 + 15) * 1000
export const RUNTIME_YELLOW_MS = (9 * 60 + 30) * 1000
export const RUNTIME_ORANGE_MS = (9 * 60 + 45) * 1000
export const TRANSITION_MS = 350
export const WORDS_PER_MINUTE = 150
export const SPEED_MIN = 90
export const SPEED_MAX = 115
export const SCENE_MIN_MS = 5000
export const SCENE_MAX_MS = 120000
export const NARRATION_MAX = 2000
export const CLOSING_TEXT_MAX = 500

/** 1.0's six professional narration voices (Polly). In 33a the browser speaks with the closest voice it has. */
export const VOICE_PROFILES = [
  { id: 'forge-female-warm', label: 'Professional Female — Warm', gender: 'female', providerVoice: 'Danielle' },
  { id: 'forge-female-executive', label: 'Professional Female — Executive', gender: 'female', providerVoice: 'Ruth' },
  { id: 'forge-female-southern', label: 'Professional Female — Southern Neutral', gender: 'female', providerVoice: 'Joanna' },
  { id: 'forge-male-professional', label: 'Professional Male — Professional', gender: 'male', providerVoice: 'Matthew' },
  { id: 'forge-male-conversational', label: 'Professional Male — Conversational (recommended)', gender: 'male', providerVoice: 'Stephen' },
  { id: 'forge-male-executive', label: 'Professional Male — Executive', gender: 'male', providerVoice: 'Gregory' }
] as const

export type VoiceProfileId = (typeof VOICE_PROFILES)[number]['id']

export const DEFAULT_VOICE: VoiceProfileId = 'forge-male-conversational'

export const DEFAULT_SETTINGS: WalkthroughSettings = {
  enabled: true,
  voiceProfile: DEFAULT_VOICE,
  narrationSpeed: 100,
  captionsDefault: true,
  includeIntro: true,
  includeOutro: true,
  closingText: null,
  sceneOverrides: {}
}

const scene = (
  id: string,
  name: string,
  route: string,
  permission: string | null,
  seconds: number,
  narration: string,
  card?: WalkthroughCard
): WalkthroughScene => ({ id, chapter: name, name, route, permission, durationMs: seconds * 1000, narration, ...(card ? { card } : {}) })

export const WALKTHROUGH_SCENES: readonly WalkthroughScene[] = [
  scene(
    'introduction',
    'Introduction',
    '/dashboard',
    null,
    25,
    "Welcome to Forge Industrial Safety. Forge brings personnel, training, incident management, compliance, inspections, equipment, communication, and day-to-day safety operations together in one connected platform. In the next few minutes, we'll take a quick look at how Forge helps safety teams manage their operation from one system.",
    'opening'
  ),
  scene(
    'analytics',
    'Analytics',
    '/analytics',
    'analytics.view',
    22,
    'The Analytics module is the Safety Intelligence Center for the platform. It brings together live safety scores, period comparisons, incident and inspection trends, department performance, and injury hotspots so leaders can see what is improving and where attention is still needed.'
  ),
  scene(
    'personnel',
    'Personnel',
    '/personnel',
    'personnel.view',
    25,
    'Personnel gives the safety team a centralized employee record instead of information being spread across spreadsheets, paper files, and separate systems. From one employee profile, authorized users can review contact information, department and location assignments, certifications, training history, documents, assigned equipment, and related safety records.'
  ),
  scene(
    'training',
    'Training',
    '/training',
    'training.view',
    25,
    'The Training module handles both company-wide and employee-specific training. Administrators can build courses, assign required training by employee, department, division, or location, monitor completion, track scores, manage recurring requirements, and quickly identify overdue or upcoming training from the same system.'
  ),
  scene(
    'my-training',
    'My Training',
    '/my-training',
    'my_training.view',
    20,
    'Employees receive a much simpler experience through My Training. They can immediately see what has been assigned, what is due, begin available courses, review completed training, and access their individual training transcript without navigating the administrative side of Forge.'
  ),
  scene(
    'incidents',
    'Incidents',
    '/incidents',
    'incidents.view',
    30,
    'Incident Management creates one structured location for documenting workplace events. Forge can capture the initial report, people involved, injury information, photographs, investigations, contributing factors, corrective actions, and follow-up activity while maintaining a complete history of the event.'
  ),
  scene(
    'osha',
    'OSHA',
    '/osha',
    'osha.view',
    30,
    'The OSHA section connects compliance reporting directly to the underlying incident information. Authorized safety personnel can review recordability decisions, maintain the OSHA 300 Log, manage the supporting information needed for OSHA 301 reporting, prepare the 300A annual summary, and reduce duplicate data entry.'
  ),
  scene(
    'workers-comp',
    'Workers Compensation',
    '/workers-comp',
    'workers_comp.view',
    25,
    'Workers Compensation extends the incident workflow into claim management. The safety team can track claim status, related incidents, documentation, medical or work restrictions where authorized, important dates, communications, and follow-up activity without creating a completely separate tracking process.'
  ),
  scene(
    'inspections',
    'Inspections',
    '/inspections',
    'inspections.view',
    25,
    'Forge Inspections allows organizations to standardize inspections across locations and operations. Teams can build reusable inspection templates, schedule recurring inspections, complete them from mobile devices, document deficiencies with photographs, assign corrective actions, and track unresolved findings to completion.'
  ),
  scene(
    'dot',
    'DOT',
    '/dot',
    'dot.view',
    22,
    'The DOT module helps transportation operations keep driver and vehicle compliance information organized. Required records, documents, expiration dates, driver information, vehicle details, and compliance status can be monitored centrally with upcoming requirements surfaced before they become a problem.'
  ),
  scene(
    'equipment',
    'Assets & Equipment',
    '/assets',
    'assets_equipment.view',
    22,
    'Assets and Equipment provides a central record for safety equipment, machinery, tools, and other trackable assets. Each asset can maintain identifying information, location, inspections, maintenance history, documentation, employee assignments, and its own QR-enabled record.'
  ),
  scene(
    'fleet',
    'Fleet',
    '/fleet',
    'fleet.view',
    22,
    'Fleet Management provides the same visibility for company vehicles. Forge can track vehicle specifications, mileage, insurance, registration and renewal dates, maintenance activity, assigned drivers, documentation, and other information needed to manage the fleet.'
  ),
  scene(
    'safety-supplies',
    'Safety Supplies',
    '/supplies',
    'supplies.view',
    20,
    'Safety Supplies combines inventory management with employee requests. Administrators can monitor available quantities and minimum stock levels while employees can request needed safety supplies through Forge or by scanning a location-specific QR code.'
  ),
  scene(
    'loto',
    'Lockout/Tagout',
    '/loto',
    'loto.view',
    28,
    'Lockout Tagout procedures can be connected directly to individual equipment. Procedures can document energy sources, isolation points, shutdown steps, verification requirements, photographs, equipment information, and revision history, while QR access places the correct procedure directly at the machine.'
  ),
  scene(
    'emergency-alerts',
    'Emergency Alerts',
    '/emergency',
    'emergency_management.view',
    25,
    'Emergency Alerts gives authorized personnel a centralized method for communicating urgent information. Alerts can be targeted by location, division, department, or employee group and distributed through configured communication channels, with acknowledgement tracking available when confirmation is required.'
  ),
  scene(
    'tasks',
    'Tasks',
    '/tasks',
    'tasks.view',
    18,
    'Tasks turn safety follow-up into accountable work. Tasks can be assigned to specific employees, given priorities and due dates, connected to other Forge records, and tracked through completion.'
  ),
  scene(
    'calendar',
    'Calendar',
    '/calendar',
    'calendar.view',
    18,
    'The Forge Calendar brings upcoming safety activity together visually. Training, inspections, tasks, meetings, deadlines, and other scheduled activity can be displayed without maintaining separate calendars throughout the organization.'
  ),
  scene(
    'reminders',
    'Reminders',
    '/reminders',
    'calendar.view',
    15,
    'Reminders provide a lightweight way to make sure important items are not forgotten. Users can create personal reminders or, where permitted, send reminders to others and receive them directly within Forge.'
  ),
  scene(
    'messaging',
    'Messaging',
    '/messaging',
    null,
    18,
    'Built-in Messaging keeps operational communication closer to the work itself. Employees can communicate individually or through approved groups while conversations and relevant Forge information remain accessible from the same platform.'
  ),
  scene(
    'reporting',
    'Reporting',
    '/reporting',
    'reporting.view',
    20,
    'Reporting complements Analytics with filterable dashboards, charts, and exportable reports. Authorized users can dig into incidents, inspections, training, compliance, equipment, fleet, and corrective actions when they need a shareable operational view.'
  ),
  scene(
    'qr-management',
    'QR Management',
    '/qr',
    'qr_management.view',
    25,
    'QR Management connects the physical workplace to the digital safety system. Forge QR codes can provide fast access to equipment records, inspections, Lockout Tagout procedures, safety supply requests, and other approved workflows while allowing administrators to centrally manage the QR program.'
  ),
  scene(
    'closing',
    'Closing',
    '/dashboard',
    null,
    20,
    'Forge Industrial Safety brings these individual processes together so information collected in one part of the organization can support the rest of the safety program. From employee training and incident management to inspections, equipment, compliance, communication, analytics, and reporting, Forge provides one connected platform for managing safety operations.',
    'closing'
  )
]

export const SCENE_IDS = WALKTHROUGH_SCENES.map(item => item.id)

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value)

export const isVoiceProfile = (value: unknown): value is VoiceProfileId => VOICE_PROFILES.some(voice => voice.id === value)

/** A settings row from the database, as the app uses it. Anything unexpected falls back to the default. */
export const settingsFromRow = (row: Record<string, any> | null | undefined): WalkthroughSettings => {
  if (!row) return { ...DEFAULT_SETTINGS, sceneOverrides: {} }
  const overrides: Record<string, SceneOverride> = {}

  if (isRecord(row.scene_overrides))
    for (const [key, value] of Object.entries(row.scene_overrides)) {
      if (!SCENE_IDS.includes(key) || !isRecord(value)) continue
      const item: SceneOverride = {}

      if (typeof value.narrationText === 'string') item.narrationText = value.narrationText
      if (typeof value.durationMs === 'number') item.durationMs = value.durationMs
      if (value.hidden === true) item.hidden = true
      overrides[key] = item
    }

  return {
    enabled: row.enabled !== false,
    voiceProfile: isVoiceProfile(row.voice_profile) ? row.voice_profile : DEFAULT_VOICE,
    narrationSpeed: Number.isInteger(row.narration_speed) ? row.narration_speed : 100,
    captionsDefault: row.captions_default !== false,
    includeIntro: row.include_intro !== false,
    includeOutro: row.include_outro !== false,
    closingText: typeof row.closing_text === 'string' && row.closing_text.trim() ? row.closing_text : null,
    sceneOverrides: overrides
  }
}

type FieldInput = Record<string, unknown>

const bool = (value: unknown) => value === true || value === 'on' || value === 'true'

/**
 * Checks what the studio sent and builds the database's settings object (forge_walkthrough_save_settings).
 * Scene narration the same as the script's is not kept as a change, so a later script update still reaches the scene.
 */
export const settingsInput = (input: FieldInput): { error: string } | { value: Record<string, unknown> } => {
  const voice = input.voiceProfile

  if (!isVoiceProfile(voice)) return { error: 'Choose one of the narration voices.' }
  const speed = Number(input.narrationSpeed)

  if (!Number.isInteger(speed) || speed < SPEED_MIN || speed > SPEED_MAX)
    return { error: `Narration speed is ${SPEED_MIN}% to ${SPEED_MAX}%.` }
  const closing = typeof input.closingText === 'string' ? input.closingText.trim() : ''

  if (closing.length > CLOSING_TEXT_MAX) return { error: `Closing text is at most ${CLOSING_TEXT_MAX} characters.` }
  const overrides: Record<string, SceneOverride> = {}
  const scenes = isRecord(input.scenes) ? input.scenes : {}

  for (const item of WALKTHROUGH_SCENES) {
    const sent = scenes[item.id]

    if (!isRecord(sent)) continue
    const change: SceneOverride = {}
    const narration = typeof sent.narrationText === 'string' ? sent.narrationText.trim().replace(/\r\n/g, '\n') : ''

    if (narration.length > NARRATION_MAX) return { error: `${item.name}: narration is at most ${NARRATION_MAX} characters.` }
    if (narration && narration !== item.narration) change.narrationText = narration

    if (sent.durationSeconds !== undefined && sent.durationSeconds !== '' && sent.durationSeconds !== null) {
      const ms = Math.round(Number(sent.durationSeconds) * 1000)

      if (!Number.isFinite(ms) || ms < SCENE_MIN_MS || ms > SCENE_MAX_MS)
        return { error: `${item.name}: a scene runs ${SCENE_MIN_MS / 1000} to ${SCENE_MAX_MS / 1000} seconds.` }
      if (ms !== item.durationMs) change.durationMs = ms
    }

    if (bool(sent.hidden)) {
      if (item.card) return { error: `${item.name} is turned on or off with the intro and outro switches.` }
      change.hidden = true
    }

    if (Object.keys(change).length) overrides[item.id] = change
  }

  if (WALKTHROUGH_SCENES.every(item => item.card || overrides[item.id]?.hidden)) return { error: 'Keep at least one module scene.' }

  return {
    value: {
      enabled: bool(input.enabled),
      voice_profile: voice,
      narration_speed: speed,
      captions_default: bool(input.captionsDefault),
      include_intro: bool(input.includeIntro),
      include_outro: bool(input.includeOutro),
      closing_text: closing || null,
      scene_overrides: overrides
    }
  }
}

// ---------------------------------------------------------------------------
// The presentation as played
// ---------------------------------------------------------------------------

export type PlayedScene = WalkthroughScene & { index: number; changed: boolean }

/**
 * The scenes to play: the company's changes applied, hidden scenes and switched-off cards left out, and (in the app)
 * scenes whose page the viewer can't open skipped. `canOpen` is left out for the public link, which shows no pages.
 */
export const playedScenes = (settings: WalkthroughSettings, canOpen?: (permission: string) => boolean): PlayedScene[] => {
  const out: PlayedScene[] = []

  for (const item of WALKTHROUGH_SCENES) {
    const change = settings.sceneOverrides[item.id] || {}

    if (item.card === 'opening' && !settings.includeIntro) continue
    if (item.card === 'closing' && !settings.includeOutro) continue
    if (change.hidden) continue
    if (canOpen && item.permission && !canOpen(item.permission)) continue
    out.push({
      ...item,
      narration: change.narrationText || item.narration,
      durationMs: change.durationMs || item.durationMs,
      index: out.length,
      changed: !!(change.narrationText || change.durationMs)
    })
  }

  return out
}

/** Spoken length of narration at a speed (percent), as 1.0 estimated it: 150 words a minute. */
export const narrationMs = (text: string, speed = 100) => {
  const words = text.trim().split(/\s+/).filter(Boolean).length
  const rate = WORDS_PER_MINUTE * Math.min(SPEED_MAX, Math.max(SPEED_MIN, speed)) / 100

  return Math.round((words / rate) * 60000)
}

/** How long a scene stays: its length, or its narration if that runs longer. */
export const sceneHoldMs = (item: Pick<WalkthroughScene, 'durationMs' | 'narration'>, speed = 100) =>
  Math.max(item.durationMs, narrationMs(item.narration, speed) + 800)

export const runtimeMs = (scenes: Pick<WalkthroughScene, 'durationMs' | 'narration'>[], speed = 100) =>
  scenes.reduce((sum, item) => sum + sceneHoldMs(item, speed) + TRANSITION_MS, 0)

export const runtimeStatus = (ms: number) =>
  ms <= RUNTIME_GREEN_MS ? 'green' : ms <= RUNTIME_YELLOW_MS ? 'yellow' : ms <= RUNTIME_ORANGE_MS ? 'orange' : 'red'

export const formatRuntime = (ms: number) => {
  const total = Math.max(0, Math.round(ms / 1000))

  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`
}

// ---------------------------------------------------------------------------
// Share links
// ---------------------------------------------------------------------------

export const SHARE_EXPIRY_DAYS = [1, 7, 30, 90] as const
export const SHARE_DEFAULT_DAYS = 30
export const SHARE_LABEL_MAX = 120

/** A link's token: 43 base64url characters (256 random bits). Anything else is turned away before the database. */
export const isShareToken = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value)

export const pinProblem = (pin: string) => (/^\d{4,12}$/.test(pin) ? null : 'A PIN is 4 to 12 digits.')

/** What the studio sent for a new link: its label, days to expiry, PIN and chapter navigation. */
export const shareInput = (input: FieldInput): { error: string } | { label: string; days: number; pin: string | null; chapters: boolean } => {
  const label = typeof input.label === 'string' ? input.label.trim() : ''

  if (!label) return { error: 'Give the link a name, such as who it is for.' }
  if (label.length > SHARE_LABEL_MAX) return { error: `A link's name is at most ${SHARE_LABEL_MAX} characters.` }
  const days = Number(input.days)

  if (!(SHARE_EXPIRY_DAYS as readonly number[]).includes(days)) return { error: 'Choose when the link expires.' }
  const pin = typeof input.pin === 'string' ? input.pin.trim() : ''

  if (pin) {
    const problem = pinProblem(pin)

    if (problem) return { error: problem }
  }

  return { label, days, pin: pin || null, chapters: bool(input.chapters) }
}

export type ShareState = 'ready' | 'limited' | 'not_found' | 'expired' | 'revoked' | 'off'

export const shareMessage = (state: Exclude<ShareState, 'ready'>) =>
  ({
    limited: 'Too many requests from this network. Wait a few minutes and try again.',
    not_found: 'This walkthrough link is not valid. Ask the person who sent it for a new one.',
    expired: 'This walkthrough link has expired. Ask the person who sent it for a new one.',
    revoked: 'This walkthrough link was turned off. Ask the person who sent it for a new one.',
    off: 'This walkthrough is not available right now.'
  })[state]

export const shareStatus = (link: { revoked_at: string | null; expires_at: string }, now = Date.now()) =>
  link.revoked_at ? 'revoked' : Date.parse(link.expires_at) <= now ? 'expired' : 'open'
