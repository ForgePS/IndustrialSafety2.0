import type { AnswerValue } from '@/lib/fieldOffline/rules'
import type { FieldFormCard } from '@/lib/forgeFieldFormsRules'
import type { EmergencyNumber, ProcedureRow } from '@/lib/forgeFieldOpsRules'
import type { CheckItem } from '@/lib/forgeForkliftRules'
import type { FormSchema } from '@/lib/forgeFormRules'
import type { OfferedItem } from '@/lib/forgeSupplyRequests'

/** Field slice F7a: the shape of what a phone keeps to read offline (lib/forgeFieldOfflineData builds it). */

type Option = { id: string; label: string }

export type OfflineForms = {
  forms: Array<FieldFormCard & { version: number; versionId: string; schema: FormSchema }>
  assigned: Array<{ assignmentId: string; templateId: string; title: string; dueDate: string | null; note: string | null; draftStarted: boolean }>
  locations: Option[]
  divisions: Option[]
  signerName: string
  omitted: number
}

export type OfflineInspectionItem = {
  id: string
  section_label: string | null
  prompt: string
  guidance: string | null
  response_type: string
  is_required: boolean
  finding_on: string[]
  code_note?: string | null
} & { response_value: AnswerValue['value']; notes: AnswerValue['notes'] }

export type OfflineInspection = {
  id: string
  number: string
  title: string
  date: string | null
  group: string
  locationId: string | null
  locationName: string | null
  returnReason: string | null
  items: OfflineInspectionItem[]
  photos: Array<{ id: string; itemId: string | null; fileName: string; mine?: boolean }>
  canUploadPhotos: boolean
  canComplete: boolean
  needsSignature: boolean
}

export type OfflineInspections = { inspections: OfflineInspection[]; omitted: number }

export type OfflineReports = { form: { fields: any[] }; locations: Option[]; divisions: Option[]; personnel: Option[] }

export type OfflineProcedure = ProcedureRow & {
  body: string | null
  members: Array<{ personnelId: string; name: string; role: string | null; jobTitle: string | null; phone: string | null }>
}

export type OfflineEmergency = { numbers: EmergencyNumber[]; procedures: OfflineProcedure[]; omitted: number }

export type OfflineChemical = {
  id: string
  chemical_number: string
  product_name: string
  manufacturer: string | null
  product_code: string | null
  synonyms: string | null
  status: string
  allowed_location_ids: string[] | null
  conditions: string | null
  signal_word: string
  pictograms: string[]
  hazards: string[]
  ppe: string[]
  firstAid: string[]
  precautions: string[]
  emergencyPhone: string | null
}

export type OfflineSds = { chemicals: OfflineChemical[]; omitted: number }

export type OfflineLotoProcedure = {
  id: string
  title: string
  procedureNumber: string | null
  revision: number
  assetNumber: string | null
  assetName: string | null
  locationId: string | null
  locationName: string | null
  requiredPpe: string | null
  specialPrecautions: string | null
  precautions: string[]
  energySources: Array<{ id: string; code: string | null; type: string | null; name: string; magnitude: string | null; isolateAt: string | null; device: string | null; lockWith: string | null; stored: string | null; verify: string | null }>
  steps: Array<{ id: string; title: string; instructions: string | null; warning: string | null; check: string | null }>
  shutdown: string[]
  restore: string[]
  restorationChecks: string[]
}

export type OfflineLoto = { procedures: OfflineLotoProcedure[]; omitted: number }

export type OfflineVehicle = { id: string; name: string; number: string; mileage: number | null; status: string; outOfServiceReason: string | null; dotRegulated: boolean; mine: boolean }

export type OfflineFleet = { vehicles: OfflineVehicle[]; driverName: string; omitted: number }

export type OfflineForklift = {
  id: string
  name: string
  number: string
  summary: string
  powerSource: string
  outOfService: boolean
  locationId: string | null
  canCheck: boolean

  /** Why this person may not operate it, as of the saved copy. */
  problem: string | null
  lastHours: number | null
}

export type OfflineForklifts = { trucks: OfflineForklift[]; items: CheckItem[]; own: { id: string; name: string } | null; criticalOutOfService: boolean; omitted: number }

/** Stock counts are left out: they would be wrong by the time anyone reads them. */
export type OfflineSupplies = { rooms: Array<{ id: string; name: string; location_name: string | null; items: OfferedItem[] }>; forName: string | null; homeRoomId: string | null; omitted: number }

export type OfflineEquipment = { equipment: Array<{ id: string; name: string; number: string; type: string | null; status: string; locationId: string | null; locationName: string | null }>; omitted: number }

/** Null: the person may not see it, so the phone drops any older copy. Left out: it couldn't be loaded, so an older copy stays. */
export type OfflineDomainData = {
  forms?: OfflineForms | null
  inspections?: OfflineInspections | null
  reports?: OfflineReports | null
  emergency?: OfflineEmergency | null
  sds?: OfflineSds | null
  loto?: OfflineLoto | null
  fleet?: OfflineFleet | null
  forklifts?: OfflineForklifts | null
  supplies?: OfflineSupplies | null
  equipment?: OfflineEquipment | null
}

export type OfflineBundle = {
  organizationId: string
  userId: string
  organizationName: string
  personName: string
  locationId: string | null
  locations: Array<{ id: string; name: string }>
  todayIso: string
  domains: OfflineDomainData
}
