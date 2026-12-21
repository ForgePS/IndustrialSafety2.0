import { redirect } from 'next/navigation'

import { can, db, getJsaActor, type JsaActor } from '@/lib/forgeJsaAccess'

/** Server-page helpers for the JSA management pages. */

export const requireJsaPageActor = async (permissionKey: string): Promise<JsaActor> => {
  const actor = await getJsaActor()

  if (!actor || !can(actor, permissionKey)) redirect('/dashboard')
  
return actor
}

export type Option = { id: string; label: string }

/** Facility, department, area, equipment and personnel options of the actor's organization. */
export const loadJsaOptions = async (
  organizationId: string
): Promise<{ locations: Option[]; departments: Option[]; areas: Option[]; assets: Option[]; personnel: Option[] }> => {
  const supabase = db()

  const [locations, departments, areas, assets, personnel] = await Promise.all([
    supabase.from('locations').select('id, name, code').eq('organization_id', organizationId).eq('is_active', true).order('name').limit(1000),
    supabase.from('forge_departments').select('id, name').eq('organization_id', organizationId).order('name').limit(1000),
    supabase.from('forge_areas').select('id, name').eq('organization_id', organizationId).order('name').limit(2000),
    supabase.from('forge_assets').select('id, name, asset_number').eq('organization_id', organizationId).order('name').limit(2000),
    supabase.from('forge_personnel').select('id, first_name, last_name, employee_number').eq('organization_id', organizationId).is('archived_at', null).order('last_name').limit(3000)
  ])

  
return {
    locations: (locations.data || []).map((r: any) => ({ id: r.id, label: r.code ? r.name + ' (' + r.code + ')' : r.name })),
    departments: (departments.data || []).map((r: any) => ({ id: r.id, label: r.name })),
    areas: (areas.data || []).map((r: any) => ({ id: r.id, label: r.name })),
    assets: (assets.data || []).map((r: any) => ({ id: r.id, label: r.asset_number ? r.asset_number + ' - ' + r.name : r.name })),
    personnel: (personnel.data || []).map((r: any) => ({
      id: r.id,
      label: [r.last_name, r.first_name].filter(Boolean).join(', ') + (r.employee_number ? ' (' + r.employee_number + ')' : '')
    }))
  }
}
