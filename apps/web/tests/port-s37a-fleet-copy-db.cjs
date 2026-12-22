/**
 * Port slice 37a (fleet's 1.0 data copy): database contract checks. Fleet can be switched to 2.0 in the cutover table,
 * keeping the modules added before it. What the copy writes needs no bypass: a vehicle with its driver, whose saved
 * assignment entry takes 1.0's date and id; 1.0's readings through 2.0's meter log (a drop goes in as a correction, which
 * 2.0 otherwise refuses), which sets the vehicle's figure; status changes, maintenance, a document and an activity entry
 * naming its 1.0 inspection. 2.0's rules still hold: one VIN and one unit number per company among its vehicles.
 * The copy itself is checked end to end by scripts/legacy-migration/legacy-migration-db.cjs.
 * Run: node apps/web/tests/port-s37a-fleet-copy-db.cjs   (needs Docker for the local database)
 */
const assert = require('node:assert/strict')
const { execFileSync } = require('child_process')

const DB_CONTAINER = process.env.SUPABASE_DB_CONTAINER || 'supabase_db_forge-industrial-safety-2-0'
const ORG = '20000000-0000-4000-8000-000000000100'
const VEHICLE = '37a00000-0000-4000-8000-000000000001'
const ENTRY = '37a00000-0000-4000-8000-000000000002'

/** Runs SQL as the database owner (rolled back) and returns its last value, or throws with the database's message. */
function sql(text) {
  try {
    const out = execFileSync('docker', ['exec', '-i', DB_CONTAINER, 'psql', '-X', '-U', 'postgres', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', '-q', '-At'], {
      input: `begin;\n${text};\nrollback;\n`,
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'pipe']
    })

    return out.trim().split('\n').pop()
  } catch (error) {
    throw new Error(String(error.stderr || error.message).replace(/^.*collation.*$\n?|^(DETAIL|HINT):.*$\n?/gm, '').trim())
  }
}

const driver = `(select id from public.forge_personnel where organization_id = '${ORG}' order by created_at limit 1)`
const copied = `
  insert into public.forge_fleet_vehicles (id, organization_id, vehicle_number, unit_number, vehicle_type, vin, status, out_of_service_reason, assigned_driver_personnel_id, insurance_status, insurance_company, notes, source_system, source_id, created_at)
  values ('${VEHICLE}', '${ORG}', 'VEH-990001', 'T-990', 'dump_truck', '1m2ax04c7km099001', 'out_of_service', 'Brakes', ${driver}, 'insured', 'Acme Mutual', E'From Forge 1.0:\\nLocation: North yard', 'forge_1x', '1x-truck', '2024-01-02T12:00Z');
  update public.forge_fleet_assignment_history set id = '${ENTRY}', effective_at = '2025-02-01T13:00Z', notes = 'Day shift' where vehicle_id = '${VEHICLE}';
  insert into public.forge_fleet_assignment_history (organization_id, vehicle_id, personnel_id, action, effective_at) values ('${ORG}', '${VEHICLE}', ${driver}, 'unassign', '2025-01-15T12:00Z');
  insert into public.forge_fleet_meter_readings (organization_id, vehicle_id, meter, value, is_correction, source, recorded_at) values
    ('${ORG}', '${VEHICLE}', 'mileage', 118000, false, 'import', '2025-01-10T12:00Z');
  insert into public.forge_fleet_meter_readings (organization_id, vehicle_id, meter, value, is_correction, source, recorded_at) values
    ('${ORG}', '${VEHICLE}', 'mileage', 117500, true, 'import', '2025-04-01T12:00Z');
  insert into public.forge_fleet_meter_readings (organization_id, vehicle_id, meter, value, is_correction, source, notes, recorded_at) values
    ('${ORG}', '${VEHICLE}', 'mileage', 120500, false, 'import', 'The vehicle''s figure in Forge 1.0', '2025-06-01T12:00Z');
  insert into public.forge_fleet_status_history (organization_id, vehicle_id, from_status, to_status, reason, source, actor_name, changed_at) values ('${ORG}', '${VEHICLE}', 'active', 'out_of_service', 'Brakes', 'import', 'Sam Ortiz', '2025-08-07T12:00Z');
  insert into public.forge_fleet_maintenance (organization_id, vehicle_id, maintenance_number, title, maintenance_type, status, completed_on, cost_cents, source_system, source_id) values ('${ORG}', '${VEHICLE}', 'FM-2025-990001', 'Oil change', 'pm', 'completed', '2025-03-01', 8999, 'forge_1x', '1x-oil');
  insert into public.forge_fleet_documents (organization_id, vehicle_id, document_type, title, file_name, storage_path, content_type, size_bytes, uploaded_at) values ('${ORG}', '${VEHICLE}', 'title', 'Title', 'title.pdf', '${ORG}/${VEHICLE}/37a-doc', 'application/pdf', 14, '2024-01-03T12:00Z');
  insert into public.forge_fleet_activity (organization_id, vehicle_id, activity_type, message, metadata, created_at) values ('${ORG}', '${VEHICLE}', 'inspection_1x', 'Inspection in Forge 1.0: Truck 4 pre-trip', '{"forge_1x_id":"1x-inspection"}', '2025-08-06T14:00Z')`

function main() {
  // 1. Fleet is a module the copy can switch, and the modules added before it are kept.
  const modules = sql(`select pg_get_constraintdef(oid) from pg_constraint where conname = 'forge_legacy_module_cutover_module_check'`)

  assert.match(modules, /\bfleet\b/)
  for (const kept of ['jsas', 'observations', 'inspections', 'scan', 'equipment']) assert.match(modules, new RegExp(`\\b${kept}\\b`), `${kept}, added before it, is kept`)

  // 2. The copied vehicle: its VIN tidied by 2.0, its mileage set by the readings (the correction lets it drop and the
  //    figure ends it), and its driver's saved assignment entry carrying 1.0's id and date.
  assert.equal(
    sql(`${copied}; select concat_ws('|', v.vin, v.status, v.out_of_service_reason, v.mileage, v.mileage_updated_at at time zone 'UTC', v.assigned_driver_personnel_id is not null,
      (select string_agg(concat_ws(',', h.id = '${ENTRY}', h.action, h.effective_at at time zone 'UTC', h.notes), ';' order by h.effective_at) from public.forge_fleet_assignment_history h where h.vehicle_id = v.id),
      (select count(*) from public.forge_fleet_status_history s where s.vehicle_id = v.id), (select count(*) from public.forge_fleet_maintenance m where m.vehicle_id = v.id),
      (select count(*) from public.forge_fleet_documents d where d.vehicle_id = v.id), (select metadata->>'forge_1x_id' from public.forge_fleet_activity a where a.vehicle_id = v.id and a.activity_type = 'inspection_1x'))
      from public.forge_fleet_vehicles v where v.id = '${VEHICLE}'`),
    '1M2AX04C7KM099001|out_of_service|Brakes|120500|2025-06-01 12:00:00|t|f,unassign,2025-01-15 12:00:00;t,assign,2025-02-01 13:00:00,Day shift|1|1|1|1x-inspection'
  )

  // 3. A lower reading that isn't marked a correction is refused, as for 2.0's own (which is why the copy marks drops).
  assert.throws(
    () => sql(`${copied}; insert into public.forge_fleet_meter_readings (organization_id, vehicle_id, meter, value, source) values ('${ORG}', '${VEHICLE}', 'mileage', 100, 'import')`),
    /lower than the current mileage/
  )

  // 4. One VIN and one unit number per company (why a 1.0 vehicle with 2.0's VIN is that vehicle, and a unit number
  //    2.0 uses is left off); a vehicle copied as removed from the fleet doesn't hold them.
  assert.throws(() => sql(`${copied}; insert into public.forge_fleet_vehicles (organization_id, vehicle_number, vin) values ('${ORG}', 'VEH-990002', '1M2AX04C7KM099001')`), /forge_fleet_vehicles_vin_uidx/)
  assert.throws(() => sql(`${copied}; insert into public.forge_fleet_vehicles (organization_id, vehicle_number, unit_number) values ('${ORG}', 'VEH-990002', 't-990')`), /forge_fleet_vehicles_unit_uidx/)
  assert.throws(() => sql(`${copied}; insert into public.forge_fleet_vehicles (organization_id, vehicle_number, source_system, source_id) values ('${ORG}', 'VEH-990002', 'forge_1x', '1x-truck')`), /forge_fleet_vehicles_source_uidx/)

  // 5. 2.0's own value lists still hold for copied data.
  assert.throws(() => sql(`${copied}; update public.forge_fleet_vehicles set vehicle_type = 'golf_cart' where id = '${VEHICLE}'`), /vehicle_type/)
  assert.throws(() => sql(`${copied}; insert into public.forge_fleet_status_history (organization_id, vehicle_id, to_status, source) values ('${ORG}', '${VEHICLE}', 'active', 'forge_1x')`), /source/)
  console.log('port-s37a fleet copy: all checks passed')
}

main()
