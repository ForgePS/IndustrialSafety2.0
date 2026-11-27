import { createServiceRoleClient } from '@repo/supabase/server'

/**
 * Where a Corrective Action came from, as a link back to the record that opened it, for sources whose record lives in a
 * module page rather than in the shared resource registry. Port slice 21: a machine defect links to its machine (the
 * defect row), and an assessed hazard to its guarding risk assessment (the hazard row). Null when the source has no
 * page or the record is gone. The target page checks the viewer's access itself.
 */
export type CapaSourceLink = { href: string; label: string }

const db = () => createServiceRoleClient() as any

export const capaSourceLink = async (organizationId: string, sourceType: string | null | undefined, sourceId: string | null | undefined): Promise<CapaSourceLink | null> => {
  if (!sourceType || !sourceId) return null

  if (sourceType === 'machine_defect') {
    const { data } = await db()
      .from('forge_machine_defects')
      .select('id, machine_id, item_label, forge_machines!inner(id, forge_assets!inner(asset_number, name))')
      .eq('organization_id', organizationId)
      .eq('id', sourceId)
      .maybeSingle()

    if (!data) return null
    const asset = data.forge_machines?.forge_assets

    return { href: `/machines/${data.machine_id}#defect-${data.id}`, label: `Machine ${asset?.asset_number || ''} ${asset?.name || ''}: ${data.item_label}`.replace(/\s+/g, ' ').trim() }
  }

  if (sourceType === 'machine_hazard') {
    const { data } = await db()
      .from('forge_machine_assessment_hazards')
      .select('id, task, assessment_id, forge_machine_assessments!inner(id, assessment_number)')
      .eq('organization_id', organizationId)
      .eq('id', sourceId)
      .maybeSingle()

    if (!data) return null

    return {
      href: `/machines/assessments/${data.assessment_id}#hazard-${data.id}`,
      label: `Guarding risk assessment ${data.forge_machine_assessments?.assessment_number || ''}: ${data.task}`
    }
  }

  // Port slice 22: an exposure monitoring sample links to its chemical.
  if (sourceType === 'chemical_exposure') {
    const { data } = await db()
      .from('forge_chemical_exposures')
      .select('id, chemical_id, sampled_on, forge_chemicals!inner(chemical_number, product_name)')
      .eq('organization_id', organizationId)
      .eq('id', sourceId)
      .maybeSingle()

    if (!data) return null

    return {
      href: `/chemicals/${data.chemical_id}#exposure-${data.id}`,
      label: `Exposure sample ${data.sampled_on}: ${data.forge_chemicals?.chemical_number || ''} ${data.forge_chemicals?.product_name || ''}`.replace(/\s+/g, ' ').trim()
    }
  }

  // Port slice 24: rack damage links to its rack, an unsafe dock check to its dock door.
  if (sourceType === 'warehouse_rack_damage') {
    const { data } = await db()
      .from('forge_warehouse_rack_damage')
      .select('id, rack_id, severity, forge_warehouse_racks!inner(rack_number, label)')
      .eq('organization_id', organizationId)
      .eq('id', sourceId)
      .maybeSingle()

    if (!data) return null

    return {
      href: `/warehouse/racks/${data.rack_id}#damage-${data.id}`,
      label: `Rack ${data.forge_warehouse_racks?.rack_number || ''} ${data.forge_warehouse_racks?.label || ''}: ${data.severity} damage`.replace(/\s+/g, ' ').trim()
    }
  }

  if (sourceType === 'warehouse_dock_check') {
    const { data } = await db()
      .from('forge_warehouse_dock_checks')
      .select('id, dock_id, check_number, trailer_number, forge_warehouse_docks!inner(door_number)')
      .eq('organization_id', organizationId)
      .eq('id', sourceId)
      .maybeSingle()

    if (!data) return null

    return {
      href: `/warehouse/docks/${data.dock_id}#check-${data.id}`,
      label: `Dock check ${data.check_number}: door ${data.forge_warehouse_docks?.door_number || ''}, trailer ${data.trailer_number}`
    }
  }

  return null
}
