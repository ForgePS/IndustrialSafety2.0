/**
 * Port slice 10: the scan action menu (Industrial 1.0 qr-action-config.ts, scan-actions.ts). Pure: no
 * database, no Next. Used by the scan page, its server actions, the QR admin form and the unit tests.
 *
 * A QR (forge_qr_codes) points at an asset, a location or a form template. With default_action
 * 'scan_menu' (or any non-asset target) scanning opens /scan/<token>, which lists the actions this QR's
 * action_config turns on, filtered for who is looking:
 *
 * - anonymous: nobody signed in and no employee number entered
 * - employee: identified by employee number on this QR (access mode employee_number or public_report)
 * - user: signed in and a member of the QR's company, with their effective permissions
 */

export const SCAN_TARGET_TYPES = ['asset', 'location', 'form', 'vehicle', 'area'] as const

/** Port slice 24: rack and dock-door QR codes, made from the warehouse pages (not offered in the generic QR form). */
export const WAREHOUSE_SCAN_TARGET_TYPES = ['warehouse_rack', 'warehouse_dock'] as const

/** Port slice 25: production line QR codes, made from the line page (not offered in the generic QR form). */
export const MFG_SCAN_TARGET_TYPES = ['mfg_line'] as const

/** Port slice 28b: safety supply request stations, made from the station page (not offered in the generic QR form). */
export const SUPPLY_SCAN_TARGET_TYPES = ['supply_station'] as const

/** Port slice 30c: sanitation area and pest device stickers, made from the area and device pages. */
export const SANITATION_SCAN_TARGET_TYPES = ['sanitation_area', 'pest_device'] as const

/**
 * 1.0 stickers 2.0 had no other place for, made only by the copy from 1.0 (scripts/legacy-migration): a sticker on one
 * LOTO procedure that 1.0 deleted (it still opens that procedure), and a sticker that points at nothing (its name and
 * "Report an issue", filed at its location).
 */
export const LEGACY_SCAN_TARGET_TYPES = ['loto_procedure', 'unassigned'] as const

/** The company's emergency text alert sign-up sticker (1.0's EMERGENCY_SMS_SIGNUP), copied from 1.0. It opens the sign-up page, not a menu. */
export const SMS_SIGNUP_SCAN_TARGET_TYPES = ['sms_signup'] as const
export type ScanTargetType =
  | (typeof SCAN_TARGET_TYPES)[number]
  | (typeof WAREHOUSE_SCAN_TARGET_TYPES)[number]
  | (typeof MFG_SCAN_TARGET_TYPES)[number]
  | (typeof SUPPLY_SCAN_TARGET_TYPES)[number]
  | (typeof SANITATION_SCAN_TARGET_TYPES)[number]
  | (typeof LEGACY_SCAN_TARGET_TYPES)[number]
  | (typeof SMS_SIGNUP_SCAN_TARGET_TYPES)[number]

export const SCAN_ACCESS_MODES = ['signed_in', 'employee_number', 'public_report'] as const
export type ScanAccessMode = (typeof SCAN_ACCESS_MODES)[number]

export const SCAN_ACCESS_MODE_LABELS: Record<ScanAccessMode, string> = {
  signed_in: 'Signed-in users only',
  employee_number: 'Employee number or sign-in',
  public_report: 'Anyone can report an issue; employee number for the rest'
}

export const SCAN_FREQUENCIES = ['daily', 'weekly', 'monthly'] as const
export type ScanFrequency = (typeof SCAN_FREQUENCIES)[number]

export const SCAN_FREQUENCY_LABELS: Record<ScanFrequency, string> = { daily: 'Daily', weekly: 'Weekly', monthly: 'Monthly' }

/** Scan-log actions (forge_qr_scans.action). */
export const SCAN_EVENT_ACTIONS = [
  'open',
  'identify',
  'sign_out',
  'report_issue',
  'inspection_start',
  'inspection_complete',
  'out_of_service',
  'return_to_service',
  'history',
  'view_loto',
  'fill_form',
  'form_submit',
  'open_record',
  'dvir_submit',
  'view_sds',
  'open_sds',
  'supply_request',
  'sms_signup'
] as const
export type ScanEventAction = (typeof SCAN_EVENT_ACTIONS)[number]

export const SCAN_EVENT_LABELS: Record<ScanEventAction, string> = {
  open: 'Scanned',
  identify: 'Employee identified',
  sign_out: 'Employee signed out',
  report_issue: 'Issue reported',
  inspection_start: 'Inspection started',
  inspection_complete: 'Inspection completed',
  out_of_service: 'Marked out of service',
  return_to_service: 'Returned to service',
  history: 'Viewed history',
  view_loto: 'Viewed LOTO',
  fill_form: 'Opened form',
  form_submit: 'Form submitted',
  sms_signup: 'Signed up for emergency texts',
  open_record: 'Opened record',
  dvir_submit: 'DVIR submitted',
  view_sds: 'Viewed safety data sheets',
  open_sds: 'Opened a safety data sheet',
  supply_request: 'Supplies requested'
}

export const ISSUE_PRIORITIES = ['low', 'medium', 'high', 'critical'] as const
export type IssuePriority = (typeof ISSUE_PRIORITIES)[number]

export type QrActionConfig = {
  reportIssue: boolean

  /** Inspection template id per frequency; a frequency with no template shows no inspection action. */
  inspectionTemplates: Partial<Record<ScanFrequency, string>>
  markOutOfService: boolean
  returnToService: boolean

  /** 1.0 let any identified employee return equipment to service; 2.0 makes that opt-in. */
  employeeReturnToService: boolean

  /** A failed inspection item marks the asset out of service (1.0 did this for any NO answer). */
  outOfServiceOnFailedInspection: boolean
  history: boolean
  lotoView: boolean

  /** Published form templates offered as "Fill out" actions (signed-in users with forms.submit). */
  formTemplateIds: string[]

  /** 1.0's "open the form directly": a form's sticker offers only its form, and an employee number goes straight to it. */
  formOnly: boolean
}

export const DEFAULT_QR_ACTION_CONFIG: QrActionConfig = {
  reportIssue: true,
  inspectionTemplates: {},
  markOutOfService: true,
  returnToService: true,
  employeeReturnToService: false,
  outOfServiceOnFailedInspection: true,
  history: true,
  lotoView: true,
  formTemplateIds: [],
  formOnly: false
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export const isUuid = (value: unknown): value is string => typeof value === 'string' && UUID.test(value)

const flag = (raw: Record<string, unknown>, keys: string[], fallback: boolean) => {
  for (const key of keys) {
    const value = raw[key]

    if (typeof value === 'boolean') return value
    if (value === 'true') return true
    if (value === 'false') return false
  }

  return fallback
}

/** Normalizes a stored or submitted action_config. Accepts 1.0's camelCase and snake_case names. */
export const parseQrActionConfig = (input: unknown): QrActionConfig => {
  const raw = input && typeof input === 'object' && !Array.isArray(input) ? (input as Record<string, unknown>) : {}
  const d = DEFAULT_QR_ACTION_CONFIG

  const templatesRaw = (raw.inspectionTemplates ?? raw.inspection_templates) as Record<string, unknown> | undefined
  const inspectionTemplates: Partial<Record<ScanFrequency, string>> = {}

  if (templatesRaw && typeof templatesRaw === 'object') {
    for (const [key, value] of Object.entries(templatesRaw)) {
      const frequency = key.toLowerCase() as ScanFrequency

      if ((SCAN_FREQUENCIES as readonly string[]).includes(frequency) && isUuid(value)) inspectionTemplates[frequency] = value
    }
  }

  const formsRaw = raw.formTemplateIds ?? raw.form_template_ids
  const formTemplateIds = Array.isArray(formsRaw) ? [...new Set(formsRaw.filter(isUuid))].slice(0, 20) : []

  return {
    reportIssue: flag(raw, ['reportIssue', 'report_issue'], d.reportIssue),
    inspectionTemplates,
    markOutOfService: flag(raw, ['markOutOfService', 'mark_out_of_service'], d.markOutOfService),
    returnToService: flag(raw, ['returnToService', 'return_to_service'], d.returnToService),
    employeeReturnToService: flag(raw, ['employeeReturnToService', 'employee_return_to_service'], d.employeeReturnToService),
    outOfServiceOnFailedInspection: flag(raw, ['outOfServiceOnFailedInspection', 'out_of_service_on_failed_inspection'], d.outOfServiceOnFailedInspection),
    history: flag(raw, ['history', 'equipmentHistory', 'equipment_history'], d.history),
    lotoView: flag(raw, ['lotoView', 'viewLoto', 'view_loto'], d.lotoView),
    formTemplateIds,
    formOnly: flag(raw, ['formOnly', 'form_only', 'openFormDirectly'], d.formOnly)
  }
}

export const parseScanAccessMode = (value: unknown): ScanAccessMode =>
  (SCAN_ACCESS_MODES as readonly string[]).includes(value as string) ? (value as ScanAccessMode) : 'signed_in'

/** Whether people without a login can identify by employee number on this QR. */
export const allowsEmployeeIdentification = (mode: ScanAccessMode) => mode === 'employee_number' || mode === 'public_report'

export type ScanViewer =
  | { kind: 'anonymous' }
  | { kind: 'employee'; personnelId: string; name: string }
  | { kind: 'user'; userId: string; personnelId: string | null; name: string; permissions: string[] }

export type ScanActionId =
  | 'report_issue'
  | 'inspect_daily'
  | 'inspect_weekly'
  | 'inspect_monthly'
  | 'out_of_service'
  | 'return_to_service'
  | 'history'
  | 'view_loto'
  | 'fill_form'
  | 'open_record'
  | 'dvir_pre_trip'
  | 'dvir_post_trip'
  | 'crane_shift_inspection'
  | 'machine_pre_use'
  | 'machine_defect'
  | 'chemical_sds'
  | 'warehouse_rack_damage'
  | 'warehouse_rack_inspect'
  | 'warehouse_dock_check'
  | 'mfg_startup_check'
  | 'mfg_safety_stop'
  | 'supply_request'
  | 'supply_request_status'
  | 'sanitation_inspect'
  | 'sanitation_dust'
  | 'sanitation_spill'
  | 'sanitation_concern'
  | 'sanitation_area_record'
  | 'sanitation_pest_check'
  | 'sanitation_pest_record'

export type ScanAction = {
  id: ScanActionId
  label: string
  description: string
  frequency?: ScanFrequency
  templateId?: string
  formTemplateId?: string

  /** Set for actions that leave the scan page. */
  href?: string

  /** Where someone without forms.submit opens it: a form from its own sticker, signed with an employee number. */
  employeeHref?: string

  /** Shown but not usable until the viewer identifies or signs in. */
  locked?: 'identify' | 'sign_in'

  /** Set on vehicle actions: the permission checks use fleet permissions instead of asset ones. */
  subject?: 'vehicle'

  /** DVIR trip for dvir_pre_trip / dvir_post_trip. */
  trip?: 'pre_trip' | 'post_trip'
}

export type ScanMenuInput = {
  targetType: ScanTargetType
  targetId: string
  token: string
  accessMode: ScanAccessMode
  config: QrActionConfig

  /** forge_assets.status for asset targets. */
  assetStatus?: string | null

  /** forge_fleet_vehicles.status and dot_regulated for vehicle targets. */
  vehicleStatus?: string | null
  vehicleDotRegulated?: boolean | null

  /** The asset has a crane profile (port slice 20), so its QR offers the shift (frequent) inspection. */
  craneProfile?: boolean

  /** The asset has a machine profile (port slice 21), so its QR offers the pre-use machine inspection. */
  machineProfile?: boolean

  /** The asset has at least one approved LOTO procedure. */
  lotoAvailable?: boolean

  /** The location has approved chemicals in use (port slice 22), so its QR lists their safety data sheets. */
  chemicalSds?: boolean

  /** Published templates for config.formTemplateIds (and the target form), in display order. */
  forms?: { id: string; title: string; employeeFill?: boolean }[]

  /** Port slice 24: the rack's status (removed racks offer nothing) or the dock door's status. */
  warehouseStatus?: string | null

  /** Port slice 25: the production line's status (retired lines offer nothing). */
  mfgStatus?: string | null

  /** Port slice 28b: the request station's status (only an active station takes requests). */
  supplyStationStatus?: string | null

  /** Port slice 30c: the sanitation area or pest device is in use (archived ones offer nothing). */
  sanitationActive?: boolean
}

const has = (viewer: ScanViewer, ...keys: string[]) => viewer.kind === 'user' && keys.some(key => viewer.permissions.includes(key))

const VEHICLE_REMOVED_STATUSES = ['removed', 'sold', 'disposed']

/**
 * Whether a vehicle QR offers pre-trip / post-trip DVIRs: DOT-regulated, not out of service, not removed
 * (same rule as forgeFleetRules.vehicleOffersDvir; repeated here so this file stays dependency-free).
 */
export const scanVehicleOffersDvir = (status: string | null | undefined, dotRegulated: boolean | null | undefined) =>
  Boolean(dotRegulated) && status !== 'out_of_service' && !VEHICLE_REMOVED_STATUSES.includes(status || '')

/**
 * Vehicle QR menu (1.0 scan-actions VEHICLE): DVIRs for DOT-regulated units, report an issue, out of
 * service / return to service, history, forms and the fleet record. Vehicles have no daily / weekly /
 * monthly checklists: the DVIR is the inspection (1.0 skipped them for DOT units; 2.0's scan inspections
 * are asset records).
 */
const buildVehicleScanActions = (input: ScanMenuInput): ScanAction[] => {
  const { config } = input
  const status = input.vehicleStatus || 'active'
  const removed = VEHICLE_REMOVED_STATUSES.includes(status)
  const outOfService = status === 'out_of_service'
  const actions: ScanAction[] = []
  const vehicle = { subject: 'vehicle' as const }

  if (scanVehicleOffersDvir(status, input.vehicleDotRegulated)) {
    actions.push(
      { id: 'dvir_pre_trip', label: 'Pre-trip DVIR', description: 'Driver vehicle inspection report before you drive.', href: `/scan/${input.token}/dvir/pre_trip`, trip: 'pre_trip', ...vehicle },
      { id: 'dvir_post_trip', label: 'Post-trip DVIR', description: 'Driver vehicle inspection report at the end of the trip.', href: `/scan/${input.token}/dvir/post_trip`, trip: 'post_trip', ...vehicle }
    )
  }

  if (config.reportIssue && !removed) {
    actions.push({ id: 'report_issue', label: 'Report an issue', description: 'Tell the fleet team about a problem with this vehicle. Creates a Corrective Action.', ...vehicle })
  }

  if (!removed) {
    if (!outOfService && config.markOutOfService) {
      actions.push({ id: 'out_of_service', label: 'Mark out of service', description: 'Tag this vehicle out so nobody drives it until it is fixed.', ...vehicle })
    }

    if (outOfService && config.returnToService) {
      actions.push({ id: 'return_to_service', label: 'Return to service', description: 'The problem is fixed and the vehicle is safe to drive.', ...vehicle })
    }
  }

  if (config.history) {
    actions.push({ id: 'history', label: 'Vehicle history', description: 'Recent DVIRs, maintenance, issues and service status changes.', ...vehicle })
  }

  for (const form of input.forms || []) {
    actions.push({
      id: 'fill_form',
      label: `Fill out: ${form.title}`,
      description: 'Opens the form in Forge. Requires sign-in.',
      formTemplateId: form.id,
      href: `/forms/fill/${form.id}`
    })
  }

  actions.push({ id: 'open_record', label: 'Open vehicle record', description: 'The full fleet record in Forge.', href: `/fleet/vehicles/${input.targetId}`, ...vehicle })

  return actions
}

/**
 * Port slice 24: a rack QR offers damage reporting (employees by number, or signed-in members with a warehouse
 * permission) and, for signed-in inspectors, the rack inspection; a dock-door QR offers the dock check to signed-in
 * inspectors. The scan pages check the location again.
 */
const buildWarehouseScanActions = (input: ScanMenuInput): ScanAction[] => {
  if (input.warehouseStatus === 'removed') return []

  if (input.targetType === 'warehouse_rack') {
    return [
      {
        id: 'warehouse_rack_damage',
        label: 'Report rack damage',
        description: 'A bent upright, a dislodged beam, missing locks or anchors. Red damage takes the rack out of service.',
        href: `/scan/${input.token}/warehouse/damage`
      },
      { id: 'warehouse_rack_inspect', label: 'Inspect this rack', description: 'The internal or expert rack inspection checklist.', href: `/scan/${input.token}/warehouse/inspect` }
    ]
  }

  if (input.warehouseStatus === 'out_of_service') return []

  return [{ id: 'warehouse_dock_check', label: 'Dock check', description: 'Check the trailer is restrained and safe before loading or unloading.', href: `/scan/${input.token}/warehouse/dock` }]
}

/**
 * Port slice 25: a production line QR offers the startup check (signed-in members who operate the line; a re-check
 * releases a line held by a failed check, so it stays on offer during a safety hold) and reporting a safety stop
 * (employees by number, signed-in members with a manufacturing right, or anyone with their name on a public QR).
 */
const buildMfgScanActions = (input: ScanMenuInput): ScanAction[] => {
  if (input.mfgStatus === 'archived') return []

  return [
    {
      id: 'mfg_startup_check',
      label: 'Startup check',
      description: input.mfgStatus === 'safety_hold' ? 'The line is on safety hold. A passing check releases a hold from a failed check.' : 'Check guards, emergency stops and the crew before the line starts.',
      href: `/scan/${input.token}/manufacturing/startup`
    },
    {
      id: 'mfg_safety_stop',
      label: 'Report a safety stop',
      description: 'You stopped the line, or it must stop, for a safety reason.',
      href: `/scan/${input.token}/manufacturing/stop`
    }
  ]
}

/**
 * Port slice 28b: a request station QR offers "Request supplies" (an employee identified by number, a signed-in member,
 * or, on a public QR at a station that takes them, a contractor or visitor giving their name) and "My requests" for
 * people identified on the QR. The station page checks what it offers again.
 */
const buildSupplyScanActions = (input: ScanMenuInput): ScanAction[] => {
  if (input.supplyStationStatus !== 'active') return []

  return [
    {
      id: 'supply_request',
      label: 'Request safety supplies',
      description: 'Ask for PPE and safety supplies from this supply room.',
      href: `/scan/${input.token}/supplies`
    },
    {
      id: 'supply_request_status',
      label: 'My supply requests',
      description: 'See where your requests are.',
      href: `/scan/${input.token}/supplies/mine`
    }
  ]
}

/**
 * Port slice 30c: a sanitation area sticker opens the area's sanitation work (inspect, measure dust, report a spill or
 * a concern, see the area); a pest device sticker records a check on the device. These are sign-in actions: the pages
 * they open check the person's sanitation rights at the location again.
 */
const buildSanitationScanActions = (input: ScanMenuInput): ScanAction[] => {
  if (!input.sanitationActive) return []
  const id = input.targetId

  if (input.targetType === 'pest_device')
    return [
      { id: 'sanitation_pest_check', label: 'Record a pest check', description: 'What you found at this device, and any service done.', href: `/sanitation/pests/${id}/check` },
      { id: 'sanitation_pest_record', label: 'Device history', description: 'Past checks and findings at this device.', href: `/sanitation/pests/${id}` }
    ]

  return [
    { id: 'sanitation_inspect', label: 'Start a sanitation inspection', description: 'Inspect this area with its checklist.', href: `/sanitation/inspections/new?area=${id}` },
    { id: 'sanitation_dust', label: 'Measure dust', description: 'Record a dust depth reading here.', href: `/sanitation/dust/new?area=${id}` },
    { id: 'sanitation_spill', label: 'Report a spill', description: 'Grain, product or chemical spilled here.', href: `/sanitation/spills/new?area=${id}` },
    { id: 'sanitation_concern', label: 'Report a sanitation concern', description: 'Pests, trash, leaks, foreign material or anything else.', href: `/sanitation/concerns/new?area=${id}` },
    { id: 'sanitation_area_record', label: 'Area status', description: 'Inspections, findings and cleaning for this area.', href: `/sanitation/areas/${id}` }
  ]
}

/**
 * 1.0's menu for its stickers on one LOTO procedure (scan-actions.ts): report a problem without signing in, and view
 * the procedure. A sticker that points at nothing offers only the report.
 */
const buildLegacyScanActions = (input: ScanMenuInput): ScanAction[] => {
  const actions: ScanAction[] = []

  if (input.config.reportIssue) {
    actions.push({ id: 'report_issue', label: 'Report an issue', description: 'Tell the safety team about a problem here. Creates a Corrective Action.' })
  }

  if (input.targetType === 'loto_procedure' && input.config.lotoView) {
    actions.push({ id: 'view_loto', label: 'Lockout / Tagout procedure', description: 'Open the energy control procedure on this sticker.', href: `/q/${input.token}/loto` })
  }

  return actions
}

/** Every action this QR offers, before the viewer filter. */
export const buildScanActions = (input: ScanMenuInput): ScanAction[] => {
  if (input.targetType === 'sms_signup') return []
  if (input.targetType === 'loto_procedure' || input.targetType === 'unassigned') return buildLegacyScanActions(input)
  if (input.targetType === 'vehicle') return buildVehicleScanActions(input)
  if (input.targetType === 'warehouse_rack' || input.targetType === 'warehouse_dock') return buildWarehouseScanActions(input)
  if (input.targetType === 'mfg_line') return buildMfgScanActions(input)
  if (input.targetType === 'supply_station') return buildSupplyScanActions(input)
  if (input.targetType === 'sanitation_area' || input.targetType === 'pest_device') return buildSanitationScanActions(input)

  const { config, targetType } = input
  const isAsset = targetType === 'asset'
  const outOfService = input.assetStatus === 'out_of_service'
  const retired = input.assetStatus === 'retired'
  const actions: ScanAction[] = []

  const formOnly = targetType === 'form' && config.formOnly && Boolean(input.forms?.length)

  if (config.reportIssue && !formOnly) {
    actions.push({ id: 'report_issue', label: 'Report an issue', description: 'Tell the safety team about a problem here. Creates a Corrective Action.' })
  }

  if (targetType !== 'form' && !retired) {
    for (const frequency of SCAN_FREQUENCIES) {
      const templateId = config.inspectionTemplates[frequency]

      if (!templateId) continue
      actions.push({
        id: `inspect_${frequency}` as ScanActionId,
        label: `${SCAN_FREQUENCY_LABELS[frequency]} inspection`,
        description: `Start the ${SCAN_FREQUENCY_LABELS[frequency].toLowerCase()} inspection checklist.`,
        frequency,
        templateId
      })
    }
  }

  if (isAsset && input.craneProfile && !retired && !outOfService) {
    actions.push({
      id: 'crane_shift_inspection',
      label: 'Crane shift inspection',
      description: 'The frequent inspection before the crane is used this shift.',
      href: `/scan/${input.token}/crane`
    })
  }

  if (isAsset && input.machineProfile && !retired && !outOfService) {
    actions.push({
      id: 'machine_pre_use',
      label: 'Machine pre-use inspection',
      description: 'Check the guards and safety devices before the machine is used.',
      href: `/scan/${input.token}/machine`
    })
  }

  // A defect can be reported on a machine that is already out of service (another fault); not on a retired one.
  if (isAsset && input.machineProfile && !retired) {
    actions.push({
      id: 'machine_defect',
      label: 'Report a machine defect',
      description: 'A guard, safety device or control that is damaged, missing or not working.',
      href: `/scan/${input.token}/machine/defect`
    })
  }

  if (isAsset && !retired) {
    if (!outOfService && config.markOutOfService) {
      actions.push({ id: 'out_of_service', label: 'Mark out of service', description: 'Tag this equipment out so nobody uses it until it is fixed.' })
    }

    if (outOfService && config.returnToService) {
      actions.push({ id: 'return_to_service', label: 'Return to service', description: 'The problem is fixed and the equipment is safe to use.' })
    }
  }

  if (isAsset && config.history) {
    actions.push({ id: 'history', label: 'Equipment history', description: 'Recent inspections, issues and service status changes.' })
  }

  if (isAsset && config.lotoView && input.lotoAvailable) {
    actions.push({
      id: 'view_loto',
      label: 'Lockout / Tagout procedure',
      description: 'Open the approved energy control procedure.',
      href: `/q/${input.token}/loto`
    })
  }

  // Safety data sheets are right-to-know documents (1910.1200(g)(8)): every viewer of a location QR may open them.
  if (targetType === 'location' && input.chemicalSds) {
    actions.push({
      id: 'chemical_sds',
      label: 'Safety data sheets',
      description: 'The safety data sheets for the chemicals used here.',
      href: `/scan/${input.token}/sds`
    })
  }

  for (const form of input.forms || []) {
    actions.push({
      id: 'fill_form',
      label: `Fill out: ${form.title}`,
      description: 'Opens the form in Forge. Requires sign-in.',
      formTemplateId: form.id,
      href: `/forms/fill/${form.id}`,
      ...(form.employeeFill ? { description: 'Fill it in and sign it.', employeeHref: `/scan/${input.token}/form` } : {})
    })
  }

  if (isAsset) {
    actions.push({ id: 'open_record', label: 'Open equipment record', description: 'The full asset record in Forge.', href: `/assets/${input.targetId}` })
  }

  return actions
}

/** Vehicle actions: as for assets, with fleet permissions for signed-in users. */
const canUseVehicleScanAction = (action: ScanAction, viewer: ScanViewer, accessMode: ScanAccessMode, config: QrActionConfig): boolean => {
  switch (action.id) {
    case 'dvir_pre_trip':
    case 'dvir_post_trip':
      return viewer.kind === 'employee' || has(viewer, 'fleet.dvir')
    case 'report_issue':
      return viewer.kind !== 'anonymous' || accessMode === 'public_report'
    case 'out_of_service':
      return viewer.kind === 'employee' || has(viewer, 'qr_management.service_status', 'fleet.edit')
    case 'return_to_service':
      return (viewer.kind === 'employee' && config.employeeReturnToService) || has(viewer, 'qr_management.service_status', 'fleet.edit')
    case 'history':
      return viewer.kind === 'employee' || has(viewer, 'fleet.view', 'qr_management.view_scans')
    case 'open_record':
      return has(viewer, 'fleet.view')
    default:
      return false
  }
}

/**
 * Whether the viewer may use an action now. An employee identified on this QR is a field worker:
 * they may report, inspect, tag out and view history, and return to service only when the QR allows it.
 */
export const canUseScanAction = (action: ScanAction, viewer: ScanViewer, accessMode: ScanAccessMode, config: QrActionConfig): boolean => {
  if (action.subject === 'vehicle') return canUseVehicleScanAction(action, viewer, accessMode, config)

  switch (action.id) {
    case 'view_loto':
    case 'chemical_sds':
      return true
    case 'report_issue':
      return viewer.kind !== 'anonymous' || accessMode === 'public_report'
    case 'inspect_daily':
    case 'inspect_weekly':
    case 'inspect_monthly':
      return viewer.kind === 'employee' || has(viewer, 'inspections.create')
    case 'crane_shift_inspection':
      return viewer.kind === 'employee' || has(viewer, 'cranes.inspect')
    case 'machine_pre_use':
    case 'machine_defect':
      return viewer.kind === 'employee' || has(viewer, 'machines.inspect', 'machines.manage')
    case 'warehouse_rack_damage':
      return viewer.kind === 'employee' || has(viewer, 'warehouse.report', 'warehouse.inspect', 'warehouse.manage')
    case 'warehouse_rack_inspect':
      return has(viewer, 'warehouse.inspect', 'warehouse.manage')
    case 'warehouse_dock_check':
      return has(viewer, 'warehouse.inspect')
    case 'supply_request':
      return viewer.kind !== 'anonymous' || accessMode === 'public_report'
    case 'supply_request_status':
      return viewer.kind !== 'anonymous'
    case 'sanitation_inspect':
    case 'sanitation_dust':
    case 'sanitation_pest_check':
      return has(viewer, 'sanitation.inspect')
    case 'sanitation_spill':
    case 'sanitation_concern':
      return has(viewer, 'sanitation.inspect', 'sanitation.clean', 'sanitation.verify', 'sanitation.manage')
    case 'sanitation_area_record':
    case 'sanitation_pest_record':
      return has(viewer, 'sanitation.view')
    case 'mfg_startup_check':
      return has(viewer, 'manufacturing.operate', 'manufacturing.manage')
    case 'mfg_safety_stop':
      return viewer.kind === 'employee' || (viewer.kind === 'anonymous' && accessMode === 'public_report') || has(viewer, 'manufacturing.report', 'manufacturing.operate', 'manufacturing.manage')
    case 'out_of_service':
      return viewer.kind === 'employee' || has(viewer, 'qr_management.service_status', 'assets_equipment.edit')
    case 'return_to_service':
      return (viewer.kind === 'employee' && config.employeeReturnToService) || has(viewer, 'qr_management.service_status', 'assets_equipment.edit')
    case 'history':
      return viewer.kind === 'employee' || has(viewer, 'assets_equipment.view', 'qr_management.view_scans')
    case 'fill_form':
      return has(viewer, 'forms.submit') || (Boolean(action.employeeHref) && viewer.kind !== 'anonymous' && Boolean(viewer.personnelId))
    case 'open_record':
      return has(viewer, 'assets_equipment.view')
    default:
      return false
  }
}

/**
 * The menu for this viewer: usable actions, plus locked ones the viewer could unlock by entering an
 * employee number or signing in (so a field worker sees what identifying gets them). Actions the viewer
 * could never use are dropped.
 */
export const scanMenuForViewer = (actions: ScanAction[], viewer: ScanViewer, accessMode: ScanAccessMode, config: QrActionConfig): ScanAction[] => {
  const asEmployee: ScanViewer = { kind: 'employee', personnelId: 'identified', name: '' }
  const identifyPossible = viewer.kind === 'anonymous' && allowsEmployeeIdentification(accessMode)

  return actions.flatMap(action => {
    if (canUseScanAction(action, viewer, accessMode, config)) {
      // Without forms.submit the form opens on the sticker's own page, not in Forge.
      return [action.employeeHref && !has(viewer, 'forms.submit') ? { ...action, href: action.employeeHref } : action]
    }

    if (viewer.kind === 'user') return []
    if (identifyPossible && canUseScanAction(action, asEmployee, accessMode, config)) return [{ ...action, locked: 'identify' as const }]
    if (action.id === 'fill_form' || action.id === 'open_record' || viewer.kind === 'anonymous') return [{ ...action, locked: 'sign_in' as const }]

    return []
  })
}

/** Path of the public scan page for a QR token. */
export const scanPath = (token: string) => `/scan/${token}`

export const QR_TOKEN_PATTERN = /^[a-f0-9]{48}$/i

/**
 * A 1.0 sticker's token (base64url, case-sensitive; 1.0's qr-token.ts accepts 16 to 256 characters). A QR copied
 * from 1.0 keeps its sha256 (forge_qr_codes.legacy_token_hash), so the scan page can send a 1.0 sticker to it.
 */
const LEGACY_QR_TOKEN_PATTERN = /^[A-Za-z0-9_-]{16,256}$/

/** A token as 1.0 makes them (24 random bytes, base64url). A bare code or a DVIR link counts only in this form. */
const LEGACY_MADE_TOKEN = /^[A-Za-z0-9_-]{32}$/

/**
 * 1.0's other sticker links: /scan/<token>/, /dvir/<token>, /dvir/?token=, /scan/?token=, a supply request station's
 * /safety-supplies/request/q/<token>, and its Field app's equipment and sanitation links.
 */
const LEGACY_LINK = /\/(?:dvir\/|(?:dvir|scan)\/?\?(?:[^#]*&)?token=|safety-supplies\/request\/q\/|scan\/(?:equipment\/|sanitation-(?:location|pest-device)\/)?)([A-Za-z0-9_-]{32})(?=$|[/?#&])/

export const isLegacyQrToken = (token: string) => !QR_TOKEN_PATTERN.test(token || '') && LEGACY_QR_TOKEN_PATTERN.test(token || '')

/**
 * Pulls a QR token out of whatever a camera or a person typed: a full /q/<token> or /scan/<token> URL,
 * a path, or the bare 48-character token. A sticker printed by 1.0 gives its token as printed: a /scan/<token> or
 * /dvir/<token> link (or the same with ?token=), a supply request station's link, or a sanitation label, which holds
 * the bare token.
 * Returns null when nothing usable is found.
 */
export const extractTokenFromQrText = (text: string): string | null => {
  const value = (text || '').trim()

  if (!value) return null
  if (QR_TOKEN_PATTERN.test(value)) return value.toLowerCase()

  const match = value.match(/\/(?:q|scan)\/([a-f0-9]{48})(?=$|[/?#])/i)

  if (match) return match[1].toLowerCase()

  const legacy = value.match(/\/scan\/([A-Za-z0-9_-]{16,256})(?=$|[?#])/)

  if (legacy && isLegacyQrToken(legacy[1])) return legacy[1]
  if (LEGACY_MADE_TOKEN.test(value)) return value

  return value.match(LEGACY_LINK)?.[1] || null
}

/**
 * Where a scanned or typed code goes: its scan menu, or for a DVIR sticker printed by 1.0 straight to the DVIR, as in
 * 1.0 (the pre-trip one, unless its link says post-trip), and for a supply request station's to its request form.
 */
export const scanPathFromQrText = (text: string): string | null => {
  const token = extractTokenFromQrText(text)

  if (!token) return null
  if (QR_TOKEN_PATTERN.test(token)) return scanPath(token)
  if (/\/safety-supplies\/request\/q\//.test(text)) return `${scanPath(token)}?next=supply-request`
  if (!/\/dvir[/?]/.test(text)) return scanPath(token)

  return `${scanPath(token)}?next=${/[?&](?:trip|tripType)=post/i.test(text) ? 'dvir-post_trip' : 'dvir-pre_trip'}`
}

/** The inspection name for a scan-started inspection, as in 1.0 ("Forklift 7 — Daily inspection"). */
export const scanInspectionTitle = (targetName: string, frequency: ScanFrequency) => `${targetName} — ${SCAN_FREQUENCY_LABELS[frequency]} inspection`

/** Display name for a personnel row. */
export const personnelDisplayName = (person: { first_name?: string | null; last_name?: string | null; preferred_name?: string | null } | null | undefined) =>
  person ? [person.preferred_name || person.first_name, person.last_name].filter(Boolean).join(' ').trim() || 'Employee' : 'Employee'
