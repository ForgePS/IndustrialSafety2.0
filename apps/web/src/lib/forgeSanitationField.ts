import { createServiceRoleClient } from '@repo/supabase/server'

import type { Grant } from '@/lib/forgeSanitation'
import { inScope } from '@/lib/forgeSanitation'
import { deviceDue } from '@/lib/forgeSanitationRules'

/**
 * Port slice 30c: server-side reads for Sanitation field reports (spills, concern reports, pest devices and checks,
 * environmental samples) and their overview figures. Callers check rights; lists take the person's grant.
 */

const db = () => createServiceRoleClient() as any

// ---------------------------------------------------------------------------
// Spills
// ---------------------------------------------------------------------------

export type Spill = {
  id: string
  spill_number: string
  location_id: string
  area_id: string | null
  asset_id: string | null
  exact_location: string | null
  product: string
  estimated_quantity: string | null
  cause: string | null
  slip_fall_hazard: boolean
  dust_hazard: boolean
  contamination_concern: boolean
  pest_concern: boolean
  production_impact: string | null
  photos: string[]
  status: string
  reported_by: string | null
  reported_at: string
  cleanup_started_at: string | null
  cleanup_started_by: string | null
  cleaned_at: string | null
  cleaned_by: string | null
  cleanup_note: string | null
  verified_at: string | null
  verified_by: string | null
  closed_at: string | null
  closed_by: string | null
  close_note: string | null
  finding_id: string | null
}

export const SPILL_FILTERS = {
  open: { label: 'Open', statuses: ['reported', 'cleanup_in_progress', 'cleaned', 'verified'] },
  reported: { label: 'Waiting for clean-up', statuses: ['reported', 'cleanup_in_progress'] },
  cleaned: { label: 'To verify', statuses: ['cleaned'] },
  closed: { label: 'Closed', statuses: ['closed'] },
  all: { label: 'All', statuses: null }
} as const

export const listSpills = async (organizationId: string, grant: Grant | null, statuses: readonly string[] | null, limit = 500) => {
  if (!grant) return []
  let query = inScope(db().from('forge_sanitation_spills').select('*').eq('organization_id', organizationId), grant)

  if (statuses) query = query.in('status', statuses as string[])
  const { data } = await query.order('reported_at', { ascending: false }).limit(limit)

  return (data || []) as Spill[]
}

export const loadSpill = async (organizationId: string, id: string) => {
  const { data } = await db().from('forge_sanitation_spills').select('*').eq('organization_id', organizationId).eq('id', id).maybeSingle()

  return (data as Spill) || null
}

// ---------------------------------------------------------------------------
// Concern reports
// ---------------------------------------------------------------------------

export type Concern = {
  id: string
  concern_number: string
  location_id: string
  area_id: string | null
  concern_type: string
  description: string
  photos: string[]
  status: string
  reported_by: string | null
  reported_at: string
  reviewed_by: string | null
  reviewed_at: string | null
  resolution_note: string | null
  resolved_by: string | null
  resolved_at: string | null
  finding_id: string | null
}

export const CONCERN_FILTERS = {
  open: { label: 'Open and in review', statuses: ['open', 'in_review'] },
  done: { label: 'Dealt with', statuses: ['resolved', 'dismissed', 'converted'] },
  all: { label: 'All', statuses: null }
} as const

export const listConcerns = async (organizationId: string, grant: Grant | null, statuses: readonly string[] | null, limit = 500) => {
  if (!grant) return []
  let query = inScope(db().from('forge_sanitation_concerns').select('*').eq('organization_id', organizationId), grant)

  if (statuses) query = query.in('status', statuses as string[])
  const { data } = await query.order('reported_at', { ascending: false }).limit(limit)

  return (data || []) as Concern[]
}

export const loadConcern = async (organizationId: string, id: string) => {
  const { data } = await db().from('forge_sanitation_concerns').select('*').eq('organization_id', organizationId).eq('id', id).maybeSingle()

  return (data as Concern) || null
}

// ---------------------------------------------------------------------------
// Pest devices and checks
// ---------------------------------------------------------------------------

export type PestDevice = {
  id: string
  device_number: string
  location_id: string
  zone_id: string | null
  area_id: string | null
  device_type: string
  target_pest: string
  placement: string | null
  vendor: string | null
  service_frequency: string
  last_checked_at: string | null
  next_check_at: string | null
  status: string
  notes: string | null
  archived_at: string | null
}

export const listPestDevices = async (organizationId: string, grant: Grant | null) => {
  if (!grant) return []

  const { data } = await inScope(db().from('forge_sanitation_pest_devices').select('*').eq('organization_id', organizationId).is('archived_at', null), grant)
    .order('device_number')
    .limit(5000)

  return (data || []) as PestDevice[]
}

export const loadPestDevice = async (organizationId: string, id: string) => {
  const { data } = await db().from('forge_sanitation_pest_devices').select('*').eq('organization_id', organizationId).eq('id', id).maybeSingle()

  return (data as PestDevice) || null
}

export type PestCheck = {
  id: string
  device_id: string | null
  location_id: string
  area_id: string | null
  activity_level: string
  pest_category: string | null
  species: string | null
  number_observed: number | null
  evidence: string | null
  droppings: boolean
  nesting: boolean
  entry_point: string | null
  product_exposure: boolean
  service_performed: string | null
  photos: string[]
  observed_at: string
  recorded_by: string | null
  finding_id: string | null
}

export const listPestChecks = async ({
  organizationId,
  grant,
  deviceId,
  activityOnly = false,
  limit = 300
}: {
  organizationId: string
  grant: Grant | null
  deviceId?: string | null
  activityOnly?: boolean
  limit?: number
}) => {
  if (!grant) return []
  let query = inScope(db().from('forge_sanitation_pest_checks').select('*').eq('organization_id', organizationId), grant)

  if (deviceId) query = query.eq('device_id', deviceId)
  if (activityOnly) query = query.neq('activity_level', 'none')
  const { data } = await query.order('observed_at', { ascending: false }).limit(limit)

  return (data || []) as PestCheck[]
}

// ---------------------------------------------------------------------------
// Environmental samples
// ---------------------------------------------------------------------------

export type Sample = {
  id: string
  sample_number: string
  location_id: string
  zone_id: string | null
  area_id: string | null
  sample_point: string
  sample_type: string
  test_name: string | null
  laboratory: string | null
  lot_batch: string | null
  collected_at: string
  collected_by: string | null
  status: string
  result: string | null
  result_units: string | null
  detection_limit: string | null
  result_at: string | null
  result_by: string | null
  notes: string | null
  photos: string[]
  finding_id: string | null
}

export const SAMPLE_FILTERS = {
  pending: { label: 'Awaiting results', statuses: ['pending'] },
  failed: { label: 'Failed', statuses: ['failed'] },
  passed: { label: 'Passed', statuses: ['passed'] },
  all: { label: 'All', statuses: null }
} as const

export const listSamples = async (organizationId: string, grant: Grant | null, statuses: readonly string[] | null, limit = 500) => {
  if (!grant) return []
  let query = inScope(db().from('forge_sanitation_samples').select('*').eq('organization_id', organizationId), grant)

  if (statuses) query = query.in('status', statuses as string[])
  const { data } = await query.order('collected_at', { ascending: false }).limit(limit)

  return (data || []) as Sample[]
}

export const loadSample = async (organizationId: string, id: string) => {
  const { data } = await db().from('forge_sanitation_samples').select('*').eq('organization_id', organizationId).eq('id', id).maybeSingle()

  return (data as Sample) || null
}

// ---------------------------------------------------------------------------
// Overview
// ---------------------------------------------------------------------------

export const fieldOverview = async (organizationId: string, grant: Grant | null, now = new Date()) => {
  const since30 = new Date(now.getTime() - 30 * 86400000).toISOString()

  const [spills, concerns, devices, pending, failed] = await Promise.all([
    listSpills(organizationId, grant, SPILL_FILTERS.open.statuses, 2000),
    listConcerns(organizationId, grant, CONCERN_FILTERS.open.statuses, 2000),
    listPestDevices(organizationId, grant),
    listSamples(organizationId, grant, ['pending'], 2000),
    listSamples(organizationId, grant, ['failed'], 500)
  ])

  return {
    openSpills: spills,
    openConcerns: concerns,
    devicesDue: devices.filter(device => deviceDue(device, now)),
    samplesPending: pending,
    samplesFailed30: failed.filter(sample => (sample.result_at || sample.collected_at) >= since30)
  }
}

// ---------------------------------------------------------------------------
// QR stickers (sanitation areas and pest devices)
// ---------------------------------------------------------------------------

export type SanitationQr = { id: string; qr_number: string; token: string; status: string; scan_count: number }

export const sanitationQrCodes = async (organizationId: string, targetType: 'sanitation_area' | 'pest_device', targetId: string) => {
  const { data } = await db()
    .from('forge_qr_codes')
    .select('id, qr_number, token, status, scan_count')
    .eq('organization_id', organizationId)
    .eq('target_type', targetType)
    .eq('target_id', targetId)
    .neq('status', 'archived')
    .order('created_at')

  return (data || []) as SanitationQr[]
}
