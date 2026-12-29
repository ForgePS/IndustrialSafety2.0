import { createServiceRoleClient } from '@repo/supabase/server'

import { boundItems, type OfflineDomain } from '@/lib/fieldOffline/rules'
import type { OfflineBundle, OfflineDomainData, OfflineEmergency, OfflineEquipment, OfflineFleet, OfflineForklifts, OfflineForms, OfflineInspections, OfflineLoto, OfflineReports, OfflineSds, OfflineSupplies } from '@/lib/fieldOffline/types'
import { chemicalRights, listChemicals, viewGrant } from '@/lib/forgeChemicalAccess'
import { labelContent } from '@/lib/forgeChemicalRules'
import { listPlans, personName } from '@/lib/forgeEmergency'
import { listEmergencyNumbers } from '@/lib/forgeEmergencyNumbers'
import { fetchInChunks } from '@/lib/forgeInChunks'
import type { FieldSession } from '@/lib/forgeField'
import { fieldFormsAvailable, loadFieldForms } from '@/lib/forgeFieldForms'
import { listFieldInspections, loadFieldInspection } from '@/lib/forgeFieldInspections'
import { FIELD_SDS_STATUSES, fieldPlace, firstAidLines, groupProcedures } from '@/lib/forgeFieldOpsRules'
import { listReportableEquipment } from '@/lib/forgeFieldProblems'
import { loadFieldReportForm } from '@/lib/forgeFieldReports'
import { fieldReportKind, matchesFieldLocation } from '@/lib/forgeFieldRules'
import { fieldGrant } from '@/lib/forgeFieldSafety'
import { ownPersonnelIds } from '@/lib/forgeFleetAccess'
import { dvirVehicleOptions, memberIdentity } from '@/lib/forgeFleetDvirs'
import { vehicleDisplayName } from '@/lib/forgeFleetRules'
import { forkliftRights, listTrucks, loadCheckItems, loadForkliftSettings, operatorProblem, personnelForUser, rightsAt, viewGrant as forkliftGrant } from '@/lib/forgeForkliftAccess'
import { truckSummary } from '@/lib/forgeForkliftRules'
import { normalizeFormSchema } from '@/lib/forgeFormRules'
import { formPlacementOptions } from '@/lib/forgeFormSubmissions'
import { getScopedLotoProcedures, getUserNames } from '@/lib/forgeLoto'
import { effectiveLotoContent, normalizePrecautions } from '@/lib/forgeLotoRules'
import { itemsByRoom, requesterSession, requestRooms } from '@/lib/forgeSupplyRequests'

/**
 * Field slice F7a: what a phone keeps for reading without a connection. Each part is read the way its Field screen
 * reads it (same permission, module and scope) and cut to its limits, with the chosen location's records first.
 * Text only: photos and PDFs stay on the server.
 */

const db = () => createServiceRoleClient() as any

const here = <T>(rows: T[], locationOf: (row: T) => string | null | undefined, locationId: string | null) =>
  locationId ? [...rows].sort((a, b) => Number(locationOf(b) === locationId) - Number(locationOf(a) === locationId)) : rows

const loadForms = async (session: FieldSession): Promise<OfflineForms | null> => {
  if (!fieldFormsAvailable(session)) return null

  const { organizationId, userId } = session
  const scope = fieldGrant(session, 'forms.submit')?.scope ?? null
  const [{ forms, assigned }, placement, names] = await Promise.all([loadFieldForms(session), formPlacementOptions({ organizationId, userId, scope }), getUserNames({ organizationId, userIds: [userId] })])

  const versions = await fetchInChunks<any>(
    forms.map(form => form.id),
    slice => db().from('forge_form_template_versions').select('id, template_id, version').eq('organization_id', organizationId).in('template_id', slice).order('id'),
    'Unable to read forms'
  )

  const newest = new Map<string, any>()

  for (const version of versions) if (!newest.has(version.template_id) || newest.get(version.template_id).version < version.version) newest.set(version.template_id, version)

  const schemas = await fetchInChunks<any>(
    [...newest.values()].map(version => version.id),
    slice => db().from('forge_form_template_versions').select('id, template_id, version, title, schema').eq('organization_id', organizationId).in('id', slice).order('id'),
    'Unable to read forms'
  )

  const latest = new Map<string, any>(schemas.map(version => [version.template_id, version]))

  // Assigned forms first, then the chosen location's.
  const owed = new Set(assigned.map(item => item.templateId))
  const ordered = here(forms, form => form.locationId, session.locationId).sort((a, b) => Number(owed.has(b.id)) - Number(owed.has(a.id)))

  const bounded = boundItems(
    'forms',
    ordered.flatMap(form => {
      const version = latest.get(form.id)

      return version ? [{ ...form, title: version.title || form.title, version: version.version as number, versionId: version.id as string, schema: normalizeFormSchema(version.schema).schema }] : []
    })
  )

  return {
    forms: bounded.items,
    omitted: bounded.omitted,
    assigned: assigned
      .filter(item => item.href)
      .map(item => ({ assignmentId: item.id, templateId: item.templateId, title: item.templateTitle, dueDate: item.dueDate, note: item.note, draftStarted: Boolean(item.draftSubmissionId) })),
    locations: placement.locations,
    divisions: placement.divisions,
    signerName: names[userId] || session.user.email || ''
  }
}

const loadInspections = async (session: FieldSession): Promise<OfflineInspections | null> => {
  const rows = await listFieldInspections(session)

  if (!rows) return null

  const open = here(rows.filter(row => row.group !== 'completed'), row => row.location_id, session.locationId).slice(0, 40)
  const loaded: Array<Awaited<ReturnType<typeof loadFieldInspection>>> = []

  // A few at a time, so one phone refreshing doesn't hold many database connections.
  for (let index = 0; index < open.length; index += 5) loaded.push(...(await Promise.all(open.slice(index, index + 5).map(row => loadFieldInspection(session, row.id)))))

  const usable = loaded.flatMap((entry, index) => {
    if (!entry?.canAnswer) return []
    const { inspection } = entry

    return [
      {
        id: inspection.id as string,
        number: inspection.inspection_number as string,
        title: (inspection.template_name_snapshot as string) || 'Inspection',
        date: (inspection.inspection_date as string) || null,
        group: open[index].group as string,
        locationId: (inspection.location_id as string) || null,
        locationName: (inspection.locations?.name as string) || null,
        returnReason: inspection.status === 'returned' ? (inspection.return_reason as string) || null : null,
        items: entry.items.map(item => ({
          id: item.id,
          section_label: item.section_label,
          prompt: item.prompt,
          guidance: item.guidance,
          response_type: item.response_type,
          is_required: item.is_required,
          finding_on: item.finding_on || [],
          code_note: item.code_note,
          response_value: item.response_value,
          notes: item.notes
        })),
        photos: entry.photos,
        canUploadPhotos: entry.canUploadPhotos,
        canComplete: entry.canComplete,
        needsSignature: !entry.signed && session.view.permissions.has('records.evidence.upload')
      }
    ]
  })

  const bounded = boundItems('inspections', usable)

  return { inspections: bounded.items, omitted: bounded.omitted }
}

const loadReports = async (session: FieldSession): Promise<OfflineReports | null> => {
  const loaded = await loadFieldReportForm(session, fieldReportKind('hazard')!)

  return loaded ? { form: { fields: loaded.form.fields }, locations: loaded.locations, divisions: loaded.divisions, personnel: loaded.personnel.slice(0, 2000) } : null
}

const loadEmergency = async (session: FieldSession): Promise<OfflineEmergency> => {
  const place = fieldPlace(session.locationId, session.locations)
  const mayRead = session.view.permissions.has('emergency_management.view') && session.view.moduleRoutes.has('/emergency')
  const [numbers, plans] = await Promise.all([listEmergencyNumbers(session.organizationId), mayRead ? listPlans({ organizationId: session.organizationId, userId: session.userId, access: session.access }) : Promise.resolve([])])
  const shown = here(groupProcedures(plans as any[], null, session.todayIso).flatMap(group => group.items) as any[], row => row.location_id, place)
  const teams = shown.filter(row => row.kind === 'team').map(row => row.id as string)

  const members = teams.length
    ? await fetchInChunks<any>(
        teams,
        slice => db().from('forge_emergency_team_members').select('team_id, personnel_id, team_role, forge_personnel(first_name, last_name, preferred_name, phone, job_title)').in('team_id', slice).order('team_id').order('personnel_id'),
        'Unable to read response teams'
      )
    : []

  const bounded = boundItems(
    'emergency',
    shown.map(row => ({
      id: row.id,
      kind: row.kind,
      title: row.title,
      status: row.status,
      scenario_type: row.scenario_type,
      location_id: row.location_id,
      summary: row.summary,
      event_date: row.event_date,
      locations: row.locations ? { name: row.locations.name } : null,
      body: row.body || null,
      members: members
        .filter(member => member.team_id === row.id)
        .map(member => ({ personnelId: member.personnel_id, name: personName(member.forge_personnel), role: member.team_role, jobTitle: member.forge_personnel?.job_title || null, phone: member.forge_personnel?.phone || null }))
        .sort((a, b) => a.name.localeCompare(b.name))
    }))
  )

  return { numbers, procedures: bounded.items, omitted: bounded.omitted }
}

const loadSds = async (session: FieldSession): Promise<OfflineSds | null> => {
  if (!session.view.moduleRoutes.has('/chemicals')) return null
  if (!viewGrant(await chemicalRights(session.organizationId, session.userId, session.access))) return null

  const chemicals = (await listChemicals(session.organizationId)).filter(chemical => FIELD_SDS_STATUSES.includes(chemical.status))

  const bounded = boundItems(
    'sds',
    chemicals.map(chemical => {
      const label = labelContent(chemical)

      return {
        id: chemical.id,
        chemical_number: chemical.chemical_number,
        product_name: chemical.product_name,
        manufacturer: chemical.manufacturer,
        product_code: chemical.product_code,
        synonyms: chemical.synonyms,
        status: chemical.status,
        allowed_location_ids: chemical.allowed_location_ids,
        conditions: chemical.conditions,
        signal_word: chemical.signal_word,
        pictograms: chemical.pictograms,
        hazards: label.hazards,
        ppe: [...label.ppe, chemical.glove_type ? `Gloves: ${chemical.glove_type}` : null, chemical.respirator_type ? `Respirator: ${chemical.respirator_type}` : null].filter(Boolean) as string[],
        firstAid: firstAidLines(chemical.first_aid),
        precautions: label.precautions,
        emergencyPhone: label.emergencyPhone
      }
    })
  )

  return { chemicals: bounded.items, omitted: bounded.omitted }
}

const loadLoto = async (session: FieldSession): Promise<OfflineLoto | null> => {
  const grant = session.view.moduleRoutes.has('/loto') ? fieldGrant(session, 'loto.view') : null

  if (!grant) return null

  const { organizationId, userId } = session
  const all = ((await getScopedLotoProcedures({ organizationId, userId, permission: grant })) as any[]).filter(row => row.status === 'approved')
  const local = all.filter(row => matchesFieldLocation({ locationId: row.forge_assets?.location_id || null }, session.locationId)).slice(0, 60)
  const ids = local.map(row => row.id as string)

  const children = (table: string) =>
    ids.length ? fetchInChunks<any>(ids, slice => db().from(table).select('*').eq('organization_id', organizationId).in('procedure_id', slice).order('id'), 'Unable to read LOTO procedures') : Promise.resolve([])

  const [sources, steps] = await Promise.all([children('forge_loto_energy_sources'), children('forge_loto_steps')])
  const of = (rows: any[], id: string) => rows.filter(row => row.procedure_id === id).sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0))

  const bounded = boundItems(
    'loto',
    local.map(row => {
      const content = effectiveLotoContent(row)

      return {
        id: row.id,
        title: row.title || 'LOTO procedure',
        procedureNumber: row.procedure_number || null,
        revision: row.revision_number || 1,
        assetNumber: row.forge_assets?.asset_number || null,
        assetName: row.forge_assets?.name || null,
        locationId: row.forge_assets?.location_id || null,
        locationName: row.forge_assets?.locations?.name || null,
        requiredPpe: row.required_ppe || null,
        specialPrecautions: row.special_precautions || null,
        precautions: normalizePrecautions(row.precautions).map(item => item.text),
        energySources: of(sources, row.id).map(source => ({
          id: source.id,
          code: source.energy_code || null,
          type: source.energy_type || null,
          name: source.source_name,
          magnitude: source.magnitude || null,
          isolateAt: source.isolation_location || null,
          device: source.isolation_device || null,
          lockWith: source.lockout_device || null,
          stored: source.stored_energy_method || null,
          verify: source.verification_method || null
        })),
        steps: of(steps, row.id).map(step => ({ id: step.id, title: step.title, instructions: step.instructions || null, warning: step.warning_text || null, check: step.verification_instructions || null })),
        shutdown: content.shutdownSequence.map(item => item.description),
        restore: content.restoreSequence.map(item => item.description),
        restorationChecks: content.restorationChecks.map(item => item.label)
      }
    })
  )

  return { procedures: bounded.items, omitted: bounded.omitted + Math.max(0, all.length - local.length) }
}

// Field slice F7b: what the vehicle inspection, forklift check, supply request and equipment problem screens need.

const loadFleet = async (session: FieldSession): Promise<OfflineFleet | null> => {
  const grant = session.view.moduleRoutes.has('/fleet') ? fieldGrant(session, 'fleet.dvir') : null

  if (!grant) return null

  const { organizationId, userId } = session

  const [options, personnelIds, identity] = await Promise.all([
    dvirVehicleOptions({ organizationId, userId, scope: grant.scope ?? null }),
    ownPersonnelIds(organizationId, userId),
    memberIdentity(organizationId, userId)
  ])

  const details = new Map<string, any>(
    (
      await fetchInChunks<any>(
        options.map(vehicle => vehicle.id),
        slice => db().from('forge_fleet_vehicles').select('id, mileage, out_of_service_reason, assigned_driver_personnel_id, location_id').eq('organization_id', organizationId).in('id', slice).order('id'),
        'Unable to read vehicles'
      )
    ).map(row => [row.id, row])
  )

  const mine = (id: string) => personnelIds.includes(details.get(id)?.assigned_driver_personnel_id)
  const ordered = here(options, vehicle => details.get(vehicle.id)?.location_id, session.locationId).sort((a, b) => Number(mine(b.id)) - Number(mine(a.id)))

  const bounded = boundItems(
    'fleet',
    ordered.map(vehicle => ({
      id: vehicle.id,
      name: vehicleDisplayName(vehicle),
      number: vehicle.vehicle_number,
      mileage: (details.get(vehicle.id)?.mileage as number) ?? null,
      status: vehicle.status,
      outOfServiceReason: (details.get(vehicle.id)?.out_of_service_reason as string) || null,
      dotRegulated: vehicle.dot_regulated,
      mine: mine(vehicle.id)
    }))
  )

  return { vehicles: bounded.items, omitted: bounded.omitted, driverName: identity.name }
}

const loadForklifts = async (session: FieldSession): Promise<OfflineForklifts | null> => {
  const { organizationId, userId } = session
  const rights = session.view.moduleRoutes.has('/forklifts') ? await forkliftRights(organizationId, userId, session.access) : null

  if (!rights || !forkliftGrant(rights)) return null

  const [all, items, settings, own] = await Promise.all([listTrucks({ organizationId, rights }), loadCheckItems(organizationId), loadForkliftSettings(organizationId), personnelForUser(organizationId, userId)])
  const trucks = here(all, truck => truck.asset.location_id, session.locationId).filter(truck => truck.asset.status !== 'retired')
  const problems = new Map<string, string | null>()

  // Authorization is by truck class, so it is asked once for each.
  if (own && settings.require_authorized_operator) await Promise.all([...new Set(trucks.map(truck => truck.truck_class))].map(async truckClass => problems.set(truckClass, await operatorProblem(organizationId, own.id, truckClass))))

  const readings = await fetchInChunks<any>(
    trucks.slice(0, 200).map(truck => truck.asset_id),
    slice =>
      db()
        .from('forge_asset_meter_readings')
        .select('id, asset_id, reading, recorded_at')
        .eq('organization_id', organizationId)
        .eq('meter_type', 'hours')
        .gte('recorded_at', new Date(Date.now() - 30 * 86_400_000).toISOString())
        .in('asset_id', slice)
        .order('recorded_at', { ascending: false })
        .order('id'),
    'Unable to read hour meters'
  )

  const latest = new Map<string, any>()

  for (const row of readings) if (!latest.has(row.asset_id) || latest.get(row.asset_id).recorded_at < row.recorded_at) latest.set(row.asset_id, row)

  const bounded = boundItems(
    'forklifts',
    trucks.map(truck => ({
      id: truck.id,
      name: truck.asset.name,
      number: truck.asset.asset_number,
      summary: truckSummary(truck),
      powerSource: truck.power_source,
      outOfService: truck.asset.status === 'out_of_service',
      locationId: truck.asset.location_id,
      canCheck: rightsAt(rights, truck.asset.location_id).check,
      problem: problems.get(truck.truck_class) || null,
      lastHours: latest.has(truck.asset_id) ? Number(latest.get(truck.asset_id).reading) : null
    }))
  )

  return { trucks: bounded.items, omitted: bounded.omitted, items, own: own ? { id: own.id, name: own.name } : null, criticalOutOfService: settings.critical_defect_out_of_service }
}

const loadSupplies = async (session: FieldSession): Promise<OfflineSupplies | null> => {
  const who = await requesterSession()

  if (!who || who.organizationId !== session.organizationId) return null

  const home = fieldPlace(session.locationId, session.locations) || who.personnel?.locationId || null
  const rooms = who.personnel ? here(await requestRooms(who.organizationId), room => room.location_id, home) : []
  const kept = rooms.slice(0, 30)

  const offered = await itemsByRoom(
    who.organizationId,
    kept.map(room => room.id)
  )

  const bounded = boundItems(
    'supplies',
    kept.map(room => ({ id: room.id, name: room.name, location_name: room.location_name, items: offered[room.id].map(item => ({ ...item, description: null, available: 0 })) }))
  )

  const homeRooms = rooms.filter(room => room.location_id === home)

  return { rooms: bounded.items, omitted: rooms.length - bounded.items.length, forName: who.personnel?.name || null, homeRoomId: homeRooms.length === 1 ? homeRooms[0].id : null }
}

const loadEquipment = async (session: FieldSession): Promise<OfflineEquipment | null> => {
  const equipment = await listReportableEquipment(session)

  if (!equipment) return null

  const bounded = boundItems('equipment', here(equipment, item => item.locationId, session.locationId))

  return { equipment: bounded.items, omitted: bounded.omitted }
}

const LOADERS: { [D in OfflineDomain]: (session: FieldSession) => Promise<OfflineDomainData[D]> } = {
  forms: loadForms,
  inspections: loadInspections,
  reports: loadReports,
  emergency: loadEmergency,
  sds: loadSds,
  loto: loadLoto,
  fleet: loadFleet,
  forklifts: loadForklifts,
  supplies: loadSupplies,
  equipment: loadEquipment
}

export const loadOfflineData = async (session: FieldSession): Promise<OfflineBundle> => {
  const domains: Record<string, unknown> = {}

  await Promise.all(
    (Object.keys(LOADERS) as OfflineDomain[]).map(async domain => {
      try {
        domains[domain] = await LOADERS[domain](session)
      } catch (error) {
        // Left out, so the phone keeps the copy it has until that one expires.
        console.error(`[field] offline ${domain} could not be loaded`, error)
      }
    })
  )

  const name = (session.user as any).user_metadata?.full_name || (session.user as any).user_metadata?.name || session.user.email || ''

  return {
    organizationId: session.organizationId,
    userId: session.userId,
    organizationName: session.organizationName,
    personName: String(name),
    locationId: session.locationId,
    locations: session.locations,
    todayIso: session.todayIso,
    domains: domains as OfflineDomainData
  }
}
