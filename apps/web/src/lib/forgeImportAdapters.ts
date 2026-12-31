import { createServiceRoleClient } from '@repo/supabase/server'

import { writeForgeAudit } from '@/lib/forgeAudit'
import type { Chemical, Container } from '@/lib/forgeChemicalAccess'
import { chemicalRpc, companyTimeZone, loadChemical, loadComponents, loadContainer } from '@/lib/forgeChemicalAccess'
import { todayIn } from '@/lib/forgeChemicalRules'
import type { EffectivePermission } from '@/lib/forgeEffectiveAccess'
import { employeeNumberKey } from '@/lib/forgeFormRules'
import { fetchAllRows } from '@/lib/forgeFetchAll'
import { selectAllPages, selectInChunks } from '@/lib/forgeInChunks'
import { runFleetImport } from '@/lib/forgeFleetImport'
import { mapCsvHeaders, mapCsvRow, VEHICLE_FIELD_BY_KEY } from '@/lib/forgeFleetImportRules'
import { companyWideGrant } from '@/lib/forgeImportAccess'
import type { DuplicateMode, EmergencyContact, ImportType, MappedImportRow, ValueMaps, ValueMatchField } from '@/lib/forgeImportRules'
import { changedSince, containerUnit, DOCK_IMPORT_KEYS, DOCK_UPDATE_KEYS, fieldsFor, importMatchKeys, IMPORT_TARGET_TABLE, mapsPersonalData, mergeContacts, PERSON_KEEP_CASE, PERSONAL_IMPORT_PERMISSION, personNameKeys, plainContact, ppeKeys, rowContacts, rowValueKey, sameContacts, SENSITIVE_IMPORT_KEYS, valueMatchFor, RACK_IMPORT_KEYS, RACK_UPDATE_KEYS, SUPPLY_ITEM_SAVE_KEYS, SUPPLY_ITEM_UPDATE_KEYS, supplyTracking, updatePatch, warehouseRecordProblems, withoutNameSuffix } from '@/lib/forgeImportRules'
import { isTheirWorkEmail } from '@/lib/forgePersonnelEmail'
import { getEffectiveLookup } from '@/lib/forgeLookups'
import { personnelWriteErrorMessage, validatePersonnelStructure } from '@/lib/forgePersonnelStructure'
import { companyTimeZone as supplyTimeZone, supplyRpc } from '@/lib/forgeSupplyAccess'
import { friendly as supplyFriendly, todayIn as supplyTodayIn } from '@/lib/forgeSupplyRules'
import { loadDock, loadRack, warehouseRpc } from '@/lib/forgeWarehouseAccess'

/**
 * Port slice 23: one adapter per import type. Server only; the caller checks the Import Center and target permissions.
 *
 * - prepare: resolve each row's references (location by code or name, department by name and location, position by
 *   name and department, course by code or title, person by employee number else email, supervisor by email) and find
 *   the existing record it matches (importMatchKeys). Problems make the row invalid; warnings are shown in the preview.
 * - apply: create or update the record through the same writes the app's own forms and workflow functions make, and
 *   return what the row wrote: the record after, and for an update the fields as they were (for rollback).
 * - rollback: remove a created record only when nothing depends on it; restore an updated one only when nobody changed
 *   those fields since. Otherwise the row is kept, with the reason.
 *
 * Racks and dock doors (slice 24c) save through forge_warehouse_rack_save / _dock_save and are removed on rollback by
 * forge_warehouse_rack_remove_imported / _dock_remove_imported, which refuse once they have inspections, damage, dock
 * checks, a QR code or links.
 *
 * Vehicles wrap the fleet CSV import (src/lib/forgeFleetImport.ts): its own column recognition, matching, driver and
 * mileage handling run unchanged, one row at a time.
 */

const db = () => createServiceRoleClient() as any

export type ImportOptions = { duplicate_mode: DuplicateMode; default_location_id?: string | null; approve_records?: boolean; value_maps?: ValueMaps }

export type AdapterContext = {
  organizationId: string
  userId: string
  access: { effective: EffectivePermission[] }
  options: ImportOptions
  headers: string[]
  fileName: string
  cache: Map<string, unknown>
}

export type StagedRow = {
  id: string
  row_number: number
  raw: Record<string, string>
  mapped: Record<string, any>
  problems: string[]
  warnings: string[]
  operation: 'create' | 'update' | 'skip'
  duplicate_of: string | null
  duplicate_reason: string | null
  status: string
  target_table: string | null
  target_id: string | null
  before_data: Record<string, any> | null
  after_data: Record<string, any> | null
  rollback_class: string | null
  error: string | null
  attempts: number
}

export type PreparedRow = Omit<MappedImportRow, 'mapped'> & {
  mapped: Record<string, any>

  /** The existing record the row matches. */
  existing: { id: string; reason: string } | null

  /** What the row is matched on in the file (defaults to mapped). */
  matchShape?: Record<string, unknown>
}

export type ApplyResult =
  | { outcome: 'created' | 'updated'; targetId: string; before: Record<string, unknown> | null; after: Record<string, unknown>; rollbackClass: 'reversible' | 'compensating' | 'manual_review' }
  | { outcome: 'skipped'; error?: string }
  | { outcome: 'failed'; error: string }

export type RollbackResult = { reversed: boolean; note: string | null }

type Adapter = {
  prepare: (ctx: AdapterContext, rows: MappedImportRow[]) => Promise<PreparedRow[]>
  apply: (ctx: AdapterContext, row: StagedRow) => Promise<ApplyResult>
  rollback: (ctx: AdapterContext, row: StagedRow) => Promise<RollbackResult>
}

// ---------------------------------------------------------------------------
// Shared lookups and helpers
// ---------------------------------------------------------------------------

const norm = (value: unknown) =>
  String(value ?? '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ')

const present = (value: unknown) => value !== undefined && value !== null && value !== ''

const pick = (record: Record<string, any>, keys: string[]) => Object.fromEntries(keys.map(key => [key, record[key] ?? null]))

/** Only the keys with a value. */
const defined = (values: Record<string, unknown>) => Object.fromEntries(Object.entries(values).filter(([, value]) => value !== undefined))

const cached = async <T>(ctx: AdapterContext, key: string, load: () => Promise<T>): Promise<T> => {
  if (!ctx.cache.has(key)) ctx.cache.set(key, await load())

  return ctx.cache.get(key) as T
}

const dbMessage = (error: { code?: string; message?: string } | null | undefined, fallback: string) => {
  if (!error) return fallback
  if (error.code === '23505') return 'A record with the same name, code or number already exists.'
  if (error.code === '23503') return 'It refers to a record that no longer exists.'
  if (/violates check constraint/.test(error.message || '')) return 'Some values are out of range.'

  return error.message || fallback
}

type Place = { id: string; name: string; code: string | null; is_active: boolean }

const loadLocations = (ctx: AdapterContext) =>
  cached(ctx, 'locations', async () => {
    const { data, error } = await db().from('locations').select('id, name, code, is_active').eq('organization_id', ctx.organizationId).order('name')

    if (error) throw new Error('Unable to load locations: ' + error.message)

    return (data || []) as Place[]
  })

/** A location by code, else name (active ones). */
const findLocation = (locations: Place[], text: unknown) => {
  const token = norm(text)

  if (!token) return null

  return locations.find(row => row.is_active && row.code && norm(row.code) === token) || locations.find(row => row.is_active && norm(row.name) === token) || null
}

/**
 * A value matched by hand on the import page (options.value_maps): 'unset' when nothing was chosen for it, null for
 * "leave it blank", 'gone' when the chosen record is no longer active (a problem on the row), else the record.
 */
const chosenRecord = <T extends { id: string; is_active: boolean }>(ctx: AdapterContext, field: ValueMatchField, row: PreparedRow, records: T[], label: string): T | null | 'unset' | 'gone' => {
  const chosen = valueMatchFor(ctx.options.value_maps, field, rowValueKey(field, row.mapped))

  if (chosen === undefined) return 'unset'
  if (chosen === null) return null
  const record = records.find(item => item.id === chosen && item.is_active)

  if (record) return record
  row.problems.push(`The ${label} chosen for "${row.mapped[field]}" is no longer active. Match it again.`)

  return 'gone'
}

const loadDivisions = (ctx: AdapterContext) =>
  cached(ctx, 'divisions', async () => {
    const { data, error } = await db().from('divisions').select('id, name, code, is_active').eq('organization_id', ctx.organizationId).order('name')

    if (error) throw new Error('Unable to load divisions: ' + error.message)

    return (data || []) as Place[]
  })

/** Resolve the row's location (a hand match, else by code or name; or the default location) into mapped.location_id. */
const resolveLocation = (ctx: AdapterContext, locations: Place[], row: PreparedRow, { required = false, useDefault = true } = {}) => {
  // Matched to "leave it blank": as if the cell were empty (so the default location applies).
  const chosen = present(row.mapped.location) ? chosenRecord(ctx, 'location', row, locations, 'location') : null

  if (chosen === 'gone') return
  if (chosen && chosen !== 'unset') row.mapped.location_id = chosen.id
  else if (chosen === 'unset') {
    const found = findLocation(locations, row.mapped.location)

    if (found) row.mapped.location_id = found.id
    else row.problems.push(`Location "${row.mapped.location}" wasn't found. Match it under "Match the values".`)
  } else if (useDefault && ctx.options.default_location_id && locations.some(row_ => row_.id === ctx.options.default_location_id)) {
    row.mapped.location_id = ctx.options.default_location_id
  } else if (required) row.problems.push('Give the location.')
}

/** Existing records indexed by the type's match keys (first record wins). */
const matchIndex = (type: ImportType, records: { id: string; label: string; shape: Record<string, unknown> }[]) => {
  const index = new Map<string, { id: string; label: string }>()

  for (const record of records) for (const key of importMatchKeys(type, record.shape)) if (!index.has(key)) index.set(key, { id: record.id, label: record.label })

  return index
}

const KEY_REASONS: Record<string, string> = { emp: 'employee number', email: 'email', code: 'code', name: 'name', tc: 'person, course and date', chem: 'product and manufacturer', vin: 'VIN', unit: 'unit number', rack: 'rack number', label: 'label and location', door: 'door number and location', item: 'item number', barcode: 'barcode' }

const findMatch = (type: ImportType, index: Map<string, { id: string; label: string }>, shape: Record<string, unknown>) => {
  for (const key of importMatchKeys(type, shape)) {
    const hit = index.get(key)

    if (hit) return { id: hit.id, reason: `Same ${KEY_REASONS[key.split(':')[0]] || 'details'} as ${hit.label}` }
  }

  return null
}

const loadRecord = async (table: string, organizationId: string, id: string | null) => {
  if (!id) return null
  const { data, error } = await db().from(table).select('*').eq('organization_id', organizationId).eq('id', id).maybeSingle()

  if (error) throw new Error(error.message)

  return (data as Record<string, any>) || null
}

const TABLE_NAMES: Record<string, string> = {
  forge_personnel: 'people',
  forge_personnel_sensitive: 'private details',
  forge_personnel_emergency_contacts: 'emergency contacts',
  forge_training_completions: 'training records',
  forge_training_assignments: 'training assignments',
  forge_training_attempts: 'quiz attempts',
  forge_training_completion_files: 'training files',
  divisions: 'divisions',
  forge_departments: 'departments',
  forge_positions: 'positions',
  forge_fleet_vehicles: 'vehicles',
  forge_fleet_dvirs: 'vehicle inspections',
  forge_fleet_maintenance: 'maintenance records',
  forge_fleet_documents: 'vehicle documents',
  forge_chemical_containers: 'chemical containers',
  forge_tenant_user_location_access: 'user location access',
  forge_tenant_user_division_access: 'user division access'
}

const tableName = (table: string) => TABLE_NAMES[table] || table.replace(/^forge_/, '').replace(/_/g, ' ')

/** What points at a record (less the tables that are its own history), as a sentence, or null. */
const dependentsNote = async (table: string, id: string, ignore: string[] = [], extra: string[] = []) => {
  const { data, error } = await db().rpc('forge_import_dependents', { p_table: table, p_id: id, p_ignore: ignore })

  if (error) throw new Error(error.message)
  const totals = new Map<string, number>()

  for (const item of (data || []) as { table: string; count: number }[]) totals.set(item.table, (totals.get(item.table) || 0) + Number(item.count))
  const parts = [...[...totals.entries()].map(([name, count]) => `${count} ${tableName(name)}`), ...extra]

  return parts.length ? `Kept: other records depend on it (${parts.join(', ')}).` : null
}

const changedNote = (keys: string[]) => `Kept: ${keys.join(', ').replace(/_/g, ' ')} changed after the import.`

const audit = (ctx: AdapterContext, action: string, entityType: string, entityId: string, after: Record<string, unknown> | null, before: Record<string, unknown> | null = null) =>
  writeForgeAudit({ actorUserId: ctx.userId, organizationId: ctx.organizationId, action, entityType, entityId, beforeValue: before, afterValue: after, reason: `Import Center: ${ctx.fileName}` }).catch(() => {})

/**
 * The common shape of an adapter for a plain table: build the row's values, create or patch the record, and on
 * rollback delete it (when nothing depends on it) or restore the patched fields.
 */
const simpleApply = async (
  ctx: AdapterContext,
  row: StagedRow,
  spec: {
    table: string
    values: (mapped: Record<string, any>) => Record<string, unknown>
    keepCase?: readonly string[]
    stillNew?: (mapped: Record<string, any>) => Promise<string | null>
    create: (values: Record<string, unknown>) => Promise<Record<string, any>>
    update: (existing: Record<string, any>, patch: Record<string, unknown>) => Promise<Record<string, any>>
  }
): Promise<ApplyResult> => {
  const values = defined(spec.values(row.mapped))

  if (row.operation === 'create') {
    const again = spec.stillNew ? await spec.stillNew(row.mapped) : null

    if (again) return { outcome: 'skipped', error: `${again}; it was added after the file was checked.` }
    const record = await spec.create(values)

    return { outcome: 'created', targetId: record.id, before: null, after: record, rollbackClass: 'reversible' }
  }

  const existing = await loadRecord(spec.table, ctx.organizationId, row.duplicate_of)

  if (!existing) return { outcome: 'failed', error: 'The matching record no longer exists. Check the file again.' }
  const patch = updatePatch(existing, values, spec.keepCase)
  const keys = Object.keys(patch)

  if (!keys.length) return { outcome: 'skipped', error: 'Nothing to change.' }
  const record = await spec.update(existing, patch)

  return { outcome: 'updated', targetId: existing.id, before: pick(existing, keys), after: pick(record, keys), rollbackClass: 'compensating' }
}

const simpleRollback = async (
  ctx: AdapterContext,
  row: StagedRow,
  spec: {
    table: string
    ignore?: string[]
    extraDependents?: (record: Record<string, any>) => Promise<string[]>
    remove: (record: Record<string, any>) => Promise<void>
    restore: (record: Record<string, any>, before: Record<string, unknown>) => Promise<void>
  }
): Promise<RollbackResult> => {
  const current = await loadRecord(spec.table, ctx.organizationId, row.target_id)

  if (!current) return { reversed: true, note: 'Already removed.' }

  if (row.status === 'created') {
    const note = await dependentsNote(spec.table, current.id, spec.ignore, spec.extraDependents ? await spec.extraDependents(current) : [])

    if (note) return { reversed: false, note }
    await spec.remove(current)

    return { reversed: true, note: null }
  }

  const before = row.before_data || {}
  const changed = changedSince(current, row.after_data || {}, Object.keys(before))

  if (changed.length) return { reversed: false, note: changedNote(changed) }
  await spec.restore(current, before)

  return { reversed: true, note: null }
}

const insertRecord = async (table: string, values: Record<string, unknown>, failure: string, message = dbMessage) => {
  const { data, error } = await db().from(table).insert(values).select('*').single()

  if (error || !data) throw new Error(message(error, failure))

  return data as Record<string, any>
}

const updateRecord = async (table: string, organizationId: string, id: string, patch: Record<string, unknown>, failure: string, message = dbMessage) => {
  const { data, error } = await db().from(table).update(patch).eq('organization_id', organizationId).eq('id', id).select('*').single()

  if (error || !data) throw new Error(message(error, failure))

  return data as Record<string, any>
}

const deleteRecord = async (table: string, organizationId: string, id: string, failure: string) => {
  const { error } = await db().from(table).delete().eq('organization_id', organizationId).eq('id', id)

  if (error) throw new Error(dbMessage(error, failure))
}

// ---------------------------------------------------------------------------
// Locations
// ---------------------------------------------------------------------------

const locationValues = (mapped: Record<string, any>) => ({
  name: mapped.name,
  code: mapped.code,
  address_line_1: mapped.address,
  city: mapped.city,
  state_region: mapped.region,
  postal_code: mapped.postal_code,
  country_code: mapped.country_code
})

const locationsAdapter: Adapter = {
  prepare: async (ctx, rows) => {
    const locations = await loadLocations(ctx)

    const index = matchIndex(
      'locations',
      locations.map(row => ({ id: row.id, label: row.name, shape: { code: row.code, name: row.name } }))
    )

    return rows.map(row => ({ ...row, existing: findMatch('locations', index, row.mapped) }))
  },
  apply: (ctx, row) =>
    simpleApply(ctx, row, {
      table: 'locations',
      values: locationValues,
      stillNew: async mapped => {
        const { data } = await db().from('locations').select('id, name, code').eq('organization_id', ctx.organizationId)
        const hit = findMatch('locations', matchIndex('locations', ((data || []) as any[]).map(item => ({ id: item.id, label: item.name, shape: item }))), mapped)

        return hit ? hit.reason : null
      },
      create: async values => {
        const record = await insertRecord('locations', { country_code: 'US', ...values, organization_id: ctx.organizationId }, 'Unable to add the location.')

        await audit(ctx, 'location.created', 'location', record.id, record)

        return record
      },
      update: async (existing, patch) => {
        const record = await updateRecord('locations', ctx.organizationId, existing.id, { ...patch, updated_at: new Date().toISOString() }, 'Unable to update the location.')

        await audit(ctx, 'location.updated', 'location', record.id, patch, pick(existing, Object.keys(patch)))

        return record
      }
    }),
  rollback: (ctx, row) =>
    simpleRollback(ctx, row, {
      table: 'locations',
      extraDependents: async record => {
        const { count } = await db().from('forge_chemicals').select('id', { count: 'exact', head: true }).eq('organization_id', ctx.organizationId).contains('allowed_location_ids', [record.id])

        return count ? [`${count} chemicals approved for it`] : []
      },
      remove: async record => {
        await deleteRecord('locations', ctx.organizationId, record.id, 'Unable to remove the location.')
        await audit(ctx, 'location.removed', 'location', record.id, null, record)
      },
      restore: async (record, before) => {
        await updateRecord('locations', ctx.organizationId, record.id, { ...before, updated_at: new Date().toISOString() }, 'Unable to restore the location.')
        await audit(ctx, 'location.restored', 'location', record.id, before)
      }
    })
}

// ---------------------------------------------------------------------------
// Divisions (company-wide)
// ---------------------------------------------------------------------------

/** Inactive divisions are matched too: their names and codes stay taken in the database. */
const divisionIndex = (divisions: Place[]) => matchIndex('divisions', divisions.map(row => ({ id: row.id, label: row.name, shape: { code: row.code, name: row.name } })))

const divisionsAdapter: Adapter = {
  prepare: async (ctx, rows) => {
    const divisions = await loadDivisions(ctx)
    const index = divisionIndex(divisions)
    const inactive = new Set(divisions.filter(row => !row.is_active).map(row => row.id))

    return rows.map(row => {
      const existing = findMatch('divisions', index, row.mapped)

      return { ...row, existing, warnings: existing && inactive.has(existing.id) ? [...row.warnings, 'The matching division is inactive, and the import leaves it inactive. Reactivate it under Personnel.'] : row.warnings }
    })
  },
  apply: (ctx, row) =>
    simpleApply(ctx, row, {
      table: 'divisions',
      values: mapped => ({ name: mapped.name, code: mapped.code }),
      stillNew: async mapped => {
        const { data, error } = await db().from('divisions').select('id, name, code, is_active').eq('organization_id', ctx.organizationId)

        if (error) throw new Error('Unable to load divisions: ' + error.message)
        const hit = findMatch('divisions', divisionIndex((data || []) as Place[]), mapped)

        return hit ? hit.reason : null
      },
      create: async values => {
        const record = await insertRecord('divisions', { ...values, organization_id: ctx.organizationId }, 'Unable to save division.')

        await audit(ctx, 'personnel.division_created', 'division', record.id, record)

        return record
      },
      update: async (existing, patch) => {
        const record = await updateRecord('divisions', ctx.organizationId, existing.id, { ...patch, updated_at: new Date().toISOString() }, 'Unable to save division.')

        await audit(ctx, 'personnel.division_updated', 'division', record.id, record, existing)

        return record
      }
    }),
  rollback: (ctx, row) =>
    simpleRollback(ctx, row, {
      table: 'divisions',
      remove: async record => {
        await deleteRecord('divisions', ctx.organizationId, record.id, 'Unable to remove the division.')
        await audit(ctx, 'personnel.division_removed', 'division', record.id, null, record)
      },
      restore: async (record, before) => {
        await updateRecord('divisions', ctx.organizationId, record.id, { ...before, updated_at: new Date().toISOString() }, 'Unable to restore the division.')
        await audit(ctx, 'personnel.division_updated', 'division', record.id, before, record)
      }
    })
}

// ---------------------------------------------------------------------------
// Departments and positions (Personnel structure)
// ---------------------------------------------------------------------------

type Department = { id: string; name: string; code: string | null; location_id: string | null; is_active: boolean }
type Position = { id: string; name: string; code: string | null; department_id: string | null; is_active: boolean }

const loadDepartments = (ctx: AdapterContext) =>
  cached(ctx, 'departments', async () => {
    const { data, error } = await db().from('forge_departments').select('id, name, code, location_id, is_active').eq('organization_id', ctx.organizationId).order('name')

    if (error) throw new Error('Unable to load departments: ' + error.message)

    return (data || []) as Department[]
  })

const loadPositions = (ctx: AdapterContext) =>
  cached(ctx, 'positions', async () => {
    const { data, error } = await db().from('forge_positions').select('id, name, code, department_id, is_active').eq('organization_id', ctx.organizationId).order('name')

    if (error) throw new Error('Unable to load positions: ' + error.message)

    return (data || []) as Position[]
  })

/** A department by name: at the row's location first, then company-wide; more than one is a problem. */
const findDepartment = (departments: Department[], name: unknown, locationId: string | null | undefined) => {
  const named = departments.filter(row => row.is_active && (norm(row.name) === norm(name) || (row.code && norm(row.code) === norm(name))))
  const here = locationId ? named.filter(row => row.location_id === locationId) : []
  const pool = here.length ? here : locationId ? named.filter(row => !row.location_id) : named

  if (pool.length === 1) return { department: pool[0] }
  if (!pool.length && !locationId && named.length > 1) return { problem: `More than one department is named "${name}"; give the location.` }
  if (pool.length > 1) return { problem: `More than one department is named "${name}".` }

  return { problem: `Department "${name}" wasn't found${locationId ? ' at that location' : ''}.` }
}

const findPosition = (positions: Position[], name: unknown, departmentId: string | null | undefined) => {
  const named = positions.filter(row => row.is_active && (norm(row.name) === norm(name) || (row.code && norm(row.code) === norm(name))))
  const pool = departmentId ? named.filter(row => row.department_id === departmentId || !row.department_id) : named
  const exact = departmentId ? pool.filter(row => row.department_id === departmentId) : pool
  const choice = exact.length === 1 ? exact : pool

  if (choice.length === 1) return { position: choice[0] }
  if (choice.length > 1) return { problem: `More than one position is named "${name}"; give the department.` }

  return { problem: `Position "${name}" wasn't found${departmentId ? ' in that department' : ''}.` }
}

const departmentsAdapter: Adapter = {
  prepare: async (ctx, rows) => {
    const [locations, departments] = await Promise.all([loadLocations(ctx), loadDepartments(ctx)])

    const index = matchIndex(
      'departments',
      departments.filter(row => row.is_active).map(row => ({ id: row.id, label: row.name, shape: { name: row.name, location_id: row.location_id } }))
    )

    return rows.map(source => {
      const row: PreparedRow = { ...source, mapped: { ...source.mapped }, problems: [...source.problems], warnings: [...source.warnings], existing: null }

      resolveLocation(ctx, locations, row)
      row.mapped.location_id = row.mapped.location_id || ''
      row.existing = findMatch('departments', index, row.mapped)

      return row
    })
  },
  apply: (ctx, row) =>
    simpleApply(ctx, row, {
      table: 'forge_departments',
      values: mapped => ({ name: mapped.name, code: mapped.code, location_id: mapped.location_id || null }),
      create: async values => {
        const record = await insertRecord('forge_departments', { location_id: null, ...values, organization_id: ctx.organizationId, created_by: ctx.userId, updated_by: ctx.userId }, 'Unable to save department.')

        await audit(ctx, 'personnel.department_created', 'department', record.id, record)

        return record
      },
      update: async (existing, patch) => {
        const record = await updateRecord('forge_departments', ctx.organizationId, existing.id, { ...patch, updated_by: ctx.userId }, 'Unable to save department.')

        await audit(ctx, 'personnel.department_updated', 'department', record.id, record, existing)

        return record
      }
    }),
  rollback: (ctx, row) =>
    simpleRollback(ctx, row, {
      table: 'forge_departments',
      remove: async record => {
        await deleteRecord('forge_departments', ctx.organizationId, record.id, 'Unable to remove the department.')
        await audit(ctx, 'personnel.department_removed', 'department', record.id, null, record)
      },
      restore: async (record, before) => {
        await updateRecord('forge_departments', ctx.organizationId, record.id, { ...before, updated_by: ctx.userId }, 'Unable to restore the department.')
        await audit(ctx, 'personnel.department_updated', 'department', record.id, before, record)
      }
    })
}

const positionsAdapter: Adapter = {
  prepare: async (ctx, rows) => {
    const [departments, positions] = await Promise.all([loadDepartments(ctx), loadPositions(ctx)])

    const index = matchIndex(
      'positions',
      positions.filter(row => row.is_active).map(row => ({ id: row.id, label: row.name, shape: { name: row.name, department_id: row.department_id } }))
    )

    return rows.map(source => {
      const row: PreparedRow = { ...source, mapped: { ...source.mapped }, problems: [...source.problems], warnings: [...source.warnings], existing: null }

      if (present(row.mapped.department)) {
        const found = findDepartment(departments, row.mapped.department, null)

        if (found.department) row.mapped.department_id = found.department.id
        else row.problems.push(found.problem as string)
      }

      row.mapped.department_id = row.mapped.department_id || ''
      row.existing = findMatch('positions', index, row.mapped)

      return row
    })
  },
  apply: (ctx, row) =>
    simpleApply(ctx, row, {
      table: 'forge_positions',
      values: mapped => ({ name: mapped.name, code: mapped.code, department_id: mapped.department_id || null }),
      create: async values => {
        const record = await insertRecord('forge_positions', { department_id: null, ...values, organization_id: ctx.organizationId, created_by: ctx.userId, updated_by: ctx.userId }, 'Unable to save position.')

        await audit(ctx, 'personnel.position_created', 'position', record.id, record)

        return record
      },
      update: async (existing, patch) => {
        const record = await updateRecord('forge_positions', ctx.organizationId, existing.id, { ...patch, updated_by: ctx.userId }, 'Unable to save position.')

        await audit(ctx, 'personnel.position_updated', 'position', record.id, record, existing)

        return record
      }
    }),
  rollback: (ctx, row) =>
    simpleRollback(ctx, row, {
      table: 'forge_positions',
      remove: async record => {
        await deleteRecord('forge_positions', ctx.organizationId, record.id, 'Unable to remove the position.')
        await audit(ctx, 'personnel.position_removed', 'position', record.id, null, record)
      },
      restore: async (record, before) => {
        await updateRecord('forge_positions', ctx.organizationId, record.id, { ...before, updated_by: ctx.userId }, 'Unable to restore the position.')
        await audit(ctx, 'personnel.position_updated', 'position', record.id, before, record)
      }
    })
}

// ---------------------------------------------------------------------------
// Personnel
// ---------------------------------------------------------------------------

type Person = { id: string; first_name: string; last_name: string; employee_number: string | null; email: string | null; work_email: string | null; auth_user_id: string | null }

const loadPeople = (ctx: AdapterContext) =>
  cached(ctx, 'people', () =>
    fetchAllRows<Person>(
      () =>
        db()
          .from('forge_personnel')
          .select('id, first_name, last_name, employee_number, email, work_email, auth_user_id')
          .eq('organization_id', ctx.organizationId)
          .is('archived_at', null)
          .order('id'),
      'Unable to load personnel'
    )
  )

/** The company's address for people without one (Import Center settings). It is shared, so it never identifies anyone. */
const loadSharedEmail = (ctx: AdapterContext) =>
  cached(ctx, 'shared email', async () => {
    const { data, error } = await db().from('forge_import_settings').select('default_personnel_email').eq('organization_id', ctx.organizationId).maybeSingle()

    if (error) throw new Error('Unable to load the import settings: ' + error.message)

    return (data?.default_personnel_email as string) || null
  })

/** People (or a row) as they can be matched: the shared address counts as no email. */
const withoutSharedEmail = <T extends Record<string, any>>(record: T, shared: string | null): T => (shared && present(record.email) && norm(record.email) === norm(shared) ? { ...record, email: null } : record)

const personName = (person: Pick<Person, 'first_name' | 'last_name'>) => `${person.first_name} ${person.last_name}`.trim()

/** Everyone indexed by email, employee number and name ("first last", and first word of the first name + last). */
const peopleIndex = (people: Person[]) => {
  const byKey = new Map<string, Person[]>()

  const add = (key: string, person: Person) => {
    if (!key) return
    const list = byKey.get(key) ?? []

    if (!list.includes(person)) list.push(person)
    byKey.set(key, list)
  }

  for (const person of people) {
    if (person.email) add('email:' + norm(person.email), person)
    if (person.work_email) add('email:' + norm(person.work_email), person)
    const emp = employeeNumberKey(person.employee_number)

    if (emp) add('emp:' + emp, person)
    const first = norm(person.first_name).replace(/\./g, '')

    // "Ponder Jr" on file is found as "Ponder", the way personNameKeys reads the supervisor column.
    const last = withoutNameSuffix(norm(person.last_name).replace(/\./g, ''))

    if (first && last) {
      add(`name:${first} ${last}`, person)
      add(`name:${first.split(' ')[0]} ${last}`, person)
    }
  }

  return byKey
}

/** People by either of their email addresses; their own comes first when two people list the same one. */
const emailIndex = (people: Person[]) =>
  new Map([...people.filter(person => person.work_email).map(person => [norm(person.work_email), person] as const), ...people.filter(person => person.email).map(person => [norm(person.email), person] as const)])

/** A supervisor by email, employee number or name ("Last, First M" or "First Last"); only an unambiguous match counts. */
const findSupervisor = (index: Map<string, Person[]>, text: unknown): { person?: Person; warning?: string } => {
  const value = String(text ?? '').trim()
  const keys = value.includes('@') ? ['email:' + norm(value)] : ['emp:' + (employeeNumberKey(value) ?? ''), ...personNameKeys(value).map(key => 'name:' + key)]

  for (const key of keys) {
    const hits = index.get(key) ?? []

    if (hits.length === 1) return { person: hits[0] }
    if (hits.length > 1) return { warning: `More than one person matches supervisor "${value}"; the supervisor is left blank.` }
  }

  return { warning: `Supervisor "${value}" isn't in Personnel yet, so the supervisor is left blank. Once everyone is in, run the file again with "Update it" to fill it in.` }
}

const PERSONNEL_COLUMNS = ['first_name', 'middle_name', 'last_name', 'suffix', 'employee_number', 'email', 'work_email', 'secondary_email', 'phone', 'work_phone', 'job_title', 'employment_status', 'employment_type', 'hire_date', 'location_id', 'division_id', 'department_id', 'position_id', 'supervisor_personnel_id', 'supervisor_user_id']

const personnelValues = (mapped: Record<string, any>) => Object.fromEntries(PERSONNEL_COLUMNS.map(key => [key, present(mapped[key]) ? mapped[key] : undefined]))

/** The structure checks the personnel form makes, on the record as it will be. */
const checkPersonnel = async (ctx: AdapterContext, record: Record<string, any>, previous?: Record<string, any>) => {
  const supabase = db()

  if (record.location_id && (!previous || previous.location_id !== record.location_id)) {
    const { data } = await supabase.from('locations').select('id').eq('id', record.location_id).eq('organization_id', ctx.organizationId).eq('is_active', true).maybeSingle()

    if (!data) throw new Error('The location is not an active location of this company.')
  }

  if (record.division_id && (!previous || previous.division_id !== record.division_id)) {
    const { data } = await supabase.from('divisions').select('id').eq('id', record.division_id).eq('organization_id', ctx.organizationId).eq('is_active', true).maybeSingle()

    if (!data) throw new Error('The division is not an active division of this company.')
  }

  const problem = await validatePersonnelStructure({
    supabase,
    organizationId: ctx.organizationId,
    personnelId: previous?.id,
    departmentId: record.department_id ?? null,
    positionId: record.position_id ?? null,
    supervisorPersonnelId: record.supervisor_personnel_id ?? null,
    previous: previous || null
  })

  if (problem) throw new Error(problem)
}

type PrivateData = { sensitive?: Record<string, unknown>; contacts?: EmergencyContact[] }

const loadSensitive = async (ctx: AdapterContext, personId: string) => {
  const { data, error } = await db().from('forge_personnel_sensitive').select('*').eq('organization_id', ctx.organizationId).eq('personnel_id', personId).maybeSingle()

  if (error) throw new Error('Unable to load the private details.')

  return (data as Record<string, any>) || null
}

const loadContacts = async (ctx: AdapterContext, personId: string) => {
  const { data, error } = await db().from('forge_personnel_emergency_contacts').select('*').eq('organization_id', ctx.organizationId).eq('personnel_id', personId).order('priority')

  if (error) throw new Error('Unable to load the emergency contacts.')

  return ((data || []) as Record<string, unknown>[]).map(plainContact)
}

const saveSensitive = async (ctx: AdapterContext, personId: string, values: Record<string, unknown>) => {
  const { data, error } = await db()
    .from('forge_personnel_sensitive')
    .upsert({ personnel_id: personId, organization_id: ctx.organizationId, ...values, updated_by: ctx.userId }, { onConflict: 'personnel_id' })
    .select('*')
    .single()

  if (error || !data) throw new Error(dbMessage(error, 'Unable to save the private details.'))

  // Put back to nothing: the row goes too, so it doesn't count as something that depends on the person.
  if ([...SENSITIVE_IMPORT_KEYS, 'country_code'].every(key => !present(data[key]))) {
    const { error: removeError } = await db().from('forge_personnel_sensitive').delete().eq('organization_id', ctx.organizationId).eq('personnel_id', personId)

    if (removeError) throw new Error('Unable to save the private details.')
  }
}

const saveContacts = async (ctx: AdapterContext, personId: string, contacts: EmergencyContact[]) => {
  const { error } = await db().rpc('forge_replace_personnel_emergency_contacts', { p_organization_id: ctx.organizationId, p_personnel_id: personId, p_contacts: contacts, p_actor_user_id: ctx.userId })

  if (error) throw new Error('Unable to save the emergency contacts.')
}

/** Write the private data given (only the parts present); if the contacts fail, the details go back as they were. */
const writePrivate = async (ctx: AdapterContext, personId: string, next: PrivateData, previous: PrivateData) => {
  if (next.sensitive) await saveSensitive(ctx, personId, next.sensitive)

  try {
    if (next.contacts) await saveContacts(ctx, personId, next.contacts)
  } catch (error) {
    if (next.sensitive && previous.sensitive) await saveSensitive(ctx, personId, previous.sensitive)
    throw error
  }

  // Which fields changed, never the values themselves (as the person's page records it).
  if (next.sensitive) await audit(ctx, 'personnel.sensitive_updated', 'personnel', personId, { changed_fields: Object.keys(next.sensitive) })
  if (next.contacts) await audit(ctx, 'personnel.emergency_contacts_updated', 'personnel', personId, { contact_count: next.contacts.length })
}

/** A row's private data on top of what the person has: what was there before and what is written, changes only. */
const applyPrivate = async (ctx: AdapterContext, personId: string, mapped: Record<string, any>): Promise<{ before: PrivateData; after: PrivateData } | null> => {
  const values = defined(Object.fromEntries(SENSITIVE_IMPORT_KEYS.map(key => [key, present(mapped[key]) ? mapped[key] : undefined])))
  const incoming = rowContacts(mapped)
  const before: PrivateData = {}
  const after: PrivateData = {}

  if (!Object.keys(values).length && !incoming.length) return null

  // The person who runs the import may not be the one who mapped the file.
  if (!companyWideGrant(ctx.access, PERSONAL_IMPORT_PERMISSION)) throw new Error(`Private personnel details need the company-wide ${PERSONAL_IMPORT_PERMISSION} permission.`)

  if (Object.keys(values).length) {
    const existing = (await loadSensitive(ctx, personId)) || {}
    const patch = updatePatch(existing, values, PERSON_KEEP_CASE)

    if (Object.keys(patch).length) {
      before.sensitive = pick(existing, Object.keys(patch))
      after.sensitive = patch
    }
  }

  if (incoming.length) {
    const existing = await loadContacts(ctx, personId)
    const merged = mergeContacts(existing, incoming)

    if (!sameContacts(existing, merged)) {
      before.contacts = existing
      after.contacts = merged
    }
  }

  if (!after.sensitive && !after.contacts) return null
  await writePrivate(ctx, personId, after, before)

  return { before, after }
}

/** Whether the private data an import wrote was changed since (rollback refuses to overwrite it). */
const privateChanged = async (ctx: AdapterContext, personId: string, wrote: PrivateData) => {
  const changed: string[] = []

  if (wrote.sensitive) changed.push(...changedSince((await loadSensitive(ctx, personId)) || {}, wrote.sensitive, Object.keys(wrote.sensitive)))

  if (wrote.contacts && !sameContacts(await loadContacts(ctx, personId), wrote.contacts)) changed.push('emergency_contacts')

  return changed
}

const personnelAdapter: Adapter = {
  prepare: async (ctx, rows) => {
    const wantsSex = rows.some(row => present(row.mapped.sex))

    const [locations, departments, positions, everyone, divisions, shared, sexes] = await Promise.all([
      loadLocations(ctx),
      loadDepartments(ctx),
      loadPositions(ctx),
      loadPeople(ctx),
      loadDivisions(ctx),
      loadSharedEmail(ctx),
      wantsSex ? getEffectiveLookup({ organizationId: ctx.organizationId, lookupKey: 'personnel.sex' }) : null
    ])

    const people = everyone.map(person => withoutSharedEmail(person, shared))
    const hasEmail = new Set(everyone.filter(person => present(person.email)).map(person => person.id))

    const index = matchIndex(
      'personnel',
      people.map(person => ({ id: person.id, label: personName(person), shape: { employee_number: person.employee_number, email: person.email, work_email: person.work_email } }))
    )

    const byEmail = emailIndex(people)
    const byPerson = peopleIndex(people)

    return rows.map(source => {
      const row: PreparedRow = { ...source, mapped: { ...source.mapped }, problems: [...source.problems], warnings: [...source.warnings], existing: null }

      resolveLocation(ctx, locations, row)

      // An unknown division is left blank with a warning: the person can still be imported.
      const division = present(row.mapped.division) ? chosenRecord(ctx, 'division', row, divisions, 'division') : null

      if (division && division !== 'unset' && division !== 'gone') row.mapped.division_id = division.id
      else if (division === 'unset') {
        const found = findLocation(divisions, row.mapped.division)

        if (found) row.mapped.division_id = found.id
        else row.warnings.push(`Division "${row.mapped.division}" isn't set up, so the division is left as it is. Match it under "Match the values".`)
      }

      if (sexes && present(row.mapped.sex) && !sexes.options.some(option => option.key === row.mapped.sex)) row.problems.push("Sex isn't one of this company's options.")

      const department = present(row.mapped.department) ? chosenRecord(ctx, 'department', row, departments, 'department') : null

      if (department && department !== 'unset' && department !== 'gone') row.mapped.department_id = department.id
      else if (department === 'unset') {
        const found = findDepartment(departments, row.mapped.department, row.mapped.location_id)

        if (found.department) row.mapped.department_id = found.department.id
        else row.problems.push(`${found.problem as string} Match it under "Match the values".`)
      }

      const position = present(row.mapped.position) ? chosenRecord(ctx, 'position', row, positions, 'position') : null

      if (position && position !== 'unset' && position !== 'gone') row.mapped.position_id = position.id
      else if (position === 'unset') {
        const found = findPosition(positions, row.mapped.position, row.mapped.department_id)

        if (found.position) row.mapped.position_id = found.position.id
        else row.problems.push(`${found.problem as string} Match it under "Match the values".`)
      }

      if (present(row.mapped.supervisor)) {
        const found = findSupervisor(byPerson, row.mapped.supervisor)

        if (found.person) {
          row.mapped.supervisor_personnel_id = found.person.id
          if (found.person.auth_user_id) row.mapped.supervisor_user_id = found.person.auth_user_id
        } else row.warnings.push(found.warning as string)
      } else if (present(row.mapped.supervisor_email)) {
        const supervisor = byEmail.get(norm(row.mapped.supervisor_email))

        if (supervisor) {
          row.mapped.supervisor_personnel_id = supervisor.id
          if (supervisor.auth_user_id) row.mapped.supervisor_user_id = supervisor.auth_user_id
        } else row.warnings.push(`No one with the email ${row.mapped.supervisor_email} is in Personnel; the supervisor is left blank.`)
      }

      row.matchShape = { ...withoutSharedEmail(row.mapped, shared) }
      row.existing = findMatch('personnel', index, row.matchShape)

      // No email in the file or on record: the shared address (an email that couldn't be read is a problem instead).
      if (shared && !present(row.mapped.email) && !(row.existing && hasEmail.has(row.existing.id))) {
        row.mapped.email = shared
        row.warnings.push(`No email, so ${shared} is used.`)
      }

      if (row.existing && row.mapped.supervisor_personnel_id === row.existing.id) row.problems.push('A person cannot be their own supervisor.')

      return row
    })
  },
  apply: async (ctx, row) => {
    const result = await simpleApply(ctx, row, {
      table: 'forge_personnel',
      values: personnelValues,
      keepCase: PERSON_KEEP_CASE,
      stillNew: async row_ => {
        const shared = await loadSharedEmail(ctx)
        const mapped = withoutSharedEmail(row_, shared)

        // Only the people who could match this row (same employee number key or email), not the whole company.
        const like = (value: unknown) => String(value).trim().replace(/[\\%_]/g, match => `\\${match}`)
        const emp = present(mapped.employee_number) ? employeeNumberKey(String(mapped.employee_number)) : null
        const candidates: Person[] = []

        for (const [column, value] of [
          ['employee_number_key', emp],
          ['email', mapped.email],
          ['work_email', mapped.email],
          ['email', mapped.work_email],
          ['work_email', mapped.work_email]
        ] as const) {
          if (!present(value)) continue

          const query = db()
            .from('forge_personnel')
            .select('id, first_name, last_name, employee_number, email, work_email, auth_user_id')
            .eq('organization_id', ctx.organizationId)
            .is('archived_at', null)

          const { data, error } = await (column === 'employee_number_key' ? query.eq(column, value as string) : query.ilike(column, like(value))).limit(5)

          if (error) throw new Error('Unable to load personnel')
          candidates.push(...((data ?? []) as Person[]))
        }

        const hit = findMatch(
          'personnel',
          matchIndex(
            'personnel',
            candidates.map(person => ({ id: person.id, label: personName(person), shape: withoutSharedEmail(person, shared) }))
          ),
          mapped
        )

        return hit ? hit.reason : null
      },
      create: async values => {
        await checkPersonnel(ctx, values)

        const record = await insertRecord(
          'forge_personnel',
          { employment_status: 'active', ...values, organization_id: ctx.organizationId, created_by: ctx.userId, updated_by: ctx.userId },
          'Unable to save personnel record.',
          personnelWriteErrorMessage
        )

        await audit(ctx, 'personnel.created', 'personnel', record.id, record)

        return record
      },
      update: async (existing, patch) => {
        const shared = await loadSharedEmail(ctx)

        // The shared address never replaces an email the person has (they may have got one since the file was checked).
        if (shared && present(existing.email) && norm(patch.email) === norm(shared)) delete patch.email
        if (isTheirWorkEmail({ work_email: patch.work_email || existing.work_email }, patch.email)) delete patch.email
        await checkPersonnel(ctx, { ...existing, ...patch }, existing)

        const record = await updateRecord(
          'forge_personnel',
          ctx.organizationId,
          existing.id,
          { ...patch, updated_by: ctx.userId, updated_at: new Date().toISOString() },
          'Unable to save personnel record.',
          personnelWriteErrorMessage
        )

        await audit(ctx, 'personnel.updated', 'personnel', record.id, record, existing)

        return record
      }
    })

    // Skipped here with an update planned means the person's own fields already match; the private ones may not.
    const personId = result.outcome === 'created' || result.outcome === 'updated' ? result.targetId : result.outcome === 'skipped' && row.operation === 'update' ? row.duplicate_of : null

    if (!personId || result.outcome === 'failed') return result
    let wrote: Awaited<ReturnType<typeof applyPrivate>>

    try {
      wrote = await applyPrivate(ctx, personId, row.mapped)
    } catch (error) {
      // A row is applied whole or not at all, so it can be retried.
      if (result.outcome === 'created') await deleteRecord('forge_personnel', ctx.organizationId, personId, 'Unable to undo the row.')
      else if (result.outcome === 'updated' && result.before) await updateRecord('forge_personnel', ctx.organizationId, personId, result.before, 'Unable to undo the row.', personnelWriteErrorMessage)
      throw error
    }

    if (!wrote) return result
    if (result.outcome === 'created') return { ...result, after: { ...result.after, _private: wrote.after } }
    const own = result.outcome === 'updated' ? result : { before: {}, after: {} }

    return { outcome: 'updated', targetId: personId, before: { ...own.before, _private: wrote.before }, after: { ...own.after, _private: wrote.after }, rollbackClass: 'compensating' }
  },
  rollback: async (ctx, row) => {
    const { _private: before, ...ownBefore } = (row.before_data || {}) as Record<string, any> & { _private?: PrivateData }
    const { _private: wrote, ...ownAfter } = (row.after_data || {}) as Record<string, any> & { _private?: PrivateData }

    if (wrote && row.target_id && (await loadRecord('forge_personnel', ctx.organizationId, row.target_id))) {
      const changed = await privateChanged(ctx, row.target_id, wrote)

      if (changed.length) return { reversed: false, note: changedNote(changed) }
    }

    const done = await simpleRollback(ctx, { ...row, before_data: row.before_data ? ownBefore : null, after_data: row.after_data ? ownAfter : null }, {
      table: 'forge_personnel',

      // The "hired" event the database writes for every new person is its own history, and private data the import
      // itself wrote (unchanged since, checked above) goes with the person.
      ignore: ['forge_personnel_employment_events', ...(wrote?.sensitive ? ['forge_personnel_sensitive'] : []), ...(wrote?.contacts ? ['forge_personnel_emergency_contacts'] : [])],
      remove: async record => {
        await deleteRecord('forge_personnel', ctx.organizationId, record.id, 'Unable to remove the person.')
        await audit(ctx, 'personnel.removed', 'personnel', record.id, null, record)
      },
      restore: async (record, previous) => {
        if (wrote && before) await writePrivate(ctx, record.id, before, wrote)
        if (!Object.keys(previous).length) return
        await updateRecord('forge_personnel', ctx.organizationId, record.id, { ...previous, updated_by: ctx.userId, updated_at: new Date().toISOString() }, 'Unable to restore the person.', personnelWriteErrorMessage)
        await audit(ctx, 'personnel.updated', 'personnel', record.id, previous, record)
      }
    })

    return done
  }
}

export type RowChange = { key: string; label: string; from: string; to: string }

const CHANGE_LABELS: Record<string, string> = { location_id: 'Location', division_id: 'Division', department_id: 'Department', position_id: 'Position', supervisor_personnel_id: 'Supervisor' }

const contactsText = (contacts: EmergencyContact[]) =>
  contacts.map(contact => [contact.name, contact.relationship && `(${contact.relationship})`, contact.phone, contact.alternate_phone].filter(Boolean).join(' ')).join('; ')

/**
 * What a checked personnel import would change on the people it updates, old and new values by row id, worked out as
 * the run does (applyPrivate and the adapter's update). Private details are left out unless the viewer may see them.
 */
export const personnelChanges = async (ctx: AdapterContext, rows: StagedRow[], showPrivate: boolean): Promise<Map<string, RowChange[]>> => {
  const updates = rows.filter(row => row.operation === 'update' && row.status !== 'invalid' && row.duplicate_of)
  const result = new Map<string, RowChange[]>()

  if (!updates.length) return result

  const all = <T>(table: string, columns: string, order: string) =>
    fetchAllRows<T>(() => db().from(table).select(columns).eq('organization_id', ctx.organizationId).order(order), 'Unable to load the current values')

  const hasPrivate = showPrivate && updates.some(row => SENSITIVE_IMPORT_KEYS.some(key => present(row.mapped[key])) || rowContacts(row.mapped).length)

  const [people, sensitive, contacts, locations, divisions, departments, positions, shared] = await Promise.all([
    all<Record<string, any>>('forge_personnel', ['id', ...PERSONNEL_COLUMNS].join(', '), 'id'),
    hasPrivate ? all<Record<string, any>>('forge_personnel_sensitive', ['personnel_id', ...SENSITIVE_IMPORT_KEYS].join(', '), 'personnel_id') : [],
    hasPrivate ? all<Record<string, any>>('forge_personnel_emergency_contacts', '*', 'id') : [],
    loadLocations(ctx),
    loadDivisions(ctx),
    loadDepartments(ctx),
    loadPositions(ctx),
    loadSharedEmail(ctx)
  ])

  const byId = new Map(people.map(person => [person.id as string, person]))
  const sensitiveOf = new Map(sensitive.map(item => [item.personnel_id as string, item]))
  const contactsOf = new Map<string, Record<string, any>[]>()

  for (const contact of contacts) contactsOf.set(contact.personnel_id, [...(contactsOf.get(contact.personnel_id) ?? []), contact])

  const names = new Map<string, string>([...locations, ...divisions, ...departments, ...positions].map(item => [item.id, item.name]))
  const labels = new Map(fieldsFor('personnel').map(field => [field.key as string, field.label]))

  const text = (key: string, value: unknown) => {
    if (!present(value)) return ''
    if (key === 'supervisor_personnel_id') return byId.has(String(value)) ? personName(byId.get(String(value)) as Person) : 'Unknown'

    return key.endsWith('_id') ? names.get(String(value)) || 'Unknown' : String(value)
  }

  for (const row of updates) {
    const person = byId.get(row.duplicate_of as string)

    if (!person) continue
    const patch = updatePatch(person, defined(personnelValues(row.mapped)), PERSON_KEEP_CASE)

    delete patch.supervisor_user_id // shown as the supervisor
    if (shared && present(person.email) && norm(patch.email) === norm(shared)) delete patch.email
    if (isTheirWorkEmail({ work_email: patch.work_email || person.work_email }, patch.email)) delete patch.email
    const changes = Object.entries(patch).map(([key, value]) => ({ key, label: CHANGE_LABELS[key] || labels.get(key) || key, from: text(key, person[key]), to: text(key, value) }))

    if (hasPrivate) {
      const current = sensitiveOf.get(person.id) || {}
      const values = Object.fromEntries(SENSITIVE_IMPORT_KEYS.map(key => [key, row.mapped[key]]))

      for (const [key, value] of Object.entries(updatePatch(current, values, PERSON_KEEP_CASE))) changes.push({ key, label: labels.get(key) || key, from: text(key, current[key]), to: text(key, value) })
      const existing = (contactsOf.get(person.id) ?? []).sort((a, b) => a.priority - b.priority).map(plainContact)
      const merged = mergeContacts(existing, rowContacts(row.mapped))

      if (!sameContacts(existing, merged)) changes.push({ key: 'emergency_contacts', label: 'Emergency contacts', from: contactsText(existing), to: contactsText(merged) })
    }

    result.set(row.id, changes)
  }

  return result
}

/** Why this person can't check or run a file mapped this way, or null: private columns need their own permission. */
export const personalDataProblem = (access: AdapterContext['access'], type: ImportType, mapping: Record<string, string | null>) =>
  mapsPersonalData(type, mapping) && !companyWideGrant(access, PERSONAL_IMPORT_PERMISSION)
    ? `Importing dates of birth, sex, home addresses or emergency contacts needs the company-wide ${PERSONAL_IMPORT_PERMISSION} permission. Set those columns to "Not imported", or ask someone who has it.`
    : null

// ---------------------------------------------------------------------------
// Training records
// ---------------------------------------------------------------------------

type Course = { id: string; title: string; course_code: string | null; validity_months: number | null; is_active: boolean }

const loadCourses = (ctx: AdapterContext) =>
  cached(ctx, 'courses', async () => {
    const { data, error } = await db().from('forge_training_courses').select('id, title, course_code, validity_months, is_active').eq('organization_id', ctx.organizationId)

    if (error) throw new Error('Unable to load courses: ' + error.message)

    return (data || []) as Course[]
  })

const RESULTS: Record<string, string> = { passed: 'passed', failed: 'failed', attended: 'completed' }

/** A date as the completion time the app stores (midday UTC, so the date never shifts). */
const completionTime = (date: string) => `${date}T12:00:00.000Z`

const addMonths = (date: string, months: number) => {
  const [year, month, day] = date.split('-').map(Number)

  return new Date(Date.UTC(year, month - 1 + months, day)).toISOString().slice(0, 10)
}

const trainingAdapter: Adapter = {
  prepare: async (ctx, rows) => {
    const [everyone, courses, shared] = await Promise.all([loadPeople(ctx), loadCourses(ctx), loadSharedEmail(ctx)])
    const people = everyone.map(person => withoutSharedEmail(person, shared))
    const byNumber = new Map(people.filter(person => employeeNumberKey(person.employee_number)).map(person => [employeeNumberKey(person.employee_number) as string, person]))
    const byEmail = emailIndex(people)

    const prepared = rows.map(source => {
      const row: PreparedRow = { ...source, mapped: { ...source.mapped }, problems: [...source.problems], warnings: [...source.warnings], existing: null }
      const person = (present(row.mapped.employee_number) && byNumber.get(employeeNumberKey(String(row.mapped.employee_number)) ?? '')) || (present(row.mapped.email) && byEmail.get(norm(row.mapped.email))) || null

      if (person) {
        row.mapped.personnel_id = person.id
        row.mapped.person = personName(person)
      } else if (present(row.mapped.employee_number) || present(row.mapped.email)) row.problems.push(`No one with ${present(row.mapped.employee_number) ? 'employee number ' + row.mapped.employee_number : 'email ' + row.mapped.email} is in Personnel.`)

      if (present(row.mapped.course)) {
        const course = courses.find(item => item.course_code && norm(item.course_code) === norm(row.mapped.course)) || courses.find(item => norm(item.title) === norm(row.mapped.course))

        if (!course) row.problems.push(`Course "${row.mapped.course}" wasn't found.`)
        else {
          row.mapped.course_id = course.id
          if (!course.is_active) row.warnings.push(`${course.title} is inactive.`)

          if (!present(row.mapped.expires_at) && course.validity_months && row.mapped.completed_at) {
            row.mapped.expires_at = addMonths(String(row.mapped.completed_at), course.validity_months)
            row.warnings.push(`Expires on is set from the course: ${row.mapped.expires_at}.`)
          }
        }
      }

      return row
    })

    const ids = [...new Set(prepared.map(row => row.mapped.personnel_id).filter(Boolean) as string[])]


    // Each slice is read page by page: 150 people can have well over 1,000 completions between them.
    const { data: completions } = await selectInChunks<{ id: string; personnel_id: string; course_id: string; completed_at: string }>(ids, chunk =>
      db().from('forge_training_completions').select('id, personnel_id, course_id, completed_at').eq('organization_id', ctx.organizationId).in('personnel_id', chunk).is('archived_at', null).order('id')
    )

    const existing = completions || []

    const index = matchIndex(
      'training_completions',
      existing.map(item => ({ id: item.id, label: `the record of ${String(item.completed_at).slice(0, 10)}`, shape: item }))
    )

    for (const row of prepared) row.existing = findMatch('training_completions', index, row.mapped)

    return prepared
  },
  apply: async (ctx, row) => {
    const mapped = row.mapped

    if (row.operation !== 'create') return { outcome: 'skipped', error: 'The same training record is already on file.' }

    const { data: again } = await db()
      .from('forge_training_completions')
      .select('id, completed_at')
      .eq('organization_id', ctx.organizationId)
      .eq('personnel_id', mapped.personnel_id)
      .eq('course_id', mapped.course_id)
      .is('archived_at', null)

    if (((again || []) as any[]).some(item => String(item.completed_at).slice(0, 10) === mapped.completed_at)) return { outcome: 'skipped', error: 'The same training record was added after the file was checked.' }

    const { data: assignment } = await db()
      .from('forge_training_assignments')
      .select('id, status')
      .eq('organization_id', ctx.organizationId)
      .eq('course_id', mapped.course_id)
      .eq('personnel_id', mapped.personnel_id)
      .in('status', ['assigned', 'in_progress', 'overdue'])
      .order('assigned_at', { ascending: false })
      .limit(1)
      .maybeSingle()

    const approve = Boolean(ctx.options.approve_records) && companyWideGrant(ctx.access, 'training.approve')

    const record = await insertRecord(
      'forge_training_completions',
      {
        organization_id: ctx.organizationId,
        assignment_id: assignment?.id || null,
        course_id: mapped.course_id,
        personnel_id: mapped.personnel_id,
        completed_at: completionTime(mapped.completed_at),
        hours: mapped.hours ?? null,
        score: mapped.score ?? null,
        instructor: mapped.instructor ?? null,
        result: RESULTS[mapped.result] || 'completed',
        approval_status: approve ? 'approved' : 'pending',
        approved_by: approve ? ctx.userId : null,
        approved_at: approve ? new Date().toISOString() : null,
        certificate_number: mapped.certificate_number ?? null,
        expires_at: mapped.expires_at ?? null,
        notes: `Imported from ${ctx.fileName}`,
        created_by: ctx.userId,
        updated_by: ctx.userId
      },
      'Unable to record training completion.'
    )

    if (assignment?.id) {
      await db().from('forge_training_assignments').update({ status: 'completed', updated_at: new Date().toISOString() }).eq('id', assignment.id)
    }

    await audit(ctx, 'training.completion_recorded', 'training_completion', record.id, record)

    return {
      outcome: 'created',
      targetId: record.id,
      before: null,
      after: { ...record, _assignment: assignment ? { id: assignment.id, status: assignment.status } : null },
      rollbackClass: assignment ? 'compensating' : 'reversible'
    }
  },
  rollback: (ctx, row) =>
    simpleRollback(ctx, row, {
      table: 'forge_training_completions',
      extraDependents: async record => (record.approval_status !== (row.after_data?.approval_status ?? record.approval_status) ? ['it was approved or rejected after the import'] : []),
      remove: async record => {
        await deleteRecord('forge_training_completions', ctx.organizationId, record.id, 'Unable to remove the training record.')
        const assignment = row.after_data?._assignment as { id: string; status: string } | null

        if (assignment) {
          await db().from('forge_training_assignments').update({ status: assignment.status, updated_at: new Date().toISOString() }).eq('organization_id', ctx.organizationId).eq('id', assignment.id).eq('status', 'completed')
        }

        await audit(ctx, 'training.completion_removed', 'training_completion', record.id, null, record)
      },
      restore: async () => {
        throw new Error('Training records are not updated by imports.')
      }
    })
}

// ---------------------------------------------------------------------------
// Chemicals (catalog)
// ---------------------------------------------------------------------------

type ChemicalLite = { id: string; product_name: string; manufacturer: string | null; status: string; allowed_location_ids: string[] }

const loadChemicalsLite = (ctx: AdapterContext) =>
  cached(ctx, 'chemicals', () =>
    fetchAllRows<ChemicalLite>(() => db().from('forge_chemicals').select('id, product_name, manufacturer, status, allowed_location_ids').eq('organization_id', ctx.organizationId).order('id'), 'Unable to load chemicals')
  )

const loadChemicalSettingsRow = (ctx: AdapterContext) =>
  cached(ctx, 'chemical_settings', async () => {
    const { data } = await db().rpc('forge_chemical_settings_for', { p_organization_id: ctx.organizationId })

    return { require_approval: data?.require_approval ?? true, require_sds_for_approval: data?.require_sds_for_approval ?? true }
  })

/** forge_chemical_save's p_data for an existing chemical, with some fields replaced. */
const chemicalSaveData = (chemical: Chemical, patch: Record<string, unknown> = {}) => {
  const keys = [
    'product_name', 'manufacturer', 'manufacturer_phone', 'emergency_phone', 'product_code', 'synonyms', 'intended_use', 'physical_state', 'signal_word', 'pictograms', 'hazard_classes',
    'flammable_category', 'flash_point_f', 'corrosive_kind', 'hazard_statements', 'precautionary_statements', 'first_aid', 'ppe_required', 'glove_type', 'respirator_type', 'nfpa_health',
    'nfpa_flammability', 'nfpa_instability', 'nfpa_special', 'request_reason', 'density_lb_per_gal', 'specific_gravity', 'ehs', 'ehs_tpq_lb', 'required_course_ids'
  ]

  const data: Record<string, unknown> = {}

  for (const key of keys) data[key] = (chemical as any)[key] ?? (Array.isArray((chemical as any)[key]) ? [] : '')
  for (const [key, value] of Object.entries(patch)) data[key] = value ?? ''

  return data
}

const componentRows = async (organizationId: string, chemicalId: string) =>
  (await loadComponents(organizationId, chemicalId)).map(item => ({
    name: item.name,
    cas_number: item.cas_number || '',
    percent_min: item.percent_min ?? '',
    percent_max: item.percent_max ?? '',
    osha_pel: item.osha_pel || '',
    acgih_tlv: item.acgih_tlv || '',
    carcinogen: item.carcinogen
  }))

const CHEMICAL_UPDATE_KEYS = ['manufacturer', 'product_code', 'intended_use', 'signal_word', 'ppe_required']

const chemicalValues = (mapped: Record<string, any>) => ({
  manufacturer: mapped.manufacturer,
  product_code: mapped.product_code,
  intended_use: mapped.intended_use,
  signal_word: mapped.signal_word,
  ppe_required: mapped.ppe_required
})

/** What to do about approval for a chemical row: approve, restrict, or leave it requested (with the reason). */
const chemicalDecision = (mapped: Record<string, any>, settings: { require_sds_for_approval: boolean }, mayApprove: boolean) => {
  const restricted = (mapped.allowed_location_ids?.length ?? 0) > 0 || present(mapped.conditions)
  const wanted = mapped.status === 'approved' || mapped.status === 'restricted' || (!present(mapped.status) && restricted)

  if (!wanted) return { decision: null as 'approve' | 'restrict' | null, warning: mapped.status === 'discontinued' ? 'Discontinued chemicals are added as requested; discontinue it on the chemical page.' : null }
  if (!mayApprove) return { decision: null, warning: 'You do not approve chemicals, so it is added as requested.' }
  if (settings.require_sds_for_approval && !present(mapped.sds_url)) return { decision: null, warning: 'No SDS link, so it stays requested until a safety data sheet is added and it is approved.' }

  return { decision: restricted ? ('restrict' as const) : ('approve' as const), warning: null }
}

const chemicalsAdapter: Adapter = {
  prepare: async (ctx, rows) => {
    const [locations, chemicals, settings] = await Promise.all([loadLocations(ctx), loadChemicalsLite(ctx), loadChemicalSettingsRow(ctx)])

    const index = matchIndex(
      'chemicals',
      chemicals.map(item => ({ id: item.id, label: item.product_name, shape: item }))
    )

    const mayApprove = companyWideGrant(ctx.access, 'chemicals.approve')

    return rows.map(source => {
      const row: PreparedRow = { ...source, mapped: { ...source.mapped }, problems: [...source.problems], warnings: [...source.warnings], existing: null }

      if (Array.isArray(row.mapped.ppe)) {
        const { keys, unknown } = ppeKeys(row.mapped.ppe)

        row.mapped.ppe_required = keys
        if (unknown.length) row.warnings.push(`PPE not on the list, left out: ${unknown.join(', ')}.`)
      }

      if (Array.isArray(row.mapped.approved_locations) && row.mapped.approved_locations.length) {
        const ids: string[] = []

        for (const name of row.mapped.approved_locations) {
          const found = findLocation(locations, name)

          if (found) ids.push(found.id)
          else row.problems.push(`Approved location "${name}" wasn't found.`)
        }

        row.mapped.allowed_location_ids = [...new Set(ids)]
      }

      row.existing = findMatch('chemicals', index, row.mapped)

      if (!row.existing) {
        const { warning } = chemicalDecision(row.mapped, settings, mayApprove)

        if (warning) row.warnings.push(warning)
      } else if (row.mapped.status || row.mapped.approved_locations || row.mapped.sds_url) {
        row.warnings.push('For a chemical already in the catalog, status, approved locations and the SDS are not changed; review it on the chemical page.')
      }

      return row
    })
  },
  apply: async (ctx, row) => {
    const mapped = row.mapped

    if (row.operation === 'update') {
      const existing = await loadChemical(ctx.organizationId, row.duplicate_of || '')

      if (!existing) return { outcome: 'failed', error: 'The matching chemical no longer exists. Check the file again.' }
      const patch = updatePatch(existing as any, defined(chemicalValues(mapped)))
      const keys = Object.keys(patch).filter(key => CHEMICAL_UPDATE_KEYS.includes(key))

      if (!keys.length) return { outcome: 'skipped', error: 'Nothing to change.' }

      const saved = await chemicalRpc('forge_chemical_save', {
        p_organization_id: ctx.organizationId,
        p_actor_user_id: ctx.userId,
        p_chemical_id: existing.id,
        p_data: chemicalSaveData(existing, pick(patch, keys)),
        p_components: await componentRows(ctx.organizationId, existing.id)
      })

      if (saved.error) return { outcome: 'failed', error: saved.error }
      const after = (await loadChemical(ctx.organizationId, existing.id)) as Chemical

      await audit(ctx, 'chemical.updated', 'forge_chemical', existing.id, pick(after as any, keys), pick(existing as any, keys))

      return { outcome: 'updated', targetId: existing.id, before: pick(existing as any, keys), after: pick(after as any, keys), rollbackClass: 'compensating' }
    }

    // A chemical with this name and manufacturer added since the check is not added twice.
    const { data: again } = await db().from('forge_chemicals').select('id, product_name, manufacturer').eq('organization_id', ctx.organizationId).ilike('product_name', String(mapped.product_name).replace(/[\\%_]/g, match => `\\${match}`))

    if (findMatch('chemicals', matchIndex('chemicals', ((again || []) as any[]).map(item => ({ id: item.id, label: item.product_name, shape: item }))), mapped)) {
      return { outcome: 'skipped', error: 'This chemical was added after the file was checked.' }
    }

    const saved = await chemicalRpc<string>('forge_chemical_save', {
      p_organization_id: ctx.organizationId,
      p_actor_user_id: ctx.userId,
      p_chemical_id: null,
      p_data: { product_name: mapped.product_name, ...chemicalValues(mapped), ppe_required: mapped.ppe_required || [], request_reason: `Imported from ${ctx.fileName}` },
      p_components: []
    })

    if (saved.error || !saved.data) return { outcome: 'failed', error: saved.error || 'Unable to save the chemical.' }
    const chemicalId = saved.data as string
    const notes: string[] = []

    if (present(mapped.sds_url)) {
      const today = todayIn(await companyTimeZone(ctx.organizationId))

      const added = await chemicalRpc('forge_chemical_add_sds', {
        p_organization_id: ctx.organizationId,
        p_actor_user_id: ctx.userId,
        p_chemical_id: chemicalId,
        p_data: { revision_date: mapped.sds_revision_date || today, language: 'en', url: mapped.sds_url, notes: `Imported from ${ctx.fileName}` }
      })

      if (added.error) notes.push(`SDS not added: ${added.error}`)
    }

    const settings = await loadChemicalSettingsRow(ctx)
    const { decision } = chemicalDecision(mapped, settings, companyWideGrant(ctx.access, 'chemicals.approve'))

    if (decision) {
      const reviewed = await chemicalRpc('forge_chemical_review', {
        p_organization_id: ctx.organizationId,
        p_actor_user_id: ctx.userId,
        p_chemical_id: chemicalId,
        p_decision: decision,
        p_note: `Approved by import of ${ctx.fileName}`,
        p_conditions: decision === 'restrict' ? mapped.conditions || null : null,
        p_allowed_location_ids: decision === 'restrict' ? mapped.allowed_location_ids || [] : []
      })

      if (reviewed.error) notes.push(`Left requested: ${reviewed.error}`)
    }

    const after = (await loadChemical(ctx.organizationId, chemicalId)) as Chemical

    await audit(ctx, 'chemical.created', 'forge_chemical', chemicalId, { product_name: after.product_name, status: after.status })

    return { outcome: 'created', targetId: chemicalId, before: null, after: { ...after, ...(notes.length ? { _note: notes.join(' ') } : {}) }, rollbackClass: 'reversible' }
  },
  rollback: async (ctx, row) => {
    const current = await loadChemical(ctx.organizationId, row.target_id || '')

    if (!current) return { reversed: true, note: 'Already removed.' }

    if (row.status === 'created') {
      const removed = await chemicalRpc('forge_chemical_remove_imported', { p_organization_id: ctx.organizationId, p_actor_user_id: ctx.userId, p_chemical_id: current.id })

      if (removed.error) return { reversed: false, note: `Kept: ${removed.error}` }
      await audit(ctx, 'chemical.removed', 'forge_chemical', current.id, null, { product_name: current.product_name })

      return { reversed: true, note: null }
    }

    const before = row.before_data || {}
    const changed = changedSince(current as any, row.after_data || {}, Object.keys(before))

    if (changed.length) return { reversed: false, note: changedNote(changed) }

    const saved = await chemicalRpc('forge_chemical_save', {
      p_organization_id: ctx.organizationId,
      p_actor_user_id: ctx.userId,
      p_chemical_id: current.id,
      p_data: chemicalSaveData(current, before),
      p_components: await componentRows(ctx.organizationId, current.id)
    })

    if (saved.error) return { reversed: false, note: `Kept: ${saved.error}` }
    await audit(ctx, 'chemical.updated', 'forge_chemical', current.id, before, pick(current as any, Object.keys(before)))

    return { reversed: true, note: null }
  }
}

// ---------------------------------------------------------------------------
// Chemical containers (inventory)
// ---------------------------------------------------------------------------

const CONTAINER_KEYS = ['area', 'storage_type', 'container_count', 'size', 'unit', 'lot_number', 'received_on', 'expires_on']

const containerSaveData = (container: Container, patch: Record<string, unknown> = {}) => {
  const merged: Record<string, any> = { ...container, ...patch }

  return {
    chemical_id: merged.chemical_id,
    location_id: merged.location_id,
    area: merged.area,
    storage_type: merged.storage_type,
    container_type: merged.container_type,
    container_count: merged.container_count,
    size: merged.size,
    unit: merged.unit,
    lot_number: merged.lot_number || '',
    received_on: merged.received_on || '',
    expires_on: merged.expires_on || '',
    secondary_container: merged.secondary_container,
    labeled: merged.labeled,
    notes: merged.notes || ''
  }
}

const containerValues = (mapped: Record<string, any>) => ({
  area: mapped.area,
  storage_type: mapped.storage_type,
  container_count: mapped.container_count,
  size: mapped.size,
  unit: mapped.unit ? containerUnit(mapped.unit) : undefined,
  lot_number: mapped.lot_number,
  received_on: mapped.received_on,
  expires_on: mapped.expires_on
})

const containersAdapter: Adapter = {
  prepare: async (ctx, rows) => {
    const [locations, chemicals, settings] = await Promise.all([loadLocations(ctx), loadChemicalsLite(ctx), loadChemicalSettingsRow(ctx)])
    const byId = new Map(chemicals.map(item => [item.id, item]))

    const containers = await fetchAllRows<any>(
      () => db().from('forge_chemical_containers').select('id, chemical_id, location_id, area, lot_number').eq('organization_id', ctx.organizationId).eq('status', 'in_use').order('id'),
      'Unable to load containers'
    )

    const shapeOf = (item: { chemical_id: string; location_id: string; area: string; lot_number: string | null }) => {
      const chemical = byId.get(item.chemical_id)

      return { product_name: chemical?.product_name, manufacturer: chemical?.manufacturer, location_id: item.location_id, area: item.area, lot_number: item.lot_number }
    }

    const index = matchIndex(
      'chemical_containers',
      containers.map(item => ({ id: item.id, label: `${byId.get(item.chemical_id)?.product_name || 'a container'} in ${item.area}`, shape: shapeOf(item) }))
    )

    return rows.map(source => {
      const row: PreparedRow = { ...source, mapped: { ...source.mapped }, problems: [...source.problems], warnings: [...source.warnings], existing: null }
      const named = chemicals.filter(item => norm(item.product_name) === norm(row.mapped.product_name) && !['rejected', 'discontinued'].includes(item.status))
      const pool = present(row.mapped.manufacturer) ? named.filter(item => norm(item.manufacturer) === norm(row.mapped.manufacturer)) : named

      if (present(row.mapped.product_name)) {
        if (pool.length === 1) row.mapped.chemical_id = pool[0].id
        else if (pool.length > 1) row.problems.push(`More than one chemical is named "${row.mapped.product_name}"; give the manufacturer.`)
        else row.problems.push(`"${row.mapped.product_name}" isn't in the chemical catalog. Import the catalog first.`)
      }

      resolveLocation(ctx, locations, row, { required: true })
      const chemical = row.mapped.chemical_id ? byId.get(row.mapped.chemical_id) : null

      if (chemical) {
        if (chemical.status === 'requested' && settings.require_approval) row.problems.push(`${chemical.product_name} is waiting for approval; containers can be recorded once it is approved.`)

        if (chemical.status === 'restricted' && chemical.allowed_location_ids?.length && row.mapped.location_id && !chemical.allowed_location_ids.includes(row.mapped.location_id)) {
          row.problems.push(`${chemical.product_name} is not approved for that location.`)
        }
      }

      if (chemical && row.mapped.location_id && row.mapped.area) {
        row.matchShape = shapeOf({ chemical_id: chemical.id, location_id: row.mapped.location_id, area: row.mapped.area, lot_number: row.mapped.lot_number ?? null })
        row.existing = findMatch('chemical_containers', index, row.matchShape)
      }

      return row
    })
  },
  apply: async (ctx, row) => {
    const mapped = row.mapped

    if (row.operation === 'update') {
      const existing = await loadContainer(ctx.organizationId, row.duplicate_of || '')

      if (!existing || existing.status !== 'in_use') return { outcome: 'failed', error: 'The matching container is no longer in use. Check the file again.' }
      const patch = updatePatch(existing as any, defined(containerValues(mapped)))
      const keys = Object.keys(patch).filter(key => CONTAINER_KEYS.includes(key))

      if (!keys.length) return { outcome: 'skipped', error: 'Nothing to change.' }
      const saved = await chemicalRpc('forge_chemical_container_save', { p_organization_id: ctx.organizationId, p_actor_user_id: ctx.userId, p_container_id: existing.id, p_data: containerSaveData(existing, pick(patch, keys)) })

      if (saved.error) return { outcome: 'failed', error: saved.error }
      const after = (await loadContainer(ctx.organizationId, existing.id)) as Container

      await audit(ctx, 'chemical_container.updated', 'forge_chemical_container', existing.id, pick(after as any, keys), pick(existing as any, keys))

      return { outcome: 'updated', targetId: existing.id, before: pick(existing as any, keys), after: pick(after as any, keys), rollbackClass: 'compensating' }
    }

    const saved = await chemicalRpc<string>('forge_chemical_container_save', {
      p_organization_id: ctx.organizationId,
      p_actor_user_id: ctx.userId,
      p_container_id: null,
      p_data: { chemical_id: mapped.chemical_id, location_id: mapped.location_id, ...containerValues(mapped), storage_type: mapped.storage_type || 'shelf', container_type: 'bottle', notes: `Imported from ${ctx.fileName}` }
    })

    if (saved.error || !saved.data) return { outcome: 'failed', error: saved.error || 'Unable to add the container.' }
    const after = (await loadContainer(ctx.organizationId, saved.data as string)) as Container

    await audit(ctx, 'chemical_container.added', 'forge_chemical_container', after.id, { ...after })

    return { outcome: 'created', targetId: after.id, before: null, after: { ...after }, rollbackClass: 'reversible' }
  },
  rollback: async (ctx, row) => {
    const current = await loadContainer(ctx.organizationId, row.target_id || '')

    if (!current) return { reversed: true, note: 'Already removed.' }

    if (row.status === 'created') {
      const removed = await chemicalRpc('forge_chemical_container_remove_imported', { p_organization_id: ctx.organizationId, p_actor_user_id: ctx.userId, p_container_id: current.id })

      if (removed.error) return { reversed: false, note: `Kept: ${removed.error}` }
      await audit(ctx, 'chemical_container.removed', 'forge_chemical_container', current.id, null, { ...current })

      return { reversed: true, note: null }
    }

    const before = row.before_data || {}
    const changed = changedSince(current as any, row.after_data || {}, Object.keys(before))

    if (changed.length) return { reversed: false, note: changedNote(changed) }
    if (current.status !== 'in_use') return { reversed: false, note: `Kept: the container is ${current.status.replace('_', ' ')}.` }
    const saved = await chemicalRpc('forge_chemical_container_save', { p_organization_id: ctx.organizationId, p_actor_user_id: ctx.userId, p_container_id: current.id, p_data: containerSaveData(current, before) })

    if (saved.error) return { reversed: false, note: `Kept: ${saved.error}` }

    return { reversed: true, note: null }
  }
}

// ---------------------------------------------------------------------------
// Fleet vehicles (wraps the fleet CSV import)
// ---------------------------------------------------------------------------

const csvLine = (cells: string[]) => cells.map(cell => `"${String(cell ?? '').replace(/"/g, '""')}"`).join(',')

const fleetCsv = (headers: string[], rows: string[][]) => [csvLine(headers), ...rows.map(csvLine)].join('\r\n')

const fleetContext = (ctx: AdapterContext) => {
  const grant = ctx.access.effective.find(item => item.permissionKey === 'fleet.create' && item.allowed)

  return { user: { id: ctx.userId }, activeOrganization: { id: ctx.organizationId }, permission: { scope: grant?.scope ?? 'organization' }, access: ctx.access }
}

const VEHICLE_EXTRA_LABELS: Record<string, string> = {
  location: 'Location',
  division: 'Division',
  driver: 'Assigned driver',
  driver_employee_number: 'Driver employee number',
  mileage: 'Mileage',
  engine_hours: 'Engine hours',
  status: 'Status',
  vehicle_number: 'Vehicle number (matching only)',
  ignore: 'Not imported'
}

/** The fleet import's reading of a file's headers: header → the vehicle field it fills (or null). */
export const vehicleColumns = (headers: string[]) => {
  const { keys } = mapCsvHeaders(headers)

  return headers.map((header, index) => {
    const key = keys[index]

    return { header, key, label: key ? VEHICLE_FIELD_BY_KEY.get(key)?.label || VEHICLE_EXTRA_LABELS[key] || key : null }
  })
}

const cellsOf = (ctx: AdapterContext, raw: Record<string, string>) => ctx.headers.map(header => raw[header] ?? '')

const VEHICLE_DERIVED = ['updated_at', 'updated_by', 'mileage', 'engine_hours', 'mileage_recorded_at', 'engine_hours_recorded_at', 'mileage_updated_at', 'engine_hours_updated_at']

const VEHICLE_HISTORY = ['forge_fleet_activity', 'forge_fleet_meter_readings', 'forge_fleet_status_history', 'forge_fleet_assignment_history']

const vehiclesAdapter: Adapter = {
  prepare: async (ctx, rows) => {
    const { keys } = mapCsvHeaders(ctx.headers)
    const summary = await runFleetImport({ context: fleetContext(ctx) as any, text: fleetCsv(ctx.headers, rows.map(row => cellsOf(ctx, row.raw))), dryRun: true })

    return rows.map((source, index) => {
      const fleet = summary.rows[index]
      const fields = mapCsvRow(cellsOf(ctx, source.raw), keys, source.rowNumber)
      const mapped = { ...fields.fields, location: fields.location, driver: fields.driverName || fields.driverEmployeeNumber, mileage: fields.mileage }
      const row: PreparedRow = { ...source, mapped: defined(mapped), problems: [...source.problems], warnings: [...source.warnings], existing: null }

      if (!fleet) {
        row.problems.push('The row could not be read.')

        return row
      }

      row.problems.push(...fleet.problems)
      row.warnings.push(...fleet.warnings)
      if (fleet.vehicleId && (fleet.action === 'update' || fleet.action === 'unchanged' || (fleet.action === 'skip' && !fleet.problems.length))) {
        row.existing = { id: fleet.vehicleId, reason: fleet.action === 'unchanged' ? `Matches ${fleet.label}; nothing to change` : `Matches ${fleet.label} (${fleet.changes.join(', ').replace(/_/g, ' ')})` }
      } else if (fleet.vehicleId && fleet.problems.length) row.existing = { id: fleet.vehicleId, reason: `Matches ${fleet.label}` }

      return row
    })
  },
  apply: async (ctx, row) => {
    const text = fleetCsv(ctx.headers, [cellsOf(ctx, row.raw)])
    const check = (await runFleetImport({ context: fleetContext(ctx) as any, text, dryRun: true })).rows[0]

    if (!check) return { outcome: 'failed', error: 'The row could not be read.' }
    if (check.action === 'skip') return { outcome: 'failed', error: check.problems.join(' ') || 'The vehicle could not be imported.' }
    if (row.operation === 'create' && check.action !== 'create') return { outcome: 'skipped', error: 'This vehicle was added after the file was checked.' }
    if (row.operation === 'update' && check.vehicleId !== row.duplicate_of) return { outcome: 'failed', error: 'The row now matches a different vehicle. Check the file again.' }
    if (check.action === 'unchanged') return { outcome: 'skipped', error: 'Nothing to change.' }

    const before = row.operation === 'update' ? await loadRecord('forge_fleet_vehicles', ctx.organizationId, row.duplicate_of) : null
    const result = (await runFleetImport({ context: fleetContext(ctx) as any, text, dryRun: false })).rows[0]

    if (!result || result.action === 'skip' || !result.vehicleId) return { outcome: 'failed', error: result?.problems.join(' ') || 'The vehicle could not be imported.' }
    const after = (await loadRecord('forge_fleet_vehicles', ctx.organizationId, result.vehicleId)) as Record<string, any>

    if (result.action === 'create') return { outcome: 'created', targetId: after.id, before: null, after, rollbackClass: 'reversible' }
    const keys = Object.keys(before || {}).filter(key => !VEHICLE_DERIVED.includes(key) && changedSince(before || {}, after, [key]).length > 0)

    // A row that only added a mileage reading changes no vehicle field; the reading is kept on rollback.
    return { outcome: 'updated', targetId: after.id, before: pick(before || {}, keys), after: pick(after, keys), rollbackClass: keys.length ? 'compensating' : 'manual_review' }
  },
  rollback: (ctx, row) =>
    simpleRollback(ctx, row, {
      table: 'forge_fleet_vehicles',
      ignore: VEHICLE_HISTORY,
      extraDependents: async record => {
        const { count } = await db().from('forge_fleet_meter_readings').select('id', { count: 'exact', head: true }).eq('organization_id', ctx.organizationId).eq('vehicle_id', record.id).neq('source', 'import')

        return count ? [`${count} meter readings`] : []
      },
      remove: async record => {
        await deleteRecord('forge_fleet_vehicles', ctx.organizationId, record.id, 'Unable to remove the vehicle.')
        await audit(ctx, 'fleet.vehicle_removed', 'fleet_vehicle', record.id, null, record)
      },
      restore: async (record, before) => {
        if (!Object.keys(before).length) return
        await updateRecord('forge_fleet_vehicles', ctx.organizationId, record.id, { ...before, updated_by: ctx.userId }, 'Unable to restore the vehicle.')
        await audit(ctx, 'fleet.vehicle_restored', 'fleet_vehicle', record.id, before, pick(record, Object.keys(before)))
      }
    })
}

// ---------------------------------------------------------------------------
// Warehouse racks and dock doors (port slice 24c)
// ---------------------------------------------------------------------------

type ZoneLite = { id: string; location_id: string; name: string }

const loadWarehouseZones = (ctx: AdapterContext) =>
  cached(ctx, 'warehouse_zones', async () => {
    const { data, error } = await db().from('forge_warehouse_zones').select('id, location_id, name').eq('organization_id', ctx.organizationId).is('archived_at', null)

    if (error) throw new Error('Unable to load zones: ' + error.message)

    return (data || []) as ZoneLite[]
  })

const warehouseToday = (ctx: AdapterContext) =>
  cached(ctx, 'warehouse_today', async () => {
    const { data, error } = await db().rpc('forge_warehouse_today', { p_organization_id: ctx.organizationId })

    if (error) throw new Error(error.message)

    return String(data)
  })

/** The row's zone (by name, at its location) into mapped.zone_id. */
const resolveZone = (zones: ZoneLite[], row: PreparedRow) => {
  if (!present(row.mapped.zone) || !row.mapped.location_id) return
  const zone = zones.find(item => item.location_id === row.mapped.location_id && norm(item.name) === norm(row.mapped.zone))

  if (zone) row.mapped.zone_id = zone.id
  else row.problems.push(`Zone "${row.mapped.zone}" isn't set up at that location.`)
}

/** The values a rack or dock row writes (only the cells it has). */
const warehouseValues = (mapped: Record<string, any>, keys: readonly string[]) =>
  defined(Object.fromEntries(['location_id', 'zone_id', ...keys].map(key => [key, present(mapped[key]) ? mapped[key] : undefined])))

/** A record as the save function's p_data (every field; the save writes them all). */
const saveData = (record: Record<string, any>, keys: readonly string[]) => Object.fromEntries(['location_id', 'zone_id', ...keys].map(key => [key, record[key] ?? '']))

const loadRackRecord = (ctx: AdapterContext, id: string | null) => (id ? loadRack(ctx.organizationId, id) : Promise.resolve(null)) as Promise<Record<string, any> | null>

const loadDockRecord = (ctx: AdapterContext, id: string | null) => (id ? loadDock(ctx.organizationId, id) : Promise.resolve(null)) as Promise<Record<string, any> | null>

type RackLite = { id: string; rack_number: string; label: string; location_id: string }

const loadRacksLite = (ctx: AdapterContext) =>
  fetchAllRows<RackLite>(
    () => db().from('forge_warehouse_racks').select('id, rack_number, label, location_id').eq('organization_id', ctx.organizationId).neq('status', 'removed').order('id'),
    'Unable to load racks'
  )

type DockLite = { id: string; door_number: string; location_id: string }

const loadDocksLite = (ctx: AdapterContext) =>
  fetchAllRows<DockLite>(() => db().from('forge_warehouse_docks').select('id, door_number, location_id').eq('organization_id', ctx.organizationId).is('archived_at', null).order('id'), 'Unable to load docks')

const rackIndex = (racks: RackLite[]) =>
  matchIndex(
    'warehouse_racks',
    racks.map(item => ({ id: item.id, label: `${item.rack_number} (${item.label})`, shape: item }))
  )

const dockIndex = (docks: DockLite[]) =>
  matchIndex(
    'warehouse_docks',
    docks.map(item => ({ id: item.id, label: `door ${item.door_number}`, shape: item }))
  )

const racksAdapter: Adapter = {
  prepare: async (ctx, rows) => {
    const [locations, zones, racks, today] = await Promise.all([loadLocations(ctx), loadWarehouseZones(ctx), loadRacksLite(ctx), warehouseToday(ctx)])
    const index = rackIndex(racks)
    const byNumber = new Map(racks.map(item => [norm(item.rack_number), item]))
    const records = new Map<string, Record<string, any> | null>()

    const prepared: PreparedRow[] = []

    for (const source of rows) {
      const row: PreparedRow = { ...source, mapped: { ...source.mapped }, problems: [...source.problems], warnings: [...source.warnings], existing: null }
      const numbered = present(row.mapped.rack_number) ? byNumber.get(norm(row.mapped.rack_number)) : undefined

      // A row naming an existing rack by number keeps that rack's location unless it gives another.
      if (!present(row.mapped.location) && numbered) row.mapped.location_id = numbered.location_id
      else resolveLocation(ctx, locations, row, { required: true })

      resolveZone(zones, row)
      row.existing = findMatch('warehouse_racks', index, row.mapped)
      if (present(row.mapped.rack_number) && !numbered) row.warnings.push(`Rack number ${row.mapped.rack_number} isn't on file; a new rack gets the next number.`)

      if (row.existing && (present(row.mapped.last_internal_on) || present(row.mapped.last_expert_on))) {
        row.warnings.push('The last inspection dates of an existing rack are not changed; they move on when it is inspected.')
      }

      if (row.existing && !records.has(row.existing.id)) records.set(row.existing.id, await loadRackRecord(ctx, row.existing.id))
      row.problems.push(...warehouseRecordProblems('warehouse_racks', row.mapped, row.existing ? records.get(row.existing.id) || null : null, today))
      prepared.push(row)
    }

    return prepared
  },
  apply: async (ctx, row) => {
    const values = warehouseValues(row.mapped, RACK_IMPORT_KEYS)

    if (row.operation === 'create') {
      if (findMatch('warehouse_racks', rackIndex(await loadRacksLite(ctx)), { ...row.mapped, rack_number: null })) {
        return { outcome: 'skipped', error: 'A rack with this label at this location was added after the file was checked.' }
      }

      const saved = await warehouseRpc<string>('forge_warehouse_rack_save', { p_organization_id: ctx.organizationId, p_actor_user_id: ctx.userId, p_rack_id: null, p_data: values })

      if (saved.error || !saved.data) return { outcome: 'failed', error: saved.error || 'Unable to save the rack.' }
      const after = (await loadRackRecord(ctx, saved.data)) as Record<string, any>

      await audit(ctx, 'warehouse.rack_created', 'warehouse_rack', after.id, after)

      return { outcome: 'created', targetId: after.id, before: null, after, rollbackClass: 'reversible' }
    }

    const existing = await loadRackRecord(ctx, row.duplicate_of)

    if (!existing || existing.status === 'removed') return { outcome: 'failed', error: 'The matching rack no longer exists. Check the file again.' }
    const patch = updatePatch(existing, values)
    const keys = Object.keys(patch).filter(key => RACK_UPDATE_KEYS.includes(key))

    if (!keys.length) return { outcome: 'skipped', error: 'Nothing to change.' }

    // A move to another location leaves the old zone behind.
    const merged = { ...existing, ...pick(patch, keys), ...(keys.includes('location_id') && !keys.includes('zone_id') ? { zone_id: null } : {}) }
    const saved = await warehouseRpc('forge_warehouse_rack_save', { p_organization_id: ctx.organizationId, p_actor_user_id: ctx.userId, p_rack_id: existing.id, p_data: saveData(merged, RACK_IMPORT_KEYS) })

    if (saved.error) return { outcome: 'failed', error: saved.error }
    const after = (await loadRackRecord(ctx, existing.id)) as Record<string, any>
    const written = [...new Set([...keys, ...(merged.zone_id !== existing.zone_id ? ['zone_id'] : [])])]

    await audit(ctx, 'warehouse.rack_updated', 'warehouse_rack', existing.id, pick(after, written), pick(existing, written))

    return { outcome: 'updated', targetId: existing.id, before: pick(existing, written), after: pick(after, written), rollbackClass: 'compensating' }
  },
  rollback: async (ctx, row) => {
    const current = await loadRackRecord(ctx, row.target_id)

    if (!current) return { reversed: true, note: 'Already removed.' }

    if (row.status === 'created') {
      const removed = await warehouseRpc('forge_warehouse_rack_remove_imported', { p_organization_id: ctx.organizationId, p_actor_user_id: ctx.userId, p_rack_id: current.id })

      if (removed.error) return { reversed: false, note: `Kept: ${removed.error}` }
      await audit(ctx, 'warehouse.rack_removed', 'warehouse_rack', current.id, null, current)

      return { reversed: true, note: null }
    }

    const before = row.before_data || {}
    const changed = changedSince(current, row.after_data || {}, Object.keys(before))

    if (changed.length) return { reversed: false, note: changedNote(changed) }
    if (current.status === 'removed') return { reversed: false, note: 'Kept: the rack was removed after the import.' }
    const saved = await warehouseRpc('forge_warehouse_rack_save', { p_organization_id: ctx.organizationId, p_actor_user_id: ctx.userId, p_rack_id: current.id, p_data: saveData({ ...current, ...before }, RACK_IMPORT_KEYS) })

    if (saved.error) return { reversed: false, note: `Kept: ${saved.error}` }
    await audit(ctx, 'warehouse.rack_restored', 'warehouse_rack', current.id, before, pick(current, Object.keys(before)))

    return { reversed: true, note: null }
  }
}

const docksAdapter: Adapter = {
  prepare: async (ctx, rows) => {
    const [locations, zones, docks, today] = await Promise.all([loadLocations(ctx), loadWarehouseZones(ctx), loadDocksLite(ctx), warehouseToday(ctx)])
    const index = dockIndex(docks)
    const records = new Map<string, Record<string, any> | null>()
    const prepared: PreparedRow[] = []

    for (const source of rows) {
      const row: PreparedRow = { ...source, mapped: { ...source.mapped }, problems: [...source.problems], warnings: [...source.warnings], existing: null }

      resolveLocation(ctx, locations, row, { required: true })
      resolveZone(zones, row)
      row.existing = findMatch('warehouse_docks', index, row.mapped)
      if (row.existing && !records.has(row.existing.id)) records.set(row.existing.id, await loadDockRecord(ctx, row.existing.id))
      row.problems.push(...warehouseRecordProblems('warehouse_docks', row.mapped, row.existing ? records.get(row.existing.id) || null : null, today))
      prepared.push(row)
    }

    return prepared
  },
  apply: async (ctx, row) => {
    const values = warehouseValues(row.mapped, DOCK_IMPORT_KEYS)

    if (row.operation === 'create') {
      if (findMatch('warehouse_docks', dockIndex(await loadDocksLite(ctx)), row.mapped)) return { outcome: 'skipped', error: 'This dock door was added after the file was checked.' }
      const saved = await warehouseRpc<string>('forge_warehouse_dock_save', { p_organization_id: ctx.organizationId, p_actor_user_id: ctx.userId, p_dock_id: null, p_data: values })

      if (saved.error || !saved.data) return { outcome: 'failed', error: saved.error || 'Unable to save the dock door.' }
      const after = (await loadDockRecord(ctx, saved.data)) as Record<string, any>

      await audit(ctx, 'warehouse.dock_created', 'warehouse_dock', after.id, after)

      return { outcome: 'created', targetId: after.id, before: null, after, rollbackClass: 'reversible' }
    }

    const existing = await loadDockRecord(ctx, row.duplicate_of)

    if (!existing || existing.archived_at) return { outcome: 'failed', error: 'The matching dock door no longer exists. Check the file again.' }
    const patch = updatePatch(existing, values)
    const keys = Object.keys(patch).filter(key => DOCK_UPDATE_KEYS.includes(key))

    if (!keys.length) return { outcome: 'skipped', error: 'Nothing to change.' }
    const merged = { ...existing, ...pick(patch, keys), ...(keys.includes('location_id') && !keys.includes('zone_id') ? { zone_id: null } : {}) }
    const saved = await warehouseRpc('forge_warehouse_dock_save', { p_organization_id: ctx.organizationId, p_actor_user_id: ctx.userId, p_dock_id: existing.id, p_data: saveData(merged, DOCK_IMPORT_KEYS) })

    if (saved.error) return { outcome: 'failed', error: saved.error }
    const after = (await loadDockRecord(ctx, existing.id)) as Record<string, any>
    const written = [...new Set([...keys, ...(merged.zone_id !== existing.zone_id ? ['zone_id'] : [])])]

    await audit(ctx, 'warehouse.dock_updated', 'warehouse_dock', existing.id, pick(after, written), pick(existing, written))

    return { outcome: 'updated', targetId: existing.id, before: pick(existing, written), after: pick(after, written), rollbackClass: 'compensating' }
  },
  rollback: async (ctx, row) => {
    const current = await loadDockRecord(ctx, row.target_id)

    if (!current) return { reversed: true, note: 'Already removed.' }

    if (row.status === 'created') {
      const removed = await warehouseRpc('forge_warehouse_dock_remove_imported', { p_organization_id: ctx.organizationId, p_actor_user_id: ctx.userId, p_dock_id: current.id })

      if (removed.error) return { reversed: false, note: `Kept: ${removed.error}` }
      await audit(ctx, 'warehouse.dock_removed', 'warehouse_dock', current.id, null, current)

      return { reversed: true, note: null }
    }

    const before = row.before_data || {}
    const changed = changedSince(current, row.after_data || {}, Object.keys(before))

    if (changed.length) return { reversed: false, note: changedNote(changed) }
    if (current.archived_at) return { reversed: false, note: 'Kept: the dock door was removed after the import.' }
    const saved = await warehouseRpc('forge_warehouse_dock_save', { p_organization_id: ctx.organizationId, p_actor_user_id: ctx.userId, p_dock_id: current.id, p_data: saveData({ ...current, ...before }, DOCK_IMPORT_KEYS) })

    if (saved.error) return { reversed: false, note: `Kept: ${saved.error}` }
    await audit(ctx, 'warehouse.dock_restored', 'warehouse_dock', current.id, before, pick(current, Object.keys(before)))

    return { reversed: true, note: null }
  }
}

// ---------------------------------------------------------------------------
// Safety supplies (port slice 28d)
// ---------------------------------------------------------------------------

type SupplyItemLite = {
  id: string
  item_number: string
  name: string
  barcode: string | null
  sku: string | null
  inventory_type: string
  serial_tracking: boolean
  lot_tracking: boolean
  expiration_tracking: boolean
}

const loadSupplyItemsLite = (ctx: AdapterContext) =>
  fetchAllRows<SupplyItemLite>(
    () =>
      db()
        .from('forge_supply_items')
        .select('id, item_number, name, barcode, sku, inventory_type, serial_tracking, lot_tracking, expiration_tracking')
        .eq('organization_id', ctx.organizationId)
        .is('archived_at', null)
        .order('id'),
    'Unable to load supply items'
  )

const supplyItemIndex = (items: SupplyItemLite[]) =>
  matchIndex(
    'supply_items',
    items.map(item => ({ id: item.id, label: `${item.item_number} ${item.name}`, shape: item }))
  )

const loadSupplyItemRecord = (ctx: AdapterContext, id: string | null) => loadRecord('forge_supply_items', ctx.organizationId, id)

const supplyItemSave = (ctx: AdapterContext, itemId: string | null, record: Record<string, any>) =>
  supplyRpc<string>('forge_supply_item_save', {
    p_organization_id: ctx.organizationId,
    p_actor_user_id: ctx.userId,
    p_item_id: itemId,
    p_data: Object.fromEntries(SUPPLY_ITEM_SAVE_KEYS.map(key => [key, record[key] ?? (key === 'required_course_ids' ? [] : '')]))
  })

const supplyItemsAdapter: Adapter = {
  prepare: async (ctx, rows) => {
    const [items, categories] = await Promise.all([
      loadSupplyItemsLite(ctx),
      cached(ctx, 'supply_categories', async () => {
        const { data } = await db().from('forge_supply_categories').select('id, code, name').eq('organization_id', ctx.organizationId).is('archived_at', null)

        return (data || []) as { id: string; code: string; name: string }[]
      })
    ])

    const index = supplyItemIndex(items)
    const byId = new Map(items.map(item => [item.id, item]))

    return rows.map(source => {
      const row: PreparedRow = { ...source, mapped: { ...source.mapped }, problems: [...source.problems], warnings: [...source.warnings], existing: null }

      if (present(row.mapped.category)) {
        const token = norm(row.mapped.category)
        const category = categories.find(item => norm(item.code) === token) || categories.find(item => norm(item.name) === token)

        if (category) row.mapped.category_id = category.id
        else row.problems.push(`Category "${row.mapped.category}" isn't set up in Safety Supplies.`)
      }

      row.existing = findMatch('supply_items', index, row.mapped)
      const existing = row.existing ? byId.get(row.existing.id) : null
      const type = row.mapped.inventory_type || existing?.inventory_type || 'consumable'

      if (row.mapped.inventory_type) Object.assign(row.mapped, supplyTracking(type))
      if (row.mapped.expiration_tracking === true && type !== 'lot_controlled') row.problems.push('Expiry is kept per lot: make the tracking lot_controlled.')

      if (existing && row.mapped.inventory_type && row.mapped.inventory_type !== existing.inventory_type) {
        row.warnings.push(`Tracking changes from ${existing.inventory_type.replace(/_/g, ' ')} to ${String(row.mapped.inventory_type).replace(/_/g, ' ')}; refused if the item has stock movements and that changes lot or serial tracking.`)
      }

      return row
    })
  },
  apply: async (ctx, row) => {
    const values = defined(Object.fromEntries(SUPPLY_ITEM_SAVE_KEYS.map(key => [key, present(row.mapped[key]) ? row.mapped[key] : undefined])))

    if (row.operation === 'create') {
      if (findMatch('supply_items', supplyItemIndex(await loadSupplyItemsLite(ctx)), row.mapped)) return { outcome: 'skipped', error: 'This item was added after the file was checked.' }
      const saved = await supplyItemSave(ctx, null, { inventory_type: 'consumable', allow_requests: true, ...values })

      if (saved.error || !saved.data) return { outcome: 'failed', error: supplyFriendly(saved.error || 'Unable to save the item.') }
      const after = (await loadSupplyItemRecord(ctx, saved.data)) as Record<string, any>

      await audit(ctx, 'supply_item.created', 'forge_supply_item', after.id, after)

      return { outcome: 'created', targetId: after.id, before: null, after, rollbackClass: 'reversible' }
    }

    const existing = await loadSupplyItemRecord(ctx, row.duplicate_of)

    if (!existing || existing.archived_at) return { outcome: 'failed', error: 'The matching item no longer exists. Check the file again.' }
    const patch = updatePatch(existing, values)
    const keys = Object.keys(patch).filter(key => SUPPLY_ITEM_UPDATE_KEYS.includes(key))

    if (!keys.length) return { outcome: 'skipped', error: 'Nothing to change.' }
    const saved = await supplyItemSave(ctx, existing.id, { ...existing, ...pick(patch, keys) })

    if (saved.error) return { outcome: 'failed', error: supplyFriendly(saved.error) }
    const after = (await loadSupplyItemRecord(ctx, existing.id)) as Record<string, any>

    await audit(ctx, 'supply_item.updated', 'forge_supply_item', existing.id, pick(after, keys), pick(existing, keys))

    return { outcome: 'updated', targetId: existing.id, before: pick(existing, keys), after: pick(after, keys), rollbackClass: 'compensating' }
  },
  rollback: async (ctx, row) => {
    const current = await loadSupplyItemRecord(ctx, row.target_id)

    if (!current) return { reversed: true, note: 'Already removed.' }

    if (row.status === 'created') {
      const removed = await supplyRpc('forge_supply_item_remove_imported', { p_organization_id: ctx.organizationId, p_actor_user_id: ctx.userId, p_item_id: current.id })

      if (removed.error) return { reversed: false, note: `Kept: ${supplyFriendly(removed.error)}` }
      await audit(ctx, 'supply_item.removed', 'forge_supply_item', current.id, null, current)

      return { reversed: true, note: null }
    }

    const before = row.before_data || {}
    const changed = changedSince(current, row.after_data || {}, Object.keys(before))

    if (changed.length) return { reversed: false, note: changedNote(changed) }
    if (current.archived_at) return { reversed: false, note: 'Kept: the item was archived after the import.' }
    const saved = await supplyItemSave(ctx, current.id, { ...current, ...before })

    if (saved.error) return { reversed: false, note: `Kept: ${supplyFriendly(saved.error)}` }
    await audit(ctx, 'supply_item.restored', 'forge_supply_item', current.id, before, pick(current, Object.keys(before)))

    return { reversed: true, note: null }
  }
}

type SupplyRoomLite = { id: string; code: string; name: string; location_id: string }

const supplyStockAdapter: Adapter = {
  prepare: async (ctx, rows) => {
    const [items, locations, today] = await Promise.all([
      loadSupplyItemsLite(ctx),
      loadLocations(ctx),
      cached(ctx, 'supply_today', async () => supplyTodayIn(await supplyTimeZone(ctx.organizationId)))
    ])

    const [roomsResult, variantsResult, stock] = await Promise.all([
      db().from('forge_supply_locations').select('id, code, name, location_id').eq('organization_id', ctx.organizationId).is('archived_at', null),
      selectAllPages((from, to) => db().from('forge_supply_variants').select('id, item_id, code, name').eq('organization_id', ctx.organizationId).is('archived_at', null).order('id').range(from, to)),
      fetchAllRows<{ item_id: string; variant_id: string | null; supply_location_id: string; on_hand: number }>(
        () => db().from('forge_supply_stock').select('item_id, variant_id, supply_location_id, on_hand').eq('organization_id', ctx.organizationId).order('id'),
        'Unable to load stock'
      )
    ])

    const rooms = (roomsResult.data || []) as SupplyRoomLite[]
    const variants = (variantsResult.data || []) as { id: string; item_id: string; code: string; name: string }[]
    const onHand = new Map(stock.map(line => [`${line.item_id}|${line.variant_id || ''}|${line.supply_location_id}`, Number(line.on_hand)]))

    return rows.map(source => {
      const row: PreparedRow = { ...source, mapped: { ...source.mapped }, problems: [...source.problems], warnings: [...source.warnings], existing: null }
      const token = norm(row.mapped.item)

      const matches = items.filter(item => norm(item.item_number) === token || (item.barcode && norm(item.barcode) === token) || (item.sku && norm(item.sku) === token))
      const named = matches.length ? matches : items.filter(item => norm(item.name) === token)
      const item = named.length === 1 ? named[0] : null

      if (!named.length) row.problems.push(`Item "${row.mapped.item}" isn't in the supply catalog.`)
      else if (named.length > 1) row.problems.push(`More than one item is called "${row.mapped.item}"; give its item number.`)

      resolveLocation(ctx, locations, row, { required: false })
      const roomToken = norm(row.mapped.supply_room)
      const candidates = rooms.filter(room => (norm(room.code) === roomToken || norm(room.name) === roomToken) && (!row.mapped.location_id || room.location_id === row.mapped.location_id))

      if (!candidates.length) row.problems.push(`Supply room "${row.mapped.supply_room}" wasn't found${row.mapped.location_id ? ' at that location' : ''}.`)
      else if (candidates.length > 1) row.problems.push(`More than one supply room is called "${row.mapped.supply_room}"; give the location or the room code.`)
      else {
        row.mapped.supply_location_id = candidates[0].id
        row.mapped.location_id = candidates[0].location_id
      }

      if (item) {
        row.mapped.item_id = item.id
        const sizes = variants.filter(variant => variant.item_id === item.id)

        if (present(row.mapped.size)) {
          const size = sizes.find(variant => norm(variant.code) === norm(row.mapped.size)) || sizes.find(variant => norm(variant.name) === norm(row.mapped.size))

          if (size) row.mapped.variant_id = size.id
          else row.problems.push(`${item.name} has no size "${row.mapped.size}".`)
        } else if (sizes.length) row.problems.push(`${item.name} comes in sizes; give the size.`)

        if (item.serial_tracking) row.problems.push(`${item.name} is serialized: receive it on the Receive page with its serial numbers.`)
        if (item.lot_tracking && !present(row.mapped.lot_number)) row.problems.push(`${item.name} is tracked by lot: give the lot.`)
        if (!item.lot_tracking && (present(row.mapped.lot_number) || present(row.mapped.expires_on))) row.warnings.push(`${item.name} isn't tracked by lot, so the lot and expiry are not kept.`)
        if (item.expiration_tracking && !present(row.mapped.expires_on)) row.problems.push(`Give the expiry date for ${item.name}.`)
        if (row.mapped.expires_on && String(row.mapped.expires_on) < today) row.problems.push('That stock is already expired.')
        if (row.mapped.received_on && String(row.mapped.received_on) > today) row.problems.push("Received on can't be in the future.")

        const held = row.mapped.supply_location_id ? onHand.get(`${item.id}|${row.mapped.variant_id || ''}|${row.mapped.supply_location_id}`) : undefined

        if (held) row.warnings.push(`The room already holds ${held}; this adds to it.`)
      }

      if (!item?.lot_tracking) {
        delete row.mapped.lot_number
        delete row.mapped.manufacturer_lot
        delete row.mapped.expires_on
      }

      return row
    })
  },
  apply: async (ctx, row) => {
    if (row.operation !== 'create') return { outcome: 'skipped', error: 'Opening stock is only ever added.' }

    const received = await supplyRpc<{ movement_id: string }>('forge_supply_receive', {
      p_organization_id: ctx.organizationId,
      p_actor_user_id: ctx.userId,
      p_data: {
        item_id: row.mapped.item_id,
        variant_id: row.mapped.variant_id ?? '',
        supply_location_id: row.mapped.supply_location_id,
        quantity: row.mapped.quantity,
        unit_cost: row.mapped.unit_cost ?? '',
        lot_number: row.mapped.lot_number ?? '',
        manufacturer_lot: row.mapped.manufacturer_lot ?? '',
        expires_on: row.mapped.expires_on ?? '',
        received_on: row.mapped.received_on ?? '',
        reason: `Opening stock: ${ctx.fileName}`.slice(0, 500)
      }
    })

    if (received.error || !received.data?.movement_id) return { outcome: 'failed', error: supplyFriendly(received.error || 'Unable to receive the stock.') }
    const after = (await loadRecord('forge_supply_movements', ctx.organizationId, received.data.movement_id)) as Record<string, any>

    await audit(ctx, 'supply_stock.received', 'forge_supply_movement', after.id, after)

    // A receipt is reversed by an adjustment (the ledger keeps both), so it is compensating, not reversible.
    return { outcome: 'created', targetId: after.id, before: null, after, rollbackClass: 'compensating' }
  },
  rollback: async (ctx, row) => {
    const current = await loadRecord('forge_supply_movements', ctx.organizationId, row.target_id)

    if (!current) return { reversed: true, note: 'Already removed.' }
    const reversed = await supplyRpc('forge_supply_receipt_remove_imported', { p_organization_id: ctx.organizationId, p_actor_user_id: ctx.userId, p_movement_id: current.id })

    if (reversed.error) return { reversed: false, note: `Kept: ${supplyFriendly(reversed.error)}` }
    await audit(ctx, 'supply_stock.reversed', 'forge_supply_movement', current.id, { reversed_by: reversed.data ?? null }, current)

    return { reversed: true, note: null }
  }
}

// ---------------------------------------------------------------------------
// Value matching survey (slice 23f)
// ---------------------------------------------------------------------------

export type ValueChoice = { id: string; label: string; group: string }

export type ValueSurveyItem = {
  key: string

  /** The value as the file spells it, and the values it is read with (location, division). */
  value: string
  context: string[]
  rows: number

  /** What the user chose: a record id, '' for "leave it blank", or undefined when nothing was. */
  chosen?: string

  /** The group of choices to offer first (the row's location, for a department). */
  near: string | null
}

export type ValueSurvey = { field: ValueMatchField; label: string; items: ValueSurveyItem[]; choices: ValueChoice[] }[]

const MAX_SURVEY_ITEMS = 300

/**
 * The location, division, department and position values of a file that don't match a record on their own (or that were
 * matched by hand), with how many rows carry each and the records they can be matched to. Divisions, departments and
 * positions are personnel only; every type with a Location column gets locations.
 */
export const surveyImportValues = async (ctx: AdapterContext, type: ImportType, rows: MappedImportRow[]): Promise<ValueSurvey> => {
  if (type === 'vehicles') return []
  const fieldKeys = new Set(fieldsFor(type).map(field => field.key))
  const mappedFields = new Set(rows.flatMap(row => Object.keys(row.mapped)))
  const wantLocation = fieldKeys.has('location') && mappedFields.has('location')
  const wantDivision = type === 'personnel' && mappedFields.has('division')
  const wantDepartment = type === 'personnel' && mappedFields.has('department')
  const wantPosition = type === 'personnel' && mappedFields.has('position')

  if (!wantLocation && !wantDivision && !wantDepartment && !wantPosition) return []

  const [locations, departments, positions, divisions] = await Promise.all([
    loadLocations(ctx),
    wantDepartment || wantPosition ? loadDepartments(ctx) : [],
    wantPosition ? loadPositions(ctx) : [],
    wantDivision ? loadDivisions(ctx) : []
  ])

  const locationName = new Map(locations.map(item => [item.id, item.name]))
  const departmentName = new Map(departments.map(item => [item.id, item.name]))
  const maps = ctx.options.value_maps
  const found: Record<ValueMatchField, Map<string, ValueSurveyItem>> = { location: new Map(), division: new Map(), department: new Map(), position: new Map() }

  const note = (field: ValueMatchField, key: string, value: unknown, context: unknown[], near: string | null) => {
    const item = found[field].get(key)

    if (item) item.rows += 1
    else {
      const chosen = maps?.[field]?.[key]

      found[field].set(key, { key, value: String(value).trim(), context: context.map(part => String(part ?? '').trim()).filter(Boolean), rows: 1, ...(chosen !== undefined ? { chosen } : {}), near })
    }
  }

  for (const row of rows) {
    const mapped = row.mapped
    let locationId: string | null = null

    if (present(mapped.location)) {
      const key = rowValueKey('location', mapped) as string
      const chosen = valueMatchFor(maps, 'location', key)
      const auto = findLocation(locations, mapped.location)

      locationId = chosen === undefined ? (auto?.id ?? null) : chosen
      if (wantLocation && (chosen !== undefined || !auto)) note('location', key, mapped.location, [], null)
    } else if (ctx.options.default_location_id) locationId = ctx.options.default_location_id

    if (wantDivision && present(mapped.division)) {
      const key = rowValueKey('division', mapped) as string

      if (valueMatchFor(maps, 'division', key) !== undefined || !findLocation(divisions, mapped.division)) note('division', key, mapped.division, [mapped.location], null)
    }

    let departmentId: string | null = null

    if (wantDepartment && present(mapped.department)) {
      const key = rowValueKey('department', mapped) as string
      const chosen = valueMatchFor(maps, 'department', key)
      const auto = chosen === undefined ? findDepartment(departments, mapped.department, locationId).department : undefined

      departmentId = chosen === undefined ? (auto?.id ?? null) : chosen
      if (chosen !== undefined || !auto) note('department', key, mapped.department, [mapped.location, mapped.division], locationId ? (locationName.get(locationId) ?? null) : null)
    }

    if (wantPosition && present(mapped.position)) {
      const key = rowValueKey('position', mapped) as string
      const chosen = valueMatchFor(maps, 'position', key)
      const auto = chosen === undefined ? findPosition(positions, mapped.position, departmentId).position : undefined

      if (chosen !== undefined || !auto) note('position', key, mapped.position, [mapped.location, mapped.division, mapped.department], departmentId ? (departmentName.get(departmentId) ?? null) : null)
    }
  }

  const sorted = (field: ValueMatchField) => [...found[field].values()].sort((a, b) => b.rows - a.rows || a.value.localeCompare(b.value)).slice(0, MAX_SURVEY_ITEMS)
  const survey: ValueSurvey = []

  if (found.location.size) {
    survey.push({ field: 'location', label: 'Locations', items: sorted('location'), choices: locations.filter(item => item.is_active).map(item => ({ id: item.id, label: item.code ? `${item.name} (${item.code})` : item.name, group: 'Locations' })) })
  }

  if (found.division.size) {
    survey.push({ field: 'division', label: 'Divisions', items: sorted('division'), choices: divisions.filter(item => item.is_active).map(item => ({ id: item.id, label: item.code ? `${item.name} (${item.code})` : item.name, group: 'Divisions' })) })
  }

  if (found.department.size) {
    survey.push({
      field: 'department',
      label: 'Departments',
      items: sorted('department'),
      choices: departments.filter(item => item.is_active).map(item => ({ id: item.id, label: item.name, group: item.location_id ? (locationName.get(item.location_id) ?? 'Other location') : 'Company-wide' }))
    })
  }

  if (found.position.size) {
    survey.push({
      field: 'position',
      label: 'Positions',
      items: sorted('position'),
      choices: positions.filter(item => item.is_active).map(item => ({ id: item.id, label: item.name, group: item.department_id ? (departmentName.get(item.department_id) ?? 'Other department') : 'Any department' }))
    })
  }

  return survey
}

export const IMPORT_ADAPTERS: Record<ImportType, Adapter> = {
  personnel: personnelAdapter,
  locations: locationsAdapter,
  divisions: divisionsAdapter,
  departments: departmentsAdapter,
  positions: positionsAdapter,
  training_completions: trainingAdapter,
  vehicles: vehiclesAdapter,
  chemicals: chemicalsAdapter,
  chemical_containers: containersAdapter,
  warehouse_racks: racksAdapter,
  warehouse_docks: docksAdapter,
  supply_items: supplyItemsAdapter,
  supply_stock: supplyStockAdapter
}

export const targetTable = (type: ImportType) => IMPORT_TARGET_TABLE[type]
