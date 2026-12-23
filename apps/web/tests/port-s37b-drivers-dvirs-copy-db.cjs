/**
 * Port slice 37b (company drivers and DVIRs from 1.0): database contract checks. A DOT roster file can be one 1.0
 * stored, read where 1.0 keeps it (forge-1x-documents); 2.0's own uploads stay in forge-dot, and no other bucket is
 * accepted. What the copy writes needs no bypass: a roster entry with 1.0's dates and its sample audit, and a DVIR with
 * 1.0's drawn signatures, its defects and follow-up, submitted via 'import'. 2.0's rules still hold: one roster entry a
 * person, a two-letter license state, and a submitted DVIR that can't be changed.
 * The copy itself is checked end to end by scripts/legacy-migration/legacy-migration-db.cjs.
 * Run: node apps/web/tests/port-s37b-drivers-dvirs-copy-db.cjs   (needs Docker for the local database)
 */
const assert = require('node:assert/strict')
const { execFileSync } = require('child_process')

const DB_CONTAINER = process.env.SUPABASE_DB_CONTAINER || 'supabase_db_forge-industrial-safety-2-0'
const ORG = '20000000-0000-4000-8000-000000000100'
const DRIVER = '37b00000-0000-4000-8000-000000000001'
const VEHICLE = '37b00000-0000-4000-8000-000000000002'
const DVIR = '37b00000-0000-4000-8000-000000000003'
const SIG = `data:image/jpeg;base64,${Buffer.from('jpeg-signature-'.repeat(20)).toString('base64')}`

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

const person = `(select id from public.forge_personnel where organization_id = '${ORG}' and not exists (select 1 from public.forge_dot_company_drivers d where d.personnel_id = forge_personnel.id) order by created_at limit 1)`
const signature = at => `'${JSON.stringify({ image: SIG, signedAt: at, signedByName: 'Pat Lee', signedByUserId: null, signedByPersonnelId: null, method: 'drawn' })}'::jsonb`
const copied = `
  insert into public.forge_dot_company_drivers (id, organization_id, personnel_id, driver_name, employee_number, license_state, status, mvr_consent_on, last_mvr_on, insurance_effective_on, sample_year, sample_selected_at, notes, created_at)
  values ('${DRIVER}', '${ORG}', ${person}, ' Pat Lee ', 'E-7', 'tx', 'on_insurance', '2025-01-15', '2025-02-01', '2024-02-01', 2025, '2025-03-01T12:00Z', 'Day shift', '2024-01-05T12:00Z');
  insert into public.forge_dot_mvr_events (organization_id, company_driver_id, kind, occurred_on, note) values ('${ORG}', '${DRIVER}', 'sample_completed', '2024-03-05', 'MVR sample 2024 completed in Forge 1.0 by Sam Ortiz.');
  insert into public.forge_dot_files (organization_id, company_driver_id, slot, storage_bucket, storage_path, file_name, content_type, byte_size, created_at)
    values ('${ORG}', '${DRIVER}', 'mvr_report', 'forge-1x-documents', 'tenants/37b/fleet/mvr-report/p/mvr.pdf', 'mvr.pdf', 'application/pdf', 30720, '2025-02-01T16:00Z');
  insert into public.forge_dot_files (organization_id, company_driver_id, slot, storage_path, file_name, content_type, byte_size)
    values ('${ORG}', '${DRIVER}', 'license', '${ORG}/roster/${DRIVER}/license/37b-file', 'license-front.png', 'image/png', 68);
  insert into public.forge_fleet_vehicles (id, organization_id, vehicle_number, unit_number) values ('${VEHICLE}', '${ORG}', 'VEH-990037', 'T-37B');
  insert into public.forge_fleet_dvirs (id, organization_id, dvir_number, vehicle_id, trip_type, inspection_date, items, remarks, condition_satisfactory, status, driver_name, driver_signature,
                                        mechanic_action, mechanic_name, mechanic_signature, mechanic_signed_at, submitted_via, source_system, source_id, created_at)
    values ('${DVIR}', '${ORG}', 'DVIR-2025-990001', '${VEHICLE}', 'post_trip', '2025-07-01', '[{"id":"mirrors","answer":"no","notes":"Cracked"},{"id":"brakes","answer":"yes","notes":null}]', 'Mirror loose', false, 'needs_review', 'Pat Lee', ${signature('2025-07-01T22:00:00.000Z')},
            'corrected', 'Max Wrench', ${signature('2025-07-02T15:00:00.000Z')}, '2025-07-02T15:00Z', 'import', 'forge_1x', '1x-dvir', '2025-07-01T22:00Z');
  insert into public.forge_fleet_dvir_defects (organization_id, dvir_id, vehicle_id, item_id, item_label, section, notes, status, resolved_at)
    values ('${ORG}', '${DVIR}', '${VEHICLE}', 'mirrors', 'Mirrors', 'truck', 'Cracked', 'corrected', '2025-07-02T15:00Z')`

function main() {
  // 1. The roster entry with 1.0's dates (name trimmed, state upper-cased by 2.0), its audit, and its two files: one
  //    read where 1.0 stored it, one in forge-dot (the default).
  assert.equal(
    sql(`${copied}; select concat_ws('|', d.driver_name, d.license_state, d.status, d.mvr_consent_on, d.last_mvr_on, d.sample_year, d.created_at at time zone 'UTC',
      (select count(*) from public.forge_dot_mvr_events e where e.company_driver_id = d.id),
      (select string_agg(f.slot || ':' || f.storage_bucket, ',' order by f.slot) from public.forge_dot_files f where f.company_driver_id = d.id))
      from public.forge_dot_company_drivers d where d.id = '${DRIVER}'`),
    'Pat Lee|TX|on_insurance|2025-01-15|2025-02-01|2025|2024-01-05 12:00:00|1|license:forge-dot,mvr_report:forge-1x-documents'
  )
  assert.throws(
    () => sql(`${copied}; insert into public.forge_dot_files (organization_id, company_driver_id, slot, storage_bucket, storage_path, file_name, content_type, byte_size) values ('${ORG}', '${DRIVER}', 'license', 'forge-evidence', 'x/y', 'y.png', 'image/png', 10)`),
    /forge_dot_files_storage_bucket_check/
  )

  // 2. One roster entry a person, and a license state of two letters.
  assert.throws(() => sql(`${copied}; insert into public.forge_dot_company_drivers (organization_id, personnel_id, driver_name) select '${ORG}', personnel_id, 'Again' from public.forge_dot_company_drivers where id = '${DRIVER}'`), /forge_dot_company_drivers_person/)
  assert.throws(() => sql(`${copied}; update public.forge_dot_company_drivers set license_state = 'Texas' where id = '${DRIVER}'`), /license_state/)

  // 3. The copied DVIR: imported, with 1.0's JPEG signatures and its corrected defect, waiting for the driver's review.
  assert.equal(
    sql(`${copied}; select concat_ws('|', dvir_number, submitted_via, status, driver_signature->>'image' = '${SIG}', mechanic_action, jsonb_array_length(items),
      (select string_agg(item_id || ':' || status, ',') from public.forge_fleet_dvir_defects f where f.dvir_id = d.id)) from public.forge_fleet_dvirs d where d.id = '${DVIR}'`),
    'DVIR-2025-990001|import|needs_review|t|corrected|2|mirrors:corrected'
  )

  // 4. Once in, it's a signed record like 2.0's own: the report can't change, the review can only follow.
  assert.throws(() => sql(`${copied}; update public.forge_fleet_dvirs set remarks = 'Edited' where id = '${DVIR}'`), /A submitted DVIR cannot be changed/)
  assert.equal(sql(`${copied}; update public.forge_fleet_dvirs set review_signature = ${signature('2025-07-03T12:00:00.000Z')}, reviewed_at = '2025-07-03T12:00Z', status = 'closed' where id = '${DVIR}'; select status from public.forge_fleet_dvirs where id = '${DVIR}'`), 'closed')
  assert.throws(() => sql(`${copied}; update public.forge_fleet_dvirs set submitted_via = 'paper' where id = '${DVIR}'`), /submitted_via/)
  // 5. A person the copy makes a company driver gets a bare roster entry from 2.0's personnel trigger; the copy's entry
  //    (in the same transaction) takes it over: its id, 1.0's details and dates. (An entry 2.0 had before the run is
  //    older than now(), so it isn't taken over; the copy merges into it instead.)
  const flagged = `(select id from public.forge_personnel where organization_id = '${ORG}' and not is_company_driver and not exists (select 1 from public.forge_dot_company_drivers d where d.personnel_id = forge_personnel.id) order by created_at limit 1)`
  const takeOver = person => `
    insert into public.forge_dot_company_drivers (id, organization_id, personnel_id, driver_name, status, insurance_effective_on, created_at)
    values ('${DRIVER}', '${ORG}', ${person}, 'Copied Name', 'on_insurance', null, '2024-01-05T12:00Z')
    on conflict (organization_id, personnel_id) where personnel_id is not null do update set id = excluded.id, driver_name = excluded.driver_name, status = excluded.status, insurance_effective_on = excluded.insurance_effective_on, created_at = excluded.created_at
    where public.forge_dot_company_drivers.created_at = now();
    update public.forge_dot_company_drivers set insurance_effective_on = null where id = '${DRIVER}'`

  assert.equal(
    sql(`create temp table p37 as select ${flagged} as id; update public.forge_personnel set is_company_driver = true where id = (select id from p37);
      ${takeOver('(select id from p37)')};
      select concat_ws('|', count(*), max(id::text), max(driver_name), max(status), count(insurance_effective_on), max(created_at at time zone 'UTC')) from public.forge_dot_company_drivers where personnel_id = (select id from p37)`),
    `1|${DRIVER}|Copied Name|on_insurance|0|2024-01-05 12:00:00`
  )
  console.log('port-s37b drivers and DVIRs copy: all checks passed')
}

main()
