import type { HazardFormValues } from '@/components/manufacturing/HazardForm'
import type { LineFormValues } from '@/components/manufacturing/LineForm'
import type { Hazard, Line } from '@/lib/forgeManufacturingServer'

/** Port slice 25: the starting values of the line and hazard forms (numbers as text). */

const t = (value: number | string | null | undefined) => (value === null || value === undefined ? '' : String(value))

export const lineFormValues = (
  line: Line | null,
  locationId = '',
  extra: { machines?: { asset_id: string; station: string | null }[]; course_ids?: string[]; jsa_ids?: string[] } = {}
): LineFormValues => ({
  location_id: line?.location_id || locationId,
  department_id: line?.department_id || '',
  name: line?.name || '',
  line_type: line?.line_type || 'assembly',
  shifts: t(line?.shifts ?? 1),
  products: line?.products || '',
  supervisor_user_id: line?.supervisor_user_id || '',
  notes: line?.notes || '',
  idle: line?.status === 'idle',
  machines: (extra.machines || []).map(item => ({ asset_id: item.asset_id, station: item.station || '' })),
  course_ids: extra.course_ids || [],
  jsa_ids: extra.jsa_ids || []
})

export const hazardFormValues = (hazard: Hazard | null, today: string): HazardFormValues => ({
  station: hazard?.station || '',
  asset_id: hazard?.asset_id || '',
  category: hazard?.category || '',
  description: hazard?.description || '',
  severity: t(hazard?.severity),
  likelihood: t(hazard?.likelihood),
  residual_severity: t(hazard?.residual_severity),
  residual_likelihood: t(hazard?.residual_likelihood),
  controls: hazard?.controls.length ? hazard.controls.map(item => ({ level: item.level, text: item.text })) : [{ level: '', text: '' }],
  noise_twa_dba: t(hazard?.noise_twa_dba),
  lift_load_lb: t(hazard?.lift_load_lb),
  lift_h_in: t(hazard?.lift_h_in),
  lift_v_in: t(hazard?.lift_v_in),
  lift_d_in: t(hazard?.lift_d_in),
  lift_a_deg: t(hazard?.lift_a_deg),
  lift_per_min: t(hazard?.lift_per_min),
  lift_duration: hazard?.lift_duration || 'long',
  lift_coupling: hazard?.lift_coupling || 'fair',
  reviewed_on: today
})
