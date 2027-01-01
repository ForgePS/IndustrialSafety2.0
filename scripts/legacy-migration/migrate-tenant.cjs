#!/usr/bin/env node
/**
 * Consolidation phase 4: copy one company's records from Forge 1.0 into its 2.0 company.
 * See docs/DATA_MIGRATION_1X.md for the whole procedure.
 *
 *   node --experimental-strip-types scripts/legacy-migration/migrate-tenant.cjs <command> --tenant <1.0 tenant id> --org <2.0 organization id> [options]
 *
 * Commands
 *   inventory  Count the company's 1.0 records and write a draft mapping file to review (sites, OSHA divisions, roles).
 *   plan       Work out what would be copied, without writing anything: a report and the SQL that apply would run.
 *   apply      Plan, then run the SQL in one transaction. Running it again copies only what isn't copied yet, and brings
 *              1.0 edits into the records it copied before (people, departments, incidents, OSHA cases, forms, training
 *              and LOTO procedures; see "Catching up changed records" in the doc).
 *   rehearse   As apply, but the transaction is rolled back at the end: every statement runs against the real 2.0
 *              database (deferred constraints included) and nothing is kept. Uploads no photos, records no run.
 *   verify     Check that nothing is left to copy or bring up to date, every copied record is still there, and nothing
 *              else changed in 1.0 since.
 *   switch     Record a module as moved to 2.0 (--module), after a successful verify.
 *
 * Options
 *   --map <file>        The reviewed mapping file (plan, apply, verify). Default: <out>/<tenant>-map.json
 *   --out <dir>         Where reports, SQL and the draft mapping go. Default: .legacy-migration/ (git-ignored)
 *                       Both may be s3://bucket/prefix/ locations (an ECS task's own disk doesn't outlive it).
 *   --operator <name>   Who is running it, recorded on each run (apply, verify, switch).
 *   --module <name>     For switch: structure, users, personnel, incidents, osha, corrective_actions, forms, supplies, training, equipment, loto, scan, discipline, sanitation, printing, calendar, workers_comp, inspections, observations, jsas, fleet, dot, documents, emergency_alerts, messaging, help_desk or tasks.
 *   --accept-changed yes  For verify: accept records changed in 1.0 since they were copied (after bringing the changes across).
 *   --source-db <name>  Local only: the 1.0 database inside the local Supabase container (e.g. forge1x_source).
 *   --evidence-store <location>  Where apply uploads photos 1.0 kept inside records (FORGE_2X_EVIDENCE_STORE; on Aurora
 *                       2.0's FORGE_S3_BUCKET / FORGE_S3_KEY_PREFIX): s3://bucket/prefix, supabase or a folder
 *                       (evidence-store.cjs). Record photos go to 2.0's forge-evidence storage, LOTO photos to its
 *                       forge-loto storage, signatures on workers' comp forms to its forge-wc-forms storage. Verify checks the uploads are there when one is set.
 *
 * Connections (scripts/aurora/connection.cjs; both through psql, and 1.0 is only ever read):
 *   1.0  FORGE_1X_DATABASE_URL or FORGE_1X_DATABASE_SECRET_ARN (Secrets Manager); locally, --source-db.
 *   2.0  FORGE_2X_DATABASE_URL or FORGE_2X_DATABASE_SECRET_ARN (SUPABASE_DB_URL is still read); locally, the
 *        Supabase container when none is set. <prefix>_HOST / _PORT / _NAME / _SSLMODE fill in what a secret leaves out.
 *   FORGE_2X_LAYOUT     Where 2.0's tables are: supabase (default; public.* and auth.users) or aurora (forge2.* and
 *                       forge2_auth.users, inside 1.0's Aurora, integration/aurora/00_platform_shim.sql).
 *   FORGE_2X_DATABASE_ROLE  Optional role to act as on the 2.0 connection (set role), for a login that is a member of it.
 * As an ECS one-off task on Aurora, see "Running it on Aurora" in docs/DATA_MIGRATION_1X.md.
 */
const fs = require('fs')
const os = require('os')
const path = require('path')
const crypto = require('crypto')
const { execFileSync } = require('child_process')

const { openDockerPsql } = require('./dockerPsqlSession.cjs')

const { LAYOUTS, layoutNamed, toLayout, resolveConnection, describe, pgOptions, runPsql } = require('../aurora/connection.cjs')
const files = require('../aurora/files.cjs')
const { openEvidenceStore } = require('./evidence-store.cjs')
const { openCatchUp, sameValue, checkCatchUp } = require('./catch-up.cjs')

const map = require('./forge1xMap.ts')
// The same mapping 2.0's own forms import uses (Forms → Import from 1.0), so a form means the same either way.
const formRules = require('../../apps/web/src/lib/forgeFormImportRules.ts')
const formSchema = require('../../apps/web/src/lib/forgeFormRules.ts')
// 2.0's own count of days away and restricted, to compare with the days 1.0 had typed in.
const wcRules = require('../../apps/web/src/lib/forgeWorkersCompRules.ts')

const MODULES = ['structure', 'users', 'personnel', 'incidents', 'osha', 'corrective_actions', 'forms', 'supplies', 'training', 'equipment', 'loto', 'scan', 'discipline', 'sanitation', 'printing', 'calendar', 'workers_comp', 'inspections', 'observations', 'jsas', 'fleet', 'dot', 'documents', 'emergency_alerts', 'messaging', 'help_desk', 'tasks', 'forklifts', 'cranes', 'machines', 'hot_work', 'confined_space', 'heights', 'electrical', 'chemicals', 'warehouse', 'manufacturing', 'contractors', 'process_safety', 'environmental', 'emergency_response']

/**
 * Counted apart in reports. Files belong to the incidents module when it's switched, photos (kept inside 1.0's
 * corrective actions and form answers) to corrective_actions and forms, certificates (on training records) and
 * training_people (people 1.0 knows only from training records, added to 2.0 as inactive personnel) and
 * training_content (versions, sections, questions, materials, folders, groups and their members) and
 * training_activity (quiz attempts, learners' progress and kiosk links) to training.
 */
const COUNTED = [...MODULES, 'files', 'photos', 'certificates', 'training_people', 'training_content', 'training_activity', 'text_consents', 'signatures']

/** 1.0's document storage, which 2.0 keeps: files are recorded in 2.0 where 1.0 stored them (see storage.ts). */
const LEGACY_DOCUMENTS_BUCKET = 'forge-1x-documents'
/** The kinds 2.0 numbers sanitation records with (forge_sanitation_next_number); its counters move past copied numbers. */
const SANITATION_NUMBER_KINDS = ['SAN', 'FND', 'DUST', 'CLN', 'CAIR', 'SPL', 'CON', 'EM']
const DB_CONTAINER = process.env.FORGE_DB_CONTAINER || 'supabase_db_forge-industrial-safety-2-0'
// The keys 1.0 reads a form's subject person from (platform-api industrial/form-subject.ts).
const SUBJECT_PERSONNEL_ID_KEYS = ['personnelId', 'personnel_id', 'employeeId', 'employee_id', 'workerId', 'worker_id']
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

// ---------------------------------------------------------------------------
// Arguments and connections
// ---------------------------------------------------------------------------

const parseArgs = argv => {
  const [command, ...rest] = argv
  const options = {}

  for (let index = 0; index < rest.length; index += 1) {
    const key = rest[index].replace(/^--/, '')

    options[key] = rest[index + 1]
    index += 1
  }

  return { command, options }
}

/**
 * psql for one side. With a `connection` (a URL or a Secrets Manager secret, resolved by connection.cjs) psql runs
 * against it, with `settings` (search_path, role) applied to the session; without one, inside the local Supabase
 * container, optionally in another database there (--source-db).
 */
const psqlRunner = ({ connection, settings, database }) => (args, input) => {
  if (connection) return runPsql(connection, args, { input, settings })

  const options = { encoding: 'utf8', input, maxBuffer: 1024 * 1024 * 1024, stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, PGOPTIONS: pgOptions(settings, process.env.PGOPTIONS) } }

  return execFileSync('docker', ['exec', '-i', '-e', 'PGOPTIONS', DB_CONTAINER, 'psql', '-X', '-U', 'postgres', ...(database ? ['-d', database] : []), ...args], options)
}

/**
 * Queries and scripts against one side. The SQL is written for Supabase's layout (public.x, auth.users); on another
 * layout its schema-qualified names are rewritten (string literals, which hold the copied data, never are) and
 * unqualified names resolve through the session's search_path.
 */
const connect = (runner, layout = LAYOUTS.supabase, read = null) => ({
  layout,
  /** Rows of a query as objects (json_agg). */
  rows: sql => {
    const query = `select coalesce(json_agg(x), '[]'::json) from (${toLayout(sql, layout)}) x`

    return JSON.parse((read ? read(query) : runner(['-At', '-v', 'ON_ERROR_STOP=1', '-c', query])).trim() || '[]')
  },
  /** A script on stdin, stopping at the first error. */
  run: sql => runner(['-q', '-v', 'ON_ERROR_STOP=1', '-f', '-'], toLayout(sql, layout))
})

/** Both sides, from the environment (see the header). */
const openConnections = async ({ tenantId, sourceDatabase, env = process.env }) => {
  const layout = layoutNamed(env.FORGE_2X_LAYOUT)
  const source = await resolveConnection('FORGE_1X_DATABASE', { env })
  const target = await resolveConnection('FORGE_2X_DATABASE', { env, fallbackUrlVars: ['SUPABASE_DB_URL'] })

  if (!source && !sourceDatabase) throw new Error('Set FORGE_1X_DATABASE_URL or FORGE_1X_DATABASE_SECRET_ARN (or --source-db for a local copy).')
  if (!target && layout !== LAYOUTS.supabase) throw new Error(`The ${layout.name} layout needs FORGE_2X_DATABASE_URL or FORGE_2X_DATABASE_SECRET_ARN.`)

  // 1.0 forces row level security on its tables, scoped by app.current_tenant_id, and on Aurora no login is a true
  // superuser. Reading as the company being copied lets a plain read-only login see exactly that company. 1.0's printer
  // groups, routing rules and print supplies (its migrations 0097 and 0098) check app.tenant_id instead, so both name it.
  // 1.0 also hides medical visits and HIPAA forms unless a session asks for them: without that, they'd be left out
  // with nothing said.
  const sourceSettings = { 'app.current_tenant_id': tenantId, 'app.tenant_id': tenantId, 'app.industrial_wc_medical_access': 'on' }
  const targetSettings = { search_path: layout.searchPath, role: env.FORGE_2X_DATABASE_ROLE }
  // psql in a container (local Supabase, or FORGE_PSQL_DOCKER in tests) is read through one session instead of a
  // `docker exec` for each query. psql on this machine, as in production, runs once per query.
  const reader = (connection, settings, database) => {
    if (connection && !env.FORGE_PSQL_DOCKER) return null
    const url = connection && { url: connection.url, password: connection.password }

    return openDockerPsql({ container: connection ? env.FORGE_PSQL_DOCKER : DB_CONTAINER, database, connection: url, pgOptions: pgOptions(settings, process.env.PGOPTIONS) })
  }
  const sourceDb = connect(psqlRunner({ connection: source, database: sourceDatabase, settings: sourceSettings }), undefined, reader(source, sourceSettings, sourceDatabase))
  const targetDb = connect(psqlRunner({ connection: target, settings: targetSettings }), layout, reader(target, targetSettings))
  const [shape] = targetDb.rows(`select to_regclass('${layout.schema}.organizations') is not null as ok, to_regclass('${layout.authSchema}.users') is not null as users`)

  if (!shape.ok || !shape.users) {
    throw new Error(`The 2.0 database has no ${layout.schema}.organizations or ${layout.authSchema}.users: is FORGE_2X_LAYOUT (${layout.name}) right, and are 2.0's migrations applied?`)
  }

  return {
    sourceDb,
    targetDb,
    describe: `1.0 ${source ? describe(source) : `local database ${sourceDatabase}`}; 2.0 ${target ? describe(target) : 'local Supabase'} (${layout.name} layout)`
  }
}

// ---------------------------------------------------------------------------
// SQL text
// ---------------------------------------------------------------------------

const raw = sql => ({ sql })

const lit = value => {
  if (value === null || value === undefined) return 'null'
  if (value && typeof value === 'object' && 'sql' in value) return value.sql
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : 'null'
  if (typeof value === 'boolean') return value ? 'true' : 'false'
  if (typeof value === 'object') return `${lit(JSON.stringify(value))}::jsonb`

  return `'${String(value).replace(/\u0000/g, '').replace(/'/g, "''")}'`
}

const insert = (table, row, suffix = '') => {
  const keys = Object.keys(row)

  return `insert into ${table} (${keys.join(', ')}) values (${keys.map(key => lit(row[key])).join(', ')})${suffix};`
}

// ---------------------------------------------------------------------------
// Reading 1.0
// ---------------------------------------------------------------------------

const loadSource = (db, tenantId) => {
  const t = lit(tenantId)
  const [tenant] = db.rows(`select id, tenant_key, slug, display_name, legal_name, timezone from tenants where id = ${t}`)

  if (!tenant) throw new Error(`No 1.0 company with id ${tenantId}.`)

  const settings = Object.fromEntries(
    db.rows(`select setting_key, value_json from tenant_settings where tenant_id = ${t} and namespace = 'industrial' and setting_key in ('personnel.divisions', 'osha.form300A.divisions', 'workers_comp.weekly_status')`).map(row => [row.setting_key, row.value_json])
  )

  const incidents = db.rows(`select * from industrial_incidents where tenant_id = ${t} order by created_at, id`)
  const correctiveActions = db.rows(`select * from industrial_corrective_actions where tenant_id = ${t} order by created_at, id`)
  const formSubmissions = db.rows(`select * from industrial_form_submissions where tenant_id = ${t} order by created_at, id`)
  const training = loadTrainingSource(db, t)
  // 1.0's training kiosk is on unless its setting says otherwise.
  const [kioskSetting] = db.rows(`select value_json from tenant_settings where tenant_id = ${t} and namespace = 'industrial.training' and setting_key = 'portal'`)
  // Safety Supplies (port slice 28d), when this 1.0 has the module.
  const supplies = loadSupplySource(db, t)
  // Disciplinary actions on personnel files (port slice 29), when this 1.0 has them.
  const [hasDiscipline] = db.rows("select to_regclass('public.industrial_personnel_disciplinary_actions') is not null as ok")
  const disciplinaryActions = hasDiscipline?.ok ? db.rows(`select * from industrial_personnel_disciplinary_actions where tenant_id = ${t} order by action_date, created_at, id`) : []
  // Sanitation (port slice 30), when this 1.0 has it.
  const sanitation = loadSanitationSource(db, t)
  // Calendar categories, events and reminders (port slice 31), when this 1.0 has them.
  const calendar = loadCalendarSource(db, t)
  // Fleet company drivers (port slice 37b): their MVR reports, consents and license copies are stored documents.
  const fleetDrivers = db.rows(`select to_jsonb(x) as row from industrial_fleet_drivers x where tenant_id = ${t} and coalesce(source_system, '') <> 'FORGE_DEMO' order by created_at, id`).map(item => item.row)

  // DOT records (port slices 37b and 38), one table in 1.0: DVIRs belong to fleet, the rest to dot.
  const dotRows = db.rows(`select to_jsonb(x) as row from industrial_dot_compliance_records x where tenant_id = ${t} and coalesce(source_system, '') <> 'FORGE_DEMO' order by created_at, id`).map(item => item.row)
  const isDvir = row => map.isDvirRecord(row) || map.isDvirFromInspection(row)
  const dotRecords = dotRows.filter(row => !isDvir(row))

  // Document Control (port slice 40), and the documents 1.0 linked to equipment.
  const controlled = loadDocumentSource(db, t)
  // Emergency alerts (port slice 41), when this 1.0 has them.
  const emergency = loadAlertSource(db, t)
  // Conversations (port slice 42), with the names of people in them who aren't the company's users.
  const messaging = loadMessagingSource(db, t)
  // Help Desk tickets (port slice 48), with the emails of the Forge staff who worked them.
  const helpDesk = loadHelpDeskSource(db, t)

  // Stored files records point at: incident attachments, training certificates, and photos kept as a document or a
  // storage key inside corrective actions, form answers and supply inspections (looked up for their size and state).
  const photos = [
    ...correctiveActions.flatMap(row => map.capaPhotoLists(map.unwrapPayload(row.source_payload)).flatMap(list => list.values)),
    ...formSubmissions.flatMap(photoCandidates),
    ...supplies.supplyInspections.flatMap(map.supplyInspectionPhotos),
    ...sanitationPhotoValues(sanitation)
  ].map(map.readInlinePhoto)
  const documentIds = [
    ...new Set([
      ...incidents.flatMap(row => map.incidentFiles(row).files.map(file => file.documentId)),
      ...training.trainingRecords.flatMap(row => map.trainingCertificates(map.unwrapPayload(row.source_payload)).map(file => file.documentId)),
      ...training.trainingMaterials.filter(row => !row.archived_at).map(row => row.document_id),
      ...photos.filter(photo => photo.kind === 'document').map(photo => photo.documentId),
      ...disciplinaryActions.flatMap(row => map.disciplineAttachments(row).map(file => file.documentId)),
      ...fleetDrivers.flatMap(row => map.companyDriverFiles(map.unwrapPayload(row.source_payload)).map(file => file.documentId).filter(Boolean)),
      ...messaging.messagingAttachments.map(row => row.document_id).filter(Boolean),
      ...helpDesk.helpAttachments.filter(row => !row.deleted_at).map(row => row.document_id),
      ...controlled.companyDocuments.filter(row => !row.archived_at).map(row => row.document_id),
      ...dotRecords.filter(row => map.dotKind(row) === 'dqf').flatMap(row => map.dqfFiles(row).map(file => file.documentId).filter(Boolean))
    ])
  ]
  // Driver files 1.0 only links to in Firebase: 1.0's import may have recorded the stored one.
  const firebaseKeys = [
    ...fleetDrivers.flatMap(row => map.companyDriverFiles(map.unwrapPayload(row.source_payload))),
    ...dotRecords.filter(row => map.dotKind(row) === 'dqf').flatMap(row => map.dqfFiles(row))
  ].flatMap(file => map.firebaseFile(file.url, tenantId)?.key || [])
  const objectKeys = [...new Set([...photos.filter(photo => photo.kind === 'object').map(photo => photo.objectKey), ...firebaseKeys])]
  const documents = [
    ...inBatches(documentIds, ids => db.rows(`select * from forge_documents where tenant_id = ${t} and id in (${ids.map(lit).join(', ')})`)),
    ...inBatches(objectKeys, keys => db.rows(`select * from forge_documents where tenant_id = ${t} and object_key in (${keys.map(lit).join(', ')})`))
  ]

  return {
    tenant,
    settings,
    // Files on titled records and lockouts (port slice 47): looked up as each record is read.
    storedDocuments: (ids, keys) => [
      ...inBatches(ids, list => db.rows(`select * from forge_documents where tenant_id = ${t} and id in (${list.map(lit).join(', ')})`)),
      ...inBatches(keys, list => db.rows(`select * from forge_documents where tenant_id = ${t} and object_key in (${list.map(lit).join(', ')})`))
    ],
    // 1.0's attachments table (port slice 47), without the photos kept inside it.
    attachments: db.rows("select to_regclass('public.industrial_attachments') is not null as ok")[0]?.ok
      ? db.rows(`select to_jsonb(x) || jsonb_build_object('source_payload', case when jsonb_typeof(x.source_payload) = 'object' then x.source_payload - 'dataUrl' else x.source_payload end) as row from industrial_attachments x where tenant_id = ${t} order by created_at, id`).map(item => item.row)
      : [],
    sites: db.rows(`select * from industrial_sites where tenant_id = ${t} order by created_at, id`),
    departments: db.rows(`select * from industrial_departments where tenant_id = ${t} order by created_at, id`),
    positions: db.rows(`select * from industrial_positions where tenant_id = ${t} order by created_at, id`),
    employmentTypes: db.rows(`select id, name from industrial_employment_types where tenant_id = ${t}`),
    personnel: db.rows(`select * from industrial_personnel where tenant_id = ${t} order by created_at, id`),
    // Signed emergency text consents, when this 1.0 keeps them.
    smsConsents: db.rows("select to_regclass('public.industrial_personnel_sms_consents') is not null as ok")[0]?.ok
      ? db.rows(`select * from industrial_personnel_sms_consents where tenant_id = ${t} order by created_at, id`)
      : [],
    incidents,
    // The stored files above (1.0 serves only those that belong to the company).
    documents: [...new Map(documents.map(row => [row.id, row])).values()],
    oshaCases: db.rows(`select * from industrial_osha_cases where tenant_id = ${t} order by created_at, id`),
    correctiveActions,
    formDefinitions: db.rows(`select * from industrial_form_definitions where tenant_id = ${t} order by created_at, id`),
    formSubmissions,
    ...training,
    ...controlled,
    ...emergency,
    ...messaging,
    ...helpDesk,
    trainingKioskOn: map.unwrapPayload(kioskSetting?.value_json).portalEnabled !== false,
    ...supplies,
    // Equipment, when this 1.0 has it.
    ...loadEquipmentSource(db, t),
    // LOTO procedures, when this 1.0 has them.
    ...loadLotoSource(db, t),
    // Scan: QR links, their scan log and audit events, and where what they point at is.
    ...loadScanSource(db, t),
    disciplinaryActions,
    ...sanitation,
    // Labels & Printing, when this 1.0 has it.
    ...loadPrintingSource(db, t),
    ...calendar,
    // Tasks (port slice 43), when this 1.0 has them.
    ...loadTaskSource(db, t),
    // Forklift, crane and machine safety records (port slice 44), when this 1.0 has them.
    ...loadRecordSource(db, t),
    // Workers' comp (port slice 34), when this 1.0 has it.
    ...loadWorkersCompSource(db, t),
    // Inspections (port slice 35a): the company's inspections and its own templates (one table in 1.0), and the EHS audit
    // templates it can see. Demo rows aren't copied.
    inspections: db.rows(`select to_jsonb(x) as row from industrial_inspections x where tenant_id = ${t} and source_system <> 'FORGE_DEMO' order by created_at, id`).map(item => item.row),
    // Observations and the risk register (port slice 35b): one table in 1.0. Demo rows aren't copied.
    observations: db.rows(`select to_jsonb(x) as row from industrial_observations x where tenant_id = ${t} and source_system <> 'FORGE_DEMO' order by created_at, id`).map(item => item.row),
    // JSAs (port slice 35c). Demo rows aren't copied.
    jsas: db.rows(`select to_jsonb(x) as row from industrial_jsas x where tenant_id = ${t} and source_system <> 'FORGE_DEMO' order by created_at, id`).map(item => item.row),
    // Fleet (port slice 37a): vehicles (demo rows aren't copied), their meter readings, driver assignments, maintenance
    // and documents. A document's file is in its payload.
    fleetVehicles: db.rows(`select to_jsonb(x) as row from industrial_fleet_vehicles x where tenant_id = ${t} and source_system <> 'FORGE_DEMO' order by created_at, id`).map(item => item.row),
    fleetMileage: db.rows(`select to_jsonb(x) as row from industrial_fleet_mileage_history x where tenant_id = ${t} order by recorded_at, id`).map(item => item.row),
    fleetEngineHours: db.rows(`select to_jsonb(x) as row from industrial_fleet_engine_hours_history x where tenant_id = ${t} order by recorded_at, id`).map(item => item.row),
    fleetAssignments: db.rows(`select to_jsonb(x) as row from industrial_fleet_assignment_history x where tenant_id = ${t} order by effective_at, id`).map(item => item.row),
    fleetMaintenance: db.rows(`select to_jsonb(x) as row from industrial_fleet_maintenance x where tenant_id = ${t} and source_system <> 'FORGE_DEMO' order by created_at, id`).map(item => item.row),
    fleetDocuments: db.rows(`select to_jsonb(x) as row from industrial_fleet_documents x where tenant_id = ${t} and source_system <> 'FORGE_DEMO' order by created_at, id`).map(item => item.row),
    // Fleet (port slice 37b): company drivers, the one row of driver settings, and DVIRs (DOT records 1.0 marks as DVIRs,
    // and the ones its import made from inspections, which are left to the inspection).
    fleetDrivers,
    fleetDriverSettings: db.rows(`select to_jsonb(x) as row from industrial_fleet_driver_settings x where tenant_id = ${t} and archived_at is null order by updated_at desc, id limit 1`).map(item => item.row)[0] || null,
    dvirs: dotRows.filter(isDvir),
    dotRecords,
    ehsTemplates: db.rows(`select to_jsonb(x) as row from platform_ehs_audit_templates x where tenant_id = ${t} or (tenant_id is null and ownership_scope = 'PLATFORM_GLOBAL') order by created_at, id`).map(item => item.row),
    users: db.rows(`
      select u.id, u.primary_email::text as email, coalesce(nullif(p.display_name, ''), u.username, u.primary_email::text) as name,
             u.status as user_status, m.status as membership_status, m.updated_at, ai.provider_subject as subject,
             coalesce((select json_agg(distinct r.code) from membership_role_assignments a join roles r on r.id = a.role_id
                       where a.membership_id = m.id and a.revoked_at is null and coalesce(a.status, 'ACTIVE') = 'ACTIVE'), '[]'::json) as roles
      from user_tenant_memberships m
      join users u on u.id = m.user_id
      left join persons p on p.id = u.person_id
      left join lateral (select provider_subject from authentication_identities i
                         where i.user_id = u.id and i.provider = 'COGNITO' order by i.last_authenticated_at desc nulls last limit 1) ai on true
      where m.tenant_id = ${t}
      order by m.created_at, u.id`)
  }
}

/** Lists of a few thousand ids at a time, so one query never grows without bound. */
const inBatches = (values, query, size = 2000) => {
  const rows = []

  for (let index = 0; index < values.length; index += size) rows.push(...query(values.slice(index, index + size)))

  return rows
}

/** Every array in a submission's answers and payload (and the payload's answer records): where photo answers are. */
const photoCandidates = row => {
  const payload = map.unwrapPayload(row.source_payload)
  const bags = [map.unwrapPayload(row.answers), payload, ...['answers', 'responses', 'fields', 'data'].map(key => map.record(payload[key])).filter(Boolean)]

  return bags.flatMap(bag => Object.values(bag).flatMap(value => (Array.isArray(value) ? value : [value])).filter(value => map.record(value) || typeof value === 'string'))
}

/**
 * Training, when this 1.0 has it: training records (one completed course each), and the LMS's courses, assignments
 * with their assignees, graded completions, course content (versions, sections, questions, materials), groups, quiz
 * attempts, progress with its acknowledgements, and kiosk links.
 */
const TRAINING_SOURCE = {
  trainingRecords: 'industrial_training_records',
  trainingCourses: 'industrial_training_sources',
  trainingAssignments: 'industrial_training_assignments',
  trainingAssignees: 'industrial_training_assignment_assignees',
  trainingCompletions: 'industrial_training_completions',
  trainingVersions: 'industrial_training_course_versions',
  trainingSections: 'industrial_training_course_sections',
  trainingQuestions: 'industrial_training_questions',
  trainingAttempts: 'industrial_training_attempts',
  trainingMaterials: 'industrial_training_materials',
  trainingFolders: 'industrial_training_source_folders',
  trainingGroups: 'industrial_training_groups',
  trainingGroupMembers: 'industrial_training_group_members',
  trainingCourseGroups: 'industrial_training_source_groups',
  trainingProgress: 'industrial_training_progress',
  trainingAcknowledgements: 'industrial_training_acknowledgements',
  trainingAccessLinks: 'industrial_training_access_links'
}

const loadTrainingSource = (db, t) =>
  Object.fromEntries(
    Object.entries(TRAINING_SOURCE).map(([key, table]) => {
      const [present] = db.rows(`select to_regclass('public.${table}') is not null as ok`)

      return [key, present?.ok ? db.rows(`select * from ${table} where tenant_id = ${t} order by created_at, id`) : []]
    })
  )

const SUPPLY_SOURCE = {
  supplyCategories: 'industrial_supply_categories',
  supplyRooms: 'industrial_supply_locations',
  supplyItems: 'industrial_supply_items',
  supplyVariants: 'industrial_supply_item_variants',
  supplyVendors: 'industrial_supply_vendors',
  supplyStock: 'industrial_supply_location_inventory',
  supplyLots: 'industrial_supply_lots',
  supplyUnits: 'industrial_supply_serials',
  supplyAssignments: 'industrial_supply_employee_assignments',
  supplyTransactions: 'industrial_supply_transactions',
  supplyTransfers: 'industrial_supply_transfers',
  supplySettings: 'industrial_supply_settings',
  supplyRequests: 'industrial_supply_requests',
  supplyRequestLines: 'industrial_supply_request_items',
  supplyRequestEvents: 'industrial_supply_request_events',
  supplyPurchaseOrders: 'industrial_supply_purchase_orders',
  supplyPurchaseOrderLines: 'industrial_supply_purchase_order_items',
  supplyReceipts: 'industrial_supply_receipts',
  supplyCounts: 'industrial_supply_counts',
  supplyCountLines: 'industrial_supply_count_items',
  supplyKits: 'industrial_supply_kits',
  supplyKitLines: 'industrial_supply_kit_items',
  supplyInspections: 'industrial_supply_inspections',
  supplyAuditLog: 'industrial_supply_audit_log',
  // 1.0 has these tables but nothing in it fills them: any rows found are reported, not copied.
  supplyRecalls: 'industrial_supply_recall_events',
  supplyPurchaseRequests: 'industrial_supply_purchase_requests',
  supplyVendorItems: 'industrial_supply_vendor_items',
  supplyReorderRules: 'industrial_supply_reorder_rules'
}

const loadSupplySource = (db, t) => {
  const tables = Object.values(SUPPLY_SOURCE)
  const present = new Set(db.rows(`select t from unnest(array[${tables.map(lit).join(', ')}]) t where to_regclass('public.' || t) is not null`).map(row => row.t))

  // The signatures on 1.0 transactions are images: read apart (they go on the 2.0 issue), not into every copy of the row.
  const columns = table => (table === 'industrial_supply_transactions' ? 'to_jsonb(x) - \'recipient_signature_data_url\' as row' : 'to_jsonb(x) as row')
  const rows = Object.fromEntries(
    Object.entries(SUPPLY_SOURCE).map(([key, table]) => [key, present.has(table) ? db.rows(`select ${columns(table)} from ${table} x where tenant_id = ${t} order by created_at, id`).map(item => item.row) : []])
  )
  const [signed] = db.rows(
    "select count(*) > 0 as ok from information_schema.columns where table_schema = 'public' and table_name = 'industrial_supply_transactions' and column_name = 'recipient_signature_data_url'"
  )

  rows.supplySignatures = new Map(
    signed?.ok ? db.rows(`select id, recipient_signature_data_url as url from industrial_supply_transactions where tenant_id = ${t} and recipient_signature_data_url is not null`).map(row => [row.id, row.url]) : []
  )

  return rows
}

/**
 * Sanitation (port slice 30), when this 1.0 has it: every industrial_sanitation_* table but its number counters and
 * screen settings, and 1.0's built-in checklists (no company), which inspections may have used.
 */
const SANITATION_SOURCE = {
  sanProfiles: 'industrial_sanitation_facility_profiles',
  sanZones: 'industrial_sanitation_zones',
  sanAreas: 'industrial_sanitation_locations',
  sanTemplates: 'industrial_sanitation_templates',
  sanInspections: 'industrial_sanitation_inspections',
  sanDust: 'industrial_sanitation_dust_measurements',
  sanFindings: 'industrial_sanitation_findings',
  sanChemicals: 'industrial_sanitation_chemicals',
  sanSchedules: 'industrial_sanitation_master_schedule',
  sanTasks: 'industrial_sanitation_cleaning_tasks',
  sanVerifications: 'industrial_sanitation_verifications',
  sanSpills: 'industrial_sanitation_spills',
  sanPestDevices: 'industrial_sanitation_pest_devices',
  sanPestChecks: 'industrial_sanitation_pest_findings',
  sanSamples: 'industrial_sanitation_environmental_samples',
  sanAir: 'industrial_sanitation_compressed_air_requests',
  sanConcerns: 'industrial_sanitation_concern_reports'
}

const SANITATION_ORDER = { industrial_sanitation_dust_measurements: 'coalesce(measured_at, created_at), created_at, id' }

const loadSanitationSource = (db, t) => {
  const tables = Object.values(SANITATION_SOURCE)
  const present = new Set(db.rows(`select t from unnest(array[${tables.map(lit).join(', ')}]) t where to_regclass('public.' || t) is not null`).map(row => row.t))
  const rows = Object.fromEntries(
    Object.entries(SANITATION_SOURCE).map(([key, table]) => [
      key,
      present.has(table) ? db.rows(`select to_jsonb(x) as row from ${table} x where tenant_id = ${t} order by ${SANITATION_ORDER[table] || 'created_at, id'}`).map(item => item.row) : []
    ])
  )

  rows.sanBuiltinTemplates = present.has('industrial_sanitation_templates') ? db.rows('select to_jsonb(x) as row from industrial_sanitation_templates x where tenant_id is null order by created_at, id').map(item => item.row) : []

  return rows
}

/** Calendar (port slice 31): 1.0's categories, events and reminders. */
const CALENDAR_SOURCE = { calCategories: 'industrial_calendar_categories', calEvents: 'industrial_calendar_events', calReminders: 'industrial_reminders' }

const loadCalendarSource = (db, t) => {
  const tables = Object.values(CALENDAR_SOURCE)
  const present = new Set(db.rows(`select t from unnest(array[${tables.map(lit).join(', ')}]) t where to_regclass('public.' || t) is not null`).map(row => row.t))

  return Object.fromEntries(
    Object.entries(CALENDAR_SOURCE).map(([key, table]) => [key, present.has(table) ? db.rows(`select to_jsonb(x) as row from ${table} x where tenant_id = ${t} order by created_at, id`).map(item => item.row) : []])
  )
}

/** Tasks, with their subtasks, checklists and history (port slice 43). */
const TASK_SOURCE = { tasks: 'industrial_tasks', taskSubtasks: 'industrial_task_subtasks', taskChecklist: 'industrial_task_checklist_items', taskActivity: 'industrial_task_activity' }

/** Forklift, crane and machine safety records (port slice 44), by the 2.0 module that shows them. */
const RECORD_SOURCE = {
  forklifts: 'industrial_forklift_records',
  cranes: 'industrial_cranes_rigging_records',
  machines: 'industrial_machine_safety_records',
  hot_work: 'industrial_hot_work_records',
  confined_space: 'industrial_confined_space_records',
  heights: 'industrial_working_at_heights_records',
  electrical: 'industrial_electrical_safety_records',
  chemicals: 'industrial_chemical_safety_records',
  warehouse: 'industrial_warehouse_safety_records',
  manufacturing: 'industrial_manufacturing_safety_records',
  contractors: 'industrial_contractor_safety_records',
  process_safety: 'industrial_process_safety_records',
  environmental: 'industrial_environmental_safety_records',
  emergency_response: 'industrial_emergency_response_records'
}

const loadRecordSource = (db, t) => {
  const tables = Object.values(RECORD_SOURCE)
  const present = new Set(db.rows(`select t from unnest(array[${tables.map(lit).join(', ')}]) t where to_regclass('public.' || t) is not null`).map(row => row.t))

  return Object.fromEntries(
    Object.entries(RECORD_SOURCE).map(([key, table]) => [`${key}Records`, present.has(table) ? db.rows(`select to_jsonb(x) as row from ${table} x where tenant_id = ${t} order by created_at, id`).map(item => item.row) : []])
  )
}

const loadTaskSource = (db, t) => {
  const tables = Object.values(TASK_SOURCE)
  const present = new Set(db.rows(`select t from unnest(array[${tables.map(lit).join(', ')}]) t where to_regclass('public.' || t) is not null`).map(row => row.t))

  return Object.fromEntries(
    Object.entries(TASK_SOURCE).map(([key, table]) => [key, present.has(table) ? db.rows(`select to_jsonb(x) as row from ${table} x where tenant_id = ${t} order by created_at, id`).map(item => item.row) : []])
  )
}

/** Document Control (port slice 40), 1.0's company setup uploads, and the documents linked to equipment. */
const DOCUMENT_SOURCE = {
  documentFolders: 'platform_document_folders',
  controlledDocuments: 'platform_documents',
  documentVersions: 'platform_document_versions',
  documentDistributions: 'platform_document_distributions',
  documentRequirements: 'platform_document_ack_requirements',
  documentAcknowledgments: 'platform_document_acknowledgments',
  companyDocuments: 'platform_company_documents',
  equipmentDocumentLinks: 'industrial_equipment_document_links'
}

const loadDocumentSource = (db, t) => {
  const tables = Object.values(DOCUMENT_SOURCE)
  const present = new Set(db.rows(`select t from unnest(array[${tables.map(lit).join(', ')}]) t where to_regclass('public.' || t) is not null`).map(row => row.t))

  return {
    ...Object.fromEntries(
      Object.entries(DOCUMENT_SOURCE).map(([key, table]) => [key, present.has(table) ? db.rows(`select to_jsonb(x) as row from ${table} x where tenant_id = ${t} order by created_at, id`).map(item => item.row) : []])
    ),
    // What a document distributed to a role was for.
    documentRoles: present.size ? db.rows(`select id, code from roles where tenant_id = ${t} or tenant_id is null`) : []
  }
}

/** Conversations (port slice 42). */
const MESSAGING_SOURCE = {
  messagingThreads: 'industrial_messaging_threads',
  messagingMembers: 'industrial_messaging_thread_members',
  messagingMessages: 'industrial_messaging_messages',
  messagingAttachments: 'industrial_messaging_attachments'
}

const loadMessagingSource = (db, t) => {
  if (!db.rows(`select 1 as here where to_regclass('public.industrial_messaging_threads') is not null`).length) return { messagingUsers: [], ...Object.fromEntries(Object.keys(MESSAGING_SOURCE).map(key => [key, []])) }

  return {
    ...Object.fromEntries(Object.entries(MESSAGING_SOURCE).map(([key, table]) => [key, db.rows(`select to_jsonb(x) as row from ${table} x where tenant_id = ${t} order by created_at, id`).map(item => item.row)])),
    messagingUsers: db.rows(`select u.id, coalesce(nullif(p.display_name, ''), nullif(concat_ws(' ', p.first_name, p.last_name), ''), u.username, u.primary_email::text) as name from users u left join persons p on p.id = u.person_id where u.id in (select user_id from industrial_messaging_thread_members where tenant_id = ${t} union select sender_user_id from industrial_messaging_messages where tenant_id = ${t})`)
  }
}

/** Help Desk tickets (port slice 48), when this 1.0 has them. Tags and watchers have no id of their own. */
const HELP_SOURCE = { helpTickets: 'support_tickets', helpMessages: 'support_ticket_messages', helpEvents: 'support_ticket_events', helpAttachments: 'support_ticket_attachments' }
/** What the copy's records keep of a ticket: nothing it says, nobody's address, nothing about their device. */
const HELP_SNAPSHOT = ['id', 'ticket_number', 'product_code', 'module_code', 'request_type', 'product_area', 'category_id', 'status', 'priority', 'disposition', 'source', 'assigned_team', 'assigned_user_id', 'requester_user_id', 'location_id', 'division_id', 'related_entity_type', 'related_entity_id', 'merged_into_ticket_id', 'record_version', 'created_at', 'updated_at']

const loadHelpDeskSource = (db, t) => {
  const none = { ...Object.fromEntries(Object.keys(HELP_SOURCE).map(key => [key, []])), helpTicketTags: [], helpWatchers: [], helpPeople: [] }

  if (!db.rows(`select 1 as here where to_regclass('public.support_tickets') is not null`).length) return none

  return {
    ...Object.fromEntries(Object.entries(HELP_SOURCE).map(([key, table]) => [key, db.rows(`select to_jsonb(x) as row from ${table} x where tenant_id = ${t} order by created_at, id`).map(item => item.row)])),
    helpTicketTags: db.rows(`select x.ticket_id, x.added_by_user_id, x.created_at, g.slug, g.label from support_ticket_tags x join support_tags g on g.id = x.tag_id where x.tenant_id = ${t} order by x.created_at, g.slug`),
    helpWatchers: db.rows(`select ticket_id, user_id, added_by_user_id, created_at from support_ticket_watchers where tenant_id = ${t} order by created_at, user_id`),
    // Forge staff who worked the tickets aren't the company's users.
    helpPeople: db.rows(`select u.id, u.primary_email::text as email from users u where u.id in (
      select assigned_user_id from support_tickets where tenant_id = ${t}
      union select requester_user_id from support_tickets where tenant_id = ${t}
      union select author_user_id from support_ticket_messages where tenant_id = ${t}
      union select actor_user_id from support_ticket_events where tenant_id = ${t}
      union select uploaded_by_user_id from support_ticket_attachments where tenant_id = ${t}
      union select user_id from support_ticket_watchers where tenant_id = ${t}
      union select added_by_user_id from support_ticket_watchers where tenant_id = ${t}
      union select added_by_user_id from support_ticket_tags where tenant_id = ${t})`)
  }
}

/** Emergency alerts (port slice 41). Of the deliveries, only texts say anything the alert doesn't. */
const ALERT_SOURCE = {
  alerts: 'industrial_emergency_alerts',
  alertVersions: 'industrial_emergency_alert_versions',
  alertChannels: 'industrial_emergency_alert_channels',
  alertRecipients: 'industrial_emergency_alert_recipients',
  alertAcknowledgments: 'industrial_emergency_alert_acknowledgments',
  alertTexts: 'industrial_emergency_alert_deliveries',
  alertTemplates: 'industrial_emergency_alert_templates',
  alertGroups: 'industrial_emergency_alert_groups',
  alertGroupMembers: 'industrial_emergency_alert_group_members',
  alertFeeds: 'industrial_emergency_alert_cap_feeds',
  alertSettings: 'industrial_emergency_alert_settings'
}

const loadAlertSource = (db, t) => {
  const present = new Set(db.rows(`select t from unnest(array[${Object.values(ALERT_SOURCE).map(lit).join(', ')}]) t where to_regclass('public.' || t) is not null`).map(row => row.t))

  return Object.fromEntries(
    Object.entries(ALERT_SOURCE).map(([key, table]) => [
      key,
      present.has(table) ? db.rows(`select to_jsonb(x) as row from ${table} x where tenant_id = ${t}${key === 'alertTexts' ? " and channel = 'SMS'" : ''} order by created_at, id`).map(item => item.row) : []
    ])
  )
}

/** 1.0's attachments table (port slice 47): files of workers' comp cases, and a few nothing in 1.0 showed. */
const ATTACHMENTS = 'industrial_attachments'

/** Workers' comp (port slice 34): 1.0's carriers and cases, and what hangs off a case. */
const WORKERS_COMP_SOURCE = {
  wcCarriers: 'industrial_workers_comp_carriers',
  wcCases: 'industrial_workers_comp_cases',
  wcPeriods: 'industrial_workers_comp_work_status_periods',
  wcRestrictions: 'industrial_workers_comp_restrictions',
  wcEncounters: 'industrial_workers_comp_medical_encounters',
  wcWeekly: 'industrial_workers_comp_weekly_updates',
  wcForms: 'industrial_workers_comp_forms'
}

const loadWorkersCompSource = (db, t) => {
  const tables = Object.values(WORKERS_COMP_SOURCE)
  const present = new Set(db.rows(`select t from unnest(array[${tables.map(lit).join(', ')}]) t where to_regclass('public.' || t) is not null`).map(row => row.t))

  return Object.fromEntries(
    Object.entries(WORKERS_COMP_SOURCE).map(([key, table]) => [key, present.has(table) ? db.rows(`select to_jsonb(x) as row from ${table} x where tenant_id = ${t} order by created_at, id`).map(item => item.row) : []])
  )
}

/** Every photo a 1.0 sanitation record keeps (answers, findings, dust, cleaning, spills, pests, samples, concerns). */
const sanitationPhotoValues = source => [
  ...source.sanInspections.flatMap(row => Object.values(map.sanitationResponses(row.responses_json, [], new Map()).photos).flat()),
  ...[...source.sanFindings, ...source.sanDust, ...source.sanVerifications, ...source.sanSpills, ...source.sanPestChecks, ...source.sanConcerns].flatMap(row => map.jsonList(row.photos_json)),
  ...source.sanTasks.flatMap(row => [...map.jsonList(row.before_photos_json), ...map.jsonList(row.after_photos_json)]),
  ...source.sanSamples.flatMap(row => map.jsonList(row.attachments_json))
]

/**
 * Labels & Printing (port slice 32e), when this 1.0 has it: label templates (with their versions and fields), media,
 * bridges, printers and their profiles, printer groups, routing rules, supplies, and print history (batches, jobs and
 * their events). Bridge pairing codes aren't read: they last ten minutes.
 */
const PRINT_SOURCE = {
  printMedia: 'industrial_printer_media_profiles',
  labelTemplates: 'industrial_label_templates',
  labelVersions: 'industrial_label_template_versions',
  labelFields: 'industrial_label_template_fields',
  printBridges: 'industrial_printer_bridges',
  printers: 'industrial_printers',
  printerProfiles: 'industrial_printer_profiles',
  printerGroups: 'industrial_printer_groups',
  printerGroupMembers: 'industrial_printer_group_members',
  printRules: 'industrial_print_routing_rules',
  printSupplies: 'industrial_print_supplies',
  printBatches: 'industrial_print_batches',
  printJobs: 'industrial_print_jobs',
  printJobEvents: 'industrial_print_job_events'
}

const loadPrintingSource = (db, t) => {
  const tables = Object.values(PRINT_SOURCE)
  const present = new Set(db.rows(`select t from unnest(array[${tables.map(lit).join(', ')}]) t where to_regclass('public.' || t) is not null`).map(row => row.t))

  return Object.fromEntries(
    Object.entries(PRINT_SOURCE).map(([key, table]) => [
      key,
      present.has(table) ? db.rows(`select to_jsonb(x) as row from ${table} x where tenant_id = ${t} order by created_at, id`).map(item => item.row) : []
    ])
  )
}

/** Equipment, when this 1.0 has it: 1.0's equipment records (its links to documents come with Document Control). */
const EQUIPMENT_SOURCE = { equipment: 'industrial_equipment' }

const loadEquipmentSource = (db, t) => {
  const present = new Set(db.rows("select t from unnest(array['industrial_equipment']) t where to_regclass('public.' || t) is not null").map(row => row.t))

  return {
    equipment: present.has('industrial_equipment') ? db.rows(`select to_jsonb(x) as row from industrial_equipment x where tenant_id = ${t} order by created_at, id`).map(item => item.row) : []
  }
}

/**
 * LOTO, when this 1.0 has it: procedures and the energy sources, isolation points and steps 1.0 keeps beside them.
 * Lockouts are listed the same way, and lotoLockoutPayloads reads what they hold. Revision history is counted: 2.0 has no
 * place for it (see the notes).
 *
 * 1.0 keeps LOTO photos inline, as data URLs in each row's source_payload, and repeats a procedure's photos on its
 * child rows: one company's LOTO can run to gigabytes, past what one query returns (Postgres builds a result as one
 * string, at most 1 GB) or the copy can hold. So procedures are listed without their payload, and a procedure's whole
 * row and its child rows are read only when the plan copies it (lotoDetail), a few procedures at a time.
 */
const LOTO_SOURCE = {
  lotoProcedures: 'industrial_loto_procedures',
  lotoEnergySources: 'industrial_loto_energy_sources',
  lotoIsolationPoints: 'industrial_loto_isolation_points',
  lotoSteps: 'industrial_loto_steps'
}

const LOTO_RECORDS = ['industrial_loto_records', 'industrial_loto_procedure_revisions']

/** Lockouts whose payloads are read together: an imported one can hold photos too. */
const LOCKOUT_BATCH = 50

/** Procedures whose whole rows lotoDetail reads together (one query a table per batch). */
const LOTO_BATCH = Number(process.env.FORGE_COPY_LOTO_BATCH) || 10

const loadLotoSource = (db, t) => {
  const tables = [...Object.values(LOTO_SOURCE), ...LOTO_RECORDS]
  const present = new Set(db.rows(`select t from unnest(array[${tables.map(lit).join(', ')}]) t where to_regclass('public.' || t) is not null`).map(row => row.t))
  const rows = {
    lotoProcedures: present.has(LOTO_SOURCE.lotoProcedures)
      ? db.rows(`select to_jsonb(x) - 'source_payload' as row from ${LOTO_SOURCE.lotoProcedures} x where tenant_id = ${t} order by created_at, id`).map(item => item.row)
      : []
  }

  /**
   * lotoDetail(ids): a lookup for the procedures `ids`, in the order the plan copies them. get(id) gives the
   * procedure's whole row and its child rows ({ row, energySources, isolationPoints, steps }), reading it with the next
   * few of `ids` when it isn't held, and letting go of the batch before.
   */
  rows.lotoDetail = ids => {
    const order = ids.map(String)
    const position = new Map(order.map((id, index) => [id, index]))
    let held = new Map()

    const read = at => {
      const list = order.slice(at, at + LOTO_BATCH).map(lit).join(', ')
      const whole = table =>
        present.has(table) ? db.rows(`select to_jsonb(x) as row from ${table} x where tenant_id = ${t} and procedure_id in (${list}) order by created_at, id`).map(item => item.row) : []

      held = new Map(
        db.rows(`select to_jsonb(x) as row from ${LOTO_SOURCE.lotoProcedures} x where tenant_id = ${t} and id in (${list})`).map(item => [String(item.row.id), { row: item.row, energySources: [], isolationPoints: [], steps: [] }])
      )
      for (const [key, table] of [['energySources', LOTO_SOURCE.lotoEnergySources], ['isolationPoints', LOTO_SOURCE.lotoIsolationPoints], ['steps', LOTO_SOURCE.lotoSteps]]) {
        for (const row of whole(table)) held.get(String(row.procedure_id))?.[key].push(row)
      }
    }

    return {
      get: id => {
        const key = String(id)

        if (!held.has(key)) {
          if (!position.has(key)) throw new Error(`LOTO procedure ${key} wasn't listed for reading.`)
          read(position.get(key))
        }

        return held.get(key) || null
      }
    }
  }

  rows.lotoLockouts = present.has('industrial_loto_records')
    ? db.rows(`select to_jsonb(x) - 'source_payload' as row from industrial_loto_records x where tenant_id = ${t} order by created_at, id`).map(item => item.row)
    : []

  /** The payloads of the lockouts `ids`, asked for in that order and read a batch at a time. */
  rows.lotoLockoutPayloads = ids => {
    const position = new Map(ids.map((id, index) => [String(id), index]))
    let held = new Map()

    return {
      get: id => {
        const at = position.get(String(id))

        if (at === undefined) return null
        if (!held.has(String(id))) {
          const list = ids.slice(at, at + LOCKOUT_BATCH).map(lit).join(', ')

          held = new Map(db.rows(`select id, source_payload from industrial_loto_records where tenant_id = ${t} and id in (${list})`).map(item => [String(item.id), item.source_payload]))
        }

        return held.get(String(id)) || null
      }
    }
  }
  rows.lotoRevisions = present.has('industrial_loto_procedure_revisions') ? Number(db.rows(`select count(*)::int as n from industrial_loto_procedure_revisions where tenant_id = ${t} and archived_at is null`)[0].n) : 0

  return rows
}

/**
 * Scan, when this 1.0 has it: the QR links (1.0's QR codes, qr_links), their scan log and audit events. The tables in
 * SCAN_COUNTED are reported, not copied: the Firebase import's QR versions and older scan tables, which nothing in 1.0 read.
 */
const SCAN_SOURCE = {
  scanQrs: 'qr_links',
  scanEvents: 'industrial_qr_link_scan_events',
  scanAudit: 'industrial_qr_link_audit_events'
}

const SCAN_COUNTED = {
  qr_link_versions: 'QR version record(s) from the Firebase import',
  industrial_scan_qr_codes: 'QR code(s) in the Firebase import\'s older scan tables',
  industrial_scan_assignments: 'scan assignment(s) from the Firebase import',
  industrial_scan_check_schedules: 'scan check schedule(s) from the Firebase import',
  industrial_scan_audit_logs: 'scan audit entries from the Firebase import'
}

/** 1.0's stickers that aren't QR codes there: the link names of the QR codes the copy makes for them (by the record's id). */
const STICKER_SOURCE = { vehicle: 'fleet_dvir_sticker', area: 'sanitation_area_label', device: 'sanitation_device_label' }

/** 1.0 tables a QR can point at that no module copies yet: read for where they are (site) and whether they still exist. */
const SCAN_TARGET_SOURCES = ['industrial_equipment', 'industrial_fleet_vehicles', 'industrial_loto_procedures']

/** The 1.0 table a QR points at, when it's one of SCAN_TARGET_SOURCES. */
const scanTargetTable = qr => {
  const target = map.scanEffectiveTarget(qr)
  const found = map.scanPlacement(target.type, target.id)
  const table = 'placement' in found ? found.placement.sourceTable : target.type === 'LOTO_PROCEDURE' ? 'industrial_loto_procedures' : null

  return SCAN_TARGET_SOURCES.includes(table) && UUID.test(target.id) ? table : null
}

const loadScanSource = (db, t) => {
  const tables = [...Object.values(SCAN_SOURCE), ...Object.keys(SCAN_COUNTED), ...SCAN_TARGET_SOURCES]
  const present = new Set(db.rows(`select t from unnest(array[${tables.map(lit).join(', ')}]) t where to_regclass('public.' || t) is not null`).map(row => row.t))
  // The sealed copy of a QR's token (metadata.portalTokenSealed, which 1.0 opens again to reprint) isn't read: 2.0 finds
  // a 1.0 sticker by the token's hash.
  const rows = Object.fromEntries(
    Object.entries(SCAN_SOURCE).map(([key, table]) => [
      key,
      present.has(table) ? db.rows(`select to_jsonb(x) #- '{metadata,portalTokenSealed}' as row from ${table} x where tenant_id = ${t} order by created_at, id`).map(item => item.row) : []
    ])
  )

  rows.scanCounted = Object.fromEntries(Object.keys(SCAN_COUNTED).map(table => [table, present.has(table) ? Number(db.rows(`select count(*)::int as n from ${table} where tenant_id = ${t}`)[0].n) : 0]))
  rows.scanTargets = new Map()

  for (const table of SCAN_TARGET_SOURCES.filter(name => present.has(name))) {
    const ids = [...new Set(rows.scanQrs.filter(qr => scanTargetTable(qr) === table).map(qr => map.scanEffectiveTarget(qr).id))]

    for (const row of inBatches(ids, batch => db.rows(`select id, to_jsonb(x)->>'site_id' as site_id, archived_at from ${table} x where tenant_id = ${t} and id in (${batch.map(lit).join(', ')})`))) {
      rows.scanTargets.set(`${table}|${row.id}`, row)
    }
  }

  return rows
}

// ---------------------------------------------------------------------------
// Reading 2.0
// ---------------------------------------------------------------------------

/**
 * What catching up reads of 2.0, only for the records that changed: see catch-up.cjs. Snapshots and rows are asked for by
 * id, a batch at a time.
 */
const catchUpReader = (db, o) => {
  const inList = ids => ids.map(id => lit(String(id))).join(', ')
  const grouped = (rows, key) => {
    const lists = new Map()

    for (const row of rows) lists.set(String(row[key]), [...(lists.get(String(row[key])) || []), row])

    return lists
  }
  const rowsOf = (table, column, ids, order = '') => (ids.length ? db.rows(`select to_jsonb(x) as row from ${table} x where organization_id = ${o} and ${column} in (${inList(ids)})${order}`).map(item => item.row) : [])

  return {
    switched: db.rows(`select module from forge_legacy_module_cutover where organization_id = ${o}`).map(row => row.module),
    // 1.0's company addresses when the people were copied: still not anybody's own when 1.0 has since changed most of them.
    sharedEmails: db
      .rows(
        `select lower(btrim(snapshot->>'company_email')) as email from forge_legacy_links where organization_id = ${o} and source_table = 'industrial_personnel' and target_table = 'forge_personnel' and btrim(coalesce(snapshot->>'company_email', '')) <> '' group by 1 having count(distinct source_id) > 1`
      )
      .map(row => row.email),
    /** 1.0 id → the 1.0 row as it was copied. */
    snapshots: (sourceTable, targetTable, ids) =>
      new Map(
        db
          .rows(`select source_id, snapshot from forge_legacy_links where organization_id = ${o} and source_table = ${lit(sourceTable)} and target_table = ${lit(targetTable)} and source_id in (${inList(ids)})`)
          .map(row => [String(row.source_id), row.snapshot])
      ),
    /** 2.0 rows by id (or another unique column). */
    rows: (table, ids, column = 'id') => new Map(rowsOf(table, column, ids).map(row => [String(row[column]), row])),
    /** 2.0 rows as lists, by the record they belong to. */
    lists: (table, ids, column, order) => grouped(rowsOf(table, column, ids, ` order by ${order}`), column),
    /** The 1.0 child rows of copied LOTO procedures, as they were copied: [{ procedure_id, source_table, snapshot }]. */
    lotoChildren: ids =>
      grouped(
        db.rows(
          `select p.procedure_id, l.source_table, l.snapshot from forge_legacy_links l join (select id, procedure_id from forge_loto_energy_sources where organization_id = ${o} and procedure_id in (${inList(ids)}) union all select id, procedure_id from forge_loto_steps where organization_id = ${o} and procedure_id in (${inList(ids)})) p on p.id = l.target_id where l.organization_id = ${o} and l.source_table in ('industrial_loto_energy_sources', 'industrial_loto_isolation_points', 'industrial_loto_steps')`
        ),
        'procedure_id'
      )
  }
}

const loadTarget = (db, organizationId) => {
  const o = lit(organizationId)
  const [organization] = db.rows(`select id, name, timezone, status from organizations where id = ${o}`)

  if (!organization) throw new Error(`No 2.0 company with id ${organizationId}.`)

  return {
    organization,
    catchUp: catchUpReader(db, o),
    links: db.rows(`select source_table, source_id, target_table, target_id, source_updated_at, migrated_at from forge_legacy_links where organization_id = ${o}`),
    pairing: db.rows(`select distinct organization_id, source_tenant_id from forge_legacy_migration_runs where organization_id = ${o}`),
    locations: db.rows(`select id, name, code from locations where organization_id = ${o}`),
    divisions: db.rows(`select id, name from divisions where organization_id = ${o}`),
    departments: db.rows(`select id, location_id, name from forge_departments where organization_id = ${o} and is_active`),
    positions: db.rows(`select id, department_id, name from forge_positions where organization_id = ${o} and is_active`),
    numberKeys: db.rows(`select employee_number_key as key from forge_personnel where organization_id = ${o} and archived_at is null and employee_number_key is not null`).map(row => row.key),
    roles: Object.fromEntries(db.rows(`select role_key, id from forge_tenant_roles where organization_id = ${o}`).map(row => [row.role_key, row.id])),
    incidentSequences: Object.fromEntries(db.rows(`select incident_year, next_value from forge_incident_sequences where organization_id = ${o}`).map(row => [row.incident_year, row.next_value])),
    incidentNumbers: db.rows(`select incident_number from forge_incidents where organization_id = ${o}`).map(row => row.incident_number),
    oshaCopies: db.rows(`select id, recordability, case_outcome, is_privacy_case, days_away, restricted_days, incident_id, personnel_id, status from forge_osha_cases where organization_id = ${o}`),
    caseNumbers: db.rows(`select location_id, calendar_year, case_number from forge_osha_cases where organization_id = ${o}`),
    caseSequences: db.rows(`select location_id, case_year, next_value from forge_osha_case_sequences where organization_id = ${o}`),
    smsConsents: db.rows(`select personnel_id, action, method, phone, created_at from forge_sms_consents where organization_id = ${o} order by seq`),
    capaNumbers: db.rows(`select action_number from forge_corrective_actions where organization_id = ${o}`).map(row => row.action_number),
    // Forms already brought in, by this tool or by 2.0's own import (Forms → Import from 1.0): both mark them forge_1x.
    importedForms: db.rows(`select id, source_id from forge_form_templates where organization_id = ${o} and source_system = 'forge_1x' and source_id is not null`),
    importedFormVersions: db.rows(`select distinct on (v.template_id) v.template_id, v.id, v.schema from forge_form_template_versions v join forge_form_templates t on t.id = v.template_id where t.organization_id = ${o} and t.source_system = 'forge_1x' order by v.template_id, v.version desc`),
    // Each of those forms' working copy and published versions, and the copied submissions on them, to restore
    // text-block wording older copies left out.
    importedFormDrafts: db.rows(`select id, current_version, schema from forge_form_templates where organization_id = ${o} and source_system = 'forge_1x'`),
    importedFormAllVersions: db.rows(`select v.id, v.template_id, v.version, v.title, v.schema from forge_form_template_versions v join forge_form_templates t on t.id = v.template_id where t.organization_id = ${o} and t.source_system = 'forge_1x' order by v.version`),
    importedSubmissions: db.rows(`select id, source_id from forge_form_submissions where organization_id = ${o} and source_system = 'forge_1x' and source_id is not null`),
    formNumbers: db.rows(`select submission_number from forge_form_submissions where organization_id = ${o}`).map(row => row.submission_number),
    formSequences: Object.fromEntries(db.rows(`select submission_year, next_value from forge_form_submission_sequences where organization_id = ${o}`).map(row => [row.submission_year, row.next_value])),
    taskSequence: Number(db.rows(`select next_value from forge_task_sequences where organization_id = ${o}`)[0]?.next_value || 1),
    taskNumbers: db.rows(`select task_number from forge_tasks where organization_id = ${o}`).map(row => row.task_number),
    capaSequence: Number(db.rows(`select next_value from forge_corrective_action_sequences where organization_id = ${o}`)[0]?.next_value || 1),
    establishmentYears: db.rows(`select location_id, year, status from forge_osha_establishment_years where organization_id = ${o}`),
    supplyCategories: db.rows(`select id, code from forge_supply_categories where organization_id = ${o} and archived_at is null`),
    supplyRooms: db.rows(`select id, code, location_id from forge_supply_locations where organization_id = ${o} and archived_at is null`),
    supplyItems: db.rows(`select id, item_number from forge_supply_items where organization_id = ${o}`),
    supplyVendors: db.rows(`select id, vendor_number, name from forge_supply_vendors where organization_id = ${o}`),
    supplyUnits: db.rows(`select asset_number from forge_supply_serials where organization_id = ${o}`).map(row => row.asset_number),
    supplyStock: db.rows(`select item_id, variant_id, supply_location_id from forge_supply_stock where organization_id = ${o}`),
    supplySettings: db.rows(`select organization_id from forge_supply_settings where organization_id = ${o}`).length > 0,
    // Document numbers 2.0 already holds, so a copied 1.0 number that matches one gets a suffix instead.
    supplyNumbers: db.rows(
      `select 'SSR:' || request_number as key from forge_supply_requests where organization_id = ${o}` +
        ` union all select 'PO:' || po_number from forge_supply_purchase_orders where organization_id = ${o}` +
        ` union all select 'RCT:' || receipt_number from forge_supply_receipts where organization_id = ${o}` +
        ` union all select 'CNT:' || count_number from forge_supply_counts where organization_id = ${o}` +
        ` union all select 'KIT:' || kit_number from forge_supply_kits where organization_id = ${o}` +
        ` union all select 'TRF:' || transfer_number from forge_supply_transfers where organization_id = ${o}`
    ).map(row => row.key),
    courses: db.rows(`select id, title, course_code from forge_training_courses where organization_id = ${o}`),
    // Courses with content in 2.0 (kept as it is), and the material folders and active training groups there.
    coursesWithContent: db.rows(`select distinct course_id from forge_training_course_versions where organization_id = ${o}`).map(row => row.course_id),
    trainingFolders: db.rows(`select id, course_id, name from forge_training_material_folders where organization_id = ${o}`),
    // Quiz attempts and progress 2.0 has on an assignment, and the token hash of each kiosk link.
    trainingAttemptNumbers: db.rows(`select assignment_id, max(attempt_number) as last from forge_training_attempts where organization_id = ${o} group by assignment_id`),
    trainingProgress: db.rows(`select assignment_id from forge_training_progress where organization_id = ${o}`).map(row => row.assignment_id),
    portalLinks: db.rows(`select id, token_hash from forge_training_portal_links where organization_id = ${o}`),
    trainingGroups: db.rows(`select id, name from forge_training_groups where organization_id = ${o} and is_active`),
    // Equipment: asset numbers 2.0 uses, its next AST- number, and its areas (by location, for 1.0's area names).
    assetNumbers: db.rows(`select asset_number from forge_assets where organization_id = ${o}`).map(row => row.asset_number),
    assetSequence: Number(db.rows(`select next_value from forge_asset_sequences where organization_id = ${o}`)[0]?.next_value || 1),
    areas: db.rows(`select id, location_id, name from forge_areas where organization_id = ${o} and archived_at is null`),
    // Scan: QR numbers 2.0 uses, the QR codes copied before (for their scan log and issues), and where copied assets are.
    qrNumbers: db.rows(`select qr_number from forge_qr_codes where organization_id = ${o}`).map(row => row.qr_number),
    qrSequence: Number(db.rows(`select next_value from forge_qr_sequences where organization_id = ${o}`)[0]?.next_value || 1),
    // `rotated`: its token was replaced in 2.0 (qr/actions.ts rotateManagedQrToken), which also stops its 1.0 sticker.
    qrCodes: db.rows(`select id, target_type, target_id, access_mode, legacy_token_hash, legacy_token_hash is null and id::text in (select entity_id from forge_creator_audit_log where organization_id = ${o} and action = 'qr.token_rotated') as rotated from forge_qr_codes where organization_id = ${o} and id in (select target_id from forge_legacy_links where organization_id = ${o} and target_table = 'forge_qr_codes')`),
    scanSwitched: db.rows(`select 1 as here from forge_legacy_module_cutover where organization_id = ${o} and module = 'scan'`).length > 0,
    assetLocations: db.rows(`select id, location_id from forge_assets where organization_id = ${o} and id in (select target_id from forge_legacy_links where organization_id = ${o} and target_table = 'forge_assets')`),
    // Conversations already copied, as they are in 2.0 now, and whether the company has moved to them.
    messagingThreads: db.rows(`select id, title, description, direct_key, archived_at from forge_msg_threads where organization_id = ${o} and id in (select target_id from forge_legacy_links where organization_id = ${o} and source_table = 'industrial_messaging_threads')`),
    messagingMembers: db.rows(`select thread_id, user_id, left_at from forge_msg_members where organization_id = ${o} and thread_id in (select target_id from forge_legacy_links where organization_id = ${o} and source_table = 'industrial_messaging_threads')`),
    messagingFiles: db.rows(`select storage_path from forge_msg_attachments where organization_id = ${o} and storage_bucket = 'forge-1x-documents'`).map(row => row.storage_path),
    messagingSwitched: db.rows(`select 1 as here from forge_legacy_module_cutover where organization_id = ${o} and module = 'messaging'`).length > 0,
    // Help Desk tickets: numbers and files 2.0 already uses (numbers are across companies), its lists and Forge's staff.
    helpNumbers: db.rows("select ticket_number from forge_support_tickets where ticket_number like 'SUP-%'").map(row => row.ticket_number),
    helpFiles: db.rows(`select storage_path from forge_support_attachments where organization_id = ${o} and storage_bucket = 'forge-1x-documents'`).map(row => row.storage_path),
    helpTickets: db.rows(`select id, row_version from forge_support_tickets where organization_id = ${o} and id in (select target_id from forge_legacy_links where organization_id = ${o} and source_table = 'support_tickets')`),
    helpCatalog: {
      products: db.rows('select id, product_key from forge_support_products'),
      categories: db.rows('select id, category_key from forge_support_categories'),
      areas: db.rows('select id, product_id, area_key from forge_support_product_areas'),
      teams: db.rows('select id, team_key, name from forge_support_teams where is_active')
    },
    helpTags: db.rows(`select id, slug from forge_support_tags where organization_id is null or organization_id = ${o} order by organization_id nulls last`),
    helpStaff: db.rows('select p.user_id, u.email from forge_platform_users p join auth.users u on u.id = p.user_id where p.is_active'),
    helpSwitched: db.rows(`select 1 as here from forge_legacy_module_cutover where organization_id = ${o} and module = 'help_desk'`).length > 0,
    // Emergency alerts: names and numbers 2.0 uses, and whether it sends texts.
    alertGroupNames: db.rows(`select name from forge_msg_groups where organization_id = ${o} and archived_at is null`).map(row => row.name),
    alertTemplateNames: db.rows(`select name from forge_emergency_alert_templates where organization_id = ${o}`).map(row => row.name),
    alertNumbers: db.rows(`select alert_number from forge_emergency_alerts where organization_id = ${o}`).map(row => row.alert_number),
    textsOn: Boolean(db.rows(`select sms_enabled from forge_msg_settings where organization_id = ${o}`)[0]?.sms_enabled),
    // Document Control: its folders and numbers, and what is published and acknowledged of the documents copied before.
    documentFolders: db.rows(`select id, name from forge_document_folders where organization_id = ${o}`),
    documentNumbers: db.rows(`select document_number from forge_documents where organization_id = ${o}`).map(row => row.document_number),
    documentSequence: Number(db.rows(`select next_value from forge_document_sequences where organization_id = ${o}`)[0]?.next_value || 1),
    documentsPublished: db.rows(`select id, current_version_id from forge_documents where organization_id = ${o} and status = 'published' and archived_at is null`),
    documentAcknowledgments: db.rows(`select version_id, user_id from forge_document_acknowledgments where organization_id = ${o}`),
    assetDocuments: db.rows(`select id, asset_id, document_id from forge_asset_documents where organization_id = ${o}`),
    // LOTO: procedure numbers 2.0 uses, its next LOTO- number, and the procedures copied before (for their QR codes).
    lotoNumbers: db.rows(`select procedure_number from forge_loto_procedures where organization_id = ${o}`).map(row => row.procedure_number),
    lotoSequence: Number(db.rows(`select next_value from forge_loto_sequences where organization_id = ${o}`)[0]?.next_value || 1),
    lotoProcedures: db.rows(`select id, asset_id, status from forge_loto_procedures where organization_id = ${o} and id in (select target_id from forge_legacy_links where organization_id = ${o} and target_table = 'forge_loto_procedures')`),
    // Sanitation: where copied records are (by id), the numbers 2.0 used (as <kind>:<number>), profiles, zone and
    // checklist codes, sanitation chemicals and the chemical inventory 1.0's chemicals are matched to.
    sanPlaces: db.rows(
      ['areas', 'zones', 'inspections', 'dust', 'findings', 'schedules', 'tasks', 'pest_devices'].map(table => `select id, location_id from forge_sanitation_${table} where organization_id = ${o}`).join(' union all ')
    ),
    sanNumbers: db.rows(
      [
        ['insp', 'inspections', 'inspection_number'],
        ['fnd', 'findings', 'finding_number'],
        ['dust', 'dust', 'measurement_number'],
        ['task', 'tasks', 'task_number'],
        ['spill', 'spills', 'spill_number'],
        ['sample', 'samples', 'sample_number'],
        ['air', 'air_requests', 'request_number'],
        ['device', 'pest_devices', 'device_number']
      ]
        .map(([kind, table, column]) => `select '${kind}:' || lower(${column}) as key from forge_sanitation_${table} where organization_id = ${o}${table === 'pest_devices' ? ' and archived_at is null' : ''}`)
        .join(' union all ')
    ),
    sanProfiles: db.rows(`select location_id, dust_threshold_in from forge_sanitation_profiles where organization_id = ${o}`),
    sanZones: db.rows(`select id, location_id, code from forge_sanitation_zones where organization_id = ${o} and archived_at is null and code is not null`),
    sanTemplates: db.rows(`select id, organization_id, code, archived_at from forge_sanitation_templates where organization_id = ${o} or organization_id is null`),
    sanChemicals: db.rows(`select id, chemical_id from forge_sanitation_chemicals where organization_id = ${o} and archived_at is null`),
    chemicals: db.rows(`select id, product_name, manufacturer from forge_chemicals where organization_id = ${o}`),
    // Printing: template codes and media 2.0 has, bridges anywhere in 2.0 (a computer pairs with one company), printers.
    labelCodes: db.rows(`select lower(code) as code from forge_label_templates where organization_id = ${o}`).map(row => row.code),
    labelMedia: db.rows(`select id, lower(name) as name from forge_label_media_profiles where organization_id = ${o} and archived_at is null`),
    printBridges: db.rows('select id, organization_id, device_id from forge_printer_bridges'),
    printers: db.rows(`select id, bridge_id, location_id, device_identifier, bluetooth_saved_id, is_default, archived_at from forge_printers where organization_id = ${o}`),
    // Calendar: the company's active categories, by name (1.0's are matched to them).
    calCategories: db.rows(`select id, name from forge_calendar_categories where organization_id = ${o} and archived_at is null`),
    // Workers' comp: what 2.0 already has, for its own rules (one live case for a person and injury date, one work status
    // a day, one note a week), and the form PDFs the company has uploaded.
    wcCarriers: db.rows(`select id, name, is_active from forge_wc_carriers where organization_id = ${o}`),
    wcCases: db.rows(`select id, case_number, personnel_id, injury_date, status, osha_case_id from forge_wc_cases where organization_id = ${o}`),
    wcSequences: db.rows(`select case_year, next_value from forge_wc_case_sequences where organization_id = ${o}`),
    wcPeriods: db.rows(`select case_id, start_date, end_date from forge_wc_work_status_periods where organization_id = ${o}`),
    wcWeekly: db.rows(`select case_id, week_of from forge_wc_weekly_updates where organization_id = ${o}`),
    wcTemplates: db.rows(`select id, form_key from forge_wc_form_templates where organization_id = ${o} and is_active`),
    // Inspections: the company's templates (1.0's are matched to them by name) and the numbers already used.
    inspTemplates: db.rows(`select id, name from forge_inspection_templates where organization_id = ${o} and is_active`),
    inspNumbers: db.rows(`select inspection_number from forge_inspections where organization_id = ${o}`).map(row => row.inspection_number),
    // Observations and risks: the numbers already used, and the company's risk matrix (its default, else 2.0's core one).
    obsNumbers: db.rows(`select observation_number from forge_observations where organization_id = ${o}`).map(row => row.observation_number),
    obsSequences: db.rows(`select observation_year as year, next_value from forge_observation_sequences where organization_id = ${o}`),
    riskNumbers: db.rows(`select risk_number from forge_risks where organization_id = ${o}`).map(row => row.risk_number),
    riskSequences: db.rows(`select risk_year as year, next_value from forge_risk_sequences where organization_id = ${o}`),
    riskMatrix: db.rows(`select id, version from forge_risk_matrices where is_active and (organization_id = ${o} or organization_id is null) order by (organization_id is null), is_default desc, version desc limit 1`)[0] || null,
    // Fleet: the vehicles 2.0 has (a 1.0 vehicle with the same VIN is that vehicle; unit numbers are one per company),
    // the numbers already used, and the 1.0 vehicle inspections already in a vehicle's activity.
    fleetVehicles: db.rows(`select id, vehicle_number, vin, unit_number, archived_at, dot_regulated, mileage, mileage_updated_at, engine_hours, engine_hours_updated_at from forge_fleet_vehicles where organization_id = ${o}`),
    fleetSequences: db.rows(`select kind, year, next_value from forge_fleet_sequences where organization_id = ${o}`),
    fleetMaintenanceNumbers: db.rows(`select maintenance_number from forge_fleet_maintenance where organization_id = ${o}`).map(row => row.maintenance_number),
    fleetInspectionActivity: db.rows(`select metadata->>'forge_1x_id' as id from forge_fleet_activity where organization_id = ${o} and activity_type = 'inspection_1x' and metadata ? 'forge_1x_id'`).map(row => row.id),
    // The company-driver roster (one entry a person), DVIR numbers used, and the DOT settings (insurer).
    // `blank`: still as 2.0 made it from the person (name, number, pending MVR), with nothing entered since.
    companyDrivers: db.rows(`select id, personnel_id, (updated_by is null and status = 'pending_mvr' and num_nonnulls(license_number, license_state, license_expires_on, date_of_birth, mvr_consent_on, initial_mvr_on, last_mvr_on, next_mvr_due_on, insurance_effective_on, insurance_removed_on, sample_year, sample_selected_at, sample_completed_at, notes) = 0
      and not exists (select 1 from forge_dot_mvr_events e where e.company_driver_id = d.id) and not exists (select 1 from forge_dot_files f where f.company_driver_id = d.id)
      and not exists (select 1 from forge_legacy_links l where l.organization_id = d.organization_id and l.source_table = 'industrial_fleet_drivers' and l.target_id = d.id)) as blank from forge_dot_company_drivers d where organization_id = ${o}`),
    dvirNumbers: db.rows(`select dvir_number from forge_fleet_dvirs where organization_id = ${o}`).map(row => row.dvir_number),
    driverFiles: db.rows(`select id, personnel_id, file_number, archived_at from forge_dot_driver_files where organization_id = ${o}`),
    dotRecordNumbers: db.rows(`select record_number from forge_dot_records where organization_id = ${o}`).map(row => row.record_number),
    dotSequences: db.rows(`select kind, next_value from forge_dot_sequences where organization_id = ${o}`),
    dotSettings: db.rows(`select insurer_name, insurer_email from forge_dot_settings where organization_id = ${o}`)[0] || null,
    jsaNumbers: db.rows(`select jsa_number from forge_jsas where organization_id = ${o}`).map(row => row.jsa_number),
    jsaSequences: db.rows(`select jsa_year as year, next_value from forge_jsa_sequences where organization_id = ${o}`),
    inspSequences: db.rows(`select inspection_year, next_value from forge_inspection_sequences where organization_id = ${o}`),
    // Copied training completions still shown in 2.0 (not archived there).
    liveCompletions: db.rows(`select c.id from forge_training_completions c where c.organization_id = ${o} and c.archived_at is null and exists (select 1 from forge_legacy_links l where l.organization_id = c.organization_id and l.target_table = 'forge_training_completions' and l.target_id = c.id)`).map(row => row.id),
    trainingAssignmentKeys: db.rows(`select course_id, personnel_id, assigned_at from forge_training_assignments where organization_id = ${o}`).map(row => `${row.course_id}|${row.personnel_id}|${Date.parse(row.assigned_at)}`),
    // Where incidents copied before landed, for OSHA cases placed by their incident.
    // Copied incidents still Other with no refusal form: copies made before 1.0's medical refusals had a 2.0 type.
    // Copied incidents with no drug & alcohol consent forms yet (copied before 2.0 had them, or none in 1.0).
    incidentsWithoutConsents: db.rows(`select i.id from forge_incidents i where i.organization_id = ${o} and i.drug_alcohol_consents = '[]'::jsonb and i.id in (select target_id from forge_legacy_links where organization_id = ${o} and target_table = 'forge_incidents')`).map(row => row.id),
    otherIncidents: db.rows(`select i.id from forge_incidents i where i.organization_id = ${o} and i.incident_type = 'other' and i.medical_refusal is null and i.id in (select target_id from forge_legacy_links where organization_id = ${o} and target_table = 'forge_incidents')`).map(row => row.id),
    incidentLocations: db.rows(`select i.id, i.location_id from forge_incidents i where i.organization_id = ${o} and i.id in (select target_id from forge_legacy_links where organization_id = ${o} and target_table = 'forge_incidents')`),
    // 1.0 objects already recorded in 2.0: each storage path is recorded once.
    legacyPaths: db.rows(`select storage_path from forge_record_evidence where organization_id = ${o} and storage_bucket = 'forge-1x-documents' union all select storage_path from forge_training_completion_files where organization_id = ${o} and storage_bucket = 'forge-1x-documents' union all select storage_path from forge_dot_files where organization_id = ${o} and storage_bucket = 'forge-1x-documents' and company_driver_id is not null union all select storage_path from forge_training_materials where organization_id = ${o} and storage_bucket = 'forge-1x-documents'`).map(row => row.storage_path),
    // 1.0 files on a driver or DQF already: each is on one document of one of them once.
    dotPlaced: db.rows(`select concat_ws('|', storage_path, slot, coalesce(driver_file_id, company_driver_id, record_id)) as place from forge_dot_files where organization_id = ${o} and storage_bucket = 'forge-1x-documents'`).map(row => row.place)
  }
}

// ---------------------------------------------------------------------------
// Mapping file
// ---------------------------------------------------------------------------

/** Divisions named on OSHA cases (or their linked incident) and in the Form 300A setting: each needs a 2.0 location. */
/**
 * The 1.0 incident an OSHA case points at. Cases imported from Firebase hold the incident's Firebase document id,
 * which 1.0 keeps in source_document_id (as 1.0's own OSHA reader resolves it); the rest hold its id.
 */
const incidentResolver = source => {
  const ids = new Map()

  for (const row of source.incidents) if (map.text(row.source_document_id)) ids.set(map.text(row.source_document_id), String(row.id))
  for (const row of source.incidents) ids.set(String(row.id), String(row.id))

  // Cases imported from 1.0's AWS era name their incident in awsIncidentId (incidentId is usually empty there).
  return payload => [payload.incidentId, payload.incident_id, payload.awsIncidentId].map(map.text).filter(Boolean).map(id => ids.get(id)).find(Boolean) || null
}

const oshaDivisions = source => {
  const incidents = new Map(source.incidents.map(row => [String(row.id), map.readIncident(row)]))
  const incidentOf = incidentResolver(source)
  const names = source.oshaCases.map(row => {
    const payload = map.unwrapPayload(row.source_payload)
    const linked = incidents.get(incidentOf(payload))

    return map.divisionFromPayload(payload) || map.divisionFromPayload(map.record(payload.incident)) || (linked ? linked.division : '') || map.divisionFromPayload(map.record(payload.employee))
  })

  return map.distinctNames([...names, ...Object.keys(map.record(source.settings['osha.form300A.divisions']) || {})])
}

const draftMapping = (source, target) => {
  const byName = new Map(target.locations.map(row => [map.nameKey(row.name), row.id]))
  const byCode = new Map(target.locations.filter(row => row.code).map(row => [map.nameKey(row.code), row.id]))
  const siteByName = new Map(source.sites.map(site => [map.nameKey(site.name), site.id]))
  const roleCodes = [...new Set(source.users.flatMap(user => user.roles))].sort()

  return {
    sourceTenantId: source.tenant.id,
    organizationId: target.organization.id,
    sites: Object.fromEntries(source.sites.map(site => [site.id, byCode.get(map.nameKey(site.site_key)) || byName.get(map.nameKey(site.name)) || null])),
    oshaDivisions: Object.fromEntries(
      oshaDivisions(source).map(name => [name, byName.get(map.nameKey(name)) || (siteByName.has(map.nameKey(name)) ? `site:${siteByName.get(map.nameKey(name))}` : 'new')])
    ),
    roles: Object.fromEntries(roleCodes.map(code => [code, map.suggestRole(code)])),
    defaultRole: 'employee',
    // OSHA cases nothing in 1.0 places (no division, site, incident, employee or establishment): "skip" leaves them
    // out with a note; a 2.0 location id or "site:<1.0 site id>" puts them there. Decide per company.
    oshaUnplaced: { pending: 'skip', recordable: 'skip', notRecordable: 'skip' },
    // Active 1.0 QR codes 2.0 has no place for yet: "wait" (not copied, and scan can't be switched), "leave" (not
    // copied) or "location" (a scan-menu QR code on their site's location). Decide per company.
    scanUnplaced: 'wait',
    // 1.0 has a web address that digital signs read alerts from, and 2.0 doesn't yet: "wait" (emergency_alerts can't be
    // switched while one is on) or "leave" (the company knows its signs won't show alerts sent from 2.0).
    alertSignFeeds: 'wait',
    // true lets employees who enter their number return equipment to service, as 1.0 did. 2.0's default is false.
    scanEmployeeReturnToService: false,
    // 1.0 equipment type (as written) → 2.0 asset type (forge1xMap ASSET_TYPES). Suggested from the name; a type not
    // listed becomes "equipment". Forklifts, cranes and machines are also enrolled in their 2.0 program, by hand.
    equipmentTypes: Object.fromEntries(map.distinctNames(source.equipment.map(row => map.readEquipment(row).type)).sort().map(name => [name, map.suggestAssetType(name)]))
  }
}

// ---------------------------------------------------------------------------
// The plan: what to copy, as SQL
// ---------------------------------------------------------------------------

const MEMBERSHIP_ROLE = { 'company-owner': 'owner', 'company-administrator': 'admin', 'location-administrator': 'manager', supervisor: 'manager' }

const buildPlan = ({ source, target, mapping, runId, operator, today }) => {
  const org = target.organization.id
  const timeZone = target.organization.timezone || source.tenant.timezone || 'America/Chicago'
  const sql = []
  const problems = []
  const counts = Object.fromEntries(COUNTED.map(module => [module, { source: 0, copied: 0, toCopy: 0, skipped: 0 }]))
  const newLinks = []
  // 1.0 rows changed since they were copied that apply brings up to date itself.
  const refreshing = new Set()
  const linked = new Map(target.links.map(row => [`${row.source_table}|${row.source_id}|${row.target_table}`, row.target_id]))

  const problem = (module, sourceTable, sourceId, message, extra = {}) => problems.push({ module, source_table: sourceTable, source_id: sourceId, message, ...extra })
  const existing = (sourceTable, sourceId, targetTable) =>
    linked.get(`${sourceTable}|${sourceId}|${targetTable}`) || linked.get(`${sourceTable}|${sourceId}|${targetTable}.merged`) || null
  // The 1.0 row each 2.0 record is linked to. The link index allows one plain link per 2.0 record and 1.0 table, and any
  // number of .merged ones (the kinds of record that can merge have one in TARGET_TABLES, so verify checks them).
  const linkHolder = new Map(target.links.map(row => [`${row.source_table}|${row.target_table}|${row.target_id}`, String(row.source_id)]))

  /**
   * Records a 1.0 row as copied to `targetId` (an id, or SQL that yields one). `untimed`: verify doesn't go by the row's
   * updated_at, which 1.0 moves for things that aren't a change to the record (a scan moves its QR's). When another 1.0
   * row already became that 2.0 record (two carriers or label sizes of one name, two notes for one week), this one is linked as merged.
   */
  const link = (sourceTable, row, plainTable, targetId, { untimed = false } = {}) => {
    const place = `${sourceTable}|${plainTable}|${targetId}`
    const holder = typeof targetId === 'string' && TARGET_TABLES[`${plainTable}.merged`] ? linkHolder.get(place) : null
    const targetTable = holder && holder !== String(row.id) ? `${plainTable}.merged` : plainTable

    if (typeof targetId === 'string' && !holder) linkHolder.set(place, String(row.id))
    newLinks.push({ source_table: sourceTable, source_id: String(row.id), target_table: targetTable, target_id: targetId, source_updated_at: untimed ? null : row.updated_at || null, snapshot: row })
    if (typeof targetId === 'string') linked.set(`${sourceTable}|${row.id}|${targetTable}`, targetId)
  }

  // 1.0 edits to records copied before (catch-up.cjs): each section below says what its records mean, then settles them.
  const catchUp = openCatchUp({ org, links: target.links, reader: target.catchUp, settings: mapping.catchUp, counts, refreshing, sql, problem, lit })
  const now = raw('now()')

  // ---- structure: locations, divisions, departments, positions ----------------------------------------------------
  const locationIds = new Map(target.locations.map(row => [map.nameKey(row.name), row.id]))
  const siteLocation = new Map()

  for (const site of source.sites) {
    counts.structure.source += 1
    const done = existing('industrial_sites', site.id, 'locations')

    if (done) {
      siteLocation.set(site.id, done)
      counts.structure.copied += 1
      continue
    }

    const chosen = mapping.sites[site.id]
    const fields = map.mapSite(site)
    let id = chosen || locationIds.get(map.nameKey(fields.name)) || null

    if (!id) {
      id = crypto.randomUUID()
      sql.push(insert('public.locations', { id, organization_id: org, ...fields }))
      locationIds.set(map.nameKey(fields.name), id)
    } else if (!chosen) {
      problem('structure', 'industrial_sites', site.id, `A 2.0 location named "${fields.name}" already exists; the site was matched to it.`)
    }

    siteLocation.set(site.id, id)
    link('industrial_sites', site, 'locations', id)
    counts.structure.toCopy += 1
  }

  // OSHA divisions mapped to "new" become locations named after the division.
  const divisionLocation = new Map()

  for (const [name, choice] of Object.entries(mapping.oshaDivisions || {})) {
    let id = choice

    if (choice === 'new') {
      id = locationIds.get(map.nameKey(name))

      if (!id) {
        id = crypto.randomUUID()
        sql.push(insert('public.locations', { id, organization_id: org, name: map.cleanName(name), is_active: true }))
        locationIds.set(map.nameKey(name), id)
      }
    } else if (choice.startsWith('site:')) id = siteLocation.get(choice.slice(5))

    divisionLocation.set(map.nameKey(name), id)
  }

  const divisionIds = new Map(target.divisions.map(row => [map.nameKey(row.name), row.id]))
  const divisionNames = map.distinctNames([
    ...map.divisionsFromSetting(source.settings['personnel.divisions']),
    ...source.departments.map(row => row.division_name),
    ...source.personnel.map(row => row.division_name),
    ...source.incidents.map(row => map.readIncident(row).division),
    ...oshaDivisions(source)
  ])

  for (const name of divisionNames) {
    if (divisionIds.has(map.nameKey(name))) continue
    const id = crypto.randomUUID()

    sql.push(insert('public.divisions', { id, organization_id: org, name, is_active: true }))
    divisionIds.set(map.nameKey(name), id)
  }

  const divisionOf = name => (map.cleanName(name) ? divisionIds.get(map.nameKey(name)) || null : null)

  const departmentIds = new Map()
  const departmentKey = (locationId, name) => `${locationId || ''}|${map.nameKey(name)}`

  // By name alone too, for people whose 1.0 record names a department but no site: used only when the name is unique.
  const departmentsByName = new Map()
  const rememberDepartment = (locationId, name, id) => {
    departmentIds.set(departmentKey(locationId, name), id)
    if (!departmentsByName.has(map.nameKey(name))) departmentsByName.set(map.nameKey(name), new Set())
    departmentsByName.get(map.nameKey(name)).add(id)
  }

  for (const row of target.departments) rememberDepartment(row.location_id, row.name, row.id)
  const sourceDepartment = new Map()
  const departmentContacts = []

  for (const department of source.departments) {
    counts.structure.source += 1
    const done = existing('industrial_departments', department.id, 'forge_departments')

    if (done) {
      sourceDepartment.set(department.id, done)
      counts.structure.copied += 1
      continue
    }

    const locationId = department.site_id ? siteLocation.get(department.site_id) || null : null
    const name = map.cleanName(department.name) || 'Department'
    let id = departmentIds.get(departmentKey(locationId, name))

    if (id) problem('structure', 'industrial_departments', department.id, `Matched to the existing 2.0 department "${name}".`)
    else {
      id = crypto.randomUUID()
      sql.push(
        insert('public.forge_departments', {
          id,
          organization_id: org,
          location_id: locationId,
          division_id: divisionOf(department.division_name),
          name,
          is_active: map.isActiveStatus(department.status, department.archived_at)
        })
      )
      rememberDepartment(locationId, name, id)
      if (department.contact_personnel_id) departmentContacts.push({ id, personnelId: department.contact_personnel_id })
    }

    sourceDepartment.set(department.id, id)
    link('industrial_departments', department, 'forge_departments', id)
    counts.structure.toCopy += 1
  }

  const positionIds = new Map(target.positions.map(row => [`${row.department_id || ''}|${map.nameKey(row.name)}`, row.id]))
  // 2.0 requires a person's position to be in the person's department (forge_guard_personnel_structure); 1.0 didn't.
  const positionDepartment = new Map(target.positions.map(row => [row.id, row.department_id || null]))
  const sourcePosition = new Map()

  for (const position of source.positions) {
    counts.structure.source += 1
    const done = existing('industrial_positions', position.id, 'forge_positions')

    if (done) {
      sourcePosition.set(position.id, done)
      counts.structure.copied += 1
      continue
    }

    const departmentId = position.department_id ? sourceDepartment.get(position.department_id) || null : null
    const key = `${departmentId || ''}|${map.nameKey(position.name)}`
    let id = positionIds.get(key)

    if (!id) {
      id = crypto.randomUUID()
      sql.push(insert('public.forge_positions', { id, organization_id: org, department_id: departmentId, name: map.cleanName(position.name) || 'Position', description: map.text(position.description) || null, is_active: map.isActiveStatus(position.status, position.archived_at) }))
      positionIds.set(key, id)
      positionDepartment.set(id, departmentId)
    }

    sourcePosition.set(position.id, id)
    link('industrial_positions', position, 'forge_positions', id)
    counts.structure.toCopy += 1
  }

  // ---- users: through forge_identity_link_user, as Cognito sign-in does ---------------------------------------------
  const userTarget = new Map()

  sql.push('create temp table legacy_users (source_id text primary key, user_id uuid not null) on commit drop;')

  for (const user of source.users) {
    counts.users.source += 1
    const done = existing('users', user.id, 'auth.users')

    if (done) {
      userTarget.set(user.id, lit(done))
      counts.users.copied += 1
      continue
    }

    if (map.text(user.membership_status).toUpperCase() !== 'ACTIVE' || ['DISABLED', 'ARCHIVED'].includes(map.text(user.user_status).toUpperCase())) {
      problem('users', 'users', user.id, `Not copied: their access to this company is ${map.text(user.membership_status).toLowerCase() || 'not active'} in 1.0.`)
      counts.users.skipped += 1
      continue
    }

    if (!user.subject) {
      problem('users', 'users', user.id, `Not copied: ${user.email} never signed in to 1.0 (no Cognito identity), so there is no login to carry over.`)
      counts.users.skipped += 1
      continue
    }

    const roleKeys = [...new Set((user.roles.length ? user.roles : [null]).map(code => (code && mapping.roles[code]) || mapping.defaultRole))]
    const membership = roleKeys.map(key => MEMBERSHIP_ROLE[key]).find(Boolean) || 'member'
    const sourceId = lit(user.id)

    sql.push(`insert into legacy_users values (${sourceId}, public.forge_identity_link_user('cognito', ${lit(user.subject)}, ${lit(user.email)}, ${lit(user.name)}));`)
    sql.push(
      `insert into public.organization_memberships (organization_id, user_id, role, is_active) select ${lit(org)}, user_id, ${lit(membership)}, true from legacy_users where source_id = ${sourceId}` +
        ' on conflict (organization_id, user_id) do update set is_active = true;'
    )

    for (const key of roleKeys) {
      if (!target.roles[key]) throw new Error(`The 2.0 company has no "${key}" role.`)
      sql.push(`insert into public.forge_tenant_user_roles (organization_id, user_id, role_id) select ${lit(org)}, user_id, ${lit(target.roles[key])} from legacy_users where source_id = ${sourceId} on conflict do nothing;`)
    }

    const ref = `(select user_id from legacy_users where source_id = ${sourceId})`

    userTarget.set(user.id, ref)
    link('users', user, 'auth.users', raw(ref))
    counts.users.toCopy += 1
  }

  // ---- personnel -------------------------------------------------------------------------------------------------
  const personnelIds = new Map()
  const typeNames = new Map(source.employmentTypes.map(row => [row.id, row.name]))
  const numberKeys = new Set(target.numberKeys)
  const supervisorLinks = []
  const names = new Map()
  const sharedEmails = new Set([...map.sharedCompanyEmails(source.personnel), ...target.catchUp.sharedEmails])

  /** Where a 1.0 person is in 2.0's structure. `misplaced`: 2.0 won't take their position, which is in another department. */
  const placePerson = person => {
    const locationId = person.site_id ? siteLocation.get(person.site_id) || null : null
    let departmentId = person.department_id ? sourceDepartment.get(person.department_id) || null : null

    if (!departmentId && map.cleanName(person.department_name)) {
      const named = departmentsByName.get(map.nameKey(person.department_name))

      departmentId = departmentIds.get(departmentKey(locationId, person.department_name)) || (named?.size === 1 ? [...named][0] : null)
    }

    const positionId = person.position_id ? sourcePosition.get(person.position_id) || null : null
    const ownDepartment = positionId ? positionDepartment.get(positionId) : null
    const misplaced = Boolean(positionId && departmentId && ownDepartment && ownDepartment !== departmentId)

    return { refs: { locationId, divisionId: divisionOf(person.division_name), departmentId, positionId: misplaced ? null : positionId, authUserId: null, sharedEmails }, misplaced }
  }
  const employmentTypeOf = person => (person.employment_type_id ? map.employmentType(typeNames.get(person.employment_type_id)) : null)

  for (const person of source.personnel) {
    counts.personnel.source += 1
    const done = existing('industrial_personnel', person.id, 'forge_personnel')
    const displayKey = map.nameKey(person.display_name || `${person.first_name || ''} ${person.last_name || ''}`)

    names.set(displayKey, names.has(displayKey) ? null : person.id)

    if (done) {
      personnelIds.set(person.id, done)
      counts.personnel.copied += 1
      continue
    }

    const placed = placePerson(person)

    if (placed.misplaced) problem('personnel', 'industrial_personnel', person.id, 'Their 1.0 position belongs to a different department than theirs, which 2.0 doesn\'t allow; copied without the position. Set it in 2.0.')

    const authUser = UUID.test(map.text(person.user_auth_id)) ? userTarget.get(map.text(person.user_auth_id)) : null
    const mapped = map.mapPersonnel(person, placed.refs)
    const id = crypto.randomUUID()
    const key = map.employeeNumberKey(mapped.personnel.employee_number)

    if (key && !mapped.personnel.archived_at) {
      if (numberKeys.has(key)) {
        problem('personnel', 'industrial_personnel', person.id, `Employee number "${mapped.personnel.employee_number}" is already used in 2.0; copied without it.`)
        mapped.personnel.employee_number = null
      } else numberKeys.add(key)
    }

    sql.push(
      insert('public.forge_personnel', {
        id,
        organization_id: org,
        ...mapped.personnel,
        employment_type: employmentTypeOf(person),
        auth_user_id: authUser ? raw(authUser) : null,
        created_at: person.created_at
      })
    )

    if (mapped.sensitive) sql.push(insert('public.forge_personnel_sensitive', { personnel_id: id, organization_id: org, ...mapped.sensitive }))
    for (const contact of mapped.contacts) sql.push(insert('public.forge_personnel_emergency_contacts', { organization_id: org, personnel_id: id, ...contact }))
    if (map.cleanName(person.supervisor_name)) supervisorLinks.push({ id, person })

    personnelIds.set(person.id, id)
    link('industrial_personnel', person, 'forge_personnel', id)
    counts.personnel.toCopy += 1
  }

  for (const { id, person } of supervisorLinks) {
    const match = names.get(map.nameKey(person.supervisor_name))
    const supervisorId = match ? personnelIds.get(match) : null

    if (supervisorId && supervisorId !== id) sql.push(`update public.forge_personnel set supervisor_personnel_id = ${lit(supervisorId)} where id = ${lit(id)};`)
    else problem('personnel', 'industrial_personnel', person.id, `Supervisor "${map.cleanName(person.supervisor_name)}" isn't exactly one 1.0 employee; left blank.`)
  }

  for (const { id, personnelId } of departmentContacts) {
    if (personnelIds.get(personnelId)) sql.push(`update public.forge_departments set contact_personnel_id = ${lit(personnelIds.get(personnelId))} where id = ${lit(id)};`)
  }

  // ---- people and departments changed in 1.0 since they were copied ---------------------------------------------------
  /** The 2.0 login a 1.0 user has: its id when they were copied before, else SQL for the one this run makes. */
  const loginOf = userId => {
    const sourceId = map.text(userId)

    return existing('users', sourceId, 'auth.users') || (userTarget.has(sourceId) ? raw(userTarget.get(sourceId)) : null)
  }
  const supervisorOf = (person, ownId) => {
    const match = names.get(map.nameKey(person.supervisor_name))
    const supervisorId = match ? personnelIds.get(match) || null : null

    return supervisorId === ownId ? null : supervisorId
  }

  /** A person as the copy writes them now, and as it wrote them before 2.0 had work emails and read payload details. */
  const personVersions = (person, ownId, { noWorkEmail }) => {
    const refs = placePerson(person).refs
    const mapped = map.mapPersonnel(person, refs)
    const inactive = Boolean(mapped.personnel.archived_at) || ['terminated', 'inactive'].includes(mapped.personnel.employment_status)
    const fields = {
      ...mapped.personnel,
      // 2.0 takes the flag off anyone inactive itself (forge_personnel_dot_before).
      is_dot_driver: mapped.personnel.is_dot_driver && !inactive,
      employment_type: employmentTypeOf(person),
      auth_user_id: loginOf(person.user_auth_id),
      supervisor_personnel_id: map.cleanName(person.supervisor_name) ? supervisorOf(person, ownId) : null
    }
    const blank = { date_of_birth: null, sex: null, address_line1: null, city: null, state_region: null, postal_code: null }

    return {
      now: fields,
      // The person's own address, else the one 1.0 had as their company email: both in `email`.
      earlier: { ...fields, email: fields.email || fields.work_email, ...(noWorkEmail ? { work_email: null } : {}) },
      sensitive: { ...blank, ...mapped.sensitive },
      sensitiveEarlier: { ...blank, ...map.mapPersonnel({ ...person, source_payload: null }, refs).sensitive },
      contacts: new Map(mapped.contacts.map(({ priority, ...contact }) => [priority, contact]))
    }
  }

  for (const batch of catchUp.batches('personnel', 'industrial_personnel', 'forge_personnel', source.personnel)) {
    const ids = batch.map(item => item.link.target_id)
    const people = target.catchUp.rows('public.forge_personnel', ids)
    const sensitive = target.catchUp.rows('public.forge_personnel_sensitive', ids, 'personnel_id')
    const contacts = target.catchUp.lists('public.forge_personnel_emergency_contacts', ids, 'personnel_id', 'priority')

    for (const { row, link: made, before: copied } of batch) {
      const id = made.target_id
      const current = people.get(id)

      // Gone from 2.0: verify says so.
      if (!current) continue
      // An empty work email is what an early copy left, unless somebody has saved this person in 2.0 since.
      const options = { noWorkEmail: !current.updated_by }
      const before = personVersions(copied, id, options)
      const after = personVersions(row, id, options)

      if (map.cleanName(row.supervisor_name) && !after.now.supervisor_personnel_id && map.nameKey(row.supervisor_name) !== map.nameKey(copied.supervisor_name)) {
        problem('personnel', 'industrial_personnel', row.id, `Supervisor "${map.cleanName(row.supervisor_name)}" isn't exactly one 1.0 employee; 2.0's is left as it is.`)
        for (const version of [after.now, after.earlier]) version.supervisor_personnel_id = before.now.supervisor_personnel_id
      }

      const ownKey = current.archived_at ? null : map.employeeNumberKey(current.employee_number)
      const { brought } = catchUp.settle({
        module: 'personnel',
        sourceTable: 'industrial_personnel',
        row,
        link: made,
        before: copied,
        parts: [
          {
            table: 'public.forge_personnel',
            id,
            current,
            variants: [
              { before: before.now, after: after.now },
              { before: before.earlier, after: after.earlier }
            ],
            groups: [['department_id', 'position_id']],
            touch: { updated_at: now },
            check: (final, set) => {
              const held = []
              const key = final.archived_at ? null : map.employeeNumberKey(final.employee_number)
              const ownDepartment = final.position_id ? positionDepartment.get(final.position_id) : null

              if (key && key !== ownKey && ('employee_number' in set || 'archived_at' in set) && numberKeys.has(key)) held.push({ fields: ['employee_number', 'archived_at'], reason: 'that employee number is already used in 2.0' })
              if (ownDepartment && final.department_id && ownDepartment !== final.department_id) held.push({ fields: ['department_id', 'position_id'], reason: "2.0 doesn't take a position from another department" })

              return held
            }
          },
          {
            table: 'public.forge_personnel_sensitive',
            key: 'personnel_id',
            id,
            // Nobody's details were written when 1.0 had none.
            current: sensitive.get(id) || null,
            variants: [
              { before: before.sensitive, after: after.sensitive },
              { before: before.sensitiveEarlier, after: after.sensitiveEarlier }
            ],
            touch: { updated_at: now },
            insert: fields => insert('public.forge_personnel_sensitive', { personnel_id: id, organization_id: org, ...fields }, ' on conflict (personnel_id) do nothing')
          },
          ...[1, 2].map(priority => {
            const held = (contacts.get(id) || []).find(contact => Number(contact.priority) === priority)
            const wanted = after.contacts.get(priority) || null
            const where = `personnel_id = ${lit(id)} and priority = ${priority}`
            const same = contact => ['name', 'phone', 'relationship'].map(field => `${field} is not distinct from ${lit(contact[field] ?? null)}`).join(' and ')
            // Only the contact this plan read: one somebody saved in 2.0 since is kept, and the proof then fails.
            const asRead = held ? `${where} and id = ${lit(held.id)} and updated_at is not distinct from ${lit(held.updated_at)}::timestamptz and ${same(held)}` : where

            return {
              name: `emergency contact ${priority}`,
              before: before.contacts.get(priority) || null,
              after: wanted,
              current: held ? { name: held.name, phone: held.phone, relationship: held.relationship } : null,
              write: () => [
                !wanted
                  ? `delete from public.forge_personnel_emergency_contacts where ${asRead};`
                  : held
                    ? `update public.forge_personnel_emergency_contacts set name = ${lit(wanted.name)}, phone = ${lit(wanted.phone)}, relationship = ${lit(wanted.relationship)}, updated_at = now() where ${asRead};`
                    : insert('public.forge_personnel_emergency_contacts', { organization_id: org, personnel_id: id, priority, ...wanted }, ' on conflict (personnel_id, priority) do nothing')
              ],
              proof: `${wanted ? 'exists' : 'not exists'} (select 1 from public.forge_personnel_emergency_contacts where ${where}${wanted ? ` and ${same(wanted)}` : ''})`
            }
          })
        ]
      })

      // The numbers 2.0's active people have once this has run: later sections find people by them.
      if (brought.includes('employee_number') || brought.includes('archived_at')) {
        const number = brought.includes('employee_number') ? after.now.employee_number : current.employee_number
        const archived = brought.includes('archived_at') ? after.now.archived_at : current.archived_at
        const key = archived ? null : map.employeeNumberKey(number)

        if (ownKey && ownKey !== key) numberKeys.delete(ownKey)
        if (key) numberKeys.add(key)
      }
    }
  }

  const departmentShared = new Map()

  for (const row of target.links) if (row.target_table === 'forge_departments') departmentShared.set(row.target_id, (departmentShared.get(row.target_id) || 0) + 1)
  const departmentFields = department => ({
    location_id: department.site_id ? siteLocation.get(department.site_id) || null : null,
    division_id: divisionOf(department.division_name),
    name: map.cleanName(department.name) || 'Department',
    is_active: map.isActiveStatus(department.status, department.archived_at),
    contact_personnel_id: department.contact_personnel_id ? personnelIds.get(department.contact_personnel_id) || null : null
  })

  for (const batch of catchUp.batches('structure', 'industrial_departments', 'forge_departments', source.departments)) {
    const rows = target.catchUp.rows('public.forge_departments', batch.map(item => item.link.target_id))

    for (const { row, link: made, before: copied } of batch) {
      const current = rows.get(made.target_id)

      if (!current) continue
      catchUp.settle({
        module: 'structure',
        sourceTable: 'industrial_departments',
        row,
        link: made,
        before: copied,
        hold: departmentShared.get(made.target_id) > 1 ? { reason: 'another 1.0 department is the same 2.0 department' } : null,
        parts: [
          {
            table: 'public.forge_departments',
            id: made.target_id,
            current,
            variants: [{ before: departmentFields(copied), after: departmentFields(row) }],
            check: final => {
              const other = departmentIds.get(departmentKey(final.location_id, final.name))

              return final.is_active && other && other !== made.target_id ? [{ fields: ['location_id', 'name', 'is_active'], reason: '2.0 already has a department with that name there' }] : []
            }
          }
        ]
      })
    }
  }

  // ---- saved signatures -----------------------------------------------------------------------------------------
  // A person's 1.0 saved signature (what 1.0's automatic EHS Director signature signs with) becomes their 2.0 saved
  // signature, for their 2.0 login. One they saved in 2.0 already stays.
  for (const person of source.personnel) {
    const found = map.savedSignatureImage(person)

    if (!found) continue
    counts.signatures.source += 1

    const user = UUID.test(map.text(person.user_auth_id)) ? userTarget.get(map.text(person.user_auth_id)) : null

    if ('reason' in found || !user) {
      problem('personnel', 'industrial_personnel', person.id, `Not copied: ${'reason' in found ? found.reason : 'their 1.0 saved signature belongs to a login that isn\'t in 2.0'}.`)
      counts.signatures.skipped += 1
    } else if (target.links.some(row => row.source_table === 'industrial_personnel' && row.source_id === String(person.id) && row.target_table === 'forge_saved_signatures')) {
      counts.signatures.copied += 1
    } else {
      sql.push(
        insert('public.forge_saved_signatures', { organization_id: org, user_id: raw(user), image: found.image, source: 'forge_1x', updated_at: person.updated_at || person.created_at }, ' on conflict (organization_id, user_id) do nothing')
      )
      link('industrial_personnel', person, 'forge_saved_signatures', raw(user), { untimed: true })
      counts.signatures.toCopy += 1
    }
  }

  // ---- emergency text consents ----------------------------------------------------------------------------------
  // So 2.0 texts the people 1.0 texts: their signed 1.0 records, then their 1.0 state where it differs (see
  // planSmsConsents). Only for people copied to 2.0.
  const smsSource = new Map()
  const smsTarget = new Map()

  for (const row of source.smsConsents) {
    counts.text_consents.source += 1
    if (existing('industrial_personnel_sms_consents', row.id, 'forge_sms_consents')) counts.text_consents.copied += 1
    else smsSource.set(String(row.personnel_id), [...(smsSource.get(String(row.personnel_id)) || []), row])
  }

  for (const row of target.smsConsents) smsTarget.set(row.personnel_id, [...(smsTarget.get(row.personnel_id) || []), row])

  let smsAny = false

  for (const person of source.personnel) {
    const personnelId = personnelIds.get(person.id)
    const waiting = smsSource.get(String(person.id)) || []

    if (!personnelId) {
      for (const row of waiting) {
        problem('text_consents', 'industrial_personnel_sms_consents', row.id, 'Their 1.0 personnel record isn\'t copied, so this text consent isn\'t either.')
        counts.text_consents.skipped += 1
      }
      continue
    }

    const { copies, notes } = map.planSmsConsents(person, waiting, smsTarget.get(personnelId) || [])

    for (const note of notes) problem('text_consents', 'industrial_personnel', person.id, note)
    counts.text_consents.skipped += waiting.length - copies.filter(copy => copy.sourceTable === 'industrial_personnel_sms_consents').length

    for (const { sourceTable, sourceId, consent } of copies) {
      if (existing(sourceTable, sourceId, 'forge_sms_consents')) continue

      const id = crypto.randomUUID()
      const actor = consent.actor_user_id && UUID.test(consent.actor_user_id) ? userTarget.get(consent.actor_user_id) : null

      if (!smsAny) sql.push("select set_config('forge.msg_workflow', 'on', true);")
      smsAny = true
      sql.push(insert('public.forge_sms_consents', { id, organization_id: org, personnel_id: personnelId, purpose: 'emergency', ...consent, actor_user_id: actor ? raw(actor) : null }))
      link(sourceTable, sourceTable === 'industrial_personnel_sms_consents' ? waiting.find(row => String(row.id) === sourceId) : { id: sourceId }, 'forge_sms_consents', id, { untimed: true })
      counts.text_consents.toCopy += 1
      if (sourceTable === 'industrial_personnel_sms_state') counts.text_consents.source += 1
    }
  }

  // ---- incidents -------------------------------------------------------------------------------------------------
  const incidentIds = new Map(target.links.filter(row => row.source_table === 'industrial_incidents').map(row => [row.source_id, row.target_id]))
  const readIncidents = new Map()
  const usedNumbers = new Set(target.incidentNumbers)
  const nextNumber = { ...target.incidentSequences }
  const newIncidents = []
  const pending = []
  const incidentLocation = new Map(target.incidentLocations.map(row => [row.id, row.location_id || null]))
  const otherIncidents = new Set(target.otherIncidents)
  const incidentsWithoutConsents = new Set(target.incidentsWithoutConsents)
  const personnelIdOf = sourceId => (UUID.test(sourceId) ? personnelIds.get(sourceId) || null : null)

  const readAsIncident = row => {
    const read = map.readIncident(row)
    const siteId = row.site_id || (UUID.test(read.siteId) ? read.siteId : null)

    return map.mapIncident(row, {
      timeZone,
      locationId: siteId ? siteLocation.get(siteId) || null : null,
      divisionId: divisionOf(read.division),
      personnelId: UUID.test(read.personnelId) ? personnelIds.get(read.personnelId) || null : null,
      personnelIdOf
    })
  }

  for (const row of source.incidents) {
    readIncidents.set(row.id, map.readIncident(row))
    if (row.archived_at) {
      if (!incidentIds.has(row.id)) {
        problem('incidents', 'industrial_incidents', row.id, 'Not copied: deleted (archived) in 1.0.')
        counts.incidents.skipped += 1
      }
      continue
    }

    counts.incidents.source += 1
    if (incidentIds.has(row.id)) {
      const copiedId = incidentIds.get(row.id)

      // Drug & alcohol consent forms on an incident copied before 2.0 had them come across now, once: the update only
      // touches an incident still without any, so forms added in 2.0 since are never overwritten.
      if (incidentsWithoutConsents.has(copiedId)) {
        const read = readIncidents.get(row.id)
        const consents = map.incidentDrugAlcoholConsents(row, {
          personnelId: UUID.test(read.personnelId) ? personnelIds.get(read.personnelId) || null : null,
          personnelIdOf
        })

        if (consents.value.length) {
          for (const message of consents.problems) problem('incidents', 'industrial_incidents', row.id, message)
          problem('incidents', 'industrial_incidents', row.id, `Copied before 2.0 had drug & alcohol consent forms; its ${consents.value.length} 1.0 form${consents.value.length === 1 ? '' : 's'} added now.`)
          sql.push(`update public.forge_incidents set drug_alcohol_consents = ${lit(consents.value)} where id = ${lit(copiedId)} and drug_alcohol_consents = '[]'::jsonb;`)
        }
      }

      // A medical refusal copied as Other (before 2.0 had the type) gets its type and signed form now, once: the update
      // only touches an incident still Other with no form, so nobody's later change in 2.0 is overwritten.
      if (otherIncidents.has(copiedId) && readIncidents.get(row.id).category === 'medical-refusals') {
        const refusal = map.incidentMedicalRefusal(row)

        for (const message of refusal.problems) problem('incidents', 'industrial_incidents', row.id, message)
        problem('incidents', 'industrial_incidents', row.id, 'Copied before as Other; now a Medical Refusal with its 1.0 acknowledgment.')
        sql.push(
          `update public.forge_incidents set incident_type = 'medical_refusal', medical_refusal = ${lit(refusal.value)} where id = ${lit(copiedId)} and incident_type = 'other' and medical_refusal is null;`
        )
        counts.incidents.toCopy += 1
        continue
      }

      // Likewise a 1.0 Drug/Alcohol incident copied as Other becomes Drug & Alcohol with its observation, once.
      if (otherIncidents.has(copiedId) && readIncidents.get(row.id).category === 'drug-alcohol') {
        const suspicion = map.incidentReasonableSuspicion(row)

        for (const message of suspicion.problems) problem('incidents', 'industrial_incidents', row.id, message)
        problem('incidents', 'industrial_incidents', row.id, 'Copied before as Other; now a Drug & Alcohol incident with its 1.0 reasonable suspicion observation.')
        sql.push(
          `update public.forge_incidents set incident_type = 'drug_alcohol', reasonable_suspicion = ${lit(suspicion.value)} where id = ${lit(copiedId)} and incident_type = 'other' and reasonable_suspicion is null;`
        )
        counts.incidents.toCopy += 1
        continue
      }

      counts.incidents.copied += 1
      continue
    }

    const mapped = readAsIncident(row)

    for (const message of mapped.problems) problem('incidents', 'industrial_incidents', row.id, message)
    pending.push({ row, mapped, id: crypto.randomUUID() })
  }

  // Numbers in the order things happened, per year, after any 2.0 already has.
  pending.sort((a, b) => a.mapped.incident.occurred_at.localeCompare(b.mapped.incident.occurred_at))

  for (const item of pending) {
    const year = item.mapped.occurredYear
    let value = Number(nextNumber[year] || 1)
    let number

    do {
      number = `INC-${year}-${String(value).padStart(6, '0')}`
      value += 1
    } while (usedNumbers.has(number))

    usedNumbers.add(number)
    nextNumber[year] = value
    sql.push(insert('public.forge_incidents', { id: item.id, organization_id: org, incident_number: number, ...item.mapped.incident }))

    for (const person of item.mapped.people) {
      sql.push(insert('public.forge_incident_people', { organization_id: org, incident_id: item.id, personnel_id: person.personnelId, role: person.role, notes: person.notes }))
    }

    incidentIds.set(item.row.id, item.id)
    incidentLocation.set(item.id, item.mapped.incident.location_id || null)
    newIncidents.push(item.id)
    link('industrial_incidents', item.row, 'forge_incidents', item.id)
    counts.incidents.toCopy += 1
  }

  for (const [year, value] of Object.entries(nextNumber)) {
    if (Number(value) !== Number(target.incidentSequences[year] || 0)) {
      sql.push(
        `insert into public.forge_incident_sequences (organization_id, incident_year, next_value) values (${lit(org)}, ${Number(year)}, ${Number(value)})` +
          ' on conflict (organization_id, incident_year) do update set next_value = greatest(public.forge_incident_sequences.next_value, excluded.next_value);'
      )
    }
  }

  // Incidents changed in 1.0 since they were copied. Their files are copied below, as rows of their own.
  for (const batch of catchUp.batches('incidents', 'industrial_incidents', 'forge_incidents', source.incidents)) {
    const ids = batch.map(item => item.link.target_id)
    const rows = target.catchUp.rows('public.forge_incidents', ids)
    const people = target.catchUp.lists('public.forge_incident_people', ids, 'incident_id', 'id')
    const inOrder = list => list.map(person => ({ personnel_id: person.personnel_id || null, role: person.role, notes: person.notes || null })).sort((a, b) => (JSON.stringify(a) < JSON.stringify(b) ? -1 : 1))
    const peopleOf = mapped => inOrder(mapped.people.map(person => ({ ...person, personnel_id: person.personnelId })))

    for (const { row, link: made, before: copied } of batch) {
      const id = made.target_id
      const current = rows.get(id)

      if (!current) continue
      const [before, after] = [readAsIncident(copied), readAsIncident(row)]
      const held = people.get(id) || []
      const wanted = after.people.map(person => ({ id: crypto.randomUUID(), personnel_id: person.personnelId || null, role: person.role, notes: person.notes || null }))
      const ofIncident = `from public.forge_incident_people where incident_id = ${lit(id)}`
      /** SQL: the incident has just these people. */
      const justThese = list =>
        `(select count(*) ${ofIncident}) = ${list.length}` +
        (list.length ? ` and (select count(*) ${ofIncident} and (${list.map(person => `(id = ${lit(person.id)} and personnel_id is not distinct from ${lit(person.personnel_id || null)} and role = ${lit(person.role)} and notes is not distinct from ${lit(person.notes ?? null)})`).join(' or ')})) = ${list.length}` : '')
      const { brought } = catchUp.settle({
        module: 'incidents',
        sourceTable: 'industrial_incidents',
        row,
        link: made,
        before: copied,
        hold: row.archived_at && !copied.archived_at ? { reason: 'it was deleted in 1.0', always: true } : null,
        parts: [
          {
            table: 'public.forge_incidents',
            id,
            current,
            variants: [{ before: before.incident, after: after.incident }],
            followers: { approved_at: 'status', closed_at: 'status' },
            touch: { updated_at: now }
          },
          {
            name: 'people',
            before: peopleOf(before),
            after: peopleOf(after),
            current: inOrder(held),
            // Only while 2.0 has the people this plan read: a change somebody made there since is kept, and the proof then
            // fails. The locks keep others out from that check until the run commits (adding a person locks the incident).
            write: () => [
              `select 1 from public.forge_incidents where id = ${lit(id)} for update;`,
              `select 1 ${ofIncident} for update;`,
              ...(wanted.length
                ? [
                    `insert into public.forge_incident_people (id, organization_id, incident_id, personnel_id, role, notes) select v.id::uuid, ${lit(org)}, ${lit(id)}, v.personnel_id::uuid, v.role, v.notes from (values ${wanted.map(person => `(${[person.id, person.personnel_id, person.role, person.notes].map(value => `${lit(value)}::text`).join(', ')})`).join(', ')}) as v(id, personnel_id, role, notes) where ${justThese(held)};`,
                    ...(held.length ? [`delete ${ofIncident} and id in (${held.map(person => lit(person.id)).join(', ')}) and exists (select 1 ${ofIncident} and id = ${lit(wanted[0].id)});`] : [])
                  ]
                : [`delete ${ofIncident} and ${justThese(held)};`])
            ],
            proof: justThese(wanted)
          }
        ]
      })

      if (brought.includes('location_id')) incidentLocation.set(id, after.incident.location_id || null)
      // Reopened in 1.0: submitted again, but not a new report either.
      if (brought.includes('status')) newIncidents.push(id)
    }
  }

  // Old incidents aren't new reports: nothing should react to them as if they were just submitted.
  if (newIncidents.length) {
    sql.push(`delete from public.forge_domain_event_outbox where organization_id = ${lit(org)} and resource_type = 'incident' and processed_at is null and resource_id in (${newIncidents.map(lit).join(', ')});`)
  }

  // ---- incident files: recorded where 1.0 stored them, as evidence on the 2.0 incident ------------------------------
  const documents = new Map(source.documents.map(row => [String(row.id).toLowerCase(), row]))

  for (const row of source.incidents) {
    const incidentId = incidentIds.get(row.id)

    if (row.archived_at || !incidentId) continue
    const { files, unstored } = map.incidentFiles(row)

    if (unstored) problem('files', 'industrial_incidents', row.id, `${unstored} attachment(s) are listed in 1.0 without a stored file (older imports kept only a name or link); not copied.`)

    for (const file of files) {
      counts.files.source += 1
      if (existing('forge_documents', file.documentId, 'forge_record_evidence')) {
        counts.files.copied += 1
        continue
      }

      const document = documents.get(file.documentId)
      const why = !document
        ? "1.0 has no stored file with that id for this company"
        : map.text(document.source).toUpperCase() !== 'INDUSTRIAL_INCIDENT'
          ? "it isn't an incident attachment in 1.0 (1.0 won't serve it from the incident either)"
          : document.archived_at
          ? 'deleted in 1.0'
          : map.text(document.upload_status).toUpperCase() !== 'COMPLETE'
            ? 'its upload never finished in 1.0'
            : map.text(document.malware_scan_status).toUpperCase() === 'INFECTED'
              ? "1.0's malware scan flagged it"
              : !(Number(document.file_size_bytes) >= 1 && Number(document.file_size_bytes) <= map.MAX_FILE_BYTES)
                ? `its size (${document.file_size_bytes} bytes) isn't between 1 byte and 25 MB`
                : null

      if (why) {
        problem('files', 'forge_documents', file.documentId, `Attachment "${file.fileName || file.documentId}" on incident ${row.id} not copied: ${why}.`)
        counts.files.skipped += 1
        continue
      }

      const uploader = document.uploaded_by_user_id ? userTarget.get(String(document.uploaded_by_user_id)) : null
      const contentType = map.text(document.mime_type) || file.contentType || 'application/octet-stream'
      const id = crypto.randomUUID()

      sql.push(
        insert('public.forge_record_evidence', {
          id,
          organization_id: org,
          resource_type: 'incident',
          resource_id: incidentId,
          file_name: map.evidenceFileName(document.original_filename || file.fileName),
          storage_bucket: LEGACY_DOCUMENTS_BUCKET,
          storage_path: document.object_key,
          content_type: contentType,
          size_bytes: Number(document.file_size_bytes),
          evidence_type: map.evidenceType(contentType),
          uploaded_by: uploader ? raw(uploader) : null,
          uploaded_at: document.uploaded_at || document.created_at
        })
      )
      link('forge_documents', document, 'forge_record_evidence', id)
      counts.files.toCopy += 1
    }
  }

  // ---- inline photos: kept inside 1.0's corrective actions and form answers, stored as evidence on the 2.0 record -----
  // A data URL is decoded and uploaded to forge-evidence by apply (uploads, below) at a path fixed by the 1.0 record
  // and the photo's bytes; an object in 1.0's storage or a stored document is recorded where 1.0 keeps it, as incident
  // files are. Links are keyed by the 1.0 record and the photo, so a photo added in 1.0 later is copied on its own.
  const uploads = []
  // LOTO photos can run to gigabytes (see loadLotoSource): their bytes wait in a temporary file until apply uploads them.
  let photoDir = null
  const spool = bytes => {
    photoDir = photoDir || fs.mkdtempSync(path.join(os.tmpdir(), 'forge-copy-photos-'))
    const file = path.join(photoDir, `${uploads.length}`)

    fs.writeFileSync(file, bytes)
    return file
  }
  // A 1.0 LOTO row as the link keeps it: its inline photos are left out (the copied ones are in forge-loto storage, the
  // rest stay in 1.0), or one company's links would hold gigabytes.
  const withoutPhotos = row => (row ? JSON.parse(JSON.stringify(row).replace(/data:([\w.+-]+\/[\w.+-]+);base64,[A-Za-z0-9+/=]{64,}/g, 'data:$1;base64,(photo left out of this snapshot)')) : row)
  const photoSeen = new Set()
  const legacyPaths = new Set(target.legacyPaths)
  const tenantPrefix = `tenants/${source.tenant.id}/`
  const documentsByKey = new Map(source.documents.filter(row => row.object_key).map(row => [row.object_key, row]))

  /** Why a stored 1.0 document can't be recorded in 2.0, or null. */
  const documentProblem = (document, maxBytes) =>
    !document
      ? '1.0 has no stored file for it'
      : document.archived_at
        ? 'deleted in 1.0'
        : map.text(document.upload_status).toUpperCase() !== 'COMPLETE'
          ? 'its upload never finished in 1.0'
          : map.text(document.malware_scan_status).toUpperCase() === 'INFECTED'
            ? "1.0's malware scan flagged it"
            : !(Number(document.file_size_bytes) >= 1 && Number(document.file_size_bytes) <= maxBytes)
              ? `its size (${document.file_size_bytes} bytes) isn't between 1 byte and ${Math.round(maxBytes / 1048576)} MB`
              : null

  // Driver files 1.0 only links to in Firebase, found where 1.0's import stored them (the mapping file lists them).
  const dotPlaced = new Set(target.dotPlaced)
  const placeOf = (key, slot, parentId) => `${key}|${slot}|${parentId}`
  const importedFile = address => {
    const found = mapping.firebaseFiles && map.firebaseFile(address, source.tenant.id)
    const listed = found && found.business === mapping.firebaseFiles.business ? mapping.firebaseFiles.files[found.key] : null

    if (!listed) return null
    const document = documentsByKey.get(found.key)
    const contentType = map.text(listed.contentType).toLowerCase().replace('image/jpg', 'image/jpeg')
    const size = Number(listed.size)
    const why =
      (document && documentProblem(document, map.DOT_FILE_MAX_BYTES)) ||
      (size > map.DOT_FILE_MAX_BYTES ? "it is over 2.0's 12 MB" : !map.DOT_FILE_TYPES.includes(contentType) ? `2.0 doesn't keep "${contentType}" files here` : null)

    return { key: found.key, contentType, size, why }
  }
  /** What the mapping file says of a file in the company's 1.0 storage. */
  const listedFile = key => (mapping.firebaseFiles && Object.hasOwn(mapping.firebaseFiles.files, key) ? mapping.firebaseFiles.files[key] : null)
  /** The stored file an entry on a titled record links to in Firebase, when the mapping file lists it. */
  const linkedFile = entry => {
    const found = mapping.firebaseFiles && map.firebaseFile(map.recordFileAddress(entry), source.tenant.id)
    const listed = found && found.business === mapping.firebaseFiles.business ? listedFile(found.key) : null

    return listed ? { key: found.key, size: Number(listed.size), contentType: map.text(listed.contentType).toLowerCase().replace('image/jpg', 'image/jpeg') } : null
  }
  /** Reads the stored documents a record's files name, unless they are held already. */
  const findDocuments = photos => {
    const ids = photos.filter(photo => photo.kind === 'document' && !documents.has(photo.documentId)).map(photo => photo.documentId)
    const keys = photos.filter(photo => photo.kind === 'object' && !documentsByKey.has(photo.objectKey)).map(photo => photo.objectKey)

    if (!ids.length && !keys.length) return
    for (const row of source.storedDocuments(ids, keys)) {
      documents.set(String(row.id).toLowerCase(), row)
      if (row.object_key) documentsByKey.set(row.object_key, row)
    }
  }
  /** Records an imported file on its driver or DQF, once a document. Returns why it can't be, or null. */
  const placeImported = ({ imported, file, parent, createdAt, linkTable, linkId, targetTable, snapshot }) => {
    const [parentId] = Object.values(parent)
    const place = placeOf(imported.key, file.slot, parentId)

    if (imported.why || dotPlaced.has(place)) return imported.why
    const id = crypto.randomUUID()

    dotPlaced.add(place)
    sql.push(
      insert('public.forge_dot_files', {
        id,
        organization_id: org,
        ...parent,
        slot: file.slot,
        storage_bucket: LEGACY_DOCUMENTS_BUCKET,
        storage_path: imported.key,
        file_name: map.evidenceFileName(file.fileName),
        content_type: imported.contentType,
        byte_size: imported.size,
        created_at: file.uploadedAt || createdAt
      })
    )
    link(linkTable, { id: linkId, updated_at: null }, targetTable, id)
    newLinks[newLinks.length - 1].snapshot = snapshot

    return null
  }

  /**
   * Records the photos `values` of a copied 1.0 record as evidence on its 2.0 record. Returns the new evidence ids,
   * for form photo answers (2.0 keeps a photo answer as evidence ids). `files`: the files of a titled record or lockout
   * (map.recordDetails) instead: PDFs too, and ones only linked to in Firebase that the mapping file lists. Their names
   * aren't in the notes.
   */
  const copyPhotos = ({ module, resourceType, resourceId, sourceTable, row, values, label, evidenceType = 'photo', files: recordFiles = null }) => {
    const added = []

    if (recordFiles) {
      values = recordFiles.map(file => file.entry)
      findDocuments(values.map(map.readInlinePhoto))
    }

    for (const [index, value] of values.entries()) {
      const photo = map.readInlinePhoto(value)
      const what = recordFiles ? `A file on ${sourceTable} ${row.id}` : `Photo "${photo.fileName}" on ${sourceTable} ${row.id}`
      let identity = null
      let stored = null
      let why = null

      if (photo.kind === 'data') {
        const decoded = recordFiles ? map.decodeRecordFile(photo.dataUrl) : map.decodePhotoDataUrl(photo.dataUrl)

        if ('error' in decoded) why = decoded.error
        else {
          identity = crypto.createHash('sha256').update(decoded.bytes).digest('hex').slice(0, 40)
          stored = { bucket: 'forge-evidence', path: `${org}/${resourceType}/legacy-1x/${row.id}/${identity}.${map.photoExtension(decoded.contentType) || 'pdf'}`, contentType: decoded.contentType, size: decoded.bytes.length, bytes: decoded.bytes }
        }
      } else if (photo.kind === 'object') {
        const document = documentsByKey.get(photo.objectKey)
        const listed = recordFiles ? listedFile(photo.objectKey) : null
        const size = photo.sizeBytes > 0 ? photo.sizeBytes : document ? Number(document.file_size_bytes) : listed ? Number(listed.size) : null

        identity = photo.objectKey
        if (!photo.objectKey.startsWith(tenantPrefix)) why = "its storage key isn't in this company's 1.0 storage"
        else if (document && documentProblem(document, map.MAX_FILE_BYTES)) why = documentProblem(document, map.MAX_FILE_BYTES)
        else if (!(size >= 1 && size <= map.MAX_FILE_BYTES)) why = size ? `its size (${size} bytes) is over 25 MB` : "1.0 recorded no size for it, and it isn't a stored document"
        else stored = { bucket: LEGACY_DOCUMENTS_BUCKET, path: photo.objectKey, contentType: map.text(document?.mime_type || listed?.contentType) || photo.contentType, size }
      } else if (photo.kind === 'document') {
        const document = documents.get(photo.documentId)

        identity = photo.documentId
        why = documentProblem(document, map.MAX_FILE_BYTES)
        if (!why) stored = { bucket: LEGACY_DOCUMENTS_BUCKET, path: document.object_key, contentType: map.text(document.mime_type) || photo.contentType, size: Number(document.file_size_bytes) }
      } else if (recordFiles && linkedFile(value)) {
        const { key, size, contentType } = linkedFile(value)

        identity = key
        why = documentsByKey.has(key) ? documentProblem(documentsByKey.get(key), map.MAX_FILE_BYTES) : size > map.MAX_FILE_BYTES ? `its size (${size} bytes) is over 25 MB` : null
        if (!why) stored = { bucket: LEGACY_DOCUMENTS_BUCKET, path: key, contentType, size }
      } else why = photo.kind === 'link' ? `it is a link to a file outside 1.0 (older imports kept only the link)${recordFiles ? ". If 1.0's storage has the file, list it under firebaseFiles in the mapping file" : ''}` : 'it holds no image or stored file'

      const sourceId = `${sourceTable}:${row.id}:${identity || `#${recordFiles ? index : values.indexOf(value)}`}`

      // The same photo twice on one record (1.0 copies an inspection photo into the close-out) is one photo.
      if (photoSeen.has(sourceId)) continue
      photoSeen.add(sourceId)
      counts.photos.source += 1

      if (existing('inline_photos', sourceId, 'forge_record_evidence')) {
        counts.photos.copied += 1
        continue
      }

      if (!why && stored.bucket === LEGACY_DOCUMENTS_BUCKET && legacyPaths.has(stored.path)) why = 'that 1.0 file is already recorded on another 2.0 record'

      if (why) {
        problem(module, 'inline_photos', sourceId, `${what} not copied: ${why}.`)
        counts.photos.skipped += 1
        continue
      }

      const id = crypto.randomUUID()
      // A linked file is named by its key; one with no name by where it was on the record.
      const fileName = recordFiles ? map.recordFileName(photo, stored) : photo.fileName

      if (stored.bytes) uploads.push({ path: stored.path, ...(recordFiles ? { file: spool(stored.bytes) } : { bytes: stored.bytes }), contentType: stored.contentType })
      else legacyPaths.add(stored.path)
      sql.push(
        insert('public.forge_record_evidence', {
          id,
          organization_id: org,
          resource_type: resourceType,
          resource_id: resourceId,
          file_name: fileName,
          storage_bucket: stored.bucket,
          storage_path: stored.path,
          content_type: stored.contentType,
          size_bytes: stored.size,
          evidence_type: recordFiles ? map.evidenceType(stored.contentType) : evidenceType,
          description: recordFiles ? recordFiles[index].label.slice(0, 500) || null : label,
          uploaded_by: null,
          uploaded_at: new Date(String(row.updated_at || row.created_at)).toISOString(),
          source_system: 'forge_1x'
        })
      )
      link('inline_photos', { id: sourceId, updated_at: null }, 'forge_record_evidence', id)
      newLinks[newLinks.length - 1].snapshot = { source_table: sourceTable, source_id: String(row.id), kind: photo.kind, ...(recordFiles ? {} : { file_name: photo.fileName }), bucket: stored.bucket, path: stored.path, size: stored.size }
      added.push(id)
      counts.photos.toCopy += 1
    }

    return added
  }

  // ---- corrective actions ------------------------------------------------------------------------------------------
  // Numbered CA-000001… in the order they were raised, after any 2.0 already has.
  const capaIds = new Map(target.links.filter(row => row.source_table === 'industrial_corrective_actions').map(row => [row.source_id, row.target_id]))
  const usedCapaNumbers = new Set(target.capaNumbers)
  const departmentDivision = new Map(source.departments.map(row => [row.id, divisionOf(row.division_name)]))
  let capaNext = target.capaSequence
  const capaOwnerName = new Map(source.personnel.map(row => [row.id, row.display_name || [row.first_name, row.last_name].filter(Boolean).join(' ')]))
  const newCapas = []

  for (const row of source.correctiveActions) {
    if (row.archived_at || map.text(row.status).toUpperCase() === 'ARCHIVED') {
      if (!capaIds.has(row.id)) {
        problem('corrective_actions', 'industrial_corrective_actions', row.id, 'Not copied: deleted (archived) in 1.0.')
        counts.corrective_actions.skipped += 1
      }
      continue
    }

    counts.corrective_actions.source += 1
    if (capaIds.has(row.id)) {
      counts.corrective_actions.copied += 1
      continue
    }

    const payload = map.unwrapPayload(row.source_payload)
    const siteId = row.site_id || (UUID.test(map.text(payload.siteId)) ? map.text(payload.siteId) : null)
    const personnelId = row.assigned_personnel_id ? personnelIds.get(row.assigned_personnel_id) || null : null
    const mapped = map.mapCorrectiveAction(row, {
      locationId: siteId ? siteLocation.get(siteId) || null : null,
      divisionId: row.department_id ? departmentDivision.get(row.department_id) || null : null,
      personnelId,
      personnelName: row.assigned_personnel_id ? capaOwnerName.get(row.assigned_personnel_id) || null : null
    })

    for (const message of mapped.problems) problem('corrective_actions', 'industrial_corrective_actions', row.id, message)

    let number

    do {
      number = `CA-${String(capaNext).padStart(6, '0')}`
      capaNext += 1
    } while (usedCapaNumbers.has(number))

    usedCapaNumbers.add(number)
    const id = crypto.randomUUID()
    const assignee = mapped.capa.assigned_personnel_id

    sql.push(
      insert('public.forge_corrective_actions', {
        id,
        organization_id: org,
        action_number: number,
        ...mapped.capa,
        // The owner's 2.0 login, as 2.0 sets it when a CAPA is assigned (reminders and "assigned to me" go by it).
        assigned_user_id: assignee ? raw(`(select auth_user_id from public.forge_personnel where id = ${lit(assignee)})`) : null
      })
    )
    sql.push(
      insert('public.forge_corrective_action_activity', {
        organization_id: org,
        corrective_action_id: id,
        activity_type: 'created',
        message: `Copied from Forge 1.0 (status there: ${map.text(row.status) || 'none'}).`,
        metadata: { source_system: 'forge_1x', source_id: row.id }
      })
    )
    capaIds.set(row.id, id)
    newCapas.push(id)
    link('industrial_corrective_actions', row, 'forge_corrective_actions', id)
    counts.corrective_actions.toCopy += 1
  }

  // Photos of every copied CAPA (copied now or before): inspection or QR report photos, then close-out photos.
  for (const row of source.correctiveActions) {
    const capaId = capaIds.get(row.id)

    if (!capaId) continue
    for (const list of map.capaPhotoLists(map.unwrapPayload(row.source_payload))) {
      copyPhotos({ module: 'corrective_actions', resourceType: 'corrective_action', resourceId: capaId, sourceTable: 'industrial_corrective_actions', row, values: list.values, label: list.label })
    }
  }

  if (newCapas.length) {
    sql.push(
      `insert into public.forge_corrective_action_sequences (organization_id, next_value) values (${lit(org)}, ${capaNext})` +
        ' on conflict (organization_id) do update set next_value = greatest(public.forge_corrective_action_sequences.next_value, excluded.next_value);'
    )
  }

  // ---- forms: each form (published as version 1, as 2.0's own import does), then its submissions -------------------
  const formTemplateIds = new Map(target.links.filter(row => row.source_table === 'industrial_form_definitions').map(row => [row.source_id, row.target_id]))
  const importedForm = new Map(target.importedForms.map(row => [row.source_id, row.id]))
  const importedVersion = new Map(target.importedFormVersions.map(row => [row.template_id, row]))
  const importedDraft = new Map(target.importedFormDrafts.map(row => [row.id, row]))
  const importedVersions = new Map()

  for (const row of target.importedFormAllVersions) importedVersions.set(row.template_id, [...(importedVersions.get(row.template_id) || []), row])
  // Firebase-imported submissions name their form by its Firestore id, which 1.0 keeps as the form's source_document_id.
  const definitionByAnyId = new Map()

  for (const row of source.formDefinitions) {
    definitionByAnyId.set(String(row.id), row)
    if (row.source_document_id) definitionByAnyId.set(String(row.source_document_id), row)
  }

  const restoreFormWording = (row, templateId, parsed) => {
    const fieldsOf = schema => (schema && Array.isArray(schema.fields) ? schema.fields : [])
    const restore = schema => formRules.restoreMissingContentText(fieldsOf(schema), parsed.schema.fields)
    const draft = importedDraft.get(templateId)
    const versions = importedVersions.get(templateId) || []
    const latest = versions[versions.length - 1]
    let restored = 0
    let published = 0

    if (latest && Number(draft?.current_version) === Number(latest.version)) {
      const fixed = restore(latest.schema)

      if (fixed.restored) {
        const versionId = crypto.randomUUID()
        const next = Number(latest.version) + 1
        const schema = { ...latest.schema, fields: fixed.fields }
        const same = JSON.stringify(fixed.fields)
        const repin = versions.filter(version => JSON.stringify(restore(version.schema).fields) === same).map(version => lit(version.id))

        restored = fixed.restored
        published = next
        sql.push(
          `insert into public.forge_form_template_versions (id, organization_id, template_id, version, title, schema) select ${lit(versionId)}, ${lit(org)}, ${lit(templateId)}, ${next}, ${lit(latest.title)}, ${lit(schema)} where exists (select 1 from public.forge_form_templates where id = ${lit(templateId)} and current_version = ${Number(latest.version)});`,
          `update public.forge_form_templates set current_version = ${next}, updated_at = now() where id = ${lit(templateId)} and current_version = ${Number(latest.version)} and exists (select 1 from public.forge_form_template_versions where id = ${lit(versionId)});`,
          `update public.forge_form_submissions set template_version_id = ${lit(versionId)} where template_id = ${lit(templateId)} and source_system = 'forge_1x' and template_version_id in (${repin.join(', ')}) and exists (select 1 from public.forge_form_template_versions where id = ${lit(versionId)});`
        )
      }
    }

    if (draft) {
      const fixed = restore(draft.schema)

      if (fixed.restored) {
        restored = Math.max(restored, fixed.restored)
        sql.push(`update public.forge_form_templates set schema = ${lit({ ...draft.schema, fields: fixed.fields })} where id = ${lit(templateId)} and schema = ${lit(draft.schema)};`)
      }
    }

    if (restored) {
      problem('forms', 'industrial_form_definitions', row.id, `Form "${parsed.title}": ${restored} text block${restored === 1 ? '' : 's'} copied without wording; the 1.0 wording is put back${published ? ` (published as version ${published})` : ''}.`)
    }
  }

  /** What a submission needs from its 2.0 form: the form, the version to pin, and the fields to key answers to. */
  const formTargets = new Map()

  const parseForm = row => {
    const payload = map.unwrapPayload(row.source_payload)

    return formRules.parseFormCatalog({
      formTemplates: [{ ...payload, id: row.id, title: map.text(row.title) || payload.title || payload.name, status: row.status, schema_json: row.schema_json, archived_at: row.archived_at }]
    }).templates[0]
  }

  // Forms changed in 1.0 since they were copied, before the submissions: ones sent on the new form answer its fields.
  // A published version never changes, so new fields are published as the next version; older submissions keep theirs.
  const formsCaughtUp = new Map()

  for (const batch of catchUp.batches('forms', 'industrial_form_definitions', 'forge_form_templates', source.formDefinitions)) {
    const rows = target.catchUp.rows('public.forge_form_templates', batch.map(item => item.link.target_id))

    for (const { row, link: made, before: copied } of batch) {
      const id = made.target_id
      const current = rows.get(id)

      if (!current) continue
      const [before, after] = [parseForm(copied), parseForm(row)]
      const usable = parsed => Boolean(parsed && parsed.schema.fields.length && !parsed.problems.some(message => /too large/.test(message)))
      const fieldsOf = (form, parsed) => ({
        title: parsed.title,
        description: parsed.description,
        category: parsed.category,
        status: parsed.status,
        schema: parsed.schema,
        location_id: form.site_id ? siteLocation.get(form.site_id) || null : null,
        division_id: form.department_id ? departmentDivision.get(form.department_id) || null : null,
        archived_at: parsed.status === 'archived' ? form.archived_at || form.updated_at || form.created_at : null
      })
      const readable = usable(before) && usable(after)
      // An early copy left out text-block wording (restoreFormWording): that is still what the copy wrote.
      const withoutWording = readable && Array.isArray(current.schema?.fields) && sameValue(formRules.restoreMissingContentText(current.schema.fields, before.schema.fields).fields, before.schema.fields)
      const versions = importedVersions.get(id) || []
      const latest = versions[versions.length - 1]
      const { brought } = catchUp.settle({
        module: 'forms',
        sourceTable: 'industrial_form_definitions',
        row,
        link: made,
        before: copied,
        hold: readable ? null : { reason: 'its 1.0 form has no fields 2.0 can read, or is too large', always: true },
        parts: readable
          ? [
              {
                table: 'public.forge_form_templates',
                id,
                current,
                variants: [{ before: fieldsOf(copied, before), after: fieldsOf(row, after) }, ...(withoutWording ? [{ before: { schema: current.schema }, after: { schema: after.schema } }] : [])],
                followers: { archived_at: 'status' },
                groups: [['schema', 'status']],
                touch: { updated_at: now },
                check: () => (latest && Number(current.current_version) !== Number(latest.version) ? [{ fields: ['schema', 'status'], reason: 'its published versions changed in 2.0' }] : [])
              }
            ]
          : []
      })

      if (!brought.some(field => ['schema', 'status', 'title'].includes(field))) continue
      const title = brought.includes('title') ? after.title : current.title
      const schema = brought.includes('schema') ? after.schema : current.schema
      const publish = after.publish && (!latest || !sameValue(latest.schema, schema) || latest.title !== title) && !(brought.length === 1 && brought[0] === 'status' && latest)

      if (!publish) continue
      const versionId = crypto.randomUUID()
      const next = latest ? Number(latest.version) + 1 : 1
      const was = Number(current.current_version) || 0

      sql.push(
        `insert into public.forge_form_template_versions (id, organization_id, template_id, version, title, schema) select ${lit(versionId)}, ${lit(org)}, ${lit(id)}, ${next}, ${lit(title)}, ${lit(schema)} where exists (select 1 from public.forge_form_templates where id = ${lit(id)} and current_version = ${was} and schema = ${lit(schema)});`,
        `update public.forge_form_templates set current_version = ${next} where id = ${lit(id)} and current_version = ${was} and exists (select 1 from public.forge_form_template_versions where id = ${lit(versionId)});`
      )
      problem('forms', 'industrial_form_definitions', row.id, `Form "${title}" changed in 1.0; published as version ${next}.`)
      formsCaughtUp.set(row.id, { id, versionId, fields: after.schema.fields, idMap: after.idMap, title })
    }
  }

  for (const row of source.formDefinitions) {
    const parsed = parseForm(row)
    const done = formTemplateIds.get(row.id) || importedForm.get(String(row.id)) || (row.source_document_id ? importedForm.get(String(row.source_document_id)) : null)

    if (done) {
      // Answers are keyed to the fields of the version 2.0 has now. 1.0 field ids become the same 2.0 ids every time.
      const version = importedVersion.get(done)

      formTargets.set(row.id, {
        id: done,
        versionId: version ? version.id : null,
        fields: version ? formSchema.normalizeFormSchema(version.schema).schema.fields : parsed ? parsed.schema.fields : [],
        idMap: parsed ? parsed.idMap : {},
        title: parsed ? parsed.title : 'Form'
      })
      if (!formTemplateIds.has(row.id)) link('industrial_form_definitions', row, 'forge_form_templates', done)

      // Copied before 1.0's text-block wording came across (it sat in source_payload, not schema_json). Published
      // versions never change, so the latest version with its wording put back is published as the next version, the
      // working copy gets it too, and submissions copied from 1.0 onto a version that differs only by that wording
      // move to the new one (1.0 showed them the wording). Each statement only applies while what it read is unchanged.
      if (formsCaughtUp.has(row.id)) formTargets.set(row.id, formsCaughtUp.get(row.id))
      else if (parsed) restoreFormWording(row, done, parsed)

      counts.forms.source += 1
      counts.forms.copied += 1
      continue
    }

    if (!parsed || !parsed.schema.fields.length || parsed.problems.some(message => /too large/.test(message))) {
      problem('forms', 'industrial_form_definitions', row.id, `Form "${map.cleanName(row.title) || row.id}" not copied: ${parsed && parsed.schema.fields.length ? 'it is too large for 2.0' : 'it has no fields'}.`)
      counts.forms.skipped += 1
      continue
    }

    for (const message of parsed.problems) problem('forms', 'industrial_form_definitions', row.id, message)

    const id = crypto.randomUUID()
    const versionId = crypto.randomUUID()
    const updated = new Date(String(row.updated_at || row.created_at)).toISOString()
    const archived = parsed.status === 'archived'

    sql.push(
      insert('public.forge_form_templates', {
        id,
        organization_id: org,
        title: parsed.title,
        description: parsed.description,
        category: parsed.category,
        status: parsed.status,
        schema: parsed.schema,
        current_version: parsed.publish ? 1 : 0,
        location_id: row.site_id ? siteLocation.get(row.site_id) || null : null,
        division_id: row.department_id ? departmentDivision.get(row.department_id) || null : null,
        source_system: formRules.FORM_IMPORT_SOURCE_SYSTEM,
        source_id: String(row.id),
        created_at: new Date(String(row.created_at)).toISOString(),
        updated_at: updated,
        archived_at: archived ? (row.archived_at ? new Date(String(row.archived_at)).toISOString() : updated) : null
      })
    )
    if (parsed.publish) sql.push(insert('public.forge_form_template_versions', { id: versionId, organization_id: org, template_id: id, version: 1, title: parsed.title, schema: parsed.schema, published_at: updated }))

    formTargets.set(row.id, { id, versionId: parsed.publish ? versionId : null, fields: parsed.schema.fields, idMap: parsed.idMap, title: parsed.title })
    link('industrial_form_definitions', row, 'forge_form_templates', id)
    counts.forms.source += 1
    counts.forms.toCopy += 1
  }

  // Automatic EHS Director signature: 1.0 trusted a form's setting only when its audit log showed that director turning
  // it on, and this tool doesn't read 1.0's audit log. So it's turned on in 2.0 only for the forms the mapping file
  // lists (autoSignatures), once, for the same director's 2.0 login; 2.0 signs with it only while they hold
  // forms.sign_director company-wide and have a saved signature.
  const autoSignatures = new Set((mapping.autoSignatures || []).map(String))

  for (const row of source.formDefinitions) {
    const setting = map.autoEhsSignature(row.source_payload)
    const form = formTargets.get(row.id)
    const name = `Form "${map.cleanName(row.title) || row.id}"`

    if (!setting || !form || existing('industrial_form_definitions', row.id, 'forge_form_templates.auto_signature')) continue

    const user = userTarget.get(setting.userId)

    if (!autoSignatures.has(String(row.id))) {
      problem('forms', 'industrial_form_definitions', row.id, `${name} signs automatically with an EHS Director's saved signature in 1.0. It doesn't in 2.0 until the mapping file lists it in autoSignatures.`)
    } else if (!user) {
      problem('forms', 'industrial_form_definitions', row.id, `${name}: the EHS Director whose signature it signs with in 1.0 has no 2.0 login, so it doesn't sign automatically in 2.0.`)
    } else {
      sql.push(
        `update public.forge_form_templates set auto_signature = jsonb_build_object('user_id', (${user})::text, 'enabled_at', ${lit(setting.enabledAt)}, 'include_supervisor', ${lit(setting.includeSupervisor)}) where id = ${lit(form.id)};`
      )
      link('industrial_form_definitions', row, 'forge_form_templates.auto_signature', form.id, { untimed: true })
      problem('forms', 'industrial_form_definitions', row.id, `${name} signs automatically in 2.0 as in 1.0 (autoSignatures), once its EHS Director has a saved signature and signs for the whole company.`)
    }
  }

  const submissionIds = new Map(target.links.filter(row => row.source_table === 'industrial_form_submissions').map(row => [row.source_id, row.target_id]))
  const importedSubmission = new Map(target.importedSubmissions.map(row => [row.source_id, row.id]))
  const usedFormNumbers = new Set(target.formNumbers)
  const formNext = { ...target.formSequences }
  const pendingSubmissions = []
  const copiedSubmissions = []

  /** The 1.0 form a submission belongs to, and what its 2.0 form needs. */
  const formOf = row => {
    const payload = map.unwrapPayload(row.source_payload)
    const formId = row.form_definition_id || [payload.templateId, payload.formTemplateId, payload.formDefinitionId].map(map.text).find(Boolean)
    const definition = formId ? definitionByAnyId.get(String(formId)) : null

    return { payload, formId, definition, form: definition ? formTargets.get(definition.id) : null }
  }

  /** A submission's answers as 2.0's form keys them (and its photo answers' 1.0 values, field by field). */
  const answersOf = (row, payload, definition, form) => {
    const parsed = formRules.parseFormCatalog({
      formSubmissions: [
        { id: row.id, form_definition_id: definition.id, title: map.text(row.title) || map.text(payload.formTitle) || map.text(payload.templateName), status: row.status, answers: row.answers, source_payload: row.source_payload, submitted_at: row.submitted_at, created_at: row.created_at, archived_at: row.archived_at }
      ]
    }).submissions[0]

    return { parsed, mapped: formRules.mapLegacyAnswers(form.fields, form.idMap, parsed.rawAnswers, parsed.submittedAt) }
  }

  for (const row of source.formSubmissions) {
    const done = submissionIds.get(row.id) || importedSubmission.get(String(row.id)) || (row.source_document_id ? importedSubmission.get(String(row.source_document_id)) : null)

    if (done) {
      if (!submissionIds.has(row.id)) link('industrial_form_submissions', row, 'forge_form_submissions', done)
      copiedSubmissions.push({ row, id: done })
      counts.forms.source += 1
      counts.forms.copied += 1
      continue
    }

    const { payload, formId, definition, form } = formOf(row)

    if (!form) {
      problem('forms', 'industrial_form_submissions', row.id, `Submission not copied: its form (${formId || 'none named'}) isn't one of this company's 1.0 forms that could be copied.`)
      counts.forms.skipped += 1
      continue
    }

    const { parsed, mapped } = answersOf(row, payload, definition, form)

    if (mapped.problems.some(message => /too large/.test(message))) {
      problem('forms', 'industrial_form_submissions', row.id, 'Submission not copied: its answers are too large for 2.0.')
      counts.forms.skipped += 1
      continue
    }

    // Photos are copied as evidence below, so 2.0's own import note about leaving them out doesn't apply.
    for (const message of mapped.problems.filter(message => !/embedded photo/.test(message))) problem('forms', 'industrial_form_submissions', row.id, message)
    counts.forms.source += 1

    // Who it's about: 1.0's own link to the person first, then the employee number, matched as 2.0's kiosk and import do.
    // Read as 1.0's form-subject.ts reads it: these keys, in the answers, the payload and the payload's nested records.
    const subjectBags = [map.unwrapPayload(row.answers), payload, ...['answers', 'responses', 'fields', 'data'].map(key => map.record(payload[key])).filter(Boolean)]
    const personnelSource = subjectBags
      .flatMap(bag => SUBJECT_PERSONNEL_ID_KEYS.map(key => map.text(bag[key])))
      .find(value => UUID.test(value))
    let subject = personnelSource ? personnelIds.get(personnelSource) || null : null

    if (!subject && mapped.employeeNumber) {
      const key = map.employeeNumberKey(mapped.employeeNumber)

      if (key && numberKeys.has(key)) subject = raw(`(select id from public.forge_personnel where organization_id = ${lit(org)} and archived_at is null and employee_number_key = ${lit(key)} limit 1)`)
      else problem('forms', 'industrial_form_submissions', row.id, `Employee number "${mapped.employeeNumber}" matches no person in 2.0, so the submission isn't linked to anyone.`)
    }

    const createdAt = parsed.createdAt || new Date(String(row.created_at)).toISOString()
    const submittedAt = parsed.status === 'draft' ? null : parsed.submittedAt || createdAt
    const updatedAt = new Date(String(row.updated_at || row.created_at)).toISOString()
    const siteId = row.site_id || definition.site_id
    const departmentId = row.department_id || definition.department_id

    pendingSubmissions.push({
      row,
      photos: mapped.photos,
      sortAt: submittedAt || createdAt,
      values: {
        template_id: form.id,
        template_version_id: form.versionId,
        title: (parsed.title === 'Form submission' ? form.title : parsed.title).slice(0, 300) || 'Form submission',
        status: parsed.status,
        answers: mapped.answers,
        subject_personnel_id: subject,
        location_id: siteId ? siteLocation.get(siteId) || null : null,
        division_id: departmentId ? departmentDivision.get(departmentId) || null : null,
        submitted_at: submittedAt,
        source_system: formRules.FORM_IMPORT_SOURCE_SYSTEM,
        source_id: String(row.id),
        created_at: createdAt,
        updated_at: updatedAt,
        archived_at: parsed.status === 'archived' ? (row.archived_at ? new Date(String(row.archived_at)).toISOString() : updatedAt) : null
      }
    })
  }

  // Numbered FRM-<year>-000001 by the year each was submitted, in that order, after any 2.0 already has.
  pendingSubmissions.sort((a, b) => a.sortAt.localeCompare(b.sortAt))

  for (const item of pendingSubmissions) {
    const year = Number(item.sortAt.slice(0, 4))
    let value = Number(formNext[year] || 1)
    let number

    do {
      number = `FRM-${year}-${String(value).padStart(6, '0')}`
      value += 1
    } while (usedFormNumbers.has(number))

    usedFormNumbers.add(number)
    formNext[year] = value
    const id = crypto.randomUUID()

    sql.push(insert('public.forge_form_submissions', { id, organization_id: org, submission_number: number, ...item.values }))
    sql.push(
      insert('public.forge_form_submission_activity', {
        organization_id: org,
        submission_id: id,
        activity_type: 'imported',
        message: 'Copied from Forge 1.0.',
        metadata: { source_system: formRules.FORM_IMPORT_SOURCE_SYSTEM, source_id: String(item.row.id) }
      })
    )
    link('industrial_form_submissions', item.row, 'forge_form_submissions', id)
    copiedSubmissions.push({ row: item.row, id, photos: item.photos })
    counts.forms.toCopy += 1
  }

  // Photo answers of every copied submission (copied now or before): stored as evidence, their ids put in the answer.
  for (const item of copiedSubmissions) {
    let photos = item.photos

    if (!photos) {
      const { payload, definition, form } = formOf(item.row)

      photos = definition && form ? answersOf(item.row, payload, definition, form).mapped.photos : {}
    }

    for (const [fieldId, values] of Object.entries(photos || {})) {
      const ids = copyPhotos({ module: 'forms', resourceType: 'form_submission', resourceId: item.id, sourceTable: 'industrial_form_submissions', row: item.row, values, label: 'Form photo from Forge 1.0' })

      if (ids.length) {
        sql.push(
          `update public.forge_form_submissions set answers = jsonb_set(coalesce(answers, '{}'::jsonb), array[${lit(fieldId)}], case when jsonb_typeof(answers->${lit(fieldId)}) = 'array' then answers->${lit(fieldId)} else '[]'::jsonb end || ${lit(ids)}) where id = ${lit(item.id)};`
        )
      }
    }
  }

  for (const [year, value] of Object.entries(formNext)) {
    if (Number(value) !== Number(target.formSequences[year] || 0)) {
      sql.push(
        `insert into public.forge_form_submission_sequences (organization_id, submission_year, next_value) values (${lit(org)}, ${Number(year)}, ${Number(value)})` +
          ' on conflict (organization_id, submission_year) do update set next_value = greatest(public.forge_form_submission_sequences.next_value, excluded.next_value);'
      )
    }
  }

  // ---- OSHA cases, then each establishment's Form 300A -------------------------------------------------------------
  const caseKeys = new Set(target.caseNumbers.map(row => `${row.location_id}|${row.calendar_year}|${row.case_number}`))
  const caseNext = new Map(target.caseSequences.map(row => [`${row.location_id}|${row.case_year}`, Number(row.next_value)]))
  const caseTouched = new Set()
  // What each OSHA case has on the log, for the workers' comp cases linked to them.
  const oshaCopies = new Map(target.oshaCopies.map(row => [row.id, row]))
  const incidentPeople = new Set()
  const personnelName = new Map(source.personnel.map(row => [row.id, map.cleanName(row.display_name)]))
  const oshaYears = new Set()

  const locationForDivision = (division, siteId) => (division && divisionLocation.get(map.nameKey(division))) || (siteId ? siteLocation.get(siteId) : null) || null

  // Cases with no division or site in 1.0 (mostly PENDING drafts) are placed, in this order, by: the location their
  // incident got in 2.0, else that 1.0 incident's site; the employee's 1.0 site (their record, else a display name
  // that is exactly one person, as supervisors are matched); an establishment naming exactly one mapped site or
  // OSHA division. What's left follows the mapping file's oshaUnplaced setting (default: skip, with a note).
  const incidentRows = new Map(source.incidents.map(row => [String(row.id), row]))
  const departmentSite = new Map(source.departments.map(row => [row.id, row.site_id || null]))
  const personSite = new Map(source.personnel.map(row => [row.id, row.site_id || (row.department_id ? departmentSite.get(row.department_id) : null) || null]))
  const establishmentPlaces = [
    ...source.sites.map(site => ({ names: [site.name, site.site_key], locationId: siteLocation.get(site.id) || null })),
    ...Object.keys(mapping.oshaDivisions || {}).map(name => ({ names: [name], locationId: divisionLocation.get(map.nameKey(name)) || null, division: name }))
  ]
  const unplacedLocation = choice => {
    const value = map.text(choice)

    if (!value || value === 'skip') return null

    return siteLocation.get(value.replace(/^site:/, '')) || (target.locations.some(row => row.id === value) ? value : null)
  }

  const placeCase = (payload, preview, sourceIncident, sourcePersonnel) => {
    const incidentRow = sourceIncident ? incidentRows.get(sourceIncident) : null

    if (incidentRow) {
      const copied = incidentIds.get(sourceIncident)
      const read = readIncidents.get(incidentRow.id)
      const siteId = incidentRow.site_id || (read && UUID.test(read.siteId) ? read.siteId : null)

      if (copied && incidentLocation.get(copied)) return { locationId: incidentLocation.get(copied), how: 'the location its incident has in 2.0' }
      if (siteId && siteLocation.get(siteId)) return { locationId: siteLocation.get(siteId), how: "its incident's 1.0 site" }
    }

    const byName = ['Privacy Case', 'Unknown employee'].includes(preview.oshaCase.employee_name) ? null : names.get(map.nameKey(preview.oshaCase.employee_name))
    const person = sourcePersonnel && personSite.has(sourcePersonnel) ? sourcePersonnel : byName

    if (person && personSite.get(person) && siteLocation.get(personSite.get(person))) {
      return { locationId: siteLocation.get(personSite.get(person)), how: person === sourcePersonnel ? "the employee's 1.0 site" : `the 1.0 site of ${map.cleanName(preview.oshaCase.employee_name)}, matched by name` }
    }

    const establishment = map.caseEstablishment(payload)
    const named = map.placeFromEstablishment(establishment, establishmentPlaces)

    if (named) return { locationId: named.locationId, division: named.division, how: `its establishment "${establishment}"` }

    return null
  }

  // Cases that carry a 1.0 number claim it first, earliest injury first; a later case with the same number is
  // renumbered, and cases without one are numbered after them. created_at alone isn't a reliable order (imports).
  const hasNumber = row => Boolean(map.text(map.unwrapPayload(row.source_payload).caseNumber))
  const incidentOf = incidentResolver(source)
  const caseOrder = [...source.oshaCases].sort(
    (x, y) => Number(hasNumber(y)) - Number(hasNumber(x)) || String(x.record_date || x.created_at).localeCompare(String(y.record_date || y.created_at)) || String(x.id).localeCompare(String(y.id))
  )

  for (const row of caseOrder) {
    counts.osha.source += 1
    if (existing('industrial_osha_cases', row.id, 'forge_osha_cases')) {
      counts.osha.copied += 1
      continue
    }

    const payload = map.unwrapPayload(row.source_payload)
    const sourceIncident = incidentOf(payload)
    const linkedIncident = readIncidents.get(sourceIncident)
    const sourcePersonnel = row.personnel_id || (UUID.test(map.text(payload.personnelId)) ? map.text(payload.personnelId) : null)
    const preview = map.mapOshaCase(row, { locationId: null, divisionId: null, personnelId: null, incidentId: null, linkedIncident: linkedIncident ? { ...linkedIncident.payload, ...linkedIncident } : null, personnelName: personnelName.get(sourcePersonnel), today })
    const skip = message => {
      problem('osha', 'industrial_osha_cases', row.id, `Not copied: ${message}`)
      counts.osha.skipped += 1
    }

    let locationId = locationForDivision(preview.division, row.site_id)
    let placedDivision = null

    if (!locationId) {
      const placed = placeCase(payload, preview, sourceIncident, sourcePersonnel)
      const group = map.unplacedGroup(preview.oshaCase.recordability)
      const fallback = unplacedLocation(mapping.oshaUnplaced?.[group])

      if (placed) {
        locationId = placed.locationId
        placedDivision = placed.division || null
        problem('osha', 'industrial_osha_cases', row.id, `No division or site in 1.0${preview.division ? ` that maps to a location ("${preview.division}")` : ''}; placed by ${placed.how}.`)
      } else if (fallback) {
        locationId = fallback
        problem('osha', 'industrial_osha_cases', row.id, `Nothing in 1.0 places this ${group === 'notRecordable' ? 'not recordable' : group} case; put where the mapping file's oshaUnplaced.${group} says.`)
      } else {
        const establishment = map.caseEstablishment(payload)
        const why = `no 2.0 location: no division${preview.division ? ` mapped ("${preview.division}")` : ''} or site, and neither its incident, its employee nor its establishment${establishment ? ` ("${establishment}")` : ''} names one.`
        const copiedIncident = sourceIncident ? incidentIds.get(sourceIncident) : null

        if (group === 'recordable') {
          // A recordable case belongs on an OSHA 300 log: it is never left out quietly. Plan and verify call it out,
          // and switch refuses the osha module until oshaUnplaced.recordable says where it goes.
          problem('osha', 'industrial_osha_cases', row.id, `Recordable case NOT copied: ${why} Needs a decision before switching OSHA: set oshaUnplaced.recordable to the location whose log it belongs on, then apply again.`, { needs_decision: true })
          counts.osha.skipped += 1
        } else if (group === 'pending') {
          skip(
            `${why} It is an undecided (pending) draft, left out by design.` +
              (copiedIncident ? ' Its incident was copied, so the OSHA decision can be made from the incident in 2.0.' : ' It has no copied incident: if it needs an OSHA decision, make it in 2.0 from the incident report.')
          )
        } else skip(`${why} To place not recordable cases like it, set oshaUnplaced.notRecordable in the mapping file.`)
        continue
      }
    }

    if (!preview.oshaCase.injury_date) {
      skip('it has no injury date.')
      continue
    }

    if (preview.oshaCase.injury_date > today) {
      skip('its injury date is in the future.')
      continue
    }

    const mapped = map.mapOshaCase(row, {
      locationId,
      divisionId: divisionOf(preview.division) || divisionOf(placedDivision),
      personnelId: sourcePersonnel ? personnelIds.get(sourcePersonnel) || null : null,
      incidentId: sourceIncident ? incidentIds.get(sourceIncident) || null : null,
      linkedIncident: linkedIncident ? { ...linkedIncident.payload, ...linkedIncident } : null,
      personnelName: personnelName.get(sourcePersonnel),
      today
    })

    for (const message of mapped.problems) problem('osha', 'industrial_osha_cases', row.id, message)

    // One open case per incident and employee, as in 2.0.
    if (mapped.oshaCase.incident_id && mapped.oshaCase.status !== 'voided') {
      const pair = `${mapped.oshaCase.incident_id}|${mapped.oshaCase.personnel_id || ''}`

      if (incidentPeople.has(pair)) {
        problem('osha', 'industrial_osha_cases', row.id, 'Another case already covers this incident and employee; copied without the incident link.')
        mapped.oshaCase.incident_id = null
      } else incidentPeople.add(pair)
    }

    const year = mapped.year
    const sequenceKey = `${locationId}|${year}`
    let number = map.caseNumber(mapped.sourceCaseNumber, year)

    if (!number || caseKeys.has(`${sequenceKey}|${number}`)) {
      let value = caseNext.get(sequenceKey) || 1

      while (caseKeys.has(`${sequenceKey}|${year}-${String(value).padStart(3, '0')}`)) value += 1
      if (number) problem('osha', 'industrial_osha_cases', row.id, `Case number ${mapped.sourceCaseNumber} is already used on that log; renumbered ${year}-${String(value).padStart(3, '0')}.`)
      number = `${year}-${String(value).padStart(3, '0')}`
    }

    caseKeys.add(`${sequenceKey}|${number}`)
    caseNext.set(sequenceKey, Math.max(caseNext.get(sequenceKey) || 1, Number(number.slice(5)) + 1))
    caseTouched.add(sequenceKey)
    oshaYears.add(sequenceKey)

    const id = crypto.randomUUID()

    sql.push(insert('public.forge_osha_cases', { id, organization_id: org, case_number: number, ...mapped.oshaCase }))
    oshaCopies.set(id, mapped.oshaCase)
    link('industrial_osha_cases', row, 'forge_osha_cases', id)
    counts.osha.toCopy += 1
  }

  for (const key of caseTouched) {
    const [locationId, year] = key.split('|')

    sql.push(
      `insert into public.forge_osha_case_sequences (organization_id, location_id, case_year, next_value) values (${lit(org)}, ${lit(locationId)}, ${Number(year)}, ${caseNext.get(key)})` +
        ' on conflict (organization_id, location_id, case_year) do update set next_value = greatest(public.forge_osha_case_sequences.next_value, excluded.next_value);'
    )
  }

  // Cases changed in 1.0 since they were copied. One on a certified 300A, or on another log, is never changed here: 2.0
  // wants the summary reopened, or the case voided and entered again. A closed case, and one deleted in 1.0, are only
  // reported unless the mapping file's catchUp says to follow 1.0.
  const certifiedYears = new Set(target.establishmentYears.filter(row => row.status === 'certified').map(row => `${row.location_id}|${row.year}`))
  const readAsCase = row => {
    const payload = map.unwrapPayload(row.source_payload)
    const sourceIncident = incidentOf(payload)
    const linkedIncident = readIncidents.get(sourceIncident)
    const sourcePersonnel = row.personnel_id || (UUID.test(map.text(payload.personnelId)) ? map.text(payload.personnelId) : null)
    const mapped = map.mapOshaCase(row, {
      locationId: null,
      divisionId: null,
      personnelId: sourcePersonnel ? personnelIds.get(sourcePersonnel) || null : null,
      incidentId: sourceIncident ? incidentIds.get(sourceIncident) || null : null,
      linkedIncident: linkedIncident ? { ...linkedIncident.payload, ...linkedIncident } : null,
      personnelName: personnelName.get(sourcePersonnel),
      today
    })
    const { location_id: _place, created_at: _created, ...fields } = mapped.oshaCase

    return { fields: { ...fields, division_id: divisionOf(mapped.division) }, location: locationForDivision(mapped.division, row.site_id), injuryDate: fields.injury_date }
  }

  for (const batch of catchUp.batches('osha', 'industrial_osha_cases', 'forge_osha_cases', source.oshaCases)) {
    const rows = target.catchUp.rows('public.forge_osha_cases', batch.map(item => item.link.target_id))

    for (const { row, link: made, before: copied } of batch) {
      const id = made.target_id
      const current = rows.get(id)

      if (!current) continue
      const [before, after] = [readAsCase(copied), readAsCase(row)]
      const hold =
        current.status === 'voided'
          ? { reason: 'it is voided in 2.0, which 2.0 never changes' }
          : certifiedYears.has(`${current.location_id}|${current.calendar_year}`)
            ? { reason: 'its Form 300A is certified in 2.0' }
            : before.location !== after.location
              ? { reason: 'it moved to another log (division or site) in 1.0: void it in 2.0 and enter it on the other', always: true }
              : null

      catchUp.settle({
        module: 'osha',
        sourceTable: 'industrial_osha_cases',
        row,
        link: made,
        before: copied,
        hold,
        locked: after.fields.status === 'voided' ? 'it was deleted in 1.0' : current.status === 'closed' ? 'it is closed in 2.0' : null,
        parts: [
          {
            table: 'public.forge_osha_cases',
            id,
            current,
            variants: [{ before: before.fields, after: after.fields }],
            followers: { closed_at: 'status', voided_at: 'status', void_reason: 'status' },
            // 2.0 takes a case's class, outcome and days as one answer.
            groups: [['recordability', 'is_privacy_case', 'case_outcome', 'case_type', 'days_away', 'restricted_days', 'date_of_death']],
            check: (final, set) => {
              const held = []
              const paired = final.incident_id && target.oshaCopies.some(other => other.id !== id && other.status !== 'voided' && other.incident_id === final.incident_id && other.personnel_id === final.personnel_id)

              if (!final.injury_date || final.injury_date > today || String(final.injury_date).slice(0, 4) !== String(current.injury_date).slice(0, 4)) held.push({ fields: ['injury_date'], reason: 'its injury year changed (or is missing), which 2.0 only takes as a new case' })
              if (paired && ('incident_id' in set || 'personnel_id' in set)) held.push({ fields: ['incident_id', 'personnel_id'], reason: 'another 2.0 case already covers that incident and employee' })

              return held
            }
          }
        ]
      })
    }
  }

  // Form 300A details: the division setting, then the older per-site copies.
  const summaries = []
  const byDivision = map.record(source.settings['osha.form300A.divisions']) || {}

  // The setting is keyed by a lowercased division; show it as the division is spelled elsewhere in 1.0.
  const divisionShown = new Map(oshaDivisions(source).map(name => [map.nameKey(name), name]))

  for (const [key, years] of Object.entries(byDivision)) {
    const division = divisionShown.get(map.nameKey(key)) || map.cleanName(key)

    for (const [year, meta] of Object.entries(map.record(years) || {})) summaries.push({ sourceId: `division:${map.nameKey(key)}:${year}`, locationId: locationForDivision(division, null), year: Number(year), meta: map.read300A(meta, division), label: `${division} ${year}` })
  }

  for (const site of source.sites) {
    const years = map.record(map.unwrapPayload(site.source_payload).oshaForm300A) || {}

    for (const [year, meta] of Object.entries(years)) summaries.push({ sourceId: `site:${site.id}:${year}`, locationId: siteLocation.get(site.id), year: Number(year), meta: map.read300A(meta, map.cleanName(site.name)), label: `${map.cleanName(site.name)} ${year}` })
  }

  const takenYears = new Set(target.establishmentYears.map(row => `${row.location_id}|${row.year}`))

  for (const summary of summaries) {
    counts.osha.source += 1
    if (existing('osha_form300a', summary.sourceId, 'forge_osha_establishment_years')) {
      counts.osha.copied += 1
      continue
    }

    const key = `${summary.locationId}|${summary.year}`

    if (!summary.locationId || !summary.meta || !(summary.year >= 2000 && summary.year <= 2100) || takenYears.has(key)) {
      problem('osha', 'osha_form300a', summary.sourceId, `Form 300A for ${summary.label} not copied: ${!summary.locationId ? 'no 2.0 location' : takenYears.has(key) ? 'that location already has a summary for the year in 2.0' : 'no details'}.`)
      counts.osha.skipped += 1
      continue
    }

    takenYears.add(key)
    const id = crypto.randomUUID()
    const { certifier_name, certifier_title, certifier_phone, certification_date, ...details } = summary.meta

    sql.push(insert('public.forge_osha_establishment_years', { id, organization_id: org, location_id: summary.locationId, year: summary.year, ...details, status: 'draft' }))

    if (map.isCertifiable(summary.meta)) {
      sql.push(`select 1 from public.forge_certify_osha_establishment_year(${lit(org)}, ${lit(id)}, 1, ${lit(certifier_name)}, ${lit(certifier_title)}, ${lit(certifier_phone)}, ${lit(certification_date)}, null);`)
    } else if (certifier_name || certification_date) {
      problem('osha', 'osha_form300a', summary.sourceId, `Form 300A for ${summary.label} was missing details 2.0 needs to certify it; copied as a draft.`)
    }

    link('osha_form300a', { id: summary.sourceId, updated_at: null, ...summary.meta, year: summary.year }, 'forge_osha_establishment_years', id)
    counts.osha.toCopy += 1
  }

  // ---- training: courses, assignments, graded completions, then training records with their certificates ---------
  // 2.0 keeps one kind of history: a completion of a course by a person. 1.0's LMS courses become courses; its
  // training records name their course in words, and become completions of the course with that name (or code),
  // which is added when 2.0 has none. People are found by their copied personnel record, else their 1.0 login, else
  // their employee number. Certificate uploads stay where 1.0 stored them, as incident files do.
  const courseIds = new Map(target.courses.map(row => [map.nameKey(row.title), row.id]))
  const courseByCode = new Map(target.courses.filter(row => row.course_code).map(row => [map.nameKey(row.course_code), row.id]))
  const sourceCourse = new Map()

  // Newest first, so a course 1.0 has in several editions under one title keeps its latest edition's details.
  const newestFirst = (a, b) => String(b.created_at).localeCompare(String(a.created_at)) || String(a.id).localeCompare(String(b.id))

  for (const row of [...source.trainingCourses].sort(newestFirst)) {
    counts.training.source += 1
    // A 1.0 course with the same name as one already in 2.0 (or copied earlier in this run) is merged into it, and
    // linked under its own target name: the link index allows one plain link per 2.0 row, and any number of .merged.
    const done =
      existing('industrial_training_sources', row.id, 'forge_training_courses') ||
      existing('industrial_training_sources', row.id, 'forge_training_courses.merged')

    if (done) {
      sourceCourse.set(row.id, done)
      counts.training.copied += 1
      continue
    }

    const course = map.mapTrainingCourse(row)
    let id = courseIds.get(map.nameKey(course.title))
    const matched = Boolean(id)

    if (matched) problem('training', 'industrial_training_sources', row.id, `Matched to the 2.0 course "${course.title}" that already exists.`)
    else {
      id = crypto.randomUUID()
      sql.push(insert('public.forge_training_courses', { id, organization_id: org, ...course }))
      courseIds.set(map.nameKey(course.title), id)
    }

    sourceCourse.set(row.id, id)
    link('industrial_training_sources', row, matched ? 'forge_training_courses.merged' : 'forge_training_courses', id)
    counts.training.toCopy += 1
  }

  // Courses changed in 1.0 since they were copied.
  for (const targetTable of ['forge_training_courses', 'forge_training_courses.merged']) {
    for (const batch of catchUp.batches('training', 'industrial_training_sources', targetTable, source.trainingCourses)) {
      const rows = target.catchUp.rows('public.forge_training_courses', batch.map(item => item.link.target_id))
      const fieldsOf = course => {
        const { title, description, is_active } = map.mapTrainingCourse(course)

        return { title, description, is_active }
      }

      for (const { row, link: made, before: copied } of batch) {
        const id = made.target_id
        const current = rows.get(id)

        if (!current) continue
        const { brought } = catchUp.settle({
          module: 'training',
          sourceTable: 'industrial_training_sources',
          row,
          link: made,
          before: copied,
          hold: targetTable.endsWith('.merged') ? { reason: 'it was matched to a 2.0 course that has its own details' } : null,
          parts: [
            {
              table: 'public.forge_training_courses',
              id,
              current,
              variants: [{ before: fieldsOf(copied), after: fieldsOf(row) }],
              touch: { updated_at: now },
              check: final => {
                const other = courseIds.get(map.nameKey(final.title))

                return other && other !== id ? [{ fields: ['title'], reason: '2.0 already has a course with that title' }] : []
              }
            }
          ]
        })

        if (brought.includes('title')) courseIds.set(map.nameKey(map.mapTrainingCourse(row).title), id)
      }
    }
  }

  /** The 2.0 course for a course named in words (and maybe a code): by code, then by name, else a new course. */
  const courseFor = (title, code) => {
    const byCode = code ? courseByCode.get(map.nameKey(code)) : null

    if (byCode) return byCode
    const key = map.nameKey(title)
    const done = existing('training_course_name', key, 'forge_training_courses') || courseIds.get(key)

    if (done) {
      if (code && !courseByCode.has(map.nameKey(code))) courseByCode.set(map.nameKey(code), done)
      return done
    }

    const id = crypto.randomUUID()
    const freeCode = code && !courseByCode.has(map.nameKey(code)) ? code : null

    sql.push(insert('public.forge_training_courses', { id, organization_id: org, title: map.cleanName(title).slice(0, 200) || 'Training', course_code: freeCode, is_active: true, custom_data: { source_system: 'forge_1x', named_in: 'training records' } }))
    courseIds.set(key, id)
    if (freeCode) courseByCode.set(map.nameKey(freeCode), id)
    link('training_course_name', { id: key, updated_at: null }, 'forge_training_courses', id)

    return id
  }

  const personnelByLogin = new Map(source.personnel.filter(row => UUID.test(map.text(row.user_auth_id))).map(row => [map.text(row.user_auth_id), row.id]))
  // 1.0 people by employee number, archived ones included: the 1.0 id, or null when two share the number.
  const sourceByNumber = new Map()

  for (const person of source.personnel) {
    const key = map.employeeNumberKey(person.employee_number)

    if (key) sourceByNumber.set(key, sourceByNumber.has(key) ? null : person.id)
  }

  // People 1.0 knows only from training records: an employee number on a record that would be copied, with no 1.0
  // personnel record (mostly former employees). Each number becomes one inactive 2.0 person, linked by its key, so the
  // history has someone to belong to. 2.0's active people are matched first, as before.
  const trainingPeople = new Map()
  const trainingNumbers = new Map()

  for (const row of source.trainingRecords) {
    const read = map.readTrainingRecord(row, timeZone)
    const key = map.employeeNumberKey(read.employeeNumber)

    if (!key || read.archived || !read.completion || (row.personnel_id && personnelIds.get(row.personnel_id))) continue
    // Added by an earlier apply: 2.0 has the number now, so it is counted here rather than matched afresh.
    if (sourceByNumber.has(key) || (numberKeys.has(key) && !existing('training_employee_number', key, 'forge_personnel'))) continue
    const seen = trainingNumbers.get(key)

    if (!seen) trainingNumbers.set(key, { employeeNumber: read.employeeNumber, name: read.employeeName, records: 1 })
    else {
      seen.records += 1
      if (!seen.name) seen.name = read.employeeName
    }
  }

  for (const [key, { employeeNumber, name, records }] of trainingNumbers) {
    counts.training_people.source += 1
    const done = existing('training_employee_number', key, 'forge_personnel')

    if (done) {
      trainingPeople.set(key, done)
      counts.training_people.copied += 1
      continue
    }

    const id = crypto.randomUUID()

    sql.push(insert('public.forge_personnel', { id, organization_id: org, ...map.mapTrainingOnlyPerson(employeeNumber, name) }))
    trainingPeople.set(key, id)
    link('training_employee_number', { id: key, updated_at: null }, 'forge_personnel', id)
    problem('training_people', 'training_employee_number', key, `Employee number ${employeeNumber} has no 1.0 personnel record; added to 2.0 as an inactive person${name ? ` (${name})` : ''} with their ${records} training record(s).`)
    counts.training_people.toCopy += 1
  }

  if (trainingNumbers.size) {
    problem('training_people', 'training_employee_number', null, `${trainingNumbers.size} employee number(s) on 1.0 training records have no 1.0 personnel record: each is an inactive 2.0 person holding that training (${counts.training_people.copied} already added, ${counts.training_people.toCopy} to add).`)
  }

  /** A person's 2.0 record: an id, SQL that finds one by employee number, or null. */
  const trainee = ({ personnelId, userId, employeeNumber }) => {
    const direct = (personnelId && personnelIds.get(personnelId)) || (userId && personnelByLogin.has(userId) ? personnelIds.get(personnelByLogin.get(userId)) : null)

    if (direct) return { id: direct, key: direct }
    const key = map.employeeNumberKey(employeeNumber)

    if (key && numberKeys.has(key)) return { id: raw(`(select id from public.forge_personnel where organization_id = ${lit(org)} and archived_at is null and employee_number_key = ${lit(key)} limit 1)`), key: `number:${key}` }
    // Not active in 2.0: the copy of the one 1.0 person with that number (archived, or copied without it), else the
    // person added for training records alone.
    const known = (key && sourceByNumber.get(key) && personnelIds.get(sourceByNumber.get(key))) || (key && trainingPeople.get(key))

    if (known) return { id: known, key: known }

    return null
  }

  const assignmentKeys = new Set(target.trainingAssignmentKeys)
  const assignments = new Map(source.trainingAssignments.map(row => [row.id, row]))
  const assigneeTarget = new Map()

  for (const row of source.trainingAssignees) {
    const assignment = assignments.get(row.assignment_id)

    counts.training.source += 1
    const done = existing('industrial_training_assignment_assignees', row.id, 'forge_training_assignments')

    if (done) {
      assigneeTarget.set(row.id, done)
      counts.training.copied += 1
      continue
    }

    const person = trainee({ personnelId: row.personnel_id, userId: row.user_id, employeeNumber: row.employee_number })
    const courseId = assignment ? (assignment.source_id && sourceCourse.get(assignment.source_id)) || courseFor(assignment.title, null) : null

    if (!assignment || !person) {
      problem('training', 'industrial_training_assignment_assignees', row.id, `Assignment of "${map.cleanName(assignment?.title) || 'training'}" not copied: ${!assignment ? 'its assignment is gone in 1.0' : 'the person has no 2.0 record'}.`)
      counts.training.skipped += 1
      continue
    }

    const mapped = map.mapTrainingAssignment(row, assignment, timeZone)
    let at = Date.parse(mapped.assigned_at)

    // 2.0 keeps one assignment of a course to a person at a time stamp; a second one a moment apart is the same in 1.0's eyes.
    while (assignmentKeys.has(`${courseId}|${person.key}|${at}`)) at += 1
    assignmentKeys.add(`${courseId}|${person.key}|${at}`)
    const id = crypto.randomUUID()

    sql.push(insert('public.forge_training_assignments', { id, organization_id: org, course_id: courseId, personnel_id: person.id, ...mapped, assigned_at: new Date(at).toISOString() }))
    assigneeTarget.set(row.id, id)
    link('industrial_training_assignment_assignees', row, 'forge_training_assignments', id)
    counts.training.toCopy += 1
  }

  // Assignments changed in 1.0 since they were copied, mostly finished there. 2.0 shows an assignment's own status: the
  // completion copied for it below doesn't finish it.
  for (const batch of catchUp.batches('training', 'industrial_training_assignment_assignees', 'forge_training_assignments', source.trainingAssignees)) {
    const rows = target.catchUp.rows('public.forge_training_assignments', batch.map(item => item.link.target_id))
    const whose = row => trainee({ personnelId: row.personnel_id, userId: row.user_id, employeeNumber: row.employee_number })?.key || null

    for (const { row, link: made, before: copied } of batch) {
      const current = rows.get(made.target_id)
      const assignment = assignments.get(row.assignment_id)

      if (!current || !assignment) continue
      const fieldsOf = assignee => {
        const { status, due_date, notes, canceled_at, cancel_reason } = map.mapTrainingAssignment(assignee, assignment, timeZone)

        return { status, due_date, notes, canceled_at, cancel_reason }
      }
      const moved = String(copied.assignment_id) !== String(row.assignment_id) || (whose(copied) && whose(copied) !== whose(row))

      catchUp.settle({
        module: 'training',
        sourceTable: 'industrial_training_assignment_assignees',
        row,
        link: made,
        before: copied,
        hold: moved ? { reason: 'it is another person or assignment in 1.0 now', always: true } : null,
        parts: [
          {
            table: 'public.forge_training_assignments',
            id: made.target_id,
            current,
            variants: [{ before: fieldsOf(copied), after: fieldsOf(row) }],
            followers: { canceled_at: 'status', cancel_reason: 'status' },
            touch: { updated_at: now },
            check: final => (current.status === 'canceled' || (current.status === 'completed' && final.status === 'canceled') ? [{ fields: ['status', 'due_date', 'notes'], reason: `2.0 doesn't change a ${current.status} assignment this way` }] : [])
          }
        ]
      })
    }
  }

  // A passed course is in 1.0 twice, as a graded completion and a training record: 2.0 gets one completion, linked to both.
  const trainingPairs = map.pairTrainingRows(source.trainingCompletions, source.trainingRecords)
  const pairOfCompletion = new Map(trainingPairs.map(pair => [pair.completionId, pair]))
  const pairOfRecord = new Map(trainingPairs.map(pair => [pair.recordId, pair]))
  const liveCompletions = new Set(target.liveCompletions)

  /** Gives the kept 2.0 completion what only the other 1.0 row has. */
  const fillCompletion = (id, { assignment_id = null, expires_at = null, instructor = null, certificate_number = null, notes = null }) => {
    if (!assignment_id && !expires_at && !instructor && !certificate_number && !notes) return
    sql.push(
      `update public.forge_training_completions set assignment_id = coalesce(assignment_id, ${lit(assignment_id)}::uuid), ` +
        `expires_at = coalesce(expires_at, case when ${lit(expires_at)}::date >= (completed_at at time zone 'UTC')::date then ${lit(expires_at)}::date end), ` +
        `instructor = coalesce(instructor, ${lit(instructor)}), certificate_number = coalesce(certificate_number, ${lit(certificate_number)}), ` +
        `notes = left(concat_ws(E'\\n\\n', notes, ${lit(notes)}), 4000) where id = ${lit(id)} and archived_at is null;`
    )
  }

  /**
   * A pair an earlier apply copied as two completions: `keep` takes what only `drop` has (attachments too, which can't
   * be moved, so they are added again under their own ids), `drop` is archived, and its 1.0 row is linked to `keep`.
   */
  const mergeCompletions = (keep, drop, sourceTable, sourceId) => {
    sql.push(
      `with moved as (delete from public.forge_training_completion_files where completion_id = ${lit(drop)} returning *) ` +
        `insert into public.forge_training_completion_files (id, organization_id, completion_id, storage_bucket, storage_path, file_name, content_type, byte_size, uploaded_by, created_at, removed_at, removed_by) ` +
        `select id, organization_id, ${lit(keep)}, storage_bucket, storage_path, file_name, content_type, byte_size, uploaded_by, created_at, removed_at, removed_by from moved;`,
      `update public.forge_training_completions k set assignment_id = coalesce(k.assignment_id, d.assignment_id), ` +
        `expires_at = coalesce(k.expires_at, case when d.expires_at >= (k.completed_at at time zone 'UTC')::date then d.expires_at end), ` +
        `instructor = coalesce(k.instructor, d.instructor), certificate_number = coalesce(k.certificate_number, d.certificate_number), ` +
        // The copy's own "Attempt 2 in 1.0" is on both; anything else in the notes is someone's words.
        `notes = left(concat_ws(E'\\n\\n', k.notes, nullif(btrim(regexp_replace(coalesce(d.notes, ''), 'Attempt [0-9]+ in 1\\.0(, passing mark [0-9.]+%|\\.)?', ''), E' \\n'), '')), 4000) ` +
        `from public.forge_training_completions d where k.id = ${lit(keep)} and d.id = ${lit(drop)} and k.archived_at is null;`,
      `update public.forge_training_completions set archived_at = now(), archive_reason = 'Duplicate: Forge 1.0 kept this course completion twice.' where id = ${lit(drop)} and archived_at is null;`,
      `update public.forge_legacy_links set target_id = ${lit(keep)} where organization_id = ${lit(org)} and source_table = ${lit(sourceTable)} and source_id = ${lit(sourceId)} and target_table = 'forge_training_completions';`
    )
    linked.set(`${sourceTable}|${sourceId}|forge_training_completions`, keep)
  }

  // Paper quizzes, whose training record is the one to keep: they wait until the records are copied.
  const awaitingRecord = []
  const copyCompletion = ({ row, courseId, person, assignmentId }) => {
    const id = crypto.randomUUID()

    sql.push(insert('public.forge_training_completions', { id, organization_id: org, assignment_id: assignmentId, course_id: courseId, personnel_id: person.id, ...map.mapTrainingCompletion(row) }))
    link('industrial_training_completions', row, 'forge_training_completions', id)
    counts.training.toCopy += 1
  }

  for (const row of source.trainingCompletions) {
    counts.training.source += 1
    if (existing('industrial_training_completions', row.id, 'forge_training_completions')) {
      counts.training.copied += 1
      continue
    }

    const assignment = row.assignment_id ? assignments.get(row.assignment_id) : null
    const sourceId = row.source_id || assignment?.source_id
    const courseId = (sourceId && sourceCourse.get(sourceId)) || (assignment ? courseFor(assignment.title, null) : null)
    const person = trainee({ personnelId: row.personnel_id, employeeNumber: row.employee_number })

    if (!courseId || !person) {
      problem('training', 'industrial_training_completions', row.id, `Completion not copied: ${!courseId ? 'its course is gone in 1.0' : 'the person has no 2.0 record'}.`)
      counts.training.skipped += 1
      continue
    }

    const assignmentId = row.assignee_id ? assigneeTarget.get(row.assignee_id) || null : null
    const pair = pairOfCompletion.get(String(row.id))
    const kept = pair && existing('industrial_training_records', pair.recordId, 'forge_training_completions')

    // Its training record is already in 2.0, or (a paper quiz) is the one to keep: linked to that, once it is there.
    if (kept) {
      fillCompletion(kept, { assignment_id: assignmentId })
      link('industrial_training_completions', row, 'forge_training_completions', kept)
      counts.training.toCopy += 1
      continue
    }

    const copy = { row, courseId, person, assignmentId }

    if (pair?.keep === 'record') awaitingRecord.push(copy)
    else copyCompletion(copy)
  }

  const recordCompletion = new Map(target.links.filter(row => row.source_table === 'industrial_training_records').map(row => [row.source_id, row.target_id]))
  const recordRead = new Map()

  for (const row of source.trainingRecords) {
    const read = map.readTrainingRecord(row, timeZone)

    recordRead.set(row.id, read)
    if (read.archived) {
      if (!recordCompletion.has(row.id)) {
        problem('training', 'industrial_training_records', row.id, 'Not copied: deleted (archived) in 1.0.')
        counts.training.skipped += 1
      }
      continue
    }

    counts.training.source += 1
    const pair = pairOfRecord.get(String(row.id))
    const graded = pair ? existing('industrial_training_completions', pair.completionId, 'forge_training_completions') : null

    if (recordCompletion.has(row.id)) {
      const copied = recordCompletion.get(row.id)

      // Two live completions of one attempt. When someone already archived either in 2.0, only one shows: left as it is.
      if (graded && graded !== copied && liveCompletions.has(graded) && liveCompletions.has(copied)) {
        if (pair.keep === 'record') mergeCompletions(copied, graded, 'industrial_training_completions', pair.completionId)
        else {
          mergeCompletions(graded, copied, 'industrial_training_records', String(row.id))
          recordCompletion.set(row.id, graded)
        }
        counts.training.toCopy += 1
      } else counts.training.copied += 1
      continue
    }

    if (graded) {
      const { expires_at, instructor, certificate_number } = read.completion || {}

      for (const message of read.problems) problem('training', 'industrial_training_records', row.id, message)
      fillCompletion(graded, { expires_at, instructor, certificate_number, notes: map.text(map.unwrapPayload(row.source_payload).notes) || null })
      link('industrial_training_records', row, 'forge_training_completions', graded)
      recordCompletion.set(row.id, graded)
      counts.training.toCopy += 1
      continue
    }

    const person = trainee({ personnelId: row.personnel_id, employeeNumber: read.employeeNumber })

    if (!read.completion || !person) {
      problem('training', 'industrial_training_records', row.id, `"${read.courseTitle}" not copied: ${!read.completion ? 'it has no completion date in 1.0' : `the person ${read.employeeNumber ? `(employee number ${read.employeeNumber}) ` : ''}has no 2.0 record`}.`)
      counts.training.skipped += 1
      continue
    }

    for (const message of read.problems) problem('training', 'industrial_training_records', row.id, message)
    const id = crypto.randomUUID()

    sql.push(insert('public.forge_training_completions', { id, organization_id: org, course_id: courseFor(read.courseTitle, read.courseCode), personnel_id: person.id, ...read.completion }))
    recordCompletion.set(row.id, id)
    link('industrial_training_records', row, 'forge_training_completions', id)
    counts.training.toCopy += 1
  }

  for (const copy of awaitingRecord) {
    const kept = recordCompletion.get(pairOfCompletion.get(String(copy.row.id)).recordId)

    if (!kept) {
      copyCompletion(copy)
      continue
    }
    fillCompletion(kept, { assignment_id: copy.assignmentId })
    link('industrial_training_completions', copy.row, 'forge_training_completions', kept)
    counts.training.toCopy += 1
  }

  // Training records changed in 1.0 since they were copied. Certificates added there are copied below, as rows of their
  // own, so a record with nothing else changed only has its snapshot brought up to date.
  for (const batch of catchUp.batches('training', 'industrial_training_records', 'forge_training_completions', source.trainingRecords)) {
    const idOf = item => recordCompletion.get(item.row.id) || item.link.target_id
    const rows = target.catchUp.rows('public.forge_training_completions', batch.map(idOf))
    const identity = (row, read) => JSON.stringify([map.nameKey(read.courseTitle), map.nameKey(read.courseCode), map.employeeNumberKey(read.employeeNumber)])

    for (const item of batch) {
      const { row, link: made, before: copied } = item
      const id = idOf(item)
      const current = rows.get(id)

      if (!current) continue
      const [before, after] = [map.readTrainingRecord(copied, timeZone), map.readTrainingRecord(row, timeZone)]
      const fieldsOf = read => {
        const { completed_at, expires_at, score, result, instructor, certificate_number, notes, approved_at } = read.completion

        return { completed_at, expires_at, score, result, instructor, certificate_number, notes, approved_at }
      }
      const hold =
        after.archived && !before.archived
          ? { reason: 'it was deleted in 1.0', always: true }
          : !after.completion || !before.completion
            ? { reason: 'it has no completion date in 1.0 now', always: true }
            : identity(copied, before) !== identity(row, after) || String(copied.personnel_id || row.personnel_id) !== String(row.personnel_id || copied.personnel_id)
              ? { reason: 'it is for another person or course in 1.0 now', always: true }
              : current.archived_at
                ? { reason: 'it is archived in 2.0' }
                : null

      catchUp.settle({
        module: 'training',
        sourceTable: 'industrial_training_records',
        row,
        link: made,
        before: copied,
        hold,
        parts:
          before.completion && after.completion
            ? [
                {
                  table: 'public.forge_training_completions',
                  id,
                  current,
                  variants: [{ before: fieldsOf(before), after: fieldsOf(after) }],
                  followers: { approved_at: 'completed_at' },
                  groups: [['completed_at', 'expires_at']],
                  touch: { updated_at: now },
                  check: final => [
                    ...(current.certificate_number && final.certificate_number !== current.certificate_number ? [{ fields: ['certificate_number'], reason: "2.0 doesn't change a certificate number" }] : []),
                    ...(current.source !== 'manual' ? [{ fields: ['completed_at', 'score'], reason: "2.0 doesn't change a graded quiz's score and date" }] : [])
                  ]
                }
              ]
            : []
      })
    }
  }

  // Certificates on every copied training record (copied now or before), at most 10 a record as 2.0 allows.
  for (const row of source.trainingRecords) {
    const completionId = recordCompletion.get(row.id)

    if (!completionId || recordRead.get(row.id).archived) continue
    let kept = 0

    for (const file of recordRead.get(row.id).certificates) {
      counts.certificates.source += 1
      if (existing('forge_documents', file.documentId, 'forge_training_completion_files')) {
        counts.certificates.copied += 1
        kept += 1
        continue
      }

      const document = documents.get(file.documentId)
      const contentType = map.text(document?.mime_type).toLowerCase() || file.contentType.toLowerCase()
      const why =
        documentProblem(document, map.MAX_TRAINING_FILE_BYTES) ||
        (map.text(document.source).toUpperCase() !== 'INDUSTRIAL_TRAINING_RECORD'
          ? "it isn't a training record upload in 1.0"
          : !map.TRAINING_FILE_TYPES.includes(contentType)
            ? `2.0 doesn't keep "${contentType}" files on training records`
            : legacyPaths.has(document.object_key)
              ? 'that 1.0 file is already recorded on another 2.0 record'
              : kept >= 10
                ? '2.0 keeps at most 10 attachments a training record'
                : null)

      if (why) {
        problem('certificates', 'forge_documents', file.documentId, `Certificate "${file.fileName}" on training record ${row.id} not copied: ${why}.`)
        counts.certificates.skipped += 1
        continue
      }

      const id = crypto.randomUUID()
      const uploader = document.uploaded_by_user_id ? userTarget.get(String(document.uploaded_by_user_id)) : null

      sql.push(
        insert('public.forge_training_completion_files', {
          id,
          organization_id: org,
          completion_id: completionId,
          storage_bucket: LEGACY_DOCUMENTS_BUCKET,
          storage_path: document.object_key,
          file_name: map.evidenceFileName(document.original_filename || file.fileName),
          content_type: contentType,
          byte_size: Number(document.file_size_bytes),
          uploaded_by: uploader ? raw(uploader) : null,
          created_at: document.uploaded_at || document.created_at
        })
      )
      legacyPaths.add(document.object_key)
      link('forge_documents', document, 'forge_training_completion_files', id)
      kept += 1
      counts.certificates.toCopy += 1
    }
  }

  // ---- training content (port slice 39a): materials, versions with their sections and questions, and groups --------
  const content = counts.training_content
  const byCourse = rows => {
    const lists = new Map()

    for (const row of rows) if (row.source_id) lists.set(row.source_id, [...(lists.get(row.source_id) || []), row])

    return courseId => lists.get(courseId) || []
  }
  const foldersOf = new Map(target.trainingFolders.map(row => [`${row.course_id}|${map.nameKey(row.name)}`, row.id]))
  const folderTarget = new Map()

  for (const row of source.trainingFolders) {
    if (row.archived_at) continue
    content.source += 1
    const done = existing('industrial_training_source_folders', row.id, 'forge_training_material_folders')
    const courseId = sourceCourse.get(row.source_id)

    if (done) {
      folderTarget.set(row.id, done)
      content.copied += 1
      continue
    }

    if (!courseId) {
      problem('training_content', 'industrial_training_source_folders', row.id, `Folder "${row.name}" not copied: its course is gone in 1.0.`)
      content.skipped += 1
      continue
    }

    const name = map.cleanName(row.name).slice(0, 200) || 'Folder'
    const key = `${courseId}|${map.nameKey(name)}`
    let id = foldersOf.get(key)

    if (!id) {
      id = crypto.randomUUID()
      sql.push(insert('public.forge_training_material_folders', { id, organization_id: org, course_id: courseId, name, sort_order: Number(row.sort_order) || 0, created_at: row.created_at }))
      foldersOf.set(key, id)
    }

    folderTarget.set(row.id, id)
    link('industrial_training_source_folders', row, 'forge_training_material_folders', id)
    content.toCopy += 1
  }

  // 1.0's library also holds materials of no course; 2.0's belong to one. A material an assignment pins goes with that
  // course, and the rest go on one archived course that only holds files.
  const LIBRARY_COURSE = 'Training library (Forge 1.0)'
  const pinnedCourse = new Map(source.trainingAssignments.filter(row => row.material_id && row.source_id).map(row => [row.material_id, row.source_id]))
  let libraryCourse = existing('training_course_name', '1.0 material library', 'forge_training_courses')
  const materialTarget = new Map()

  for (const row of source.trainingMaterials) {
    if (row.archived_at) continue
    content.source += 1
    const done = existing('industrial_training_materials', row.id, 'forge_training_materials')

    if (done) {
      materialTarget.set(row.id, done)
      content.copied += 1
      continue
    }

    const document = documents.get(row.document_id)
    const contentType = (map.text(document?.mime_type) || map.text(row.mime_type)).toLowerCase()
    const why =
      documentProblem(document, map.MAX_TRAINING_MATERIAL_BYTES) ||
      (map.text(document.source).toUpperCase() !== 'INDUSTRIAL_TRAINING'
        ? "it isn't a training material upload in 1.0"
        : !map.TRAINING_MATERIAL_TYPES.includes(contentType)
          ? `2.0 doesn't keep "${contentType}" files as training materials`
          : legacyPaths.has(document.object_key)
            ? 'that 1.0 file is already recorded on another 2.0 record'
            : null)

    if (why) {
      problem('training_content', 'industrial_training_materials', row.id, `Material "${row.title}" not copied: ${why}.`)
      content.skipped += 1
      continue
    }

    let courseId = sourceCourse.get(row.source_id) || sourceCourse.get(pinnedCourse.get(row.id))

    if (!courseId) {
      if (!libraryCourse) {
        libraryCourse = crypto.randomUUID()
        sql.push(insert('public.forge_training_courses', { id: libraryCourse, organization_id: org, title: LIBRARY_COURSE, description: "Holds the training materials that weren't on a course in Forge 1.0.", is_active: false, custom_data: { source_system: 'forge_1x', holds: 'materials without a course' } }))
        link('training_course_name', { id: '1.0 material library', updated_at: null }, 'forge_training_courses', libraryCourse)
      }
      courseId = libraryCourse
      problem('training_content', 'industrial_training_materials', row.id, `Material "${row.title}" is on no course in 1.0; it is in the archived course "${LIBRARY_COURSE}".`)
    }

    const id = crypto.randomUUID()
    const uploader = row.created_by_user_id ? userTarget.get(String(row.created_by_user_id)) : null

    sql.push(
      insert('public.forge_training_materials', {
        id,
        organization_id: org,
        course_id: courseId,
        folder_id: courseId === sourceCourse.get(row.source_id) ? folderTarget.get(row.folder_id) || null : null,
        title: map.cleanName(row.title) || 'Material',
        description: map.text(row.description) || null,
        topic: map.trainingTopic(row.category),
        file_name: map.evidenceFileName(row.original_filename || document.original_filename),
        storage_bucket: LEGACY_DOCUMENTS_BUCKET,
        storage_path: document.object_key,
        content_type: contentType,
        size_bytes: Number(document.file_size_bytes),
        uploaded_by: uploader ? raw(uploader) : null,
        uploaded_at: row.created_at
      })
    )
    legacyPaths.add(document.object_key)
    materialTarget.set(row.id, id)
    link('industrial_training_materials', row, 'forge_training_materials', id)
    content.toCopy += 1
  }

  // Questions deleted in 1.0 come along only when a quiz attempt used them, hidden from new quizzes.
  const answered = new Set(source.trainingAttempts.flatMap(row => (Array.isArray(row.question_ids) ? row.question_ids.map(String) : [])))
  const versionsOf = byCourse(source.trainingVersions)
  const questionsOf = byCourse(source.trainingQuestions.filter(row => !row.archived_at || answered.has(String(row.id))))
  const materialsOf = byCourse(source.trainingMaterials.filter(map.trainingMaterialShown))
  const assignmentsOf = byCourse(source.trainingAssignments.filter(row => !row.archived_at && map.text(row.status).toUpperCase() === 'ACTIVE'))
  const sectionsOf = new Map()

  for (const row of source.trainingSections) if (!row.archived_at) sectionsOf.set(row.version_id, [...(sectionsOf.get(row.version_id) || []), row])
  const sectionOrder = (a, b) => Number(a.sort_order) - Number(b.sort_order)
  const hasContent = new Set(target.coursesWithContent)
  const plainFirst = row => (linked.has(`industrial_training_sources|${row.id}|forge_training_courses`) ? 0 : 1)

  for (const course of [...source.trainingCourses].sort((a, b) => plainFirst(a) - plainFirst(b) || newestFirst(a, b))) {
    const courseId = sourceCourse.get(course.id)
    const title = map.cleanName(course.title) || 'Training course'
    const versions = versionsOf(course.id).filter(row => !row.archived_at)
    const sections = versions.flatMap(version => sectionsOf.get(version.id) || [])
    const questions = questionsOf(course.id)
    const rows = [
      ...versions.map(row => ['industrial_training_course_versions', row, 'forge_training_course_versions']),
      ...sections.map(row => ['industrial_training_course_sections', row, 'forge_training_sections']),
      ...questions.map(row => ['industrial_training_questions', row, 'forge_training_questions'])
    ]
    // What learners see: the materials 1.0's active assignments pin, else the earliest published one.
    const here = row => row && materialTarget.has(row.id) && map.trainingMaterialShown(row) && sourceCourse.get(row.source_id || pinnedCourse.get(row.id)) === courseId
    const pinned = [...new Set(assignmentsOf(course.id).map(row => row.material_id).filter(Boolean))].map(id => source.trainingMaterials.find(row => row.id === id)).filter(here)
    const shown = pinned.length ? pinned : materialsOf(course.id).filter(here).slice(0, 1)

    content.source += rows.length
    if (!rows.length && !shown.length) continue

    if (existing('training_course_content', course.id, 'forge_training_course_versions')) {
      const added = rows.filter(([sourceTable, row, targetTable]) => !existing(sourceTable, row.id, targetTable))
      const unread = added.filter(([sourceTable, row]) => sourceTable === 'industrial_training_questions' && map.mapTrainingQuestion(row).error)

      content.copied += rows.length - added.length
      content.skipped += added.length
      for (const [, row] of unread) problem('training_content', 'industrial_training_questions', row.id, `Question in "${title}" not copied: ${map.mapTrainingQuestion(row).error}.`)
      if (added.length > unread.length) problem('training_content', 'industrial_training_sources', course.id, `${added.length - unread.length} part(s) were added to "${title}" in 1.0 after its content was copied; add them in 2.0.`)
      continue
    }

    if (hasContent.has(courseId)) {
      if (rows.length) problem('training_content', 'industrial_training_sources', course.id, `Content of "${title}"${course.edition ? ` (edition ${course.edition})` : ''} not copied (${rows.length} part(s)): the 2.0 course already has content, from 2.0 or a newer 1.0 edition.`)
      content.skipped += rows.length
      continue
    }

    hasContent.add(courseId)
    const read = questions.map((row, index) => ({ row, index, ...map.mapTrainingQuestion(row) }))
    const usable = read.filter(item => item.question)
    const quiz = usable.filter(item => item.question.is_active).length

    for (const item of read) {
      if (item.error) {
        problem('training_content', 'industrial_training_questions', item.row.id, `Question in "${title}" not copied: ${item.error}.`)
        content.skipped += 1
      } else if (item.dropped) problem('training_content', 'industrial_training_questions', item.row.id, `Question in "${title}" has ${item.question.choices.length + item.dropped} answers; 2.0 shows 6, so ${item.dropped} wrong one(s) were left out.`)
    }

    const assignments = assignmentsOf(course.id).sort(newestFirst)
    const marks = [...new Set(assignments.map(row => Number(row.passing_percent)))]
    const plan = map.planTrainingVersions(course, versions, Boolean(quiz || shown.length))
    const live = plan.find(item => item.status === 'published') || plan.find(item => item.status === 'draft')

    // Nothing for a learner to open or answer: it can't be the published version.
    if (live.status === 'published' && !quiz && !shown.length && !(live.row && (sectionsOf.get(live.row.id) || []).length)) live.status = plan.some(item => item.status === 'draft') ? 'retired' : 'draft'
    if (marks.length > 1) problem('training_content', 'industrial_training_sources', course.id, `"${title}" has active 1.0 assignments with different passing marks (${marks.join('%, ')}%); 2.0 has one per course version: ${marks[0]}%, the newest assignment's.`)

    for (const item of plan) {
      const versionId = crypto.randomUUID()
      const own = item.row ? [...(sectionsOf.get(item.row.id) || [])].sort(sectionOrder) : []
      // 1.0 graded by the assignment's passing mark, not the version's.
      const passing = Number((item.current && marks[0]) || item.row?.passing_percent || 70)

      sql.push(
        insert('public.forge_training_course_versions', {
          id: versionId,
          organization_id: org,
          course_id: courseId,
          version_number: item.number,
          label: item.row ? map.text(item.row.version_label) || null : 'From Forge 1.0',
          status: 'draft',
          passing_percent: Math.min(100, Math.max(1, passing)),
          requires_acknowledgement: item.current,
          acknowledgement_text: item.current ? map.TRAINING_ACKNOWLEDGEMENT : null,
          effective_date: item.row?.effective_date || null,
          created_at: item.row?.created_at || course.created_at
        })
      )
      let order = 0

      // 1.0 let learners go to the quiz without opening the material; without a quiz, it is the course.
      if (item.current) {
        for (const material of shown) {
          sql.push(insert('public.forge_training_sections', { organization_id: org, version_id: versionId, title: map.cleanName(material.title) || 'Training material', material_id: materialTarget.get(material.id), sort_order: order++, is_required: !quiz }))
        }
      }

      for (const section of own) {
        const id = crypto.randomUUID()
        const { unread } = map.trainingSectionBody(section.content_json)

        sql.push(insert('public.forge_training_sections', { id, organization_id: org, version_id: versionId, ...map.mapTrainingSection(section), sort_order: order++ }))
        if (unread) problem('training_content', 'industrial_training_course_sections', section.id, `Section "${section.title}" of "${title}" has ${unread} block(s) with no text 1.0's player could show either; check it in 2.0.`)
        link('industrial_training_course_sections', section, 'forge_training_sections', id)
        content.toCopy += 1
      }

      if (item.current) {
        for (const { row, question, index } of usable) {
          const id = crypto.randomUUID()

          sql.push(insert('public.forge_training_questions', { id, organization_id: org, version_id: versionId, ...question, choices: raw(`array[${question.choices.map(lit).join(', ')}]::text[]`), sort_order: index }))
          if (item !== live) continue
          link('industrial_training_questions', row, 'forge_training_questions', id)
          content.toCopy += 1
        }
      }

      if (item.status !== 'draft') {
        const publishedAt = item.row ? item.row.published_at : course.published_at || course.created_at

        sql.push(`update public.forge_training_course_versions set status = ${lit(item.status)}, published_at = ${lit(publishedAt || null)} where id = ${lit(versionId)};`)
      }
      if (item.row) {
        link('industrial_training_course_versions', item.row, 'forge_training_course_versions', versionId)
        content.toCopy += 1
      }
      if (item === live) link('training_course_content', { id: course.id, updated_at: null }, 'forge_training_course_versions', versionId)
    }
  }

  // Groups with their people. 1.0's groups on a course only label it for filtering. In 2.0 a course on a group is one its
  // people must keep current, so the labels are noted for the company to decide.
  const groupByName = new Map(target.trainingGroups.map(row => [map.nameKey(row.name), row.id]))
  const groupTarget = new Map()

  for (const row of source.trainingGroups) {
    if (row.archived_at) continue
    content.source += 1
    const done = existing('industrial_training_groups', row.id, 'forge_training_groups')

    if (done) {
      groupTarget.set(row.id, done)
      content.copied += 1
      continue
    }

    const name = map.cleanName(row.name) || 'Training group'
    let id = groupByName.get(map.nameKey(name))

    if (id) problem('training_content', 'industrial_training_groups', row.id, `Matched to the 2.0 training group "${name}" that already exists; its people are added to it.`)
    else {
      id = crypto.randomUUID()
      sql.push(insert('public.forge_training_groups', { id, organization_id: org, name, description: map.text(row.description) || null, created_at: row.created_at }))
      groupByName.set(map.nameKey(name), id)
    }

    groupTarget.set(row.id, id)
    link('industrial_training_groups', row, 'forge_training_groups', id)
    const labels = [...new Set(source.trainingCourseGroups.filter(item => item.group_id === row.id).map(item => source.trainingCourses.find(course => course.id === item.source_id && !course.archived_at)).filter(Boolean).map(course => map.cleanName(course.title)))]

    if (labels.length) problem('training_content', 'industrial_training_groups', row.id, `1.0 labels these courses with the group "${name}": ${labels.join(', ')}. 1.0 only filtered by it; to make them required for the group, add them to it in 2.0.`)
    content.toCopy += 1
  }

  for (const row of source.trainingGroupMembers) {
    const groupId = groupTarget.get(row.group_id)

    if (!groupId) continue
    content.source += 1
    if (existing('industrial_training_group_members', row.id, 'forge_training_group_members')) {
      content.copied += 1
      continue
    }

    const person = trainee({ personnelId: row.personnel_id, userId: row.user_id, employeeNumber: null })

    if (!person) {
      problem('training_content', 'industrial_training_group_members', row.id, 'A person in a training group was not copied: they have no 2.0 record.')
      content.skipped += 1
      continue
    }

    sql.push(insert('public.forge_training_group_members', { group_id: groupId, personnel_id: person.id, organization_id: org, added_at: row.created_at }, ' on conflict do nothing'))
    link('industrial_training_group_members', row, 'forge_training_group_members.merged', groupId)
    content.toCopy += 1
  }

  // ---- training activity (port slice 39b): quiz attempts, learners' progress and kiosk links -----------------------
  const activity = counts.training_activity
  const time = value => Date.parse(value || '') || 0
  const oldest = (a, b) => time(a.started_at || a.acknowledged_at) - time(b.started_at || b.acknowledged_at) || String(a.id).localeCompare(String(b.id))
  const liveVersion = sourceId => (sourceId && existing('training_course_content', sourceId, 'forge_training_course_versions')) || null
  const copiedVersion = (versionId, sourceId) => (versionId && existing('industrial_training_course_versions', versionId, 'forge_training_course_versions')) || liveVersion(sourceId)
  const personnelById = new Map(source.personnel.map(row => [row.id, row]))
  const assigneesOf = new Map()

  for (const row of source.trainingAssignees) assigneesOf.set(row.assignment_id, [...(assigneesOf.get(row.assignment_id) || []), row])

  /** Every way 1.0 names one person: personnel record, login, and employee number (unless two people share it). */
  const namesOf = ({ personnel_id: personnelId, user_id: userId, employee_number: number }) => {
    const key = map.employeeNumberKey(number)
    const person = personnelById.get(personnelId || (userId && personnelByLogin.get(String(userId))) || (key && sourceByNumber.get(key)))
    const personKey = map.employeeNumberKey(person?.employee_number)

    return new Set([personnelId && `p:${personnelId}`, person && `p:${person.id}`, userId && `u:${userId}`, person?.user_auth_id && `u:${person.user_auth_id}`, key && sourceByNumber.get(key) !== null && `n:${key}`, personKey && sourceByNumber.get(personKey) !== null && `n:${personKey}`].filter(Boolean))
  }
  const assigneeFor = (assignmentId, who) => {
    const rows = assigneesOf.get(assignmentId) || []
    const names = namesOf(who)
    const known = rows.find(row => [...namesOf(row)].some(name => names.has(name)))

    if (known) return known.id
    // A number two people share still names one of them when only one is on this assignment, as 1.0 read it.
    const key = map.employeeNumberKey(who.employee_number)
    const numbered = key ? rows.filter(row => map.employeeNumberKey(row.employee_number) === key) : []

    return numbered.length === 1 ? numbered[0].id : null
  }

  const progressById = new Map(source.trainingProgress.map(row => [row.id, row]))
  const completionById = new Map(source.trainingCompletions.map(row => [row.id, row]))
  const completionOfAttempt = new Map(source.trainingCompletions.filter(row => row.attempt_id).map(row => [row.attempt_id, row]))
  const acknowledgedBy = new Map()
  let lostAcknowledgements = 0

  for (const row of [...source.trainingAcknowledgements].sort(oldest)) {
    const assigneeId = progressById.get(row.progress_id)?.assignee_id || completionById.get(row.completion_id)?.assignee_id || assigneeFor(map.record(row.request_metadata)?.assignmentId, row)

    if (assigneeId && assigneeTarget.has(assigneeId)) acknowledgedBy.set(assigneeId, [...(acknowledgedBy.get(assigneeId) || []), row])
    else lostAcknowledgements += 1
  }
  if (lostAcknowledgements) problem('training_activity', 'industrial_training_acknowledgements', null, `${lostAcknowledgements} acknowledgement(s) not copied: their assignment isn't in 2.0.`)

  const questionRow = new Map(source.trainingQuestions.map(row => [String(row.id), row]))
  const copiedQuestion = id => {
    const targetId = existing('industrial_training_questions', id, 'forge_training_questions')
    const kept = targetId && questionRow.has(id) ? map.mapTrainingQuestion(questionRow.get(id)).kept : null

    return kept ? { id: targetId, kept } : null
  }
  const lastNumber = new Map(target.trainingAttemptNumbers.map(row => [row.assignment_id, Number(row.last)]))
  const lastStart = new Map()
  let practice = 0
  let partial = 0

  for (const row of [...source.trainingAttempts].sort(oldest)) {
    if (row.archived_at) continue
    activity.source += 1
    const completion = completionOfAttempt.get(row.id) || null
    const assigneeId = completion?.assignee_id || (row.assignment_id && assigneeFor(row.assignment_id, row))
    const since = lastStart.get(assigneeId) || 0

    if (assigneeId) lastStart.set(assigneeId, time(row.started_at))
    if (existing('industrial_training_attempts', row.id, 'forge_training_attempts')) {
      activity.copied += 1
      continue
    }

    const assignmentId = assigneeId && assigneeTarget.get(assigneeId)

    if (!assignmentId) {
      if (!row.assignment_id && !completion) practice += 1
      else problem('training_activity', 'industrial_training_attempts', row.id, 'Quiz attempt not copied: 2.0 has no assignment for the person who took it.')
      activity.skipped += 1
      continue
    }

    const { attempt, questionIds, answers, missing } = map.mapTrainingAttempt(row, completion, assignments.get(row.assignment_id || completion?.assignment_id)?.passing_percent, copiedQuestion)
    // 1.0's kiosk asked for the acknowledgement just before the quiz: it is this attempt's when no other came between.
    const acknowledged = attempt.status === 'submitted' ? (acknowledgedBy.get(assigneeId) || []).filter(item => time(item.acknowledged_at) <= time(row.started_at) && time(item.acknowledged_at) > since).pop() : null
    const versionId = copiedVersion(row.course_version_id, row.source_id)
    const number = (lastNumber.get(assignmentId) || 0) + 1
    const id = crypto.randomUUID()
    const starter = row.user_id ? userTarget.get(String(row.user_id)) : null
    const completionId = completion && existing('industrial_training_completions', completion.id, 'forge_training_completions')
    const ofAssignment = column => raw(`(select ${column} from public.forge_training_assignments where id = ${lit(assignmentId)})`)

    lastNumber.set(assignmentId, number)
    if (missing) partial += 1
    sql.push(
      insert('public.forge_training_attempts', {
        id,
        organization_id: org,
        assignment_id: assignmentId,
        course_id: ofAssignment('course_id'),
        personnel_id: ofAssignment('personnel_id'),
        version_id: versionId,
        attempt_number: number,
        ...attempt,
        question_ids: raw(`array[${questionIds.map(lit).join(', ')}]::uuid[]`),
        answers: answers ? raw(`array[${answers.map(answer => (answer === null ? 'null' : Number(answer))).join(', ')}]::integer[]`) : null,
        acknowledged_at: acknowledged?.acknowledged_at || null,
        acknowledgement_text: acknowledged?.acknowledgement_text || null,
        started_by: starter ? raw(starter) : null,
        completion_id: completionId || null
      })
    )
    if (completionId) sql.push(`update public.forge_training_completions set attempt_id = coalesce(attempt_id, ${lit(id)}::uuid), version_id = coalesce(version_id, ${lit(versionId)}::uuid) where id = ${lit(completionId)} and archived_at is null;`)
    link('industrial_training_attempts', row, 'forge_training_attempts', id)
    activity.toCopy += 1
  }
  if (practice) problem('training_activity', 'industrial_training_attempts', null, `${practice} practice quiz(zes) not copied: they were on no assignment, and 2.0 keeps quizzes on assignments.`)
  if (partial) problem('training_activity', 'industrial_training_attempts', null, `${partial} quiz attempt(s) had questions 2.0 doesn't have; the attempts keep 1.0's score and the questions that were copied.`)

  // Progress is one row an assignment. An acknowledgement with no progress saved (a course of one material) makes one.
  const hasProgress = new Set(target.trainingProgress)
  const progressOf = new Map(source.trainingProgress.map(row => [row.assignee_id, row]))

  for (const assigneeId of new Set([...progressOf.keys(), ...acknowledgedBy.keys()])) {
    const row = progressOf.get(assigneeId)
    const acknowledgements = acknowledgedBy.get(assigneeId) || []
    const [first] = acknowledgements
    const [sourceTable, sourceRow] = row ? ['industrial_training_progress', row] : ['industrial_training_acknowledgements', first]

    activity.source += 1
    if (existing(sourceTable, sourceRow.id, 'forge_training_progress')) {
      activity.copied += 1
      continue
    }

    const assignmentId = assigneeTarget.get(assigneeId)
    const assignment = assignments.get(row?.assignment_id || source.trainingAssignees.find(item => item.id === assigneeId)?.assignment_id)
    const versionId = copiedVersion(row?.version_id || assignment?.course_version_id, assignment?.source_id)
    const why = !assignmentId ? "its assignment isn't in 2.0" : !versionId ? "its course has no content copied from this 1.0 edition" : hasProgress.has(assignmentId) ? 'the person already has progress in 2.0' : null

    if (why) {
      problem('training_activity', sourceTable, sourceRow.id, `Course progress not copied: ${why}.`)
      activity.skipped += 1
      continue
    }

    const done = (Array.isArray(row?.sections_completed) ? row.sections_completed : []).map(id => existing('industrial_training_course_sections', String(id), 'forge_training_sections')).filter(Boolean)
    const newest = acknowledgements[acknowledgements.length - 1]
    const opened = row?.first_opened_at || row?.created_at || first.acknowledged_at

    hasProgress.add(assignmentId)
    sql.push(
      insert('public.forge_training_progress', {
        assignment_id: assignmentId,
        organization_id: org,
        version_id: versionId,
        sections_completed: raw(`array[${[...new Set(done)].map(lit).join(', ')}]::uuid[]`),
        content_completed_at: row?.content_completed_at || null,
        first_opened_at: opened,
        last_accessed_at: row?.last_accessed_at || newest?.acknowledged_at || opened,
        acknowledged_at: newest?.acknowledged_at || null,
        acknowledgement_text: newest?.acknowledgement_text || null
      })
    )
    link(sourceTable, sourceRow, 'forge_training_progress', assignmentId)
    activity.toCopy += 1
  }

  // Kiosk QR codes keep working: 1.0 and 2.0 both keep the sha256 of the token, and 2.0's kiosk takes 1.0's tokens. The
  // QR of one assignment opens the kiosk too, where the employee finds that training with the rest of theirs. The
  // hash and the sealed token stay out of the link's snapshot.
  const kioskHash = new Map(target.portalLinks.map(row => [row.id, row.token_hash]))
  const openAssignment = row => !row.archived_at && map.text(row.status).toUpperCase() === 'ACTIVE'
  const kiosks = [
    ...source.trainingAccessLinks.filter(row => !row.archived_at).map(row => ['industrial_training_access_links', row]),
    ...source.trainingAssignments.filter(openAssignment).map(row => ['industrial_training_assignments', row])
  ]

  for (const [sourceTable, row] of kiosks) {
    const done = existing(sourceTable, row.id, 'forge_training_portal_links')
    const hash = map.kioskTokenHash(row.public_token_hash)
    const title = map.cleanName(row.title) || 'Training kiosk'

    if (!hash && !done) continue
    activity.source += 1
    if (done) {
      if (kioskHash.has(done) && kioskHash.get(done) !== hash) problem('training_activity', sourceTable, row.id, `The QR code of "${title}" was ${hash ? 'replaced' : 'turned off'} in 1.0 after it was copied: turn off its kiosk link in 2.0${hash ? ' and make a new one' : ''}.`)
      activity.copied += 1
      continue
    }

    const shared = sourceTable === 'industrial_training_access_links'
    const locationId = shared && row.site_id ? siteLocation.get(row.site_id) || null : null
    const off = !shared
      ? null
      : map.text(row.status).toUpperCase() !== 'ACTIVE'
        ? 'it is off in 1.0'
        : !source.trainingKioskOn
          ? "1.0's training kiosk is turned off for this company"
          : row.department_id
            ? 'it was for one department, and a 2.0 kiosk is for a location or everyone'
            : row.site_id && !locationId
              ? 'its site has no 2.0 location'
              : null
    const id = crypto.randomUUID()
    const maker = row.created_by_user_id ? userTarget.get(String(row.created_by_user_id)) : null
    const { public_token_hash: _hash, policy_json: _sealed, ...snapshot } = row

    if (off) problem('training_activity', sourceTable, row.id, `Kiosk link "${title}" is copied turned off: ${off}.`)
    sql.push(
      insert('public.forge_training_portal_links', {
        id,
        organization_id: org,
        title: shared ? title : `${title} (assignment QR)`,
        token_hash: hash,
        location_id: locationId,
        is_active: !off,
        expires_at: shared ? row.expires_at || null : null,
        created_by: maker ? raw(maker) : null,
        created_at: row.public_token_issued_at || row.created_at
      })
    )
    link(sourceTable, snapshot, 'forge_training_portal_links', id, { untimed: true })
    activity.toCopy += 1
  }

  // ---- disciplinary actions: on the copied person's file, with their write-ups as evidence where 1.0 stored them -----
  // Copied open or rescinded, as 1.0 holds them; 2.0 sets the points and the date they stop counting from the type and
  // date, as 1.0 did. A rescinded action keeps its reason.
  for (const row of source.disciplinaryActions) {
    counts.discipline.source += 1
    let actionId = existing('industrial_personnel_disciplinary_actions', row.id, 'forge_personnel_disciplinary_actions')

    if (actionId) counts.discipline.copied += 1
    else {
      const personId = personnelIds.get(row.personnel_id)
      const mapped = map.mapDisciplinaryAction(row)

      if (!personId || !mapped) {
        problem('discipline', 'industrial_personnel_disciplinary_actions', row.id, !personId ? "Not copied: the person it's on wasn't copied." : `Not copied: 2.0 has no "${map.text(row.action_type)}" action.`)
        counts.discipline.skipped += 1
        continue
      }

      for (const note of mapped.notes) problem('discipline', 'industrial_personnel_disciplinary_actions', row.id, note)
      actionId = crypto.randomUUID()
      const created = row.created_by_user_id ? userTarget.get(String(row.created_by_user_id)) : null
      const rescinder = row.rescinded_by_user_id ? userTarget.get(String(row.rescinded_by_user_id)) : null

      sql.push(
        insert('public.forge_personnel_disciplinary_actions', {
          id: actionId,
          organization_id: org,
          personnel_id: personId,
          ...mapped.action,
          created_by: created ? raw(created) : null,
          rescinded_by: mapped.action.status === 'rescinded' && rescinder ? raw(rescinder) : null
        })
      )
      link('industrial_personnel_disciplinary_actions', row, 'forge_personnel_disciplinary_actions', actionId)
      counts.discipline.toCopy += 1
    }

    // Write-ups: each stored 1.0 document once, as evidence on the action (one added in 1.0 later is copied too).
    for (const file of map.disciplineAttachments(row)) {
      counts.files.source += 1
      if (existing('forge_documents', file.documentId, 'forge_record_evidence')) {
        counts.files.copied += 1
        continue
      }

      const document = documents.get(file.documentId)
      const why =
        document && map.text(document.source).toUpperCase() !== 'INDUSTRIAL_PERSONNEL_DISCIPLINE'
          ? "it isn't a disciplinary write-up in 1.0"
          : documentProblem(document, map.MAX_FILE_BYTES) || (legacyPaths.has(document.object_key) ? 'that 1.0 file is already recorded on another 2.0 record' : null)

      if (why) {
        problem('discipline', 'forge_documents', file.documentId, `Write-up "${file.fileName}" on disciplinary action ${row.id} not copied: ${why}.`)
        counts.files.skipped += 1
        continue
      }

      const uploader = document.uploaded_by_user_id ? userTarget.get(String(document.uploaded_by_user_id)) : null
      const contentType = map.text(document.mime_type) || file.contentType || 'application/octet-stream'
      const id = crypto.randomUUID()

      sql.push(
        insert('public.forge_record_evidence', {
          id,
          organization_id: org,
          resource_type: 'disciplinary_action',
          resource_id: actionId,
          file_name: map.evidenceFileName(document.original_filename || file.fileName),
          storage_bucket: LEGACY_DOCUMENTS_BUCKET,
          storage_path: document.object_key,
          content_type: contentType,
          size_bytes: Number(document.file_size_bytes),
          evidence_type: map.evidenceType(contentType),
          description: 'Write-up from Forge 1.0',
          uploaded_by: uploader ? raw(uploader) : null,
          uploaded_at: document.uploaded_at || document.created_at,
          source_system: 'forge_1x'
        })
      )
      legacyPaths.add(document.object_key)
      link('forge_documents', document, 'forge_record_evidence', id)
      counts.files.toCopy += 1
    }
  }

  // ---- safety supplies: catalog, supply rooms, vendors, stock, lots, units, PPE assignments, then the history -------
  // Copied as 1.0 holds them now: what is on each shelf (with its levels and cost), the lots and units in it and who
  // holds PPE, then every stock transaction as 2.0's movement history (reports and usage go back as far as 1.0 does).
  // Then the work around it, open or closed: requests, purchase orders and receipts, counts, kits, inspections, transfers
  // and signed issues, so nothing has to be finished in 1.0 first.
  if (source.supplyItems.length || source.supplyRooms.length) {
    sql.push(`select set_config('forge.supply_workflow', 'on', true);`)
    sql.push(`select public.forge_supply_ensure_categories(${lit(org)});`)
  }

  const supplyCount = kind => (counts.supplies[kind] += 1)
  const supplyDone = (table, row, targetTable) => existing(table, row.id, targetTable)
  const categoryRef = new Map()
  const targetCategory = new Map(target.supplyCategories.map(row => [map.text(row.code).toUpperCase(), row.id]))

  for (const row of source.supplyCategories) {
    const code = map.text(row.code).toUpperCase().replace(/[^A-Z0-9_]+/g, '_').slice(0, 40) || 'CUSTOM'
    const done = supplyDone('industrial_supply_categories', row, 'forge_supply_categories')

    supplyCount('source')
    if (done) {
      categoryRef.set(row.id, done)
      supplyCount('copied')
      continue
    }

    // System categories (and any with a code 2.0 already has) are the same category; the rest are added.
    let id = targetCategory.get(code) || (row.is_system ? raw(`(select id from public.forge_supply_categories where organization_id = ${lit(org)} and code = ${lit(code)} and archived_at is null)`) : null)

    if (!id) {
      id = crypto.randomUUID()
      sql.push(insert('public.forge_supply_categories', { id, organization_id: org, code, name: map.cleanName(row.name) || code, is_system: false, sort_order: Number(row.sort_order) || 100, archived_at: map.isSupplyActive(row) ? null : new Date(String(row.archived_at || row.updated_at)).toISOString() }))
      targetCategory.set(code, id)
    }

    categoryRef.set(row.id, id)
    link('industrial_supply_categories', row, 'forge_supply_categories', id)
    supplyCount('toCopy')
  }

  const roomIds = new Map()
  const roomLocation = new Map()
  const roomCodes = new Set(target.supplyRooms.map(row => map.nameKey(row.code)))
  const roomParents = []

  for (const row of source.supplyRooms) {
    supplyCount('source')
    const locationId = row.site_id ? siteLocation.get(row.site_id) || null : null
    const done = supplyDone('industrial_supply_locations', row, 'forge_supply_locations')

    if (done) {
      roomIds.set(row.id, done)
      roomLocation.set(row.id, locationId)
      supplyCount('copied')
      continue
    }

    if (!locationId) {
      problem('supplies', 'industrial_supply_locations', row.id, `Not copied: supply room "${map.cleanName(row.name)}" has no site in 1.0 (2.0 keeps every supply room at a location). Its stock, lots and history are left out too.`)
      supplyCount('skipped')
      continue
    }

    let code = map.text(row.code) || map.cleanName(row.name)

    if (roomCodes.has(map.nameKey(code)) && map.isSupplyActive(row)) {
      problem('supplies', 'industrial_supply_locations', row.id, `2.0 already has a supply room coded "${code}"; this one is copied as "${code}-1X".`)
      code = `${code}-1X`
    }

    roomCodes.add(map.nameKey(code))
    const id = crypto.randomUUID()

    sql.push(
      insert('public.forge_supply_locations', {
        id,
        organization_id: org,
        location_id: locationId,
        code,
        name: map.cleanName(row.name) || code,
        kind: map.supplyRoomKind(row.location_type),
        custodian_personnel_id: row.custodian_personnel_id ? personnelIds.get(row.custodian_personnel_id) || null : null,
        notes: map.text(row.description) || null,
        archived_at: map.isSupplyActive(row) ? null : new Date(String(row.archived_at || row.updated_at)).toISOString(),
        created_at: row.created_at
      })
    )
    if (row.parent_id) roomParents.push({ id, parent: row.parent_id })
    roomIds.set(row.id, id)
    roomLocation.set(row.id, locationId)
    link('industrial_supply_locations', row, 'forge_supply_locations', id)
    supplyCount('toCopy')
  }

  for (const { id, parent } of roomParents) if (roomIds.get(parent)) sql.push(`update public.forge_supply_locations set parent_id = ${lit(roomIds.get(parent))} where id = ${lit(id)};`)

  const vendorIds = new Map()
  const vendorKeys = new Set(target.supplyVendors.flatMap(row => [`n:${map.nameKey(row.vendor_number)}`, `m:${map.nameKey(row.name)}`]))

  for (const row of source.supplyVendors) {
    supplyCount('source')
    const done = supplyDone('industrial_supply_vendors', row, 'forge_supply_vendors')

    if (done) {
      vendorIds.set(row.id, done)
      supplyCount('copied')
      continue
    }

    const vendor = map.mapSupplyVendor(row)

    if (vendorKeys.has(`m:${map.nameKey(vendor.name)}`)) {
      problem('supplies', 'industrial_supply_vendors', row.id, `Not copied: 2.0 already has a vendor named "${vendor.name}".`)
      supplyCount('skipped')
      continue
    }

    if (!vendor.vendor_number || vendorKeys.has(`n:${map.nameKey(vendor.vendor_number)}`)) vendor.vendor_number = `${vendor.vendor_number || 'VEN'}-1X-${String(row.id).slice(0, 6)}`
    vendorKeys.add(`n:${map.nameKey(vendor.vendor_number)}`).add(`m:${map.nameKey(vendor.name)}`)
    const id = crypto.randomUUID()

    sql.push(insert('public.forge_supply_vendors', { id, organization_id: org, ...vendor }))
    vendorIds.set(row.id, id)
    link('industrial_supply_vendors', row, 'forge_supply_vendors', id)
    supplyCount('toCopy')
  }

  const itemIds = new Map()
  const itemNumbers = new Set(target.supplyItems.map(row => map.nameKey(row.item_number)))
  const itemPrimary = []

  for (const row of source.supplyItems) {
    supplyCount('source')
    const done = supplyDone('industrial_supply_items', row, 'forge_supply_items')

    if (done) {
      itemIds.set(row.id, done)
      supplyCount('copied')
      continue
    }

    const codes = Array.isArray(row.required_training_codes) ? row.required_training_codes : []
    const courseIds = [...new Set(codes.map(code => courseByCode.get(map.nameKey(code))).filter(Boolean))]
    const mapped = map.mapSupplyItem(row, { categoryId: row.category_id ? categoryRef.get(row.category_id) || null : null, courseIds })

    for (const message of mapped.problems) problem('supplies', 'industrial_supply_items', row.id, message)

    if (!mapped.item.item_number || itemNumbers.has(map.nameKey(mapped.item.item_number))) {
      const was = mapped.item.item_number

      mapped.item.item_number = `${was || 'SSI'}-1X-${String(row.id).slice(0, 6)}`.slice(0, 40)
      if (was) problem('supplies', 'industrial_supply_items', row.id, `2.0 already has item ${was}; this one is ${mapped.item.item_number}.`)
    }

    itemNumbers.add(map.nameKey(mapped.item.item_number))
    const id = crypto.randomUUID()
    const { category_id, required_course_ids, ...fields } = mapped.item

    sql.push(
      insert('public.forge_supply_items', {
        id,
        organization_id: org,
        ...fields,
        category_id,
        required_course_ids: raw(`array[${required_course_ids.map(lit).join(', ')}]::uuid[]`)
      })
    )
    if (row.primary_location_id && roomIds.get(row.primary_location_id)) itemPrimary.push({ id, room: roomIds.get(row.primary_location_id) })
    itemIds.set(row.id, id)
    link('industrial_supply_items', row, 'forge_supply_items', id)
    supplyCount('toCopy')
  }

  for (const { id, room } of itemPrimary) sql.push(`update public.forge_supply_items set primary_supply_location_id = ${lit(room)} where id = ${lit(id)};`)

  const variantIds = new Map()

  for (const row of source.supplyVariants) {
    supplyCount('source')
    const done = supplyDone('industrial_supply_item_variants', row, 'forge_supply_variants')

    if (done) {
      variantIds.set(row.id, done)
      supplyCount('copied')
      continue
    }

    const itemId = itemIds.get(row.item_id)

    if (!itemId) {
      supplyCount('skipped')
      continue
    }

    const id = crypto.randomUUID()

    sql.push(
      insert('public.forge_supply_variants', {
        id,
        organization_id: org,
        item_id: itemId,
        code: map.text(row.variant_code) || map.cleanName(row.name) || 'SIZE',
        name: map.cleanName(row.name) || map.text(row.variant_code) || 'Size',
        sku: map.text(row.sku) || null,
        barcode: map.text(row.barcode) || null,
        sort_order: Number(row.sort_order) || 0,
        archived_at: map.isSupplyActive(row) ? null : new Date(String(row.archived_at || row.updated_at)).toISOString()
      })
    )
    variantIds.set(row.id, id)
    link('industrial_supply_item_variants', row, 'forge_supply_variants', id)
    supplyCount('toCopy')
  }

  /** The 2.0 item, size and room of a 1.0 row, or null when any of them wasn't copied. */
  const supplyLine = row => {
    const item = itemIds.get(row.item_id)
    const variant = row.variant_id ? variantIds.get(row.variant_id) : null
    const room = row.location_id ? roomIds.get(row.location_id) : null

    if (!item || (row.variant_id && !variant)) return null

    return { item, variant: variant || null, room: room || null, location: row.location_id ? roomLocation.get(row.location_id) || null : null }
  }

  const heldLines = new Set(target.supplyStock.map(row => `${row.item_id}|${row.variant_id || ''}|${row.supply_location_id}`))

  // Stock lines 2.0 already kept on its own: their 1.0 lots are left out too, or the lots wouldn't add up to the stock.
  const keptLines = new Set()
  // What 1.0 held for open requests, per copied stock line (checked against the copied requests below).
  const stockReserved = new Map()

  for (const row of source.supplyStock) {
    supplyCount('source')
    if (supplyDone('industrial_supply_location_inventory', row, 'forge_supply_stock')) {
      supplyCount('copied')
      continue
    }

    const line = supplyLine(row)

    if (!line || !line.room) {
      supplyCount('skipped')
      continue
    }

    const key = `${line.item}|${line.variant || ''}|${line.room}`

    if (heldLines.has(key)) {
      problem('supplies', 'industrial_supply_location_inventory', row.id, 'Not copied: 2.0 already keeps stock of this item in this supply room.')
      keptLines.add(key)
      supplyCount('skipped')
      continue
    }

    if (Number(row.quantity_reserved) > 0) stockReserved.set(key, Number(row.quantity_reserved))
    heldLines.add(key)
    const id = crypto.randomUUID()
    const level = value => (value === null || value === undefined || value === '' || Number(value) < 0 ? null : Number(value))

    sql.push(
      insert('public.forge_supply_stock', {
        id,
        organization_id: org,
        item_id: line.item,
        variant_id: line.variant,
        supply_location_id: line.room,
        location_id: line.location,
        on_hand: Number(row.quantity_on_hand) || 0,
        reserved: 0,
        min_quantity: level(row.minimum_quantity),
        max_quantity: level(row.maximum_quantity),
        reorder_point: level(row.reorder_point),
        average_cost: level(row.average_unit_cost),
        last_counted_at: row.last_counted_at || null,
        last_movement_at: row.last_transaction_at || null,
        created_at: row.created_at
      })
    )
    link('industrial_supply_location_inventory', row, 'forge_supply_stock', id)
    supplyCount('toCopy')
  }

  const lotIds = new Map()
  const lotKeys = new Map()

  for (const row of source.supplyLots) {
    supplyCount('source')
    // A 1.0 lot merged into another is linked under its own target name: the link index allows one link per 2.0 row.
    const merged = supplyDone('industrial_supply_lots', row, 'forge_supply_lots.merged')
    const done = supplyDone('industrial_supply_lots', row, 'forge_supply_lots') || merged
    const line = supplyLine(row)
    const lot = map.mapSupplyLot(row)
    const key = line ? `${line.item}|${line.variant || ''}|${line.room}|${map.nameKey(lot.lot_number)}` : null

    if (done) {
      lotIds.set(row.id, done)
      if (key && !merged && !lotKeys.has(key)) lotKeys.set(key, done)
      supplyCount('copied')
      continue
    }

    if (!line || !line.room || row.archived_at) {
      supplyCount('skipped')
      continue
    }

    if (keptLines.has(`${line.item}|${line.variant || ''}|${line.room}`)) {
      problem('supplies', 'industrial_supply_lots', row.id, `Not copied: lot ${lot.lot_number} is in a supply room where 2.0 already keeps this item's stock.`)
      supplyCount('skipped')
      continue
    }

    // 2.0 keeps one lot per number in a room; a repeat in 1.0 is added to the first.
    if (lotKeys.has(key)) {
      problem('supplies', 'industrial_supply_lots', row.id, `Lot ${lot.lot_number} appears twice in that room in 1.0; its ${lot.quantity} is added to the first.`)
      sql.push(`update public.forge_supply_lots set quantity = quantity + ${lit(lot.quantity)}, status = case when quantity + ${lit(lot.quantity)} > 0 and status = 'depleted' then 'current' else status end where id = ${lit(lotKeys.get(key))};`)
      lotIds.set(row.id, lotKeys.get(key))
      link('industrial_supply_lots', row, 'forge_supply_lots.merged', lotKeys.get(key))
      supplyCount('toCopy')
      continue
    }

    const id = crypto.randomUUID()

    lotKeys.set(key, id)
    sql.push(insert('public.forge_supply_lots', { id, organization_id: org, item_id: line.item, variant_id: line.variant, supply_location_id: line.room, location_id: line.location, ...lot }))
    lotIds.set(row.id, id)
    link('industrial_supply_lots', row, 'forge_supply_lots', id)
    supplyCount('toCopy')
  }

  const personLocation = new Map(source.personnel.map(row => [row.id, row.site_id ? siteLocation.get(row.site_id) || null : null]))
  const unitIds = new Map()
  const unitLocation = new Map()
  const assetNumbers = new Set(target.supplyUnits.map(map.nameKey))

  for (const row of source.supplyUnits) {
    supplyCount('source')
    const done = supplyDone('industrial_supply_serials', row, 'forge_supply_serials')

    if (done) {
      unitIds.set(row.id, done)
      supplyCount('copied')
      continue
    }

    const line = supplyLine(row)

    if (!line) {
      supplyCount('skipped')
      continue
    }

    const personnelId = row.assigned_personnel_id ? personnelIds.get(row.assigned_personnel_id) || null : null
    const locationId = line.location || (row.assigned_personnel_id ? personLocation.get(row.assigned_personnel_id) || null : null)
    const mapped = map.mapSupplyUnit(row, { roomId: line.room, locationId, personnelId })

    for (const message of mapped.problems) problem('supplies', 'industrial_supply_serials', row.id, message)
    if (!mapped.unit.asset_number || assetNumbers.has(map.nameKey(mapped.unit.asset_number))) mapped.unit.asset_number = `${mapped.unit.asset_number || 'FAS'}-1X-${String(row.id).slice(0, 6)}`
    assetNumbers.add(map.nameKey(mapped.unit.asset_number))
    const id = crypto.randomUUID()

    sql.push(insert('public.forge_supply_serials', { id, organization_id: org, item_id: line.item, variant_id: line.variant, ...mapped.unit }))
    unitIds.set(row.id, id)
    unitLocation.set(row.id, locationId)
    link('industrial_supply_serials', row, 'forge_supply_serials', id)
    supplyCount('toCopy')
  }

  const lotLocation = new Map(source.supplyLots.map(row => [row.id, row.location_id ? roomLocation.get(row.location_id) || null : null]))
  const itemRoomLocation = new Map(source.supplyItems.map(row => [row.id, row.primary_location_id ? roomLocation.get(row.primary_location_id) || null : null]))

  for (const row of source.supplyAssignments) {
    supplyCount('source')
    if (supplyDone('industrial_supply_employee_assignments', row, 'forge_supply_assignments')) {
      supplyCount('copied')
      continue
    }

    const personnelId = personnelIds.get(row.personnel_id)
    const item = itemIds.get(row.item_id)

    // 1.0 kept no location on an assignment: the unit's, the lot's, the person's site, else the item's main room.
    const locationId =
      (row.serial_id && unitLocation.get(row.serial_id)) || (row.lot_id && lotLocation.get(row.lot_id)) || personLocation.get(row.personnel_id) || itemRoomLocation.get(row.item_id) || null

    if (!personnelId || !item || !locationId) {
      problem('supplies', 'industrial_supply_employee_assignments', row.id, `Not copied: ${!personnelId ? 'the person' : !item ? 'the item' : 'a location for it'} wasn't found in 2.0.`)
      supplyCount('skipped')
      continue
    }

    const id = crypto.randomUUID()

    sql.push(
      insert('public.forge_supply_assignments', {
        id,
        organization_id: org,
        personnel_id: personnelId,
        item_id: item,
        variant_id: row.variant_id ? variantIds.get(row.variant_id) || null : null,
        serial_id: row.serial_id ? unitIds.get(row.serial_id) || null : null,
        lot_id: row.lot_id ? lotIds.get(row.lot_id) || null : null,
        location_id: locationId,
        ...map.mapSupplyAssignment(row)
      })
    )
    link('industrial_supply_employee_assignments', row, 'forge_supply_assignments', id)
    supplyCount('toCopy')
  }

  // ---- the work around the stock: settings, transfers, issues, purchasing, counts, requests, kits, inspections -----
  // Copied whether open or closed, so nothing has to be finished in 1.0 first. These come before the history: a
  // movement can't be changed once written, and it points at its issue, transfer, receipt or count.
  const userRef = id => (id && userTarget.get(id) ? raw(userTarget.get(id)) : null)
  const personName = new Map(source.personnel.map(row => [row.id, map.cleanName(row.display_name || [row.first_name, row.last_name].filter(Boolean).join(' '))]))
  const sourceItemName = new Map(source.supplyItems.map(row => [row.id, map.cleanName(row.name)]))
  const groupBy = (rows, key) => rows.reduce((groups, row) => groups.set(row[key], [...(groups.get(row[key]) || []), row]), new Map())
  const sourceRoomAtSite = new Map()

  for (const row of source.supplyRooms) if (row.site_id && roomIds.has(row.id) && map.isSupplyActive(row) && !sourceRoomAtSite.has(row.site_id)) sourceRoomAtSite.set(row.site_id, row.id)

  /** The 1.0 supply room to place a record in: its own, else the first copied room at its site. */
  const placeIn = (roomId, siteId) => (roomId && roomIds.has(roomId) ? roomId : siteId ? sourceRoomAtSite.get(siteId) || null : null)
  const takenNumbers = new Set(target.supplyNumbers.map(map.nameKey))

  /** 1.0's number, unless 2.0 already holds it (then it gets a suffix, as items and units do). */
  const supplyNumber = (kind, number, row, table) => {
    const was = map.text(number)
    let value = was

    if (!value || takenNumbers.has(map.nameKey(`${kind}:${value}`))) {
      value = `${was || kind}-1X-${String(row.id).slice(0, 6)}`
      if (was) problem('supplies', table, row.id, `2.0 already has ${was}; this one is ${value}.`)
    }

    takenNumbers.add(map.nameKey(`${kind}:${value}`))

    return value
  }

  for (const row of source.supplySettings.slice(0, 1)) {
    supplyCount('source')
    if (supplyDone('industrial_supply_settings', row, 'forge_supply_settings')) {
      supplyCount('copied')
      continue
    }

    if (target.supplySettings) {
      problem('supplies', 'industrial_supply_settings', row.id, '2.0 already has its own safety supplies settings; those are kept.')
      supplyCount('skipped')
      continue
    }

    const settings = map.mapSupplySettings(row)

    sql.push(insert('public.forge_supply_settings', { organization_id: org, ...settings }, ' on conflict (organization_id) do nothing'))
    link('industrial_supply_settings', row, 'forge_supply_settings', org)
    supplyCount('toCopy')
  }

  const transferIds = new Map()

  for (const row of source.supplyTransfers) {
    supplyCount('source')
    const done = supplyDone('industrial_supply_transfers', row, 'forge_supply_transfers')

    if (done) {
      transferIds.set(row.id, done)
      supplyCount('copied')
      continue
    }

    const from = roomIds.get(row.source_location_id)
    const to = roomIds.get(row.destination_location_id)

    if (!from || !to || from === to) {
      problem('supplies', 'industrial_supply_transfers', row.id, `Not copied: transfer ${map.text(row.transfer_number)} is between supply rooms that weren't both copied.`)
      supplyCount('skipped')
      continue
    }

    const id = crypto.randomUUID()

    sql.push(
      insert('public.forge_supply_transfers', {
        id,
        organization_id: org,
        transfer_number: supplyNumber('TRF', row.transfer_number, row, 'industrial_supply_transfers'),
        from_supply_location_id: from,
        to_supply_location_id: to,
        note: map.text(row.notes) || null,
        transferred_by: userRef(row.created_by),
        transferred_at: row.created_at
      })
    )
    transferIds.set(row.id, id)
    link('industrial_supply_transfers', row, 'forge_supply_transfers', id)
    supplyCount('toCopy')
  }

  // Issues: 1.0 kept each one as an ISSUE (or PPE_ISSUE) transaction with the recipient's name and signature on it.
  const issueIds = new Map()

  for (const row of source.supplyTransactions) {
    if (!['ISSUE', 'PPE_ISSUE'].includes(map.text(row.transaction_type).toUpperCase())) continue
    supplyCount('source')
    const done = supplyDone('industrial_supply_transactions', row, 'forge_supply_issues')

    if (done) {
      issueIds.set(row.id, done)
      supplyCount('copied')
      continue
    }

    const roomSource = map.supplyMovementRoom(row)
    const room = roomSource ? roomIds.get(roomSource) : null

    if (!room || !itemIds.get(row.item_id) || (row.variant_id && !variantIds.get(row.variant_id))) {
      supplyCount('skipped')
      continue
    }

    const signature = source.supplySignatures.get(row.id) || null
    const keptSignature = signature && /^data:image\//.test(signature) && signature.length <= 200000 ? signature : null

    if (signature && !keptSignature) problem('supplies', 'industrial_supply_transactions', row.id, "The recipient's signature isn't an image 2.0 keeps (or is over 200 KB); the issue is copied without it.")
    const id = crypto.randomUUID()

    sql.push(
      insert('public.forge_supply_issues', {
        id,
        organization_id: org,
        issue_number: raw(`public.forge_supply_next_number(${lit(org)}, 'ISS')`),
        supply_location_id: room,
        location_id: roomLocation.get(roomSource),
        personnel_id: row.personnel_id ? personnelIds.get(row.personnel_id) || null : null,
        department_id: row.department_id ? sourceDepartment.get(row.department_id) || null : null,
        recipient_name: (map.cleanName(row.recipient_printed_name) || personName.get(row.personnel_id) || 'Recipient not recorded in 1.0').slice(0, 200),
        signature_data_url: keptSignature,
        signed_at: keptSignature ? row.recipient_signed_at || row.created_at : null,
        note: map.text(row.reason).slice(0, 1000) || null,
        issued_by: userRef(row.performed_by),
        issued_at: row.created_at
      })
    )
    issueIds.set(row.id, id)
    link('industrial_supply_transactions', row, 'forge_supply_issues', id)
    supplyCount('toCopy')
  }

  // Purchase orders with their lines, then receipts. 1.0 kept no lines on a receipt: its line is the RECEIVE
  // transaction written with it (same order, same room, within a minute).
  const poIds = new Map()
  const poRoom = new Map()
  const poLineIds = new Map()
  const poLinesBy = groupBy(source.supplyPurchaseOrderLines, 'purchase_order_id')

  for (const row of source.supplyPurchaseOrders) {
    supplyCount('source')
    const done = supplyDone('industrial_supply_purchase_orders', row, 'forge_supply_purchase_orders')

    if (done) {
      poIds.set(row.id, done)
      for (const line of poLinesBy.get(row.id) || []) {
        const lineId = supplyDone('industrial_supply_purchase_order_items', line, 'forge_supply_purchase_order_lines')

        if (lineId) poLineIds.set(`${row.id}|${line.item_id}|${line.variant_id || ''}`, lineId)
      }
      supplyCount('copied')
      continue
    }

    const vendor = vendorIds.get(row.vendor_id)
    const roomSource = placeIn(row.ship_to_location_id, row.site_id)

    if (!vendor || !roomSource) {
      problem('supplies', 'industrial_supply_purchase_orders', row.id, `Not copied: purchase order ${map.text(row.po_number)} has no ${!vendor ? 'vendor' : 'supply room'} that was copied.`)
      supplyCount('skipped')
      continue
    }

    const id = crypto.randomUUID()
    const order = map.mapSupplyPurchaseOrder(row)

    sql.push(
      insert('public.forge_supply_purchase_orders', {
        id,
        organization_id: org,
        ...order,
        po_number: supplyNumber('PO', order.po_number, row, 'industrial_supply_purchase_orders'),
        vendor_id: vendor,
        supply_location_id: roomIds.get(roomSource),
        location_id: roomLocation.get(roomSource),
        created_by: userRef(row.requested_by),
        approved_by: order.approved_at ? userRef(row.approved_by) : null
      })
    )
    poIds.set(row.id, id)
    poRoom.set(row.id, roomSource)
    link('industrial_supply_purchase_orders', row, 'forge_supply_purchase_orders', id)
    supplyCount('toCopy')

    let lineNumber = 0

    for (const line of poLinesBy.get(row.id) || []) {
      const amounts = map.mapSupplyPurchaseOrderLine(line)
      const item = itemIds.get(line.item_id) || null
      const variant = item && line.variant_id ? variantIds.get(line.variant_id) || null : null

      if (!amounts) {
        problem('supplies', 'industrial_supply_purchase_order_items', line.id, `A line on ${order.po_number} ordered nothing; left out.`)
        continue
      }

      const lineId = crypto.randomUUID()

      lineNumber += 1
      sql.push(
        insert('public.forge_supply_purchase_order_lines', {
          id: lineId,
          organization_id: org,
          purchase_order_id: id,
          line_number: lineNumber,
          item_id: item,
          variant_id: variant,
          description: item ? null : sourceItemName.get(line.item_id) || 'Item from 1.0',
          ...amounts
        })
      )
      poLineIds.set(`${row.id}|${line.item_id}|${line.variant_id || ''}`, lineId)
      link('industrial_supply_purchase_order_items', line, 'forge_supply_purchase_order_lines', lineId)
    }
  }

  const receiptOf = new Map()
  const received = source.supplyTransactions.filter(row => map.text(row.transaction_type).toUpperCase() === 'RECEIVE' && row.related_po_id)
  const matched = new Set()

  for (const row of source.supplyReceipts) {
    supplyCount('source')
    if (supplyDone('industrial_supply_receipts', row, 'forge_supply_receipts')) {
      supplyCount('copied')
      continue
    }

    const po = poIds.get(row.purchase_order_id)
    const roomSource = placeIn(row.location_id, null) || poRoom.get(row.purchase_order_id)

    if (!po || !roomSource) {
      problem('supplies', 'industrial_supply_receipts', row.id, `Not copied: receipt ${map.text(row.receipt_number)} is for a purchase order that wasn't copied.`)
      supplyCount('skipped')
      continue
    }

    const at = Date.parse(row.created_at)
    const transaction = received
      .filter(tx => tx.related_po_id === row.purchase_order_id && !matched.has(tx.id) && (!row.location_id || tx.destination_location_id === row.location_id) && Math.abs(Date.parse(tx.created_at) - at) <= 60000)
      .sort((a, b) => Math.abs(Date.parse(a.created_at) - at) - Math.abs(Date.parse(b.created_at) - at))[0]
    const id = crypto.randomUUID()

    sql.push(
      insert('public.forge_supply_receipts', {
        id,
        organization_id: org,
        receipt_number: supplyNumber('RCT', row.receipt_number, row, 'industrial_supply_receipts'),
        purchase_order_id: po,
        supply_location_id: roomIds.get(roomSource),
        location_id: roomLocation.get(roomSource),
        received_on: map.localDate(row.created_at, timeZone),
        note: [map.text(row.notes), map.text(row.source) && `Source in 1.0: ${map.text(row.source)}`].filter(Boolean).join('\n') || null,
        received_by: userRef(row.received_by),
        created_at: row.created_at
      })
    )
    link('industrial_supply_receipts', row, 'forge_supply_receipts', id)
    supplyCount('toCopy')

    const lineId = transaction ? poLineIds.get(`${row.purchase_order_id}|${transaction.item_id}|${transaction.variant_id || ''}`) : null

    if (!lineId || !(Math.abs(Number(transaction.quantity)) > 0)) {
      problem('supplies', 'industrial_supply_receipts', row.id, `Receipt ${map.text(row.receipt_number)} is copied without its line: 1.0 recorded no stock received with it that matches a line of the order.`)
      continue
    }

    matched.add(transaction.id)
    sql.push(
      insert('public.forge_supply_receipt_lines', {
        id: crypto.randomUUID(),
        organization_id: org,
        receipt_id: id,
        purchase_order_line_id: lineId,
        item_id: itemIds.get(transaction.item_id) || null,
        variant_id: transaction.variant_id ? variantIds.get(transaction.variant_id) || null : null,
        quantity: Math.abs(Number(transaction.quantity)),
        unit_cost: transaction.unit_cost === null || transaction.unit_cost === undefined ? null : Number(transaction.unit_cost),
        lot_id: transaction.lot_id ? lotIds.get(transaction.lot_id) || null : null,
        created_at: row.created_at
      })
    )
    receiptOf.set(transaction.id, id)
  }

  // Inventory counts, each in one supply room (1.0's lines name theirs; a line in another room is left out).
  const countIds = new Map()
  const countLinesBy = groupBy(source.supplyCountLines, 'count_id')

  for (const row of source.supplyCounts) {
    supplyCount('source')
    const done = supplyDone('industrial_supply_counts', row, 'forge_supply_counts')

    if (done) {
      countIds.set(row.id, done)
      supplyCount('copied')
      continue
    }

    const lines = countLinesBy.get(row.id) || []
    const roomSource = placeIn(row.location_id || lines.find(line => roomIds.has(line.location_id))?.location_id, null)

    if (!roomSource) {
      problem('supplies', 'industrial_supply_counts', row.id, `Not copied: count ${map.text(row.count_number)} has no supply room that was copied.`)
      supplyCount('skipped')
      continue
    }

    const id = crypto.randomUUID()
    const count = map.mapSupplyCount(row)

    sql.push(
      insert('public.forge_supply_counts', {
        id,
        organization_id: org,
        ...count,
        count_number: supplyNumber('CNT', count.count_number, row, 'industrial_supply_counts'),
        supply_location_id: roomIds.get(roomSource),
        location_id: roomLocation.get(roomSource),
        category_id: row.category_id ? categoryRef.get(row.category_id) || null : null,
        started_by: userRef(row.created_by),
        submitted_by: count.submitted_at ? userRef(row.submitted_by) : null,
        approved_by: count.completed_at ? userRef(row.approved_by) : null
      })
    )
    countIds.set(row.id, id)
    link('industrial_supply_counts', row, 'forge_supply_counts', id)
    supplyCount('toCopy')

    const seen = new Set()
    let lineNumber = 0

    for (const line of lines) {
      const item = itemIds.get(line.item_id)
      const variant = line.variant_id ? variantIds.get(line.variant_id) : null
      const key = `${item}|${variant || ''}`

      if (!item || (line.variant_id && !variant) || (line.location_id && line.location_id !== roomSource) || seen.has(key)) {
        problem('supplies', 'industrial_supply_count_items', line.id, `A line on count ${count.count_number} is left out: ${!item || (line.variant_id && !variant) ? "its item wasn't copied" : seen.has(key) ? 'the item is counted twice' : 'it was counted in another supply room'}.`)
        continue
      }

      seen.add(key)
      lineNumber += 1
      const expected = Number(line.expected_quantity) || 0
      const counted = line.actual_quantity === null || line.actual_quantity === undefined || Number(line.actual_quantity) < 0 ? null : Number(line.actual_quantity)

      sql.push(
        insert('public.forge_supply_count_lines', {
          id: crypto.randomUUID(),
          organization_id: org,
          count_id: id,
          line_number: lineNumber,
          item_id: item,
          variant_id: variant,
          expected,
          counted,
          note: map.text(line.notes) || null,
          counted_at: counted === null ? null : line.updated_at || line.created_at,
          adjusted: count.status === 'completed' && counted !== null && counted !== expected
        })
      )
    }
  }

  // Requests, open or closed, with their lines and history. What 1.0 held for an open request is held in 2.0 too.
  const requestLinesBy = groupBy(source.supplyRequestLines, 'request_id')
  const requestEventsBy = groupBy(source.supplyRequestEvents, 'request_id')
  const reservedBy = new Map()

  for (const row of source.supplyRequests) {
    supplyCount('source')
    if (supplyDone('industrial_supply_requests', row, 'forge_supply_requests')) {
      supplyCount('copied')
      continue
    }

    const lines = requestLinesBy.get(row.id) || []
    const itemRoom = lines.map(line => source.supplyItems.find(item => item.id === line.item_id)?.primary_location_id).find(room => roomIds.has(room))
    const roomSource = placeIn(row.location_id, row.site_id) || itemRoom || null

    if (!roomSource) {
      problem('supplies', 'industrial_supply_requests', row.id, `Not copied: request ${map.text(row.request_number)} has no supply room that was copied.`)
      supplyCount('skipped')
      continue
    }

    const request = map.mapSupplyRequest(row)
    const personnelId = row.personnel_id ? personnelIds.get(row.personnel_id) || null : null
    let kind = request.requester_kind

    if (kind === 'employee' && !personnelId) {
      problem('supplies', 'industrial_supply_requests', row.id, `The employee on request ${request.request_number} wasn't copied; it is kept under their name as a visitor's request.`)
      kind = 'visitor'
    }

    const id = crypto.randomUUID()
    const room = roomIds.get(roomSource)

    sql.push(
      insert('public.forge_supply_requests', {
        id,
        organization_id: org,
        ...request,
        request_number: supplyNumber('SSR', request.request_number, row, 'industrial_supply_requests'),
        requester_kind: kind,
        supply_location_id: room,
        location_id: roomLocation.get(roomSource),
        personnel_id: personnelId,
        department_id: row.department_id ? sourceDepartment.get(row.department_id) || null : null,
        requester_name: (map.cleanName(row.contractor_name) || personName.get(row.personnel_id) || 'Requester in 1.0').slice(0, 200),
        assigned_user_id: userRef(row.assigned_user_id),
        requested_by: userRef(row.created_by),
        approved_by: request.approved_at ? userRef(row.approved_by) : null
      })
    )
    link('industrial_supply_requests', row, 'forge_supply_requests', id)
    supplyCount('toCopy')

    let lineNumber = 0

    for (const line of lines) {
      const amounts = map.mapSupplyRequestLine(line, request.status)

      if (!amounts) {
        problem('supplies', 'industrial_supply_request_items', line.id, `A line on request ${request.request_number} asked for nothing; left out.`)
        continue
      }

      const item = line.item_id ? itemIds.get(line.item_id) || null : null
      const variant = item && line.variant_id ? variantIds.get(line.variant_id) || null : null
      const key = `${item}|${variant || ''}|${room}`

      if (amounts.quantity_reserved > 0) {
        if (item && heldLines.has(key)) reservedBy.set(key, (reservedBy.get(key) || 0) + amounts.quantity_reserved)
        else {
          problem('supplies', 'industrial_supply_request_items', line.id, `${amounts.quantity_reserved} held for request ${request.request_number} in 1.0 isn't held in 2.0: there is no stock of it in that supply room.`)
          amounts.quantity_reserved = 0
        }
      }

      lineNumber += 1
      sql.push(
        insert('public.forge_supply_request_lines', {
          id: crypto.randomUUID(),
          organization_id: org,
          request_id: id,
          line_number: lineNumber,
          item_id: item,
          variant_id: variant,
          custom_name: item ? null : (map.cleanName(line.custom_item_name) || sourceItemName.get(line.item_id) || 'Item from 1.0').slice(0, 300),
          ...amounts
        })
      )
    }

    for (const event of requestEventsBy.get(row.id) || []) {
      sql.push(
        insert('public.forge_supply_request_events', {
          id: crypto.randomUUID(),
          organization_id: org,
          request_id: id,
          ...map.mapSupplyRequestEvent(event),
          actor_user_id: userRef(event.user_id),
          actor_personnel_id: event.personnel_id ? personnelIds.get(event.personnel_id) || null : null
        })
      )
    }
  }

  for (const [key, quantity] of reservedBy) {
    const [item, variant, room] = key.split('|')

    sql.push(
      `update public.forge_supply_stock set reserved = reserved + ${lit(quantity)} where organization_id = ${lit(org)} and item_id = ${lit(item)} and variant_id is not distinct from ${lit(variant || null)} and supply_location_id = ${lit(room)};`
    )
  }

  for (const [key, reserved] of stockReserved) {
    if (reserved !== (reservedBy.get(key) || 0)) problem('supplies', 'industrial_supply_location_inventory', null, `1.0 held ${reserved} of one item for open requests, but its copied requests hold ${reservedBy.get(key) || 0}; 2.0 holds what the requests do.`)
  }

  // Kits and what should be in them.
  const kitLinesBy = groupBy(source.supplyKitLines, 'kit_id')

  for (const row of source.supplyKits) {
    supplyCount('source')
    if (supplyDone('industrial_supply_kits', row, 'forge_supply_kits')) {
      supplyCount('copied')
      continue
    }

    const roomSource = placeIn(row.location_id, null)

    if (!roomSource) {
      problem('supplies', 'industrial_supply_kits', row.id, `Not copied: kit ${map.text(row.kit_number)} is in no supply room that was copied.`)
      supplyCount('skipped')
      continue
    }

    const id = crypto.randomUUID()
    const kit = map.mapSupplyKit(row)

    sql.push(insert('public.forge_supply_kits', { id, organization_id: org, ...kit, kit_number: supplyNumber('KIT', kit.kit_number, row, 'industrial_supply_kits'), supply_location_id: roomIds.get(roomSource), location_id: roomLocation.get(roomSource) }))
    link('industrial_supply_kits', row, 'forge_supply_kits', id)
    supplyCount('toCopy')

    const seen = new Set()

    for (const line of kitLinesBy.get(row.id) || []) {
      const item = itemIds.get(line.item_id)
      const variant = line.variant_id ? variantIds.get(line.variant_id) : null
      const expected = Number(line.expected_quantity)

      if (!item || (line.variant_id && !variant) || !(expected > 0) || seen.has(`${item}|${variant || ''}`)) {
        problem('supplies', 'industrial_supply_kit_items', line.id, `A line on kit ${kit.kit_number} is left out: ${!item || (line.variant_id && !variant) ? "its item wasn't copied" : !(expected > 0) ? 'it expects nothing' : 'the item is listed twice'}.`)
        continue
      }

      seen.add(`${item}|${variant || ''}`)
      sql.push(
        insert('public.forge_supply_kit_contents', { id: crypto.randomUUID(), organization_id: org, kit_id: id, item_id: item, variant_id: variant, expected_quantity: expected, current_quantity: kit.status === 'ready' ? expected : 0 })
      )
    }
  }

  // Inspections of serialized units.
  for (const row of source.supplyInspections) {
    supplyCount('source')
    const inspected = supplyDone('industrial_supply_inspections', row, 'forge_supply_inspections')
    // 1.0 kept an inspection's photos on it; 2.0 keeps them as evidence on the inspection (a photo added later is copied too).
    const inspectionPhotos = inspectionId =>
      copyPhotos({ module: 'supplies', resourceType: 'supply_inspection', resourceId: inspectionId, sourceTable: 'industrial_supply_inspections', row, values: map.supplyInspectionPhotos(row), label: 'Inspection photo from Forge 1.0' })

    if (inspected) {
      inspectionPhotos(inspected)
      supplyCount('copied')
      continue
    }

    const serial = unitIds.get(row.serial_id)
    const item = itemIds.get(row.item_id)

    if (!serial || !item) {
      problem('supplies', 'industrial_supply_inspections', row.id, `Not copied: the inspected ${!serial ? 'unit' : 'item'} wasn't copied.`)
      supplyCount('skipped')
      continue
    }

    const inspection = map.mapSupplyInspection(row)
    const id = crypto.randomUUID()

    sql.push(
      insert('public.forge_supply_inspections', {
        id,
        organization_id: org,
        serial_id: serial,
        item_id: item,
        location_id: unitLocation.get(row.serial_id) || null,
        ...inspection,
        inspector_user_id: userRef(row.inspector_user_id),
        inspector_personnel_id: row.inspector_personnel_id ? personnelIds.get(row.inspector_personnel_id) || null : null,
        inspector_name: personName.get(row.inspector_personnel_id) || null
      })
    )
    link('industrial_supply_inspections', row, 'forge_supply_inspections', id)
    inspectionPhotos(id)
    supplyCount('toCopy')
  }

  // 1.0's supply audit log, as activity on the copied record it was about (an inspection's on its unit).
  const inspectionUnit = new Map(source.supplyInspections.map(row => [row.id, row.serial_id]))
  const auditTarget = {
    item: id => itemIds.get(id),
    location: id => roomIds.get(id),
    category: id => categoryRef.get(id),
    vendor: id => vendorIds.get(id),
    purchase_order: id => poIds.get(id),
    count: id => countIds.get(id),
    assignment: id => existing('industrial_supply_employee_assignments', id, 'forge_supply_assignments'),
    serial: id => unitIds.get(inspectionUnit.get(id)) || unitIds.get(id)
  }
  const auditLeft = { other: 0, missing: 0 }

  for (const row of source.supplyAuditLog) {
    supplyCount('source')
    if (supplyDone('industrial_supply_audit_log', row, 'forge_supply_activity')) {
      supplyCount('copied')
      continue
    }

    const kind = map.supplyAuditSubject(row)
    const subject = kind === 'settings' ? null : kind && row.resource_id ? auditTarget[kind](row.resource_id) || null : null

    if (!kind || (kind !== 'settings' && !subject)) {
      auditLeft[kind ? 'missing' : 'other'] += 1
      supplyCount('skipped')
      continue
    }

    const id = crypto.randomUUID()

    sql.push(insert('public.forge_supply_activity', { id, organization_id: org, subject_kind: kind, subject_id: subject, ...map.mapSupplyAudit(row), actor_user_id: userRef(row.actor_user_id) }))
    link('industrial_supply_audit_log', row, 'forge_supply_activity', id)
    supplyCount('toCopy')
  }

  if (auditLeft.other) problem('supplies', 'industrial_supply_audit_log', null, `${auditLeft.other} audit entr${auditLeft.other === 1 ? 'y' : 'ies'} about requests or transfers aren't copied: 2.0 keeps a request's history as its events (copied with it), and a transfer is its own record.`)
  if (auditLeft.missing) problem('supplies', 'industrial_supply_audit_log', null, `${auditLeft.missing} audit entr${auditLeft.missing === 1 ? 'y' : 'ies'} about records that weren't copied aren't copied either.`)

  // Nothing in 1.0 wrote these; a company that has rows in them put them there some other way.
  for (const [key, label] of [
    ['supplyRecalls', 'recall'],
    ['supplyPurchaseRequests', 'purchase request'],
    ['supplyVendorItems', 'vendor price'],
    ['supplyReorderRules', 'reorder rule']
  ]) {
    if (source[key].length) problem('supplies', SUPPLY_SOURCE[key], null, `${source[key].length} ${label} record(s) in 1.0 aren't copied: 1.0 had no screen that made them. Add them in 2.0 if they're still needed.`)
  }

  // The history: one movement per 1.0 transaction, at its original time, with the stock before and after it.
  let reservations = 0

  for (const row of source.supplyTransactions) {
    const movement = map.supplyMovement(row)

    if (!movement) {
      reservations += 1
      continue
    }

    supplyCount('source')
    if (supplyDone('industrial_supply_transactions', row, 'forge_supply_movements')) {
      supplyCount('copied')
      continue
    }

    const roomSource = map.supplyMovementRoom(row)
    const item = itemIds.get(row.item_id)
    const room = roomSource ? roomIds.get(roomSource) : null

    if (!item || !room || (row.variant_id && !variantIds.get(row.variant_id))) {
      supplyCount('skipped')
      continue
    }

    const quantity = Number(row.quantity) || 0
    const before = row.previous_quantity === null || row.previous_quantity === undefined ? 0 : Number(row.previous_quantity)
    const id = crypto.randomUUID()

    sql.push(
      insert('public.forge_supply_movements', {
        id,
        organization_id: org,
        kind: movement.kind,
        item_id: item,
        variant_id: row.variant_id ? variantIds.get(row.variant_id) : null,
        supply_location_id: room,
        location_id: roomLocation.get(roomSource),
        quantity,
        on_hand_before: before,
        on_hand_after: row.new_quantity === null || row.new_quantity === undefined ? before + quantity : Number(row.new_quantity),
        lot_id: row.lot_id ? lotIds.get(row.lot_id) || null : null,
        serial_id: row.serial_id ? unitIds.get(row.serial_id) || null : null,
        personnel_id: row.personnel_id ? personnelIds.get(row.personnel_id) || null : null,
        department_id: row.department_id ? sourceDepartment.get(row.department_id) || null : null,
        unit_cost: row.unit_cost === null || row.unit_cost === undefined ? null : Number(row.unit_cost),
        reason: movement.reason ? movement.reason.slice(0, 1000) : null,
        performed_by: row.performed_by && userTarget.get(row.performed_by) ? raw(userTarget.get(row.performed_by)) : null,
        issue_id: issueIds.get(row.id) || null,
        transfer_id: row.related_transfer_id ? transferIds.get(row.related_transfer_id) || null : null,
        receipt_id: receiptOf.get(row.id) || null,
        count_id: row.related_count_id ? countIds.get(row.related_count_id) || null : null,
        created_at: row.created_at
      })
    )
    link('industrial_supply_transactions', row, 'forge_supply_movements', id)
    supplyCount('toCopy')
  }

  // 2.0 holds stock on the request lines themselves (copied above), so 1.0's reservation entries aren't history there.
  if (reservations) problem('supplies', 'industrial_supply_transactions', null, `${reservations} reservation entr${reservations === 1 ? 'y' : 'ies'} in 1.0's stock history aren't copied as movements; what they held is held on the copied requests.`)

  // Numbers copied from 1.0 (SSI-, FAS-, VEN-, PO-, RCT-, CNT-, KIT-, TRF-) mustn't be handed out again by 2.0.
  if (counts.supplies.toCopy) {
    for (const [kind, table, column] of [['SSI', 'forge_supply_items', 'item_number'], ['FAS', 'forge_supply_serials', 'asset_number'], ['VEN', 'forge_supply_vendors', 'vendor_number'],
      ['PO', 'forge_supply_purchase_orders', 'po_number'],
      ['RCT', 'forge_supply_receipts', 'receipt_number'],
      ['CNT', 'forge_supply_counts', 'count_number'],
      ['KIT', 'forge_supply_kits', 'kit_number'],
      ['TRF', 'forge_supply_transfers', 'transfer_number']
    ]) {
      sql.push(
        `insert into public.forge_supply_counters (organization_id, kind, last_value) select ${lit(org)}, ${lit(kind)}, coalesce(max((substring(${column} from '^${kind}-(\\d{1,9})$'))::integer), 0) from public.${table} where organization_id = ${lit(org)}` +
          ' on conflict (organization_id, kind) do update set last_value = greatest(public.forge_supply_counters.last_value, excluded.last_value);'
      )
    }
  }

  // ---- equipment: 1.0's equipment records become 2.0 assets ----------------------------------------------------------
  // Before scan: a QR on equipment copied here finds its asset in the same run. 1.0 only created and deleted (archived)
  // equipment; a scan could take it out of service and back (scan copies those changes into the asset's history).
  const assetLocation = new Map(target.assetLocations.map(row => [row.id, row.location_id]))
  const usedAssetNumbers = new Set(target.assetNumbers.map(number => number.toUpperCase()))
  const areaAt = new Map(target.areas.map(row => [`${row.location_id}|${map.nameKey(row.name)}`, row.id]))
  let assetNext = target.assetSequence
  let assetsAdded = 0
  const nextAssetNumber = () => {
    let number = null

    do number = `AST-${String(assetNext++).padStart(6, '0')}`
    while (usedAssetNumbers.has(number))
    usedAssetNumbers.add(number)

    return number
  }

  for (const row of source.equipment) {
    counts.equipment.source += 1
    const done = existing('industrial_equipment', row.id, 'forge_assets')

    if (done) {
      counts.equipment.copied += 1
      continue
    }

    const fields = map.readEquipment(row)
    const label = fields.name || fields.tag || 'Equipment'
    const state = map.equipmentStatus(row)

    if (!state) {
      problem('equipment', 'industrial_equipment', row.id, `"${label}" not copied: it was deleted (archived) in 1.0.`)
      counts.equipment.skipped += 1
      continue
    }

    const note = message => problem('equipment', 'industrial_equipment', row.id, `"${label}": ${message}`)

    if (state.note) note(state.note)
    const condition = map.equipmentCondition(fields.condition)

    if (condition.note) note(condition.note)

    // Where: its site's location, else a 2.0 location named as its payload's site. Then an area there by name.
    const locationId = siteLocation.get(map.text(row.site_id)) || (fields.siteName ? locationIds.get(map.nameKey(fields.siteName)) : null) || null

    if (!locationId) note(map.text(row.site_id) ? `its 1.0 site (${row.site_id}) isn't in 1.0 any more; it has no location in 2.0.` : 'no site in 1.0; it has no location in 2.0.')
    const areaId = locationId && fields.area ? areaAt.get(`${locationId}|${map.nameKey(fields.area)}`) || null : null
    // Its division: the one its payload names, else its department's.
    const divisionId = fields.divisionName ? divisionOf(fields.divisionName) : (row.department_id && departmentDivision.get(row.department_id)) || null

    if (fields.divisionName && !divisionId) note(`its 1.0 division "${map.cleanName(fields.divisionName)}" isn't a 2.0 division; it has none in 2.0.`)

    const type = map.assetTypeFor(mapping.equipmentTypes, fields.type)

    if (map.ASSET_PROGRAMS[type]) note(`copied as a ${type}. Add it to 2.0's ${map.ASSET_PROGRAMS[type]} program from there to inspect it.`)

    // 1.0's tag is the asset number, unless 2.0 already uses it (then the tag is kept as its barcode).
    const tag = map.assetNumberOf(fields.tag)
    let number = tag
    let barcode = null

    if (!tag || usedAssetNumbers.has(tag.toUpperCase())) {
      number = nextAssetNumber()
      if (tag) {
        barcode = tag
        note(`2.0 already has asset number ${tag}; this one is ${number}, with ${tag} as its barcode.`)
      } else if (map.text(fields.tag)) note(`its 1.0 tag isn't usable as an asset number; this one is ${number}.`)
    } else usedAssetNumbers.add(tag.toUpperCase())

    const description = [fields.notes, fields.area && !areaId ? `Where: ${fields.area}` : '', state.status === 'out_of_service' && fields.outOfServiceReason ? `Out of service in 1.0: ${fields.outOfServiceReason}` : '']
      .filter(Boolean)
      .join('\n')
    const retired = state.status === 'retired'
    const id = crypto.randomUUID()

    sql.push(
      insert('public.forge_assets', {
        id,
        organization_id: org,
        asset_number: number,
        asset_type: type,
        name: fields.name || number,
        description: description || null,
        status: state.status,
        condition: condition.condition,
        criticality: 'standard',
        manufacturer: fields.manufacturer,
        model: fields.model,
        serial_number: fields.serialNumber,
        barcode,
        location_id: locationId,
        division_id: divisionId,
        area_id: areaId,
        retired_at: retired ? row.updated_at : null,
        retirement_reason: retired ? `Retired in Forge 1.0 (status ${map.text(row.status)}).` : null,
        created_at: row.created_at,
        updated_at: row.updated_at
      })
    )
    if (locationId || divisionId) {
      sql.push(
        insert('public.forge_asset_assignments', {
          organization_id: org,
          asset_id: id,
          location_id: locationId,
          division_id: divisionId,
          assignment_type: locationId ? 'location' : 'division',
          assigned_at: row.created_at,
          notes: 'Copied from Forge 1.0.'
        })
      )
    }
    sql.push(insert('public.forge_asset_activity', { organization_id: org, asset_id: id, activity_type: 'created', message: 'Copied from Forge 1.0.', metadata: { forge_1x_id: String(row.id) }, created_at: row.created_at }))
    assetLocation.set(id, locationId)
    link('industrial_equipment', row, 'forge_assets', id)
    counts.equipment.toCopy += 1
    assetsAdded += 1
  }


  // ---- loto: 1.0's LOTO procedures, on the 2.0 asset of their equipment ----------------------------------------------
  // After equipment (2.0 keeps a procedure on its equipment's asset) and before scan (a LOTO procedure's QR goes on that
  // asset). A procedure 1.0 kept without an equipment record gets an asset made from the equipment it names. 2.0 adds
  // photos only to a draft or a procedure under review, so each is written as a draft, its photos added, then its
  // status set.
  const lotoAsset = new Map(target.lotoProcedures.map(row => [row.id, row.asset_id]))
  const lotoStatusOf = new Map(target.lotoProcedures.map(row => [row.id, row.status]))
  const usedLotoNumbers = new Set(target.lotoNumbers.map(number => number.toUpperCase()))
  let lotoNext = target.lotoSequence
  let lotoAdded = 0
  let lotoAssetsAdded = 0
  const nextLotoNumber = () => {
    let number = null

    do number = `LOTO-${String(lotoNext++).padStart(6, '0')}`
    while (usedLotoNumbers.has(number))
    usedLotoNumbers.add(number)

    return number
  }
  const instant = value => {
    const at = value ? new Date(String(value)) : null

    return at && !Number.isNaN(at.getTime()) ? at.toISOString() : null
  }
  // A procedure deleted (archived) in 1.0 that a live QR sticker still opens: 1.0's scan page goes on showing it (its
  // LOTO page doesn't look at archived_at), so it's copied, as retired, for the sticker to open in 2.0 (scan below).
  const lotoStickered = new Set(source.scanQrs.filter(qr => map.isLiveScanQr(qr) && map.scanEffectiveTarget(qr).type === 'LOTO_PROCEDURE').map(qr => map.scanEffectiveTarget(qr).id))
  const lotoKept = row => Boolean(row.archived_at) && lotoStickered.has(String(row.id))

  // The procedures copied now (not copied before, not deleted in 1.0 unless kept) are read whole, a few at a time, as
  // the loop reaches them: the list holds them without 1.0's payload (see loadLotoSource).
  const lotoDetail = source.lotoDetail(
    source.lotoProcedures.filter(row => (!row.archived_at || lotoKept(row)) && !existing('industrial_loto_procedures', row.id, 'forge_loto_procedures')).map(row => row.id)
  )

  // 1.0 equipment by tag and by name, for procedures that name their equipment without linking it (a match only when
  // exactly one live record has it).
  const equipmentById = new Map(source.equipment.map(row => [String(row.id), row]))
  const uniqueBy = keyOf => {
    const found = new Map()

    for (const row of source.equipment.filter(item => !item.archived_at)) {
      const key = keyOf(row)

      if (key) found.set(key, found.has(key) ? null : row)
    }

    return found
  }
  const equipmentByTag = uniqueBy(row => map.nameKey(map.readEquipment(row).tag))
  const equipmentByName = uniqueBy(row => map.nameKey(map.readEquipment(row).name))
  const madeAssets = new Map(target.links.filter(row => row.source_table === 'loto_equipment').map(row => [row.source_id, row.target_id]))

  const lotoUser = userId => (userId && userTarget.get(userId) ? loginOf(userId) : null)
  /** A procedure's own fields in 2.0, but for its status, which the copy sets last (photos only go on a draft). */
  const lotoFields = (row, fields, status, kept) => {
    const approvedAt = instant(fields.approvedAt)

    return {
      title: fields.title.slice(0, 500),
      description: fields.notes,
      scope_text: fields.scope,
      revision_number: fields.revisionNumber || 1,
      effective_date: map.localDate(instant(fields.effectiveAt), timeZone),
      next_review_date: map.localDate(instant(fields.reviewDue), timeZone),
      approved_at: status === 'approved' || status === 'retired' ? approvedAt : null,
      approved_by: status === 'approved' || status === 'retired' ? lotoUser(fields.approvedByUserId) : null,
      retired_at: status === 'retired' ? (kept ? row.archived_at : null) || row.updated_at || row.created_at : null,
      retirement_reason: status === 'retired' ? (kept ? 'Deleted (archived) in Forge 1.0. Kept because its QR sticker still opens it.' : `${map.text(row.status) || 'Closed'} in Forge 1.0.`) : null,
      precautions: fields.precautions.precautions,
      print_purpose: fields.printPurpose,
      print_scope: fields.printScope,
      print_enforcement: fields.printEnforcement,
      shutdown_sequence: fields.shutdown.sequence,
      restore_sequence: fields.restore.sequence,
      restoration_checks: fields.restorationChecks,
      custom_data: {
        source_system: 'forge_1x',
        source_id: String(row.id),
        forge_1x_revision: fields.revision,
        forge_1x_status: map.text(row.status) || null,
        ...(fields.approvedByName ? { forge_1x_approved_by: fields.approvedByName } : {}),
        ...(fields.equipment.name ? { forge_1x_equipment: fields.equipment.name } : {}),
        ...(fields.equipment.type ? { forge_1x_equipment_type: fields.equipment.type } : {}),
        ...(fields.siteName ? { forge_1x_site: fields.siteName } : {}),
        ...(fields.areaName ? { forge_1x_area: fields.areaName } : {}),
        ...(fields.departmentName ? { forge_1x_department: fields.departmentName } : {}),
        ...(fields.divisionName ? { forge_1x_division: fields.divisionName } : {}),
        ...(fields.tags.length ? { forge_1x_tags: fields.tags } : {}),
        ...(fields.attachments.length ? { forge_1x_attachments: fields.attachments } : {})
      }
    }
  }

  // Photos: data URLs are stored in 2.0's forge-loto storage, at a path fixed by the 1.0 procedure, the slot and the
  // photo, so a failed or repeated apply writes the same object again. Links and 1.0 storage keys stay behind.
  const lotoSlotPhotos = (row, slot, entries) => {
    const left = new Map()
    const kept = []
    const seen = new Set()

    for (const entry of entries) {
      const kind = map.lotoPhotoKind(entry.url)
      const decoded = kind === 'data' ? map.decodePhotoDataUrl(entry.url) : null
      const why =
        kind === 'link'
          ? 'links to files outside 1.0'
          : kind === 'stored'
            ? "kept in 1.0's file storage (2.0 keeps LOTO photos apart)"
            : 'error' in decoded
              ? `not a usable image (${decoded.error})`
              : !['image/jpeg', 'image/png', 'image/webp'].includes(decoded.contentType)
                ? `${decoded.contentType}, where 2.0 keeps JPG, PNG and WebP`
                : kept.length >= 6
                  ? "past 2.0's 6 photos a slot"
                  : null

      if (why) {
        left.set(why, (left.get(why) || 0) + 1)
        continue
      }

      const hash = crypto.createHash('sha256').update(decoded.bytes).digest('hex').slice(0, 40)

      if (seen.has(hash)) continue
      seen.add(hash)
      const extension = map.photoExtension(decoded.contentType)

      kept.push({ entry, decoded, extension, path: `${org}/legacy-1x/${row.id}/${slot}-${hash}.${extension}` })
    }

    return { kept, left }
  }
  const lotoPointSlot = index => `point-${index + 1}`

  /** Writes a procedure's photos, energy sources and steps, linked to the 1.0 rows they came from. */
  const writeLotoContent = ({ id, row, fields, content, childRow }) => {
    const photosLeft = new Map()
    const addPhotos = (slot, energySourceId, entries) => {
      const { kept, left } = lotoSlotPhotos(row, slot, entries)

      for (const [why, n] of left) photosLeft.set(why, (photosLeft.get(why) || 0) + n)
      kept.forEach(({ entry, decoded, extension, path: storagePath }, index) => {
        uploads.push({ bucket: 'forge-loto', path: storagePath, file: spool(decoded.bytes), contentType: decoded.contentType })
        sql.push(
          insert('public.forge_loto_photos', {
            organization_id: org,
            procedure_id: id,
            energy_source_id: energySourceId,
            storage_path: storagePath,
            file_name: map.evidenceFileName(entry.fileName || `photo.${extension}`),
            content_type: decoded.contentType,
            byte_size: decoded.bytes.length,
            caption: entry.caption ? entry.caption.slice(0, 500) : null,
            annotations: entry.annotations,
            sort_order: (index + 1) * 10,
            created_at: row.created_at
          })
        )
      })
    }

    addPhotos('equipment', null, fields.equipmentPhotos)

    const missing = new Map()

    content.points.forEach((point, index) => {
      const pointId = crypto.randomUUID()

      sql.push(
        insert('public.forge_loto_energy_sources', {
          id: pointId,
          organization_id: org,
          procedure_id: id,
          energy_type: point.energy_type,
          energy_code: point.energy_code,
          source_name: point.source_name,
          magnitude: point.magnitude,
          isolation_location: point.isolation_location,
          isolation_device: point.isolation_device,
          lockout_device: point.lockout_device,
          verification_method: point.verification_method,
          notes: point.notes,
          sort_order: (index + 1) * 10,
          created_at: row.created_at,
          updated_at: row.updated_at || row.created_at
        })
      )
      for (const what of point.missing) missing.set(what, (missing.get(what) || 0) + 1)
      for (const [table, sourceId] of point.sourceIds) link(table, withoutPhotos(childRow(table, sourceId)), 'forge_loto_energy_sources', pointId, { untimed: true })
      addPhotos(lotoPointSlot(index), pointId, point.photos)
    })

    content.steps.forEach((step, index) => {
      const stepId = crypto.randomUUID()

      sql.push(
        insert('public.forge_loto_steps', {
          id: stepId,
          organization_id: org,
          procedure_id: id,
          step_type: step.step_type,
          title: step.title,
          instructions: step.instructions,
          verification_required: step.verification_required,
          verification_instructions: step.verification_instructions,
          sort_order: (index + 1) * 10,
          created_at: row.created_at,
          updated_at: row.updated_at || row.created_at
        })
      )
      if (step.sourceId) link('industrial_loto_steps', withoutPhotos(childRow('industrial_loto_steps', step.sourceId)), 'forge_loto_steps', stepId, { untimed: true })
    })

    return { photosLeft, missing }
  }

  for (const listed of source.lotoProcedures) {
    counts.loto.source += 1
    if (existing('industrial_loto_procedures', listed.id, 'forge_loto_procedures')) {
      counts.loto.copied += 1
      continue
    }

    // Its whole 1.0 row and child rows (a deleted one isn't copied, so the listed row, without its payload, does).
    const kept = lotoKept(listed)
    const detail = listed.archived_at && !kept ? null : lotoDetail.get(listed.id)
    const row = detail?.row || listed
    const children = detail || { energySources: [], isolationPoints: [], steps: [] }
    const childRow = (table, sourceId) =>
      ({ industrial_loto_energy_sources: children.energySources, industrial_loto_isolation_points: children.isolationPoints, industrial_loto_steps: children.steps })[table].find(item => String(item.id) === String(sourceId))
    const fields = map.readLotoProcedure(row)
    const label = fields.title
    const state = kept ? { status: 'retired', note: null } : map.lotoStatus(row)

    if (!state) {
      problem('loto', 'industrial_loto_procedures', row.id, `"${label}" not copied: it was deleted (archived) in 1.0.`)
      counts.loto.skipped += 1
      continue
    }

    const note = message => problem('loto', 'industrial_loto_procedures', row.id, `"${label}": ${message}`)

    // Its equipment: the record it links to, else the one live 1.0 record with the tag or name it names.
    let equipment = fields.equipment.id ? equipmentById.get(fields.equipment.id) || null : null

    if (fields.equipment.id && !equipment) note(`its equipment (${fields.equipment.id}) isn't in 1.0 any more.`)
    if (!equipment) {
      const byTag = fields.equipment.tag ? equipmentByTag.get(map.nameKey(fields.equipment.tag)) : null
      const byName = !byTag && fields.equipment.name ? equipmentByName.get(map.nameKey(fields.equipment.name)) : null

      equipment = byTag || byName || null
      if (equipment) note(`it named its equipment without linking it in 1.0; put on "${map.readEquipment(equipment).name}", the 1.0 equipment with ${byTag ? `tag ${fields.equipment.tag}` : 'that name'}.`)
    }

    let assetId = null
    // A kept (deleted) procedure whose equipment isn't in 2.0 goes on an asset made for it, like one with no equipment
    // record: retired when 1.0 deleted the equipment too.
    let equipmentGone = null

    if (equipment && kept && !existing('industrial_equipment', equipment.id, 'forge_assets')) {
      equipmentGone = equipment
      equipment = null
    }

    if (equipment) {
      assetId = existing('industrial_equipment', equipment.id, 'forge_assets')

      if (!assetId) {
        problem(
          'loto',
          'industrial_loto_procedures',
          row.id,
          `"${label}" not copied: its equipment "${map.readEquipment(equipment).name}" ${equipment.archived_at ? 'was deleted (archived) in 1.0' : "isn't copied to 2.0 (see the equipment notes)"}. 2.0 keeps a LOTO procedure on its equipment: restore the equipment in 1.0, then apply again.`
        )
        counts.loto.skipped += 1
        continue
      }
    } else {
      // No equipment record: an asset made from the equipment it names, one per name at a location.
      const gone = equipmentGone ? map.readEquipment(equipmentGone) : null
      const locationId =
        siteLocation.get(map.text(row.site_id)) ||
        (gone && siteLocation.get(map.text(equipmentGone.site_id))) ||
        (fields.siteName ? locationIds.get(map.nameKey(fields.siteName)) : null) ||
        null
      const name = gone?.name || fields.equipment.name || label.replace(/\s+(LOTO|lockout)$/i, '') || label
      const retiredAsset = Boolean(equipmentGone?.archived_at)
      const key = `${retiredAsset ? 'retired|' : ''}${locationId || ''}|${map.nameKey(name)}`

      assetId = madeAssets.get(key) || null
      if (assetId) note(`no equipment record in 1.0; put on the 2.0 asset made for "${name}".`)
      else {
        const tag = map.assetNumberOf(gone?.tag || fields.equipment.tag)
        const number = tag && !usedAssetNumbers.has(tag.toUpperCase()) ? tag : nextAssetNumber()
        const divisionId = (fields.divisionName && divisionOf(fields.divisionName)) || (row.department_id && departmentDivision.get(row.department_id)) || null
        const areaId = locationId && fields.areaName ? areaAt.get(`${locationId}|${map.nameKey(fields.areaName)}`) || null : null

        usedAssetNumbers.add(number.toUpperCase())
        assetId = crypto.randomUUID()
        sql.push(
          insert('public.forge_assets', {
            id: assetId,
            organization_id: org,
            asset_number: number,
            asset_type: map.assetTypeFor(mapping.equipmentTypes, fields.equipment.type),
            name: name.slice(0, 200),
            description: [
              equipmentGone
                ? `Made by the copy from Forge 1.0 for the LOTO procedure "${label}", deleted in 1.0, whose QR sticker still opens it. Its equipment "${name}" ${retiredAsset ? 'was deleted in 1.0 too' : "isn't copied to 2.0"}.`
                : `Made by the copy from Forge 1.0 for the LOTO procedure "${label}", which named this equipment without an equipment record.`,
              fields.areaName && !areaId ? `Where: ${fields.areaName}` : ''
            ]
              .filter(Boolean)
              .join('\n'),
            status: retiredAsset ? 'retired' : 'active',
            retired_at: retiredAsset ? equipmentGone.archived_at : null,
            location_id: locationId,
            division_id: divisionId,
            area_id: areaId,
            created_at: row.created_at,
            updated_at: row.created_at
          })
        )
        if (locationId || divisionId) {
          sql.push(insert('public.forge_asset_assignments', { organization_id: org, asset_id: assetId, location_id: locationId, division_id: divisionId, assignment_type: locationId ? 'location' : 'division', assigned_at: row.created_at, notes: 'Copied from Forge 1.0.' }))
        }
        sql.push(insert('public.forge_asset_activity', { organization_id: org, asset_id: assetId, activity_type: 'created', message: 'Copied from Forge 1.0 (for a LOTO procedure).', metadata: { forge_1x_loto_procedure_id: String(row.id) }, created_at: row.created_at }))
        madeAssets.set(key, assetId)
        assetLocation.set(assetId, locationId)
        link('loto_equipment', { id: key, name, tag: gone?.tag || fields.equipment.tag || null, type: fields.equipment.type || null, site_id: row.site_id || null, loto_procedure_id: String(row.id) }, 'forge_assets', assetId, { untimed: true })
        lotoAssetsAdded += 1
        if (equipmentGone) note(`its equipment "${name}" ${retiredAsset ? 'was deleted in 1.0' : "isn't copied to 2.0"}; put on a new ${retiredAsset ? 'retired ' : ''}2.0 asset "${name}" (${number}).`)
        else note(`no equipment record in 1.0; put on a new 2.0 asset "${name}" (${number})${locationId ? '' : ' with no location'}. Check it, or move the procedure to the right asset.`)
      }
    }

    if (state.note) note(state.note)
    if (kept) note("deleted (archived) in 1.0, but a QR sticker still opens it there: copied as retired, and the sticker opens it in 2.0 as it does in 1.0.")

    let number = fields.number && fields.number.length <= 60 ? fields.number : null

    if (!number || usedLotoNumbers.has(number.toUpperCase())) {
      const given = number || fields.number

      number = nextLotoNumber()
      if (given) note(given.length > 60 ? `its 1.0 number is too long for 2.0; this one is ${number}.` : `2.0 already has procedure number ${given}; this one is ${number}.`)
    } else usedLotoNumbers.add(number.toUpperCase())

    if (!fields.revisionNumber) note(`its 1.0 revision "${fields.revision}" isn't a number; it is revision 1 in 2.0 (1.0's revision is kept on the procedure).`)
    for (const [what, given, kept] of [
      ['precautions', fields.precautions.given, fields.precautions.precautions.length],
      ['shutdown sequence steps', fields.shutdown.given, fields.shutdown.sequence.length],
      ['restore sequence steps', fields.restore.given, fields.restore.sequence.length],
      ['restoration checks', fields.restorationGiven, fields.restorationChecks.length]
    ]) {
      if (given > kept) note(`${given - kept} of its ${given} ${what} aren't copied (repeated, or past 2.0's limit). Its whole 1.0 record is kept.`)
    }

    const status = state.status
    const id = crypto.randomUUID()
    const content = map.lotoContent(row, children)

    sql.push(
      insert('public.forge_loto_procedures', {
        id,
        organization_id: org,
        procedure_number: number,
        asset_id: assetId,
        ...lotoFields(row, fields, state.status, kept),
        status: 'draft',
        created_at: row.created_at,
        updated_at: row.updated_at || row.created_at
      })
    )

    const { photosLeft, missing } = writeLotoContent({ id, row, fields, content, childRow })

    if (!content.points.length) note('it has no energy sources in 1.0.')
    for (const [what, n] of missing) note(`${n} of its energy source(s) have no record in 1.0 of ${what}; 2.0 needs one, so they say "Not recorded in Forge 1.0". Fill them in.`)
    if (!content.steps.length && status === 'approved') note('it has no steps in 1.0. 2.0 issues a lockout only from a procedure with steps: add them in 2.0.')
    if (photosLeft.size) note(`photos not copied: ${[...photosLeft].map(([why, n]) => `${n} ${why}`).join('; ')}. Its whole 1.0 record is kept.`)
    if (fields.attachments.length) note(`${fields.attachments.length} attachment(s) in 1.0 (${fields.attachments.join(', ')}) aren't copied: 2.0's LOTO procedures have no attachments. They are listed on the procedure (custom_data).`)

    // Sent back for correction in 1.0: 2.0's history of returns.
    for (const back of fields.returns) {
      sql.push(insert('public.forge_loto_review_returns', { organization_id: org, procedure_id: id, revision_number: fields.revisionNumber || 1, notes: back.notes, returned_by: lotoUser(back.userId), returned_at: instant(back.at) || row.updated_at || row.created_at }))
    }

    if (status !== 'draft') sql.push(`update public.forge_loto_procedures set status = ${lit(status)} where id = ${lit(id)};`)
    lotoAsset.set(id, assetId)
    lotoStatusOf.set(id, status)
    link('industrial_loto_procedures', withoutPhotos(row), 'forge_loto_procedures', id)
    counts.loto.toCopy += 1
    lotoAdded += 1
  }

  // Procedures changed in 1.0 since they were copied. People lock out equipment by them, so one that isn't a draft in
  // 2.0 is only reported, unless the mapping file's catchUp says to follow 1.0: until LOTO is switched, 1.0's approval
  // is the one in force, and it covers 1.0's text. Rows can be very large: LOTO_BATCH at a time, as above.
  const POINT = ['energy_type', 'energy_code', 'source_name', 'magnitude', 'isolation_location', 'isolation_device', 'lockout_device', 'verification_method', 'notes']
  const STEP = ['step_type', 'title', 'instructions', 'verification_required', 'verification_instructions']
  const pick = (keys, rows) => rows.map(item => Object.fromEntries(keys.map(key => [key, item[key] ?? null])))

  for (const batch of catchUp.batches('loto', LOTO_SOURCE.lotoProcedures, 'forge_loto_procedures', source.lotoProcedures, LOTO_BATCH)) {
    const ids = batch.map(item => item.link.target_id)
    const detail = source.lotoDetail(batch.map(item => item.row.id))
    const rows = target.catchUp.rows('public.forge_loto_procedures', ids)
    const copiedChildren = target.catchUp.lotoChildren(ids)
    const [points, steps, photos, lockouts] = [
      ['public.forge_loto_energy_sources', 'sort_order, created_at, id'],
      ['public.forge_loto_steps', 'sort_order, created_at, id'],
      ['public.forge_loto_photos', 'storage_path'],
      ['public.forge_loto_applications', 'id']
    ].map(([table, order]) => target.catchUp.lists(table, ids, 'procedure_id', order))

    for (const { row: listedRow, link: made, before: copied } of batch) {
      const id = made.target_id
      const current = rows.get(id)
      const whole = detail.get(listedRow.id)

      if (!current || !whole) continue
      const row = whole.row
      const childrenOf = table => (copiedChildren.get(id) || []).filter(item => item.source_table === table).map(item => item.snapshot)
      const [wasFields, fields] = [map.readLotoProcedure(copied), map.readLotoProcedure(row)]
      const [wasKept, kept] = [Boolean(copied.archived_at), lotoKept(row)]
      const statusOf = (item, keptItem) => (keptItem ? 'retired' : map.lotoStatus(item)?.status || 'retired')
      const wasContent = map.lotoContent(copied, { energySources: childrenOf(LOTO_SOURCE.lotoEnergySources), isolationPoints: childrenOf(LOTO_SOURCE.lotoIsolationPoints), steps: childrenOf(LOTO_SOURCE.lotoSteps) })
      const content = map.lotoContent(row, whole)
      const paths = [...lotoSlotPhotos(row, 'equipment', fields.equipmentPhotos).kept, ...content.points.flatMap((point, index) => lotoSlotPhotos(row, lotoPointSlot(index), point.photos).kept)].map(photo => photo.path).sort()
      const heldPaths = (photos.get(id) || []).map(photo => photo.storage_path).sort()
      // The snapshot leaves photos out: what the copy put there is under legacy-1x/, and 2.0 marks who edits a procedure.
      const photosAsCopied = !current.updated_by && heldPaths.every(item => item.startsWith(`${org}/legacy-1x/`))
      const sameEquipment = JSON.stringify([wasFields.equipment.id, wasFields.equipment.tag, wasFields.equipment.name]) === JSON.stringify([fields.equipment.id, fields.equipment.tag, fields.equipment.name])
      const hold =
        row.archived_at && !wasKept
          ? { reason: 'it was deleted in 1.0', always: true }
          : !sameEquipment || wasFields.number !== fields.number
            ? { reason: 'its equipment or number changed in 1.0', always: true }
            : (lockouts.get(id) || []).length
              ? { reason: 'it has lockouts in 2.0' }
              : null
      const childRow = (table, sourceId) => ({ [LOTO_SOURCE.lotoEnergySources]: whole.energySources, [LOTO_SOURCE.lotoIsolationPoints]: whole.isolationPoints, [LOTO_SOURCE.lotoSteps]: whole.steps })[table].find(item => String(item.id) === String(sourceId))
      const ofThis = table => `(select id from ${table} where procedure_id = ${lit(id)})`
      const { brought } = catchUp.settle({
        module: 'loto',
        sourceTable: LOTO_SOURCE.lotoProcedures,
        row,
        link: made,
        before: copied,
        snapshot: withoutPhotos(row),
        hold,
        locked: current.status === 'draft' ? null : `it is ${current.status === 'review' ? 'in review' : current.status} in 2.0`,
        parts: [
          {
            name: 'energy sources, steps and photos',
            before: [pick(POINT, wasContent.points), pick(STEP, wasContent.steps), photosAsCopied ? heldPaths : ['changed in 2.0']],
            after: [pick(POINT, content.points), pick(STEP, content.steps), paths],
            current: [pick(POINT, points.get(id) || []), pick(STEP, steps.get(id) || []), heldPaths],
            // writeLotoContent adds to the plan's SQL itself, so this does too, in order. The first statement stops the
            // whole run if somebody saved the procedure in 2.0 after it was read.
            write: () => {
              sql.push(
                `select case when p.updated_at is not distinct from ${lit(current.updated_at)}::timestamptz then 1 else ('LOTO procedure changed in 2.0 during this run, run it again: ' || p.id::text)::int end from public.forge_loto_procedures p where p.id = ${lit(id)} for update;`,
                `update public.forge_loto_procedures set status = 'draft' where id = ${lit(id)};`,
                `delete from public.forge_legacy_links where organization_id = ${lit(org)} and source_table in ('industrial_loto_energy_sources', 'industrial_loto_isolation_points', 'industrial_loto_steps') and (target_id in ${ofThis('public.forge_loto_energy_sources')} or target_id in ${ofThis('public.forge_loto_steps')});`,
                ...['photos', 'steps', 'energy_sources'].map(part => `delete from public.forge_loto_${part} where procedure_id = ${lit(id)};`)
              )
              const { photosLeft } = writeLotoContent({ id, row, fields, content, childRow })

              if (photosLeft.size) problem('loto', LOTO_SOURCE.lotoProcedures, row.id, `"${fields.title}": photos not copied: ${[...photosLeft].map(([why, n]) => `${n} ${why}`).join('; ')}.`)

              return [`update public.forge_loto_procedures set status = ${lit(current.status)}, updated_at = ${lit(row.updated_at)} where id = ${lit(id)};`]
            }
          },
          {
            table: 'public.forge_loto_procedures',
            id,
            current,
            variants: [
              {
                before: { ...lotoFields(copied, wasFields, statusOf(copied, wasKept), wasKept), status: statusOf(copied, wasKept) },
                after: { ...lotoFields(row, fields, statusOf(row, kept), kept), status: statusOf(row, kept) }
              }
            ],
            followers: { retired_at: 'status', retirement_reason: 'status' },
            groups: [['status', 'approved_at', 'approved_by']],
            touch: { updated_at: row.updated_at }
          }
        ]
      })

      if (brought.includes('status')) lotoStatusOf.set(id, statusOf(row, kept))
    }
  }

  // ---- lockouts (port slice 46), kept to read ------------------------------------------------------------------------
  // 1.0's lockouts were issued on 1.0's steps to names somebody typed, so none becomes a 2.0 lockout. One still on the
  // equipment is closed in 1.0 first: a record to read would hide that the equipment is locked out.
  const lockoutProcedures = new Map(source.lotoProcedures.map(row => [String(row.id), row]))
  const lockoutUserNames = new Map(source.users.map(user => [String(user.id), map.text(user.name) || map.text(user.email)]))
  const lockoutPayloads = source.lotoLockoutPayloads(
    source.lotoLockouts.filter(row => !row.archived_at && map.text(row.status).toUpperCase() !== 'ARCHIVED' && !map.lockoutOpen(row)).map(row => row.id)
  )
  const readLockout = (listed, procedure, equipment) =>
    map.mapLotoLockout({ ...listed, source_payload: lockoutPayloads.get(listed.id) }, { timeZone, procedure, equipment, userName: userId => lockoutUserNames.get(userId) })
  const lockoutFiles = (id, row, files) => copyPhotos({ module: 'loto', resourceType: 'legacy_record', resourceId: id, sourceTable: 'industrial_loto_records', row, files })

  for (const listed of source.lotoLockouts) {
    counts.loto.source += 1
    const done = existing('industrial_loto_records', listed.id, 'forge_legacy_records')

    if (done) {
      // Its files too, when it was copied before they were.
      if (lockoutPayloads.get(listed.id)) lockoutFiles(done, listed, readLockout(listed, null, null).files)
      counts.loto.copied += 1
      continue
    }
    const label = map.cleanName(listed.title).slice(0, 80) || 'Lockout'
    const note = (message, extra) => problem('loto', 'industrial_loto_records', listed.id, `Lockout "${label}": ${message}`, extra)

    if (listed.archived_at || map.text(listed.status).toUpperCase() === 'ARCHIVED') {
      note('not copied: deleted in 1.0.')
      counts.loto.skipped += 1
      continue
    }
    if (map.lockoutOpen(listed)) {
      note('not copied: it is still open in 1.0. Close it there, then apply again.', { needs_decision: true })
      counts.loto.skipped += 1
      continue
    }
    const procedure = listed.procedure_id ? lockoutProcedures.get(String(listed.procedure_id)) || null : null
    const equipment = equipmentById.get(String(listed.equipment_id || procedure?.equipment_id || '')) || null
    const mapped = readLockout(listed, procedure, equipment)
    const siteId = listed.site_id || procedure?.site_id || equipment?.site_id || null
    const locationId = siteId ? siteLocation.get(siteId) || null : null
    const id = crypto.randomUUID()

    if (!locationId) note(`${siteId ? "its 1.0 site isn't in 2.0" : 'it has no site in 1.0'}; only people who see the whole company will see it.`)
    for (const message of mapped.notes) note(message)
    sql.push(
      insert('public.forge_legacy_records', { id, organization_id: org, module: 'loto', ...mapped.fields, location_id: locationId, personnel_id: null, details: mapped.details, search_text: mapped.searchText })
    )
    link('industrial_loto_records', listed, 'forge_legacy_records', id)
    lockoutFiles(id, listed, mapped.files)
    counts.loto.toCopy += 1
  }
  if (source.lotoRevisions) problem('loto', 'industrial_loto_procedure_revisions', null, `${source.lotoRevisions} revision record(s) of 1.0 LOTO procedures (from the Firebase import) aren't copied; each copied procedure keeps its whole 1.0 record.`)

  // Numbers copied from 1.0 (LOTO-000123, AST-000123) mustn't be handed out again by 2.0.
  if (lotoAdded) {
    sql.push(
      `insert into public.forge_loto_sequences (organization_id, next_value) select ${lit(org)}, coalesce(max((substring(procedure_number from '^LOTO-(\\d{1,9})$'))::integer), 0) + 1 from public.forge_loto_procedures where organization_id = ${lit(org)}` +
        ' on conflict (organization_id) do update set next_value = greatest(public.forge_loto_sequences.next_value, excluded.next_value);'
    )
  }
  if (assetsAdded || lotoAssetsAdded) {
    sql.push(
      `insert into public.forge_asset_sequences (organization_id, next_value) select ${lit(org)}, coalesce(max((substring(asset_number from '^AST-(\\d{1,9})$'))::integer), 0) + 1 from public.forge_assets where organization_id = ${lit(org)}` +
        ' on conflict (organization_id) do update set next_value = greatest(public.forge_asset_sequences.next_value, excluded.next_value);'
    )
  }

  // ---- fleet (port slice 37a): vehicles, their meters, drivers, status, maintenance, documents and inspections ------
  // Before scan, so a QR on a vehicle finds its 2.0 vehicle in the same run. A 1.0 vehicle whose VIN 2.0 already has
  // (made in 2.0, by its CSV import say) is that vehicle: its 1.0 history is added to it, its details aren't changed.
  // 1.0's readings replay through 2.0's meter log, which sets the vehicle's mileage and engine hours.
  {
    const count = counts.fleet
    const note = (table, id, message) => problem('fleet', table, id, message)
    const vehicleIds = new Map()
    const fresh = new Set()
    const vins = new Map(target.fleetVehicles.filter(row => row.vin && !row.archived_at).map(row => [String(row.vin).toUpperCase(), row]))
    const units = new Set(target.fleetVehicles.filter(row => row.unit_number && !row.archived_at).map(row => String(row.unit_number).toLowerCase()))
    const meters = new Map(target.fleetVehicles.map(row => [row.id, row]))
    let vehicleNumber = Math.max(0, ...target.fleetVehicles.map(row => Number((/^VEH-(\d+)$/.exec(row.vehicle_number) || [])[1]) || 0), Number(target.fleetSequences.find(row => row.kind === 'vehicle')?.next_value || 1) - 1)
    const personOf = id => (id ? personnelIds.get(id) || null : null)
    // Vehicles whose status changes from a scan are in 1.0's QR audit log (copied with scan): their payload's last change
    // is one of those, so it isn't added again.
    const qrVehicle = new Map(source.scanQrs.filter(qr => map.scanEffectiveTarget(qr).type === 'VEHICLE').map(qr => [String(qr.id), map.scanEffectiveTarget(qr).id]))
    const scanLogged = new Set(source.scanAudit.filter(event => map.scanStatusChange(event)).map(event => qrVehicle.get(String(event.qr_link_id))).filter(Boolean))

    for (const row of source.fleetVehicles) {
      count.source += 1
      const done = existing('industrial_fleet_vehicles', row.id, 'forge_fleet_vehicles')

      if (done) {
        vehicleIds.set(row.id, done)
        count.copied += 1
        continue
      }

      const mapped = map.mapVehicle(row)

      if (mapped.skip) {
        note('industrial_fleet_vehicles', row.id, `Vehicle ${row.asset_number || row.vin || row.id} not copied: ${mapped.skip}.`)
        count.skipped += 1
        continue
      }

      const label = mapped.unit || mapped.vin || [row.year, row.make, row.model].filter(Boolean).join(' ') || row.id
      const same = mapped.vin ? vins.get(mapped.vin) : null

      if (same) {
        note('industrial_fleet_vehicles', row.id, `Vehicle ${label}: 2.0 already has ${same.vehicle_number} with VIN ${mapped.vin}, so it is that vehicle. Its 1.0 maintenance, documents and history are added to it; its details in 2.0 are kept.`)
        vehicleIds.set(row.id, same.id)
        link('industrial_fleet_vehicles', row, 'forge_fleet_vehicles.merged', same.id)
        newLinks[newLinks.length - 1].snapshot = map.vehicleSnapshot(row)
        count.toCopy += 1
        continue
      }

      for (const message of mapped.notes) note('industrial_fleet_vehicles', row.id, `Vehicle ${label}: ${message}`)
      if (mapped.unit && units.has(mapped.unit.toLowerCase())) {
        note('industrial_fleet_vehicles', row.id, `Vehicle ${label}: 2.0 already has unit number ${mapped.unit}; this one is copied without it (its 2.0 number is its own).`)
        mapped.vehicle.unit_number = null
      }

      const driver = personOf(mapped.driverPersonnelId)

      if (mapped.driverPersonnelId && !driver) note('industrial_fleet_vehicles', row.id, `Vehicle ${label}: its driver in 1.0 isn't a 2.0 person; it is copied with no driver.`)
      const id = crypto.randomUUID()

      vehicleNumber += 1
      sql.push(
        insert('public.forge_fleet_vehicles', {
          id,
          organization_id: org,
          vehicle_number: `VEH-${String(vehicleNumber).padStart(6, '0')}`,
          location_id: row.site_id ? siteLocation.get(row.site_id) || null : null,
          assigned_driver_personnel_id: driver,
          ...mapped.vehicle
        })
      )
      // 2.0 records the driver's assignment when the vehicle is saved. That entry stands for 1.0's last assignment of
      // them: its date, and its link (the 1.0 entry isn't copied again below).
      if (driver) {
        const assigned = map.vehicleAssignments(source.fleetAssignments.filter(item => item.vehicle_id === row.id)).filter(item => item.action === 'assign' && item.personnelId === mapped.driverPersonnelId).pop()
        const entryId = crypto.randomUUID()

        sql.push(`update public.forge_fleet_assignment_history set id = ${lit(entryId)}, effective_at = ${lit(assigned?.at || mapped.vehicle.created_at)}, notes = ${lit(assigned?.notes || 'Driver when copied from Forge 1.0.')} where vehicle_id = ${lit(id)};`)
        if (assigned?.sourceId) {
          link('industrial_fleet_assignment_history', source.fleetAssignments.find(item => String(item.id) === assigned.sourceId), 'forge_fleet_assignment_history', entryId, { untimed: true })
        }
      }
      for (const event of scanLogged.has(String(row.id)) ? [] : mapped.statusEvents) {
        sql.push(insert('public.forge_fleet_status_history', { organization_id: org, vehicle_id: id, ...event, changed_at: event.changed_at || mapped.vehicle.created_at, source: 'import' }))
      }
      sql.push(insert('public.forge_fleet_activity', { organization_id: org, vehicle_id: id, activity_type: 'copied', message: 'Copied from Forge 1.0.', created_at: mapped.vehicle.created_at }))
      if (mapped.vin) vins.set(mapped.vin, { id, vehicle_number: `VEH-${String(vehicleNumber).padStart(6, '0')}` })
      if (mapped.vehicle.unit_number) units.add(mapped.vehicle.unit_number.toLowerCase())
      vehicleIds.set(row.id, id)
      fresh.add(id)
      meters.set(id, { mileage: null, mileage_updated_at: null, engine_hours: null, engine_hours_updated_at: null, current: { mileage: mapped.mileage, engine_hours: mapped.engineHours } })
      link('industrial_fleet_vehicles', row, 'forge_fleet_vehicles', id)
      newLinks[newLinks.length - 1].snapshot = map.vehicleSnapshot(row)
      count.toCopy += 1
    }

    if (vehicleNumber) {
      sql.push(
        `insert into public.forge_fleet_sequences (organization_id, kind, year, next_value) values (${lit(org)}, 'vehicle', 0, ${vehicleNumber + 1})` +
          ' on conflict (organization_id, kind, year) do update set next_value = greatest(public.forge_fleet_sequences.next_value, excluded.next_value);'
      )
    }

    // Meters: a vehicle copied in this run gets all of 1.0's readings and ends on 1.0's figure. One already in 2.0 (copied
    // before, or 2.0's own) gets only readings newer than its last and not lower, so 2.0's meter log stays in order.
    for (const [column, table, historyRows] of [['mileage', 'industrial_fleet_mileage_history', source.fleetMileage], ['engine_hours', 'industrial_fleet_engine_hours_history', source.fleetEngineHours]]) {
      const byVehicle = new Map()

      for (const reading of historyRows) byVehicle.set(reading.vehicle_id, [...(byVehicle.get(reading.vehicle_id) || []), reading])
      for (const [sourceVehicle, vehicleId] of vehicleIds) {
        const rows = (byVehicle.get(sourceVehicle) || []).filter(reading => !existing(table, reading.id, 'forge_fleet_meter_readings'))
        const state = meters.get(vehicleId) || {}
        const isFresh = fresh.has(vehicleId)
        const readings = map.vehicleMeterReadings(rows, isFresh ? state.current?.[column] || null : null, column)
        let skipped = 0

        for (const reading of readings) {
          const sourceRow = reading.sourceId ? rows.find(item => String(item.id) === reading.sourceId) : null
          const last = state[column]
          const lastAt = state[`${column}_updated_at`]

          if (!isFresh && ((last != null && reading.value < Number(last)) || (lastAt && reading.at <= new Date(lastAt).toISOString()))) {
            skipped += 1
            continue
          }

          const id = crypto.randomUUID()

          sql.push(insert('public.forge_fleet_meter_readings', { id, organization_id: org, vehicle_id: vehicleId, meter: column, value: reading.value, is_correction: reading.is_correction, source: 'import', notes: reading.notes, recorded_at: reading.at || state.current?.[column]?.at || null }))
          if (sourceRow) link(table, sourceRow, 'forge_fleet_meter_readings', id, { untimed: true })
          state[column] = reading.value
          state[`${column}_updated_at`] = reading.at
        }
        if (skipped) note(table, sourceVehicle, `${skipped} ${column === 'mileage' ? 'mileage' : 'engine hour'} reading(s) from 1.0 not copied: they are older or lower than the vehicle's last reading in 2.0.`)
        meters.set(vehicleId, state)
      }
    }

    // Driver assignments: 1.0's log, dated as it was (2.0's own entry for a copied vehicle's driver is dated above).
    for (const row of source.fleetAssignments) {
      const vehicleId = vehicleIds.get(row.vehicle_id)

      if (!vehicleId || existing('industrial_fleet_assignment_history', row.id, 'forge_fleet_assignment_history')) continue
      const [entry] = map.vehicleAssignments([row])
      const person = personOf(entry?.personnelId)

      if (!entry) continue
      const id = crypto.randomUUID()

      sql.push(insert('public.forge_fleet_assignment_history', { id, organization_id: org, vehicle_id: vehicleId, personnel_id: person, action: entry.action, effective_at: entry.at, notes: [entry.notes, !person && entry.name ? `Driver in Forge 1.0: ${entry.name}` : ''].filter(Boolean).join('\n') || null }))
      link('industrial_fleet_assignment_history', row, 'forge_fleet_assignment_history', id, { untimed: true })
    }

    // Maintenance: FM-<year>-NNNNNN by the year it was done (or raised), after any 2.0 already has.
    const fmCounters = new Map(target.fleetSequences.filter(row => row.kind === 'maintenance').map(row => [Number(row.year), Number(row.next_value) - 1]))
    const fmTouched = new Set()

    for (const number of target.fleetMaintenanceNumbers) {
      const match = /^FM-(\d{4})-(\d+)$/.exec(number)

      if (match) fmCounters.set(Number(match[1]), Math.max(fmCounters.get(Number(match[1])) || 0, Number(match[2])))
    }
    for (const row of source.fleetMaintenance) {
      const vehicleId = vehicleIds.get(row.vehicle_id)

      if (existing('industrial_fleet_maintenance', row.id, 'forge_fleet_maintenance')) continue
      if (!vehicleId) {
        note('industrial_fleet_maintenance', row.id, `Maintenance "${row.title}" not copied: its vehicle isn't copied.`)
        continue
      }

      const mapped = map.mapFleetMaintenance(row, timeZone)

      if (mapped.skip) {
        note('industrial_fleet_maintenance', row.id, `Maintenance "${row.title}" not copied: ${mapped.skip}.`)
        continue
      }
      for (const message of mapped.notes) note('industrial_fleet_maintenance', row.id, `Maintenance "${row.title}": ${message}`)
      const next = (fmCounters.get(mapped.year) || 0) + 1
      const id = crypto.randomUUID()

      fmCounters.set(mapped.year, next)
      fmTouched.add(mapped.year)
      sql.push(insert('public.forge_fleet_maintenance', { id, organization_id: org, vehicle_id: vehicleId, maintenance_number: `FM-${mapped.year}-${String(next).padStart(6, '0')}`, ...mapped.maintenance }))
      link('industrial_fleet_maintenance', row, 'forge_fleet_maintenance', id)
    }
    for (const year of [...fmTouched].sort()) {
      sql.push(
        `insert into public.forge_fleet_sequences (organization_id, kind, year, next_value) values (${lit(org)}, 'maintenance', ${year}, ${fmCounters.get(year) + 1})` +
          ' on conflict (organization_id, kind, year) do update set next_value = greatest(public.forge_fleet_sequences.next_value, excluded.next_value);'
      )
    }

    // Documents: 1.0 kept the file inside the record; it goes to 2.0's forge-fleet storage, where 2.0 keeps its own.
    for (const row of source.fleetDocuments) {
      const vehicleId = vehicleIds.get(row.vehicle_id)

      if (existing('industrial_fleet_documents', row.id, 'forge_fleet_documents')) continue
      if (!vehicleId) {
        note('industrial_fleet_documents', row.id, `Document "${row.title}" not copied: its vehicle isn't copied.`)
        continue
      }

      const mapped = map.mapFleetDocument(row)

      if (mapped.skip || mapped.why) {
        note('industrial_fleet_documents', row.id, `Document "${row.title}" not copied: ${mapped.skip || mapped.why}.`)
        continue
      }
      for (const message of mapped.notes) note('industrial_fleet_documents', row.id, `Document "${row.title}": ${message}`)
      const id = crypto.randomUUID()
      const storagePath = `${org}/${vehicleId}/${id}`

      uploads.push({ bucket: 'forge-fleet', path: storagePath, bytes: mapped.file.bytes, contentType: mapped.file.contentType })
      sql.push(insert('public.forge_fleet_documents', { id, organization_id: org, vehicle_id: vehicleId, ...mapped.document, storage_path: storagePath, content_type: mapped.file.contentType, size_bytes: mapped.file.bytes.length }))
      link('industrial_fleet_documents', row, 'forge_fleet_documents', id)
      newLinks[newLinks.length - 1].snapshot = map.fleetDocumentSnapshot(row)
    }

    // 1.0's vehicle inspections (a title and notes on a vehicle) go into the vehicle's activity.
    for (const row of source.inspections) {
      const entry = map.fleetInspectionActivity(row)

      if (!entry || entry.deleted || target.fleetInspectionActivity.includes(String(row.id))) continue
      const vehicleId = entry.vehicleId ? vehicleIds.get(entry.vehicleId) : null

      if (!vehicleId) {
        note('industrial_inspections', row.id, `Vehicle inspection "${row.title}" not copied: its vehicle isn't copied.`)
        continue
      }

      // The activity log's ids aren't the kind links hold: the entry names its 1.0 inspection, for a later run.
      sql.push(insert('public.forge_fleet_activity', { organization_id: org, vehicle_id: vehicleId, activity_type: 'inspection_1x', message: entry.message, metadata: { forge_1x_id: String(row.id) }, created_at: entry.at }))
    }

    // ---- fleet (port slice 37b): the company-driver roster, its MVR and license files, and DVIRs ------------------
    // 1.0's roster becomes 2.0's (DOT > Company drivers), one entry a person: a 1.0 driver whose person 2.0's roster
    // already has is that entry. An entry nobody has filled in (2.0 makes one for each company driver when the person is
    // copied, maybe in an earlier run) gets 1.0's details; any other keeps its own. MVR reports, consents
    // and license copies 1.0 stored stay where 1.0 stored them; a license image 1.0 kept inside the record goes to
    // forge-dot, where 2.0 keeps its own.
    const rosterByPerson = new Map(target.companyDrivers.filter(row => row.personnel_id && !row.blank).map(row => [row.personnel_id, row.id]))
    const blankRoster = new Map(target.companyDrivers.filter(row => row.personnel_id && row.blank).map(row => [row.personnel_id, row.id]))

    // 1.0 fills some license links from the driver's qualification file (/linked-dqf-license/<side>/<id>), whose stored
    // copy is what they mean.
    const licenseOnDqf = (row, address) => {
      const linked = /\/linked-dqf-license\/(?:front|back)\/([^/?#]+)/.exec(address)?.[1].replace(/\.\w+$/, '')

      return Boolean(linked) && source.dotRecords.some(record => map.dotKind(record) === 'dqf' && (String(record.id) === linked || (row.personnel_id && record.personnel_id === row.personnel_id)) && map.dqfFiles(record).some(file => file.slot === 'license' && file.documentId))
    }

    // One person can have two 1.0 entries: the one still on 1.0's roster gives the details, not an archived one.
    for (const row of [...source.fleetDrivers].sort((a, b) => Number(Boolean(a.archived_at)) - Number(Boolean(b.archived_at)))) {
      count.source += 1
      if (existing('industrial_fleet_drivers', row.id, 'forge_dot_company_drivers')) {
        count.copied += 1
        continue
      }

      const mapped = map.mapCompanyDriver(row)

      if (mapped.skip) {
        note('industrial_fleet_drivers', row.id, `Company driver ${row.id} not copied: ${mapped.skip}.`)
        count.skipped += 1
        continue
      }

      const label = mapped.driver.driver_name
      const person = mapped.personnelId ? personnelIds.get(mapped.personnelId) || null : null
      const same = person ? rosterByPerson.get(person) : null
      let driverId = same
      let created = false

      if (mapped.personnelId && !person) note('industrial_fleet_drivers', row.id, `Company driver ${label}: isn't a 2.0 person; the entry is copied by name.`)
      if (same) {
        note('industrial_fleet_drivers', row.id, `Company driver ${label}: 2.0's roster already has this person, so it is that entry. Its MVR files are added to it; its details in 2.0 are kept.`)
        link('industrial_fleet_drivers', row, 'forge_dot_company_drivers.merged', same)
      } else {
        for (const message of mapped.notes) note('industrial_fleet_drivers', row.id, `Company driver ${label}: ${message}`)
        const blank = (person && blankRoster.get(person)) || null

        driverId = blank || crypto.randomUUID()
        created = true
        // A person copied as a company driver already got a bare roster entry from 2.0 (its personnel trigger): made earlier
        // in this run (in this transaction, so created now()), it becomes this one; made by an earlier run and still
        // blank, it is filled in. The guard fills today's insurance dates when that changes the status, so 1.0's are set
        // again after.
        const columns = Object.keys(mapped.driver).filter(column => column !== 'created_at')

        sql.push(
          insert(
            'public.forge_dot_company_drivers',
            { id: driverId, organization_id: org, personnel_id: person, ...mapped.driver },
            ` on conflict (organization_id, personnel_id) where personnel_id is not null do update set id = excluded.id, ${columns.map(column => `${column} = excluded.${column}`).join(', ')}, created_at = excluded.created_at where public.forge_dot_company_drivers.created_at = now()${blank ? ` or public.forge_dot_company_drivers.id = ${lit(blank)}` : ''}`
          ),
          `update public.forge_dot_company_drivers set insurance_effective_on = ${lit(mapped.driver.insurance_effective_on)}, insurance_removed_on = ${lit(mapped.driver.insurance_removed_on)} where id = ${lit(driverId)};`
        )
        for (const event of mapped.events) sql.push(insert('public.forge_dot_mvr_events', { organization_id: org, company_driver_id: driverId, kind: 'sample_completed', occurred_on: event.occurred_on, note: event.note }))
        if (person) rosterByPerson.set(person, driverId)
        link('industrial_fleet_drivers', row, 'forge_dot_company_drivers', driverId)
      }
      newLinks[newLinks.length - 1].snapshot = map.companyDriverSnapshot(row)
      count.toCopy += 1

      // Its files: a stored 1.0 document stays in 1.0's storage; one inside the record is uploaded (only with the entry
      // this run makes, so a later run doesn't upload it again); a web address is noted.
      mapped.files.forEach((file, index) => {
        const what = `${file.label} "${file.fileName}" of company driver ${label}`

        if (file.documentId) {
          if (existing('forge_documents', file.documentId, 'forge_dot_files')) return
          const document = documents.get(file.documentId.toLowerCase())

          if (document && dotPlaced.has(placeOf(document.object_key, file.slot, driverId))) return
          const contentType = (map.text(document?.mime_type) || file.contentType).toLowerCase().replace('image/jpg', 'image/jpeg')
          const why =
            documentProblem(document, map.DOT_FILE_MAX_BYTES) ||
            (!['INDUSTRIAL_MVR_REPORT', 'INDUSTRIAL_MVR_CONSENT', 'INDUSTRIAL_PERSONNEL_LICENSE', 'INDUSTRIAL_DOT_DQF'].includes(map.text(document.source).toUpperCase())
              ? "it isn't a DOT, MVR or license upload in 1.0"
              : !map.DOT_FILE_TYPES.includes(contentType)
                ? `2.0 doesn't keep "${contentType}" files on the roster`
                : legacyPaths.has(document.object_key)
                  ? 'that 1.0 file is already recorded on another 2.0 record'
                  : null)

          if (why) {
            note('forge_documents', file.documentId, `${what} not copied: ${why}.`)
            return
          }

          const id = crypto.randomUUID()
          const uploader = document.uploaded_by_user_id ? userTarget.get(String(document.uploaded_by_user_id)) : null

          sql.push(
            insert('public.forge_dot_files', {
              id,
              organization_id: org,
              company_driver_id: driverId,
              slot: file.slot,
              storage_bucket: LEGACY_DOCUMENTS_BUCKET,
              storage_path: document.object_key,
              file_name: map.evidenceFileName(document.original_filename || file.fileName),
              content_type: contentType,
              byte_size: Number(document.file_size_bytes),
              uploaded_by: uploader ? raw(uploader) : null,
              created_at: document.uploaded_at || document.created_at || file.uploadedAt
            })
          )
          legacyPaths.add(document.object_key)
          dotPlaced.add(placeOf(document.object_key, file.slot, driverId))
          link('forge_documents', document, 'forge_dot_files', id)
          return
        }

        const imported = importedFile(file.url)

        if (imported) {
          const why = placeImported({
            imported,
            file,
            parent: { company_driver_id: driverId },
            createdAt: mapped.driver.created_at,
            linkTable: 'inline_driver_files',
            linkId: `${row.id}:${index}`,
            targetTable: 'forge_dot_files',
            snapshot: { driver: String(row.id), slot: file.slot, file_name: file.fileName }
          })

          if (why) note('industrial_fleet_drivers', row.id, `${what} not copied: ${why}.`)
          return
        }
        if (!created) return
        if (file.url) {
          note(
            'industrial_fleet_drivers',
            row.id,
            licenseOnDqf(row, file.url)
              ? `${what} is the license copy on the driver's qualification file, and is copied there (DOT).`
              : `${what} not copied: 1.0 kept only a web address for it, not the file.`
          )
          return
        }

        const match = /^data:[^,]*;base64,(.*)$/is.exec(file.dataUrl || '')
        const bytes = match ? new Uint8Array(Buffer.from(match[1].replace(/\s+/g, ''), 'base64')) : new Uint8Array()
        const contentType = bytes.length ? map.sniffFleetDocument(bytes) : null
        const why = !bytes.length ? 'its file is empty' : bytes.length > map.DOT_FILE_MAX_BYTES ? `its file is ${bytes.length} bytes, over 2.0's 12 MB` : !contentType ? "its file isn't a PDF or a JPG, PNG or WebP photo" : null

        if (why) {
          note('industrial_fleet_drivers', row.id, `${what} not copied: ${why}.`)
          return
        }

        const id = crypto.randomUUID()
        const storagePath = `${org}/roster/${driverId}/${file.slot}/${id}`

        uploads.push({ bucket: 'forge-dot', path: storagePath, bytes, contentType })
        sql.push(
          insert('public.forge_dot_files', {
            id,
            organization_id: org,
            company_driver_id: driverId,
            slot: file.slot,
            storage_path: storagePath,
            file_name: map.evidenceFileName(file.fileName),
            content_type: contentType,
            byte_size: bytes.length,
            created_at: file.uploadedAt || mapped.driver.created_at
          })
        )
        link('inline_driver_files', { id: `${row.id}:${index}`, updated_at: null }, 'forge_dot_files', id)
        newLinks[newLinks.length - 1].snapshot = { driver: String(row.id), slot: file.slot, file_name: file.fileName }
      })
    }

    // The insurer 1.0's driver settings name, when 2.0's DOT settings don't have one yet. 1.0's other driver settings
    // (an email on removal, its notice list, the sample date) aren't 2.0 settings.
    const driverSettings = source.fleetDriverSettings

    if (driverSettings) {
      const insurerName = map.text(driverSettings.insurer_name)
      const insurerEmail = map.text(driverSettings.insurer_email)

      if ((insurerName && !target.dotSettings?.insurer_name) || (insurerEmail && !target.dotSettings?.insurer_email)) {
        sql.push(
          `insert into public.forge_dot_settings (organization_id, insurer_name, insurer_email) values (${lit(org)}, ${lit(insurerName || null)}, ${lit(insurerEmail || null)})` +
            ' on conflict (organization_id) do update set insurer_name = coalesce(public.forge_dot_settings.insurer_name, excluded.insurer_name), insurer_email = coalesce(public.forge_dot_settings.insurer_email, excluded.insurer_email);'
        )
      }
      const recipients = Array.isArray(map.unwrapPayload(driverSettings.settings).notificationRecipients) ? map.unwrapPayload(driverSettings.settings).notificationRecipients : []

      if (driverSettings.email_on_removal || recipients.length) {
        note('industrial_fleet_driver_settings', driverSettings.id, "Company driver settings: 1.0's emails when a driver is removed (and its list of who gets them) aren't a 2.0 setting; they aren't copied.")
      }
    }

    // DVIRs: on their copied vehicle (1.0's vehicle id, or its truck number), numbered DVIR-<year>-NNNNNN by inspection
    // year. Signatures stay drawn on the DVIR, as in 2.0. A 1.0 DVIR its import made from an inspection is that inspection.
    const vehicleByUnit = new Map(source.fleetVehicles.filter(row => row.asset_number && vehicleIds.get(row.id)).map(row => [String(row.asset_number).toLowerCase(), vehicleIds.get(row.id)]))
    const dvirCounters = new Map(target.fleetSequences.filter(row => row.kind === 'dvir').map(row => [Number(row.year), Number(row.next_value) - 1]))
    const dvirTouched = new Set()

    for (const number of target.dvirNumbers) {
      const found = /^DVIR-(\d{4})-(\d+)$/.exec(number)

      if (found) dvirCounters.set(Number(found[1]), Math.max(dvirCounters.get(Number(found[1])) || 0, Number(found[2])))
    }

    for (const row of source.dvirs) {
      count.source += 1
      if (existing('industrial_dot_compliance_records', row.id, 'forge_fleet_dvirs')) {
        count.copied += 1
        continue
      }
      if (map.isDvirFromInspection(row)) {
        count.skipped += 1
        continue
      }

      const mapped = map.mapDvir(row)
      const vehicleId = (mapped.vehicleId && vehicleIds.get(mapped.vehicleId)) || (mapped.truckNumber && vehicleByUnit.get(mapped.truckNumber.toLowerCase())) || null
      const label = `${map.text(row.title) || 'DVIR'} of ${mapped.dvir.inspection_date}`

      if (!vehicleId) {
        note('industrial_dot_compliance_records', row.id, `${label} not copied: its vehicle${mapped.truckNumber ? ` (${mapped.truckNumber})` : ''} isn't copied.`)
        count.skipped += 1
        continue
      }

      for (const message of mapped.notes) note('industrial_dot_compliance_records', row.id, `${label}: ${message}`)
      const id = crypto.randomUUID()
      const next = (dvirCounters.get(mapped.year) || 0) + 1

      dvirCounters.set(mapped.year, next)
      dvirTouched.add(mapped.year)
      sql.push(insert('public.forge_fleet_dvirs', { id, organization_id: org, dvir_number: `DVIR-${mapped.year}-${String(next).padStart(6, '0')}`, vehicle_id: vehicleId, ...mapped.dvir }))
      for (const defect of mapped.defects) sql.push(insert('public.forge_fleet_dvir_defects', { organization_id: org, dvir_id: id, vehicle_id: vehicleId, ...defect, created_at: mapped.dvir.created_at }))
      link('industrial_dot_compliance_records', row, 'forge_fleet_dvirs', id)
      newLinks[newLinks.length - 1].snapshot = map.dvirSnapshot(row)
      count.toCopy += 1
    }

    for (const year of [...dvirTouched].sort()) {
      sql.push(
        `insert into public.forge_fleet_sequences (organization_id, kind, year, next_value) values (${lit(org)}, 'dvir', ${year}, ${dvirCounters.get(year) + 1})` +
          ' on conflict (organization_id, kind, year) do update set next_value = greatest(public.forge_fleet_sequences.next_value, excluded.next_value);'
      )
    }
  }

  // ---- dot (port slice 38): driver qualification files and other DOT records ----------------------------------------
  // After fleet: a DQF sets its person as a DOT driver, which can add them to the roster the fleet module fills. DVIRs
  // are the fleet module's. The messages never repeat a license number or say what a medical or drug-test file says.
  {
    const count = counts.dot
    const table = 'industrial_dot_compliance_records'
    const note = (id, message, sourceTable = table) => problem('dot', sourceTable, id, message)
    const byImportId = new Map(source.personnel.filter(row => map.text(row.source_document_id)).map(row => [map.text(row.source_document_id), row.id]))
    const byEmployee = new Map()

    for (const row of source.personnel) {
      const key = map.employeeKey(row.employee_number)

      // A number two people share names neither.
      if (key) byEmployee.set(key, byEmployee.has(key) && byEmployee.get(key) !== row.id ? null : row.id)
    }

    /** The 1.0 person a DOT record is about, found as 1.0 finds them. */
    const sourcePerson = row => {
      const keys = map.dotPersonKeys(row)

      for (const id of keys.ids) {
        const found = personnelIds.has(id) ? id : byImportId.get(id)

        if (found && personnelIds.get(found)) return found
      }
      const found = byEmployee.get(map.employeeKey(keys.employeeNumber))

      return found && personnelIds.get(found) ? found : null
    }

    const numbering = (kind, prefix, used) => {
      let last = Number(target.dotSequences.find(row => row.kind === kind)?.next_value || 1) - 1
      let touched = false

      for (const number of used) last = Math.max(last, Number(new RegExp(`^${prefix}-(\\d+)$`).exec(number)?.[1] || 0))

      return {
        next: () => {
          touched = true
          last += 1

          return `${prefix}-${String(last).padStart(6, '0')}`
        },
        save: () => {
          if (!touched) return
          sql.push(
            `insert into public.forge_dot_sequences (organization_id, kind, next_value) values (${lit(org)}, ${lit(kind)}, ${last + 1})` +
              ' on conflict (organization_id, kind) do update set next_value = greatest(public.forge_dot_sequences.next_value, excluded.next_value);'
          )
        }
      }
    }
    const fileNumbers = numbering('dqf', 'DQF', target.driverFiles.map(row => row.file_number))
    const recordNumbers = numbering('record', 'DOT', target.dotRecordNumbers)
    const openFiles = new Map(target.driverFiles.filter(row => !row.archived_at).map(row => [row.personnel_id, row.id]))
    const hadCopies = target.links.some(row => row.target_table.startsWith('forge_dot_driver_files'))
    const people = new Map(source.personnel.map(row => [row.id, row]))
    const groups = []
    const openGroups = new Map()
    const others = []
    let alreadyRoster = 0
    let alreadyVehicle = 0

    for (const row of source.dotRecords) {
      const kind = map.dotKind(row)

      count.source += 1
      if (existing(table, row.id, 'forge_dot_driver_files') || existing(table, row.id, 'forge_dot_records')) count.copied += 1
      else if (kind === 'roster') {
        alreadyRoster += 1
        count.skipped += 1
      } else if (kind === 'fleet_vehicle') {
        alreadyVehicle += 1
        count.skipped += 1
      } else if (kind !== 'dqf') others.push({ row, kind: kind === 'dvir' ? 'other' : kind })
      else {
        const personId = sourcePerson(row)

        if (!personId) {
          const { name, employeeNumber } = map.dotPersonKeys(row)

          note(row.id, `Driver qualification file${name ? ` of ${name}` : ''} not copied: ${employeeNumber || row.personnel_id ? "its person isn't in 2.0" : "it isn't linked to a person in 1.0"}. Link it in 1.0 to a person who is copied, then apply again.`)
          count.skipped += 1
        } else if (row.archived_at) groups.push({ personId, rows: [row] })
        else if (openGroups.has(personId)) openGroups.get(personId).rows.push(row)
        else {
          const group = { personId, rows: [row] }

          openGroups.set(personId, group)
          // Open files first, so a stored file an archived one repeats goes on the file in use.
          groups.unshift(group)
        }
      }
    }
    if (alreadyRoster) note(source.tenant.id, `${alreadyRoster} DOT record(s) 1.0 made from its company drivers aren't copied: the drivers are on the roster.`)
    if (alreadyVehicle) note(source.tenant.id, `${alreadyVehicle} DOT record(s) 1.0 made from its fleet vehicles aren't copied: the vehicles are in Fleet.`)

    // 1.0 hard-codes these for Producers Rice Mill; in 2.0 they are DOT settings. Only with its first files, and only
    // over 2.0's defaults, so what the company sets in 2.0 afterwards stays.
    const producers = !hadCopies && groups.length > 0 && map.isProducersTenant(source.tenant)

    for (const { personId, rows } of groups) {
      const mapped = map.mapDqf(rows)
      const personnelId = personnelIds.get(personId)
      const person = people.get(personId)
      const label = `Driver qualification file of ${map.cleanName([person?.first_name, person?.last_name].filter(Boolean).join(' ')) || personId}`
      const first = rows[0].id
      const same = mapped.archivedAt ? null : openFiles.get(personnelId)
      const fileId = same || crypto.randomUUID()

      if (same) note(first, `${label}: this person already has an open one in 2.0, so it is that one. Its documents and files are added where 2.0 has none; its details in 2.0 are kept.`)
      else {
        if (rows.length > 1) note(first, `${label}: 1.0 has ${rows.length} open records for this person and shows them as one; they are one file in 2.0, the latest value of each field kept.`)
        for (const message of mapped.notes) note(first, `${label}: ${message}`)
        if (/^seasonal$/i.test(mapped.workerClassification || '')) {
          sql.push(`update public.forge_personnel set employment_type = 'seasonal' where id = ${lit(personnelId)} and coalesce(btrim(employment_type), '') = '';`)
        }
        // 2.0 allows an open file only for an active employee; 1.0 archives the others itself the next time it lists them.
        const inactive = `exists (select 1 from public.forge_personnel p where p.id = ${lit(personnelId)} and (p.archived_at is not null or p.employment_status in ('terminated', 'inactive')))`

        sql.push(
          insert('public.forge_dot_driver_files', {
            id: fileId,
            organization_id: org,
            personnel_id: personnelId,
            file_number: fileNumbers.next(),
            ...mapped.file,
            archived_at: mapped.archivedAt || raw(`case when ${inactive} then now() end`),
            archived_reason: mapped.archivedReason || raw(`case when ${inactive} then 'personnel_inactive' end`)
          })
        )
        if (!mapped.archivedAt) openFiles.set(personnelId, fileId)
      }
      for (const document of mapped.documents) {
        sql.push(insert('public.forge_dot_dqf_documents', { organization_id: org, driver_file_id: fileId, ...document }, ' on conflict (driver_file_id, document_type) do nothing'))
      }
      for (const row of rows) {
        link(table, row, 'forge_dot_driver_files', fileId)
        newLinks[newLinks.length - 1].snapshot = map.dotSnapshot(row)
        count.toCopy += 1
      }

      // Its files, as the roster's: a stored 1.0 document is read where 1.0 keeps it (the license photo is often the one
      // on the roster too), and a file 1.0 kept inside the record is uploaded.
      const inlineInSlot = new Map()

      mapped.files.forEach((file, index) => {
        const what = `${label}: a "${file.label}" file`

        if (file.documentId) {
          if (existing('forge_documents', file.documentId, 'forge_dot_files.dqf')) return
          const document = documents.get(file.documentId)

          if (document && dotPlaced.has(placeOf(document.object_key, file.slot, fileId))) return
          const contentType = (map.text(document?.mime_type) || file.contentType).toLowerCase().replace('image/jpg', 'image/jpeg')
          const why =
            documentProblem(document, map.DOT_FILE_MAX_BYTES) ||
            (!['INDUSTRIAL_DOT_DQF', 'INDUSTRIAL_PERSONNEL_LICENSE', 'INDUSTRIAL_MVR_REPORT', 'INDUSTRIAL_MVR_CONSENT'].includes(map.text(document.source).toUpperCase())
              ? "it isn't a DOT, MVR or license upload in 1.0"
              : !map.DOT_FILE_TYPES.includes(contentType)
                ? `2.0 doesn't keep "${contentType}" files on a DQF`
                : null)

          if (why) {
            note(file.documentId, `${what} not copied: ${why}.`, 'forge_documents')
            return
          }
          const id = crypto.randomUUID()
          const uploader = document.uploaded_by_user_id ? userTarget.get(String(document.uploaded_by_user_id)) : null

          sql.push(
            insert('public.forge_dot_files', {
              id,
              organization_id: org,
              driver_file_id: fileId,
              slot: file.slot,
              storage_bucket: LEGACY_DOCUMENTS_BUCKET,
              storage_path: document.object_key,
              file_name: map.evidenceFileName(document.original_filename || file.fileName),
              content_type: contentType,
              byte_size: Number(document.file_size_bytes),
              uploaded_by: uploader ? raw(uploader) : null,
              created_at: document.uploaded_at || document.created_at || file.uploadedAt
            })
          )
          dotPlaced.add(placeOf(document.object_key, file.slot, fileId))
          link('forge_documents', document, 'forge_dot_files.dqf', id)
          newLinks[newLinks.length - 1].snapshot = { id: document.id, source: document.source, mime_type: document.mime_type, file_size_bytes: document.file_size_bytes, object_key: document.object_key }
          return
        }

        const imported = importedFile(file.url)

        if (imported) {
          const problemWith = placeImported({
            imported,
            file,
            parent: { driver_file_id: fileId },
            createdAt: mapped.file.created_at,
            linkTable: 'inline_dqf_files',
            linkId: `${first}:${index}`,
            targetTable: 'forge_dot_files.dqf',
            snapshot: { dqf: String(first), slot: file.slot }
          })

          if (problemWith) note(first, `${what} not copied: ${problemWith}.`)
          return
        }

        const match = /^data:[^,]*;base64,(.*)$/is.exec(file.dataUrl || '')
        const bytes = match ? new Uint8Array(Buffer.from(match[1].replace(/\s+/g, ''), 'base64')) : new Uint8Array()
        const contentType = bytes.length ? map.sniffFleetDocument(bytes) : null
        const why = file.gone
          ? '1.0 no longer has the file itself (it asks for it to be uploaded again)'
          : file.url
            ? '1.0 kept only a web address for it, not the file'
            : !bytes.length
              ? 'it is empty'
              : bytes.length > map.DOT_FILE_MAX_BYTES
                ? "it is over 2.0's 12 MB"
                : !contentType
                  ? "it isn't a PDF or a JPG, PNG or WebP photo"
                  : same || (inlineInSlot.get(file.slot) || 0) >= 10
                    ? same
                      ? "2.0's file is in use; add it there by hand if it is missing"
                      : '2.0 keeps at most 10 uploads of a document'
                    : null

        if (why) {
          note(first, `${what} not copied: ${why}.`)
          return
        }
        const id = crypto.randomUUID()
        const storagePath = `${org}/dqf/${fileId}/${file.slot}/${id}`

        inlineInSlot.set(file.slot, (inlineInSlot.get(file.slot) || 0) + 1)
        uploads.push({ bucket: 'forge-dot', path: storagePath, bytes, contentType })
        sql.push(
          insert('public.forge_dot_files', {
            id,
            organization_id: org,
            driver_file_id: fileId,
            slot: file.slot,
            storage_path: storagePath,
            file_name: map.evidenceFileName(file.fileName),
            content_type: contentType,
            byte_size: bytes.length,
            created_at: file.uploadedAt || mapped.file.created_at
          })
        )
        link('inline_dqf_files', { id: `${first}:${index}`, updated_at: null }, 'forge_dot_files.dqf', id)
        newLinks[newLinks.length - 1].snapshot = { dqf: String(first), slot: file.slot }
      })
    }
    if (producers) {
      sql.push(map.producersDotSettingsSql(org))
      note(source.tenant.id, "DOT settings: 1.0 leaves five more documents off this company's worksheet (on-duty hours, previous drug and alcohol statement, records request, certified receipt, actual knowledge) and makes every DOT driver a company driver. 2.0's DOT settings now say the same; change them there.")
    }

    // Everything else in 1.0's DOT module. 1.0's own accident entries from incidents stay on the Accidents list.
    for (const { row, kind } of others) {
      const mapped = map.mapDotRecord(row, kind)
      const personId = sourcePerson(row)
      const locationId = mapped.siteId ? siteLocation.get(mapped.siteId) || null : null
      const id = crypto.randomUUID()
      const lines = [
        !personId && mapped.personName ? `Person in Forge 1.0: ${mapped.personName}` : null,
        !locationId && mapped.place ? `Location in Forge 1.0: ${mapped.place}` : null,
        ...mapped.lines
      ].filter(Boolean)

      for (const message of mapped.notes) note(row.id, `DOT record "${mapped.record.title}": ${message}`)
      sql.push(
        insert('public.forge_dot_records', {
          id,
          organization_id: org,
          record_number: recordNumbers.next(),
          ...mapped.record,
          personnel_id: personId ? personnelIds.get(personId) : null,
          location_id: locationId,
          description: lines.join('\n') || null
        })
      )
      // 2.0 dates a record closed when it is saved closed; 1.0's date is set after.
      if (mapped.closedAt) sql.push(`update public.forge_dot_records set closed_at = ${lit(mapped.closedAt)} where id = ${lit(id)};`)
      link(table, row, 'forge_dot_records', id)
      newLinks[newLinks.length - 1].snapshot = map.dotSnapshot(row)
      count.toCopy += 1
    }
    fileNumbers.save()
    recordNumbers.save()
  }

  // ---- documents (port slice 40): folders, controlled documents with their versions, acknowledgments, equipment links --
  // Each document is walked through 2.0's own steps (draft, review, approval, the next version), so its guards hold and
  // an acknowledgment goes in while its version is the current one, as it was given.
  {
    const count = counts.documents
    const skip = (table, row, message) => {
      problem('documents', table, row.id, message)
      count.skipped += 1
    }
    const userRef = value => (value ? userTarget.get(String(value)) || null : null)
    const userValue = value => (userRef(value) ? raw(userRef(value)) : null)
    const userName = new Map(source.users.map(user => [String(user.id), map.text(user.name) || map.text(user.email)]))
    const folderIds = new Map(target.documentFolders.map(row => [map.nameKey(row.name), row.id]))
    const usedNumbers = new Set(target.documentNumbers.map(number => number.toUpperCase()))
    let next = target.documentSequence
    let added = 0
    const nextNumber = () => {
      let number = null

      do number = `DOC-${String(next++).padStart(6, '0')}`
      while (usedNumbers.has(number))
      usedNumbers.add(number)

      return number
    }
    const group = (rows, key) => {
      const lists = new Map()

      for (const row of rows) lists.set(String(row[key]), [...(lists.get(String(row[key])) || []), row])

      return value => lists.get(String(value)) || []
    }
    const activity = (documentId, versionId, type, message, at, actor = null) =>
      insert('public.forge_document_activity', { organization_id: org, document_id: documentId, version_id: versionId, actor_user_id: actor, activity_type: type, message, metadata: { source: 'forge_1x' }, created_at: at })
    const workflow = statements => sql.push("set local forge.document_workflow = 'on';", ...statements, "set local forge.document_workflow = '';")

    for (const row of source.documentFolders) {
      count.source += 1
      if (existing('platform_document_folders', row.id, 'forge_document_folders')) {
        count.copied += 1
        continue
      }
      const name = map.documentFolderName(row.name)

      if (!name) {
        skip('platform_document_folders', row, 'Folder not copied: it has no name.')
        continue
      }
      let id = folderIds.get(map.nameKey(name))

      if (!id) {
        id = crypto.randomUUID()
        sql.push(insert('public.forge_document_folders', { id, organization_id: org, name, created_by: userValue(row.created_by_user_id), created_at: row.created_at }))
        folderIds.set(map.nameKey(name), id)
      }
      link('platform_document_folders', row, 'forge_document_folders', id)
      count.toCopy += 1
    }

    const versionsOf = group(source.documentVersions, 'document_id')
    const scopesOf = group(source.documentDistributions, 'document_id')
    const requirementsOf = group(source.documentRequirements, 'document_id')
    const acknowledgmentsOf = group(source.documentAcknowledgments, 'document_id')
    const roleCode = new Map(source.documentRoles.map(row => [String(row.id), row.code]))
    const publishedNow = new Map(target.documentsPublished.map(row => [row.id, row.current_version_id]))
    const acknowledged = new Set(target.documentAcknowledgments.map(row => `${row.version_id}|${lit(row.user_id)}`))
    const targetDocument = new Map()
    let noFile = 0

    /** What 2.0 knows of a scope 1.0 distributed to: { scope_type, scope_id }, or null when it isn't in 2.0. */
    const scopeOf = row => {
      const type = map.documentScope(row.scope_type)

      if (type === 'organization') return { scope_type: type, scope_id: null }
      const code = type === 'role' ? roleCode.get(String(row.scope_id)) : null
      const id = type === 'location' ? siteLocation.get(row.scope_id) : type === 'department' ? sourceDepartment.get(row.scope_id) : code ? target.roles[mapping.roles[code]] : null

      return type && id ? { scope_type: type, scope_id: id } : null
    }

    /** An acknowledgment: 2.0's own when the person signs in to 2.0 and the version is the current one, else kept in the history. */
    const acknowledge = (row, documentId, versionId, number, isCurrent) => {
      const user = userRef(row.user_id)
      const key = `${versionId}|${user}`

      if (user && isCurrent && !acknowledged.has(key)) {
        const id = crypto.randomUUID()

        acknowledged.add(key)
        sql.push(insert('public.forge_document_acknowledgments', { id, organization_id: org, document_id: documentId, version_id: versionId, user_id: raw(user), personnel_id: personnelIds.get(personnelByLogin.get(String(row.user_id))) || null, acknowledged_at: row.accepted_at }))
        link('platform_document_acknowledgments', row, 'forge_document_acknowledgments', id)
      } else {
        const id = crypto.randomUUID()
        const who = userName.get(String(row.user_id)) || 'someone no longer in this company'

        sql.push(insert('public.forge_document_activity', { id, organization_id: org, document_id: documentId, version_id: versionId, actor_user_id: user ? raw(user) : null, activity_type: 'acknowledged', message: `${number ? `Version ${number}` : 'A version that was not copied'} acknowledged in Forge 1.0 by ${who}.`, metadata: { source: 'forge_1x', forge_1x_user_id: String(row.user_id) }, created_at: row.accepted_at }))
        link('platform_document_acknowledgments', row, 'forge_document_activity', id)
        if (!user) problem('documents', 'platform_document_acknowledgments', row.id, `Acknowledgment by ${who} is kept in the document's history: they have no 2.0 login.`)
      }
      count.toCopy += 1
    }
    const acknowledgmentDone = row => existing('platform_document_acknowledgments', row.id, 'forge_document_acknowledgments') || existing('platform_document_acknowledgments', row.id, 'forge_document_activity')

    // Active documents first, so one of them keeps a number an archived document also had.
    for (const row of [...source.controlledDocuments].sort((a, b) => Number(Boolean(a.archived_at)) - Number(Boolean(b.archived_at)))) {
      const name = map.cleanName(row.name).slice(0, 300) || 'Document'
      const versions = versionsOf(row.id)
      const acknowledgments = acknowledgmentsOf(row.id)
      const usable = []

      count.source += 1 + versions.length + acknowledgments.length
      const done = existing('platform_documents', row.id, 'forge_documents')

      if (done) {
        targetDocument.set(String(row.id), done)
        count.copied += 1
      }
      for (const version of versions) {
        const why = map.documentVersionProblem(version, tenantPrefix)

        if (existing('platform_document_versions', version.id, 'forge_document_versions')) count.copied += 1
        else if (why) skip('platform_document_versions', version, `Version ${version.version_number} of "${name}" not copied: ${why}.`)
        else if (done) skip('platform_document_versions', version, `Version ${version.version_number} of "${name}" was added in 1.0 after the document was copied; add it in 2.0.`)
        else usable.push(version)
      }

      if (done) {
        for (const item of acknowledgments) {
          if (acknowledgmentDone(item)) {
            count.copied += 1
            continue
          }
          const versionId = existing('platform_document_versions', item.version_id, 'forge_document_versions')

          acknowledge(item, done, versionId, versions.find(version => version.id === item.version_id && versionId)?.version_number, Boolean(versionId) && publishedNow.get(done) === versionId)
        }
        continue
      }

      const id = crypto.randomUUID()
      const plan = map.planDocument(row, usable)
      const note = message => problem('documents', 'platform_documents', row.id, `"${name}": ${message}.`)
      const wanted = map.text(row.document_number)
      let number = wanted.length <= 60 ? wanted : ''

      for (const message of plan.notes) note(message)
      if (!number || usedNumbers.has(number.toUpperCase())) {
        const taken = number

        number = nextNumber()
        if (taken) note(`another document already has number ${taken}; this one is ${number}`)
        else if (wanted) note(`its 1.0 number is longer than 60 characters; it is ${number}`)
      } else usedNumbers.add(number.toUpperCase())

      const locationId = row.site_id ? siteLocation.get(row.site_id) || null : null
      const owner = userValue(row.owner_user_id)
      const description = map.text(row.description)

      if (row.site_id && !locationId) note("its site isn't in 2.0; it is company-wide")
      if (row.owner_user_id && !owner) note(`its owner, ${userName.get(String(row.owner_user_id)) || 'someone no longer in this company'}, has no 2.0 login; choose another`)
      if (description.length > 4000) note('its description is cut to 4,000 characters')
      if (!versions.length) noFile += 1

      targetDocument.set(String(row.id), id)
      sql.push(
        insert('public.forge_documents', {
          id,
          organization_id: org,
          document_number: number,
          name,
          description: description.slice(0, 4000) || null,
          category: map.documentFolderName(row.category),
          location_id: locationId,
          owner_user_id: owner,
          review_due_on: map.localDate(row.review_due_at, 'UTC'),
          requires_acknowledgment: map.documentNeedsAcknowledgment(plan.currentId, requirementsOf(row.id)),
          created_at: row.created_at
        }),
        activity(id, null, 'created', 'Copied from Forge 1.0.', row.created_at)
      )
      link('platform_documents', row, 'forge_documents', id)
      count.toCopy += 1
      added += 1

      // 1.0 treats a document with no distribution switched on as everyone's, as 2.0 treats one with none.
      const scopes = new Map()

      for (const scope of scopesOf(row.id)) {
        if (scope.enabled === false) continue
        const found = scopeOf(scope)

        if (found) scopes.set(`${found.scope_type}|${found.scope_id}`, found)
        else note(`it was for a ${map.text(scope.scope_type).toLowerCase() || 'group'} that isn't in 2.0; check who it is for`)
      }
      for (const scope of scopes.values()) sql.push(insert('public.forge_document_distributions', { organization_id: org, document_id: id, ...scope }))

      const versionIds = new Map()

      for (const { row: version } of plan.versions) {
        const versionId = crypto.randomUUID()

        versionIds.set(String(version.id), versionId)
        sql.push(
          insert('public.forge_document_versions', {
            id: versionId,
            organization_id: org,
            document_id: id,
            version_number: Number(version.version_number),
            file_name: map.evidenceFileName(version.filename),
            content_type: map.text(version.content_type).toLowerCase() || 'application/octet-stream',
            size_bytes: Number(version.content_length),
            storage_bucket: LEGACY_DOCUMENTS_BUCKET,
            storage_path: map.text(version.storage_key),
            change_summary: map.text(version.change_summary).slice(0, 2000) || null,
            created_at: version.created_at
          })
        )
        link('platform_document_versions', version, 'forge_document_versions', versionId)
        count.toCopy += 1
      }

      const handled = new Set()
      const submit = version => `update public.forge_document_versions set status = 'in_review', submitted_by = ${lit(userValue(version.submitted_by_user_id))}, submitted_at = ${lit(version.submitted_at || version.updated_at)} where id = ${lit(versionIds.get(String(version.id)))};`

      plan.published.forEach((version, index) => {
        const versionId = versionIds.get(String(version.id))
        const approvedAt = version.approved_at || version.updated_at
        const effective = map.localDate(approvedAt, timeZone)
        const previous = plan.published[index - 1]
        const approver = userValue(version.approved_by_user_id)

        workflow([
          ...(previous ? [`update public.forge_document_versions set status = 'superseded', superseded_at = ${lit(approvedAt)} where id = ${lit(versionIds.get(String(previous.id)))};`] : []),
          submit(version),
          `update public.forge_document_versions set status = 'approved', approved_by = ${lit(approver)}, approved_at = ${lit(approvedAt)}, effective_on = ${lit(effective)} where id = ${lit(versionId)};`,
          `update public.forge_documents set status = 'published', current_version_id = ${lit(versionId)}, last_reviewed_on = ${lit(effective)}, last_reviewed_by = ${lit(approver)} where id = ${lit(id)};`
        ])
        sql.push(activity(id, versionId, 'approved', `Version ${version.version_number} approved in Forge 1.0, effective ${effective}.`, approvedAt, approver))
        for (const item of acknowledgments) {
          if (String(item.version_id) !== String(version.id)) continue
          handled.add(item.id)
          acknowledge(item, id, versionId, version.version_number, true)
        }
      })

      const last = plan.published[plan.published.length - 1]

      if (last && !plan.currentId) {
        workflow([
          `update public.forge_documents set status = 'draft', current_version_id = null where id = ${lit(id)};`,
          `update public.forge_document_versions set status = 'superseded', superseded_at = ${lit(row.updated_at)} where id = ${lit(versionIds.get(String(last.id)))};`
        ])
      }
      for (const item of acknowledgments) if (!handled.has(item.id)) acknowledge(item, id, versionIds.get(String(item.version_id)) || null, plan.versions.find(({ row: version }) => version.id === item.version_id)?.row.version_number, false)

      const reviewing = plan.versions.find(item => item.status === 'in_review')?.row
      const finish = []

      if (reviewing) finish.push(submit(reviewing))
      if (plan.status === 'in_review') finish.push(`update public.forge_documents set status = 'in_review' where id = ${lit(id)};`)
      if (plan.status === 'obsolete') finish.push(`update public.forge_documents set status = 'obsolete', obsolete_reason = 'Obsolete in Forge 1.0.', obsoleted_at = ${lit(row.archived_at || row.updated_at)} where id = ${lit(id)};`)
      if (finish.length) workflow(finish)
      if (row.archived_at) sql.push(`update public.forge_documents set archived_at = ${lit(row.archived_at)} where id = ${lit(id)};`)
    }

    if (noFile) problem('documents', 'platform_documents', null, `${noFile} document(s) have no file in 1.0 (most came from the Firebase import, which kept only their names); they are drafts in 2.0 until a file is uploaded.`)

    // Files uploaded during 1.0's company setup were on no approval: they are drafts, which only document managers see.
    for (const row of source.companyDocuments) {
      if (row.archived_at) continue
      count.source += 1
      if (existing('platform_company_documents', row.id, 'forge_documents')) {
        count.copied += 1
        continue
      }
      const document = documents.get(row.document_id)
      const why = documentProblem(document, map.MAX_FILE_BYTES) || (map.text(document.source).toUpperCase() !== 'COMPANY_DOCUMENT' ? "it isn't a company document upload in 1.0" : null)

      if (why) {
        skip('platform_company_documents', row, `Company document "${row.title}" not copied: ${why}.`)
        continue
      }
      const id = crypto.randomUUID()

      sql.push(
        insert('public.forge_documents', {
          id,
          organization_id: org,
          document_number: nextNumber(),
          name: map.cleanName(row.title).slice(0, 300) || 'Company document',
          description: `Uploaded during company setup in Forge 1.0${map.text(row.category) ? ` (${map.text(row.category)})` : ''}.`,
          category: 'Company documents',
          owner_user_id: userValue(row.created_by_user_id),
          created_at: row.created_at
        }),
        insert('public.forge_document_versions', {
          organization_id: org,
          document_id: id,
          version_number: 1,
          file_name: map.evidenceFileName(row.original_filename || document.original_filename),
          content_type: map.text(document.mime_type).toLowerCase() || map.text(row.mime_type).toLowerCase() || 'application/octet-stream',
          size_bytes: Number(document.file_size_bytes),
          storage_bucket: LEGACY_DOCUMENTS_BUCKET,
          storage_path: document.object_key,
          created_at: row.created_at
        }),
        activity(id, null, 'created', 'Copied from Forge 1.0.', row.created_at)
      )
      link('platform_company_documents', row, 'forge_documents', id)
      count.toCopy += 1
      added += 1
    }

    if (added) {
      sql.push(
        `insert into public.forge_document_sequences (organization_id, next_value) select ${lit(org)}, coalesce(max((substring(document_number from '^DOC-(\\d{1,9})$'))::integer), 0) + 1 from public.forge_documents where organization_id = ${lit(org)}` +
          ' on conflict (organization_id) do update set next_value = greatest(public.forge_document_sequences.next_value, excluded.next_value);'
      )
    }

    const linkedPairs = new Map(target.assetDocuments.map(row => [`${row.asset_id}|${row.document_id}`, row.id]))

    for (const row of source.equipmentDocumentLinks) {
      if (row.archived_at) continue
      count.source += 1
      if (existing('industrial_equipment_document_links', row.id, 'forge_asset_documents')) {
        count.copied += 1
        continue
      }
      const assetId = existing('industrial_equipment', row.equipment_id, 'forge_assets')
      const documentId = targetDocument.get(String(row.document_id))

      if (!assetId || !documentId) {
        skip('industrial_equipment_document_links', row, `Document link not copied: its ${assetId ? 'document' : 'equipment'} isn't in 2.0.`)
        continue
      }
      let id = linkedPairs.get(`${assetId}|${documentId}`)

      if (!id) {
        id = crypto.randomUUID()
        sql.push(insert('public.forge_asset_documents', { id, organization_id: org, asset_id: assetId, document_id: documentId, link_role: map.text(row.link_role).slice(0, 120).trim() || null, created_at: row.created_at }))
        linkedPairs.set(`${assetId}|${documentId}`, id)
      }
      link('industrial_equipment_document_links', row, 'forge_asset_documents', id)
      count.toCopy += 1
    }
  }

  // ---- emergency alerts (port slice 41): saved groups, templates, finished alerts with who they were for ------------
  // Nothing is sent. An alert still active in 1.0 stays there until its all-clear, so 2.0 never raises one by copying it.
  {
    const count = counts.emergency_alerts
    const note = (table, row, message, extra) => problem('emergency_alerts', table, row.id, message, extra)
    const skip = (table, row, message, extra) => {
      note(table, row, message, extra)
      count.skipped += 1
    }
    const userValue = value => (value && userTarget.get(String(value)) ? raw(userTarget.get(String(value))) : null)
    const userName = new Map(source.users.map(user => [String(user.id), map.text(user.name) || map.text(user.email)]))
    const personName = new Map(source.personnel.map(row => [String(row.id), map.cleanName(row.display_name || [row.first_name, row.last_name].filter(Boolean).join(' '))]))
    const group = (rows, key) => {
      const lists = new Map()

      for (const row of rows) {
        const list = lists.get(String(row[key]))

        if (list) list.push(row)
        else lists.set(String(row[key]), [row])
      }

      return value => lists.get(String(value)) || []
    }
    /** A name 2.0 hasn't used: as it is, then with "(1.0)", then numbered. */
    const freeName = (wanted, used) => {
      let name = wanted.slice(0, 120).trim()

      for (let number = 1; used.has(map.nameKey(name)); number += 1) name = `${wanted.slice(0, 108).trim()} (1.0${number > 1 ? ` ${number}` : ''})`
      used.add(map.nameKey(name))

      return name
    }
    const mapped = (ids, places) => ids.map(value => places.get(value)).filter(Boolean)

    // Saved groups, which 2.0 shares between announcements and alerts.
    const groupNames = new Set(target.alertGroupNames.map(map.nameKey))
    const membersOf = group(source.alertGroupMembers, 'group_id')
    const groupIds = new Map()

    for (const row of source.alertGroups) {
      count.source += 1
      const done = existing('industrial_emergency_alert_groups', row.id, 'forge_msg_groups')

      if (done) {
        groupIds.set(String(row.id), done)
        count.copied += 1
        continue
      }
      const label = map.cleanName(row.name) || 'Group'
      const plan = map.planAlertGroup(row, membersOf(row.id), source.personnel, source.departments, new Date())
      const reach = { location_ids: mapped(plan.locationIds, siteLocation), department_ids: mapped(plan.departmentIds, sourceDepartment), personnel_ids: mapped(plan.personnelIds, personnelIds) }
      const lost = plan.locationIds.length + plan.departmentIds.length + plan.personnelIds.length - reach.location_ids.length - reach.department_ids.length - reach.personnel_ids.length

      if (plan.skip || !(reach.location_ids.length + reach.department_ids.length + reach.personnel_ids.length)) {
        skip('industrial_emergency_alert_groups', row, `Alert group "${label}" not copied: ${plan.skip || "nothing in it is in 2.0"}.`)
        continue
      }
      for (const message of plan.notes) note('industrial_emergency_alert_groups', row, `Alert group "${label}": ${message}.`)
      if (lost) note('industrial_emergency_alert_groups', row, `Alert group "${label}": ${lost} of its people or places aren't in 2.0.`)
      if (plan.archived) note('industrial_emergency_alert_groups', row, `Alert group "${label}" was off or had expired in 1.0; it is archived.`)
      const id = crypto.randomUUID()
      const name = plan.archived ? label.slice(0, 120).trim() : freeName(label, groupNames)

      if (!plan.archived && name !== label) note('industrial_emergency_alert_groups', row, `Alert group "${label}" is named "${name}" in 2.0.`)
      const array = ids => raw(`array[${ids.map(lit).join(', ')}]::uuid[]`)

      // Groups are written only through Messaging's own functions, or with its switch on.
      sql.push(
        "select set_config('forge.msg_workflow', 'on', true);",
        insert('public.forge_msg_groups', {
          id,
          organization_id: org,
          name,
          description: map.text(row.description).slice(0, 500).trim() || null,
          location_ids: array([...new Set(reach.location_ids)]),
          department_ids: array([...new Set(reach.department_ids)]),
          personnel_ids: array([...new Set(reach.personnel_ids)]),
          archived_at: plan.archived ? row.updated_at : null,
          updated_by: userValue(row.created_by_user_id),
          created_at: row.created_at
        })
      )
      groupIds.set(String(row.id), id)
      link('industrial_emergency_alert_groups', row, 'forge_msg_groups', id)
      count.toCopy += 1
    }

    // Templates, and alerts written in 1.0 but never sent, which become templates that aren't offered.
    const templateNames = new Set(target.alertTemplateNames.map(map.nameKey))
    const template = (table, row, wanted, enabled, options) => {
      const { notes, ...kind } = map.alertKind(row)
      const { fits, ...words } = map.alertWords(row)
      const id = crypto.randomUUID()
      const name = freeName(wanted, templateNames)

      if (name !== wanted) note(table, row, `Alert template "${wanted}" is named "${name}" in 2.0.`)
      for (const message of notes) note(table, row, `Alert template "${name}": ${message}.`)
      if (enabled && !fits) note(table, row, `Alert template "${name}" is longer than 2.0 sends (headline 120 characters, instructions 2,000), so it isn't offered: shorten it in Emergency Alerts, Templates, and turn it on.`)
      sql.push(
        insert('public.forge_emergency_alert_templates', { id, organization_id: org, name, ...kind, ...words, requires_response: row.requires_acknowledgment === true, enabled: enabled && fits, created_by: userValue(row.created_by_user_id), created_at: row.created_at, updated_at: row.updated_at })
      )
      link(table, row, 'forge_emergency_alert_templates', id, options)
      count.toCopy += 1
    }

    for (const row of source.alertTemplates) {
      count.source += 1
      if (existing('industrial_emergency_alert_templates', row.id, 'forge_emergency_alert_templates')) count.copied += 1
      else template('industrial_emergency_alert_templates', row, map.cleanName(row.name) || 'Template', row.enabled !== false)
    }

    const stepsOf = group(source.alertVersions, 'alert_id')
    const recipientsOf = group(source.alertRecipients, 'alert_id')
    const acknowledgmentOf = new Map(source.alertAcknowledgments.map(row => [String(row.recipient_id), row]))
    const textOf = new Map(source.alertTexts.map(row => [String(row.recipient_id), row]))
    const channelsOf = group(source.alertChannels, 'alert_id')
    const usedNumbers = new Set(target.alertNumbers)

    for (const row of source.alerts) {
      count.source += 1
      const label = map.text(row.alert_number) || row.id
      const state = map.alertState(row)

      if (existing('industrial_emergency_alerts', row.id, 'forge_emergency_alerts') || (state === 'unsent' && existing('industrial_emergency_alerts', row.id, 'forge_emergency_alert_templates'))) {
        count.copied += 1
        continue
      }
      if (state === 'active') {
        skip('industrial_emergency_alerts', row, `Alert ${label} is still active in 1.0, so it isn't copied. Give the all-clear in 1.0, then apply again.`, { needs_decision: true })
        continue
      }
      if (state === 'canceled') {
        skip('industrial_emergency_alerts', row, `Alert ${label} not copied: it was canceled in 1.0 before it was sent.`)
        continue
      }
      if (state === 'unsent') {
        note('industrial_emergency_alerts', row, `Alert ${label} was written in 1.0 but never sent; it is a template that isn't offered.`)
        // It can still be sent in 1.0, and is then copied as an alert too: that isn't a change to the template.
        template('industrial_emergency_alerts', row, `Draft: ${map.alertWords(row).headline}`.slice(0, 120).trim(), false, { untimed: true })
        continue
      }

      const { notes, ...kind } = map.alertKind(row)
      const { fits: _fits, ...words } = map.alertWords(row)
      const steps = [...stepsOf(row.id)].sort((a, b) => Number(a.version_number) - Number(b.version_number))
      const allClear = steps.filter(step => map.alertStep(step).kind === 'all_clear').pop()
      const audience = map.record(row.audience_json) || {}
      const ids = key => (Array.isArray(audience[key]) ? audience[key].map(String) : [])
      const chosen = { locationIds: mapped(ids('locationIds'), siteLocation), departmentIds: mapped(ids('departmentIds'), sourceDepartment), personnelIds: mapped(ids('personnelIds'), personnelIds), groupIds: mapped(ids('groupIds'), groupIds) }
      const targeted = map.text(audience.scope).toUpperCase() === 'TARGETED' || ['locationIds', 'departmentIds', 'personnelIds', 'groupIds'].some(key => ids(key).length)
      const recipients = recipientsOf(row.id)
      const channel = name => channelsOf(row.id).find(item => map.text(item.channel).toUpperCase() === name && item.enabled !== false)
      const [usedTexts, usedApp] = [Boolean(channel('SMS')), Boolean(channel('IN_APP'))]
      const id = crypto.randomUUID()
      const issued = row.issued_at || row.effective_at
      let number = label.toUpperCase()

      if (!/^EA-\d{8}-[0-9A-F]{6}([0-9A-F]{2})?$/.test(number) || usedNumbers.has(number)) {
        number = `EA-${new Date(issued).toISOString().slice(0, 10).replaceAll('-', '')}-${String(row.id).replaceAll('-', '').slice(0, 8).toUpperCase()}`
        while (usedNumbers.has(number)) number = `${number.slice(0, 12)}${crypto.randomBytes(4).toString('hex').toUpperCase()}`
        note('industrial_emergency_alerts', row, `Alert ${label} is number ${number} in 2.0.`)
      }
      usedNumbers.add(number)
      for (const message of notes) note('industrial_emergency_alerts', row, `Alert ${label}: ${message}.`)

      sql.push(
        insert('public.forge_emergency_alerts', {
          id,
          organization_id: org,
          alert_number: number,
          ...kind,
          ...words,
          is_drill: row.is_drill === true,
          requires_response: row.requires_acknowledgment === true,
          status: 'cleared',
          audience: { scope: targeted ? 'targeted' : 'company', ...chosen },
          location_ids: raw(`array[${[...new Set(chosen.locationIds)].map(lit).join(', ')}]::uuid[]`),
          recipient_count: recipients.length,
          sent_by: userValue(steps[0]?.created_by_user_id || row.created_by_user_id),
          sent_at: issued,
          cleared_by: userValue(allClear?.created_by_user_id),
          cleared_at: row.cleared_at || row.closed_at || row.expires_at || row.updated_at,
          updated_at: row.updated_at
        })
      )
      // An alert with no steps kept in 1.0 still says what it said when it went out.
      for (const step of steps.length ? steps : [{ change_type: 'ISSUE', ...row, created_at: issued }]) {
        const stepId = crypto.randomUUID()

        sql.push(insert('public.forge_emergency_alert_updates', { id: stepId, alert_id: id, organization_id: org, ...map.alertStep(step), created_by: userValue(step.created_by_user_id), created_at: step.created_at }))
        if (steps.length) link('industrial_emergency_alert_versions', step, 'forge_emergency_alert_updates', stepId)
      }

      const people = recipients.map(person => {
        const acknowledgment = acknowledgmentOf.get(String(person.id))
        const text = map.alertText(usedTexts, person, textOf.get(String(person.id)) || null)

        return {
          organization_id: org,
          alert_id: id,
          personnel_id: personnelIds.get(person.personnel_id) || null,
          user_id: userValue(person.user_id),
          name: (personName.get(String(person.personnel_id)) || userName.get(String(person.user_id)) || 'Someone no longer in 1.0').slice(0, 300),
          in_app: usedApp && Boolean(person.user_id),
          ...text,
          acknowledged_at: acknowledgment?.acknowledged_at || null,
          acknowledgment_note: map.text(acknowledgment?.response_text) || null,
          created_at: person.created_at
        }
      })

      for (let start = 0; start < people.length; start += 500) {
        const part = people.slice(start, start + 500)
        const keys = Object.keys(part[0])

        sql.push(`insert into public.forge_emergency_alert_legacy_people (${keys.join(', ')}) values ${part.map(item => `(${keys.map(key => lit(item[key])).join(', ')})`).join(',\n')};`)
      }
      // People who sign in to 2.0 keep seeing the alerts they were sent.
      sql.push(
        `insert into public.forge_emergency_alert_recipients (alert_id, organization_id, user_id, personnel_id, name, location_id, department_id, created_at)
         select p.alert_id, p.organization_id, p.user_id, p.personnel_id, p.name, e.location_id, e.department_id, p.created_at
         from public.forge_emergency_alert_legacy_people p left join public.forge_personnel e on e.id = p.personnel_id
         where p.alert_id = ${lit(id)} and exists (select 1 from public.organization_memberships m where m.organization_id = p.organization_id and m.user_id = p.user_id and m.is_active)
         on conflict do nothing;`
      )
      link('industrial_emergency_alerts', row, 'forge_emergency_alerts', id)
      count.toCopy += 1
    }

    // What 1.0 does on its own that 2.0 won't until somebody acts.
    const signs = source.alertFeeds.filter(row => row.enabled !== false)

    if (source.alertSettings.some(row => row.sms_enabled) && !target.textsOn) {
      note('industrial_emergency_alert_settings', source.alertSettings[0], '1.0 sends emergency alerts by text, and texts are off in 2.0: turn them on in Messaging, Settings, before the company sends alerts from 2.0.')
    }
    for (const row of signs) {
      note(
        'industrial_emergency_alert_cap_feeds',
        row,
        `Digital signs read 1.0's address for "${map.text(row.name)}", which won't show alerts sent from 2.0 (2.0 has no address for signs yet).`,
        (mapping.alertSignFeeds || 'wait') === 'wait' ? { needs_decision: true } : {}
      )
    }
  }

  // ---- messaging (port slice 42): conversations, for the people who were in them -------------------------------------
  // Nobody is notified. Conversations are private: notes give ids and counts, never a title, text or file name, and the
  // links to 1.0's rows leave the text out. People go on writing in 1.0 until the switch, so until then each apply adds
  // the new messages and follows 1.0's membership, names and read marks.
  {
    const count = counts.messaging
    const note = (table, id, message) => problem('messaging', table, id, message)
    const statements = []
    const say = statement => statements.push(statement)
    const loginOf = userId => userTarget.get(String(userId)) || null
    const names = new Map([...source.messagingUsers, ...source.users].map(user => [String(user.id), map.text(user.name) || map.text(user.email)]))
    // As 1.0 shows somebody who isn't one of the company's users: Forge staff.
    const nameOf = userId => (names.get(String(userId)) || 'Forge Admin').slice(0, 300)
    const group = (rows, key) => {
      const lists = new Map()

      for (const row of rows) {
        const list = lists.get(String(row[key]))

        if (list) list.push(row)
        else lists.set(String(row[key]), [row])
      }

      return value => lists.get(String(value)) || []
    }
    const membersOf = group(source.messagingMembers, 'thread_id')
    const messagesOf = group(source.messagingMessages, 'thread_id')
    const attachmentsOf = group(source.messagingAttachments.filter(row => row.message_id), 'message_id')
    const threadDone = row => existing('industrial_messaging_threads', row.id, 'forge_msg_threads')
    const targetThreads = new Map(target.messagingThreads.map(row => [row.id, row]))
    const targetMembers = group(target.messagingMembers, 'thread_id')
    const filePaths = new Set(target.messagingFiles)
    const following = !target.messagingSwitched
    const plans = new Map(source.messagingThreads.map(row => [String(row.id), map.planConversation(row, membersOf(row.id), nameOf, id => Boolean(loginOf(id)))]))
    const strangers = new Set()
    let [cut, titled, unopened] = [0, 0, 0]

    const rowsInsert = (table, rows, suffix = '') => {
      for (let start = 0; start < rows.length; start += 500) {
        const keys = Object.keys(rows[0])

        say(`insert into ${table} (${keys.join(', ')}) values ${rows.slice(start, start + 500).map(row => `(${keys.map(key => lit(row[key])).join(', ')})`).join(',\n')}${suffix};`)
      }
    }

    // 1.0 could hold two direct conversations between the same two people; 2.0 keeps one per pair.
    const conversations = new Map()

    for (const row of [...source.messagingThreads].sort((a, b) => Number(Boolean(threadDone(b))) - Number(Boolean(threadDone(a))))) {
      const { pair } = plans.get(String(row.id))
      const key = pair ? pair.join('|') : String(row.id)

      if (conversations.has(key)) conversations.get(key).push(row)
      else conversations.set(key, [row])
    }

    say('create temp table legacy_msg_threads (source_id text primary key, thread_id uuid not null, base bigint not null) on commit drop;')

    for (const threads of conversations.values()) {
      const [first] = threads
      const plan = plans.get(String(first.id))
      const done = threadDone(first)
      const now = done ? targetThreads.get(done) : null
      const messages = map.inSendOrder(threads.flatMap(row => messagesOf(row.id)))
      const fresh = messages.filter(row => !existing('industrial_messaging_messages', row.id, 'forge_msg_messages'))
      const key = lit(String(first.id))
      const threadId = raw(`(select thread_id from legacy_msg_threads where source_id = ${key})`)
      const people = [...new Set(threads.flatMap(row => membersOf(row.id)).map(row => String(row.user_id)))]
      const inIt = people.filter(loginOf)
      const directKey = plan.pair && `least(${plan.pair.map(loginOf).join(', ')})::text || ':' || greatest(${plan.pair.map(loginOf).join(', ')})::text`
      const last = messages[messages.length - 1]
      const archivedAt = threads.every(row => row.archived_at) ? first.archived_at : null

      for (const id of people) if (!loginOf(id)) strangers.add(id)
      count.source += threads.length + messages.length
      count.copied += messages.length - fresh.length
      count.toCopy += fresh.length

      // ---- the conversation
      if (!done) {
        const id = crypto.randomUUID()

        say(
          `insert into public.forge_msg_threads (id, organization_id, thread_type, title, description, direct_key, owner_user_id, archived_at, created_at, updated_at) values (${lit(id)}, ${lit(org)}, ${lit(plan.type)}, ${lit(plan.title)}, ${lit(plan.description)}, ` +
            `${plan.type === 'group' ? 'null' : directKey || lit(`legacy:${first.id}`)}, ${plan.ownerId ? loginOf(plan.ownerId) : 'null'}, ${lit(archivedAt)}, ${lit(first.created_at)}, ${lit(first.updated_at)})` +
            ' on conflict (organization_id, direct_key) where direct_key is not null do nothing;'
        )
        // One the two already have in 2.0 keeps its messages: 1.0's go before them.
        say(
          `insert into legacy_msg_threads select ${key}, t.id, case when t.last_seq > 0 then (select coalesce(min(m.seq), 1) from public.forge_msg_messages m where m.thread_id = t.id) - 1 - ${fresh.length} else 0 end from public.forge_msg_threads t where ` +
            (plan.type === 'direct' && directKey ? `t.organization_id = ${lit(org)} and t.direct_key = ${directKey};` : `t.id = ${lit(id)};`)
        )
        if (plan.cut) cut += 1
        if (!inIt.length) unopened += 1
      } else say(`insert into legacy_msg_threads select ${key}, id, last_seq from public.forge_msg_threads where id = ${lit(done)};`)

      // ---- who is in it, and what they have read
      const before = new Map(targetMembers(done || '').map(row => [row.user_id, row]))
      const readAt = new Map()
      const place = userId => {
        const at = new Map(threads.map(row => [String(row.id), membersOf(row.id).find(member => String(member.user_id) === userId)?.last_read_at || null]))
        const readAll = map.readUpTo(messages, userId, at) === messages.length

        return { at, count: readAll ? fresh.length : map.readUpTo(messages, userId, at) >= messages.length - fresh.length ? map.readUpTo(fresh, userId, at) : null }
      }
      const added = inIt.filter(userId => {
        const member = [...before.values()].find(row => lit(row.user_id) === loginOf(userId))

        return !member || member.left_at
      })

      if (!done || following) {
        for (const userId of inIt) {
          const read = place(userId)
          const joined = threads.flatMap(row => membersOf(row.id)).find(row => String(row.user_id) === userId).joined_at

          readAt.set(userId, read)
          say(
            `insert into public.forge_msg_members (thread_id, organization_id, user_id, last_read_seq, joined_at) select thread_id, ${lit(org)}, ${loginOf(userId)}, ${read.count === null ? 0 : `base + ${read.count}`}, ${lit(joined)} from legacy_msg_threads where source_id = ${key}` +
              ' on conflict (thread_id, user_id) do update set last_read_seq = greatest(public.forge_msg_members.last_read_seq, excluded.last_read_seq), left_at = null;'
          )
        }
      }

      let moved = false

      if (done && following && now) {
        const stay = new Set(inIt.map(loginOf))
        const gone = plan.type === 'group' ? [...before.values()].filter(row => !row.left_at && !stay.has(lit(row.user_id))) : []
        const renamed = plan.type === 'group' && (now.title !== plan.title || (now.description || null) !== plan.description)
        const closed = Boolean(archivedAt) && !now.archived_at
        // Someone in a direct conversation has got a login since.
        const paired = Boolean(directKey) && map.text(now.direct_key).startsWith('legacy:')

        moved = Boolean(added.length || gone.length || renamed || closed || paired)
        if (gone.length) say(`update public.forge_msg_members set left_at = now() where thread_id = ${lit(done)} and left_at is null and user_id in (${gone.map(row => lit(row.user_id)).join(', ')});`)
        if (renamed) say(`update public.forge_msg_threads set title = ${lit(plan.title)}, description = ${lit(plan.description)}, updated_at = now() where id = ${lit(done)};`)
        if (closed) say(`update public.forge_msg_threads set archived_at = ${lit(archivedAt)}, updated_at = now() where id = ${lit(done)};`)
        if (paired) say(`update public.forge_msg_threads t set direct_key = ${directKey}, title = null where id = ${lit(done)} and not exists (select 1 from public.forge_msg_threads o where o.organization_id = t.organization_id and o.direct_key = ${directKey});`)
      }
      if (plan.type === 'group' && (!done || moved)) {
        // An owner who isn't in the group any more: the longest-standing active member, as when an owner leaves in 2.0.
        say(
          `update public.forge_msg_threads t set owner_user_id = (select m.user_id from public.forge_msg_members m where m.thread_id = t.id and m.left_at is null and public.forge_msg_is_member(t.organization_id, m.user_id) order by m.joined_at, m.user_id limit 1) where t.id = (select thread_id from legacy_msg_threads where source_id = ${key})` +
            ' and not exists (select 1 from public.forge_msg_members m where m.thread_id = t.id and m.user_id = t.owner_user_id and m.left_at is null and public.forge_msg_is_member(t.organization_id, m.user_id));'
        )
      }

      threads.forEach((row, index) => {
        if (threadDone(row) || existing('industrial_messaging_threads', row.id, 'forge_msg_threads.merged')) {
          if (index === 0 && moved) count.toCopy += 1
          else count.copied += 1

          return
        }
        count.toCopy += 1
        link('industrial_messaging_threads', row, index ? 'forge_msg_threads.merged' : 'forge_msg_threads', done || threadId, { untimed: true })
        const { last_message_preview: _preview, ...snapshot } = row

        newLinks[newLinks.length - 1].snapshot = snapshot
      })

      // ---- its messages
      const ids = new Map()
      const rows = []
      const files = []

      fresh.forEach((row, index) => {
        const id = crypto.randomUUID()
        const attachments = attachmentsOf(row.id)
        const { links, titles } = map.messageLinks(attachments)
        const parent = map.repliedTo(row)
        const parentId = parent ? ids.get(parent) || existing('industrial_messaging_messages', parent, 'forge_msg_messages') : null
        let body = map.text(row.body)
        let missing = 0

        ids.set(String(row.id), id)
        for (const file of attachments.filter(item => map.text(item.attachment_type).toUpperCase() !== 'LINK')) {
          const document = documents.get(file.document_id)
          const why =
            documentProblem(document, map.MAX_FILE_BYTES) ||
            (!map.text(document.object_key).startsWith(`tenants/${source.tenant.id}/`) ? "it isn't in this company's 1.0 storage" : filePaths.has(document.object_key) ? 'that 1.0 file is already on another message' : null)

          count.source += 1
          if (why) {
            missing += 1
            count.skipped += 1
            note('industrial_messaging_attachments', file.id, `A file in a conversation wasn't copied: ${why}.`)
            continue
          }
          const fileId = crypto.randomUUID()

          filePaths.add(document.object_key)
          files.push({
            id: fileId,
            organization_id: org,
            thread_id: threadId,
            message_id: id,
            storage_bucket: LEGACY_DOCUMENTS_BUCKET,
            storage_path: document.object_key,
            file_name: map.evidenceFileName(file.original_filename || document.original_filename).slice(-200),
            mime_type: (map.text(document.mime_type) || map.text(file.mime_type) || 'application/octet-stream').toLowerCase().slice(0, 150),
            size_bytes: Number(document.file_size_bytes),
            uploaded_by: loginOf(file.created_by_user_id) ? raw(loginOf(file.created_by_user_id)) : null,
            created_at: file.created_at
          })
          link('industrial_messaging_attachments', file, 'forge_msg_attachments', fileId, { untimed: true })
          newLinks[newLinks.length - 1].snapshot = { id: file.id, message_id: file.message_id, thread_id: file.thread_id, document_id: file.document_id }
          count.toCopy += 1
        }
        if (missing && !body && !links.length && !files.some(file => file.message_id === id)) body = `(${missing === 1 ? 'A file' : `${missing} files`} sent in Forge 1.0 that could not be copied.)`

        const sender = loginOf(row.sender_user_id)

        rows.push({
          id,
          organization_id: org,
          thread_id: threadId,
          seq: raw(`(select base from legacy_msg_threads where source_id = ${key}) + ${index + 1}`),
          sender_user_id: sender ? raw(sender) : null,
          legacy_sender_name: sender ? null : nameOf(row.sender_user_id),
          client_key: row.id,
          body,
          links: raw(`array[${links.map(lit).join(', ')}]::text[]`),
          reply_to_id: parentId,
          removed_at: row.deleted_at || null,
          created_at: row.created_at
        })
        titled += titles.length
        link('industrial_messaging_messages', row, 'forge_msg_messages', id)
        newLinks[newLinks.length - 1].snapshot = { id: row.id, thread_id: row.thread_id, sender_user_id: row.sender_user_id, created_at: row.created_at, edited_at: row.edited_at, ...(titles.length ? { link_titles: titles } : {}) }
      })
      // Files on messages copied before.
      for (const row of messages) {
        if (ids.has(String(row.id))) continue
        for (const file of attachmentsOf(row.id)) {
          if (map.text(file.attachment_type).toUpperCase() === 'LINK') continue
          count.source += 1
          if (existing('industrial_messaging_attachments', file.id, 'forge_msg_attachments')) count.copied += 1
          else count.skipped += 1
        }
      }
      rowsInsert('public.forge_msg_messages', rows)
      rowsInsert('public.forge_msg_attachments', files)
      if (fresh.length) {
        say(
          `update public.forge_msg_threads t set last_seq = greatest(t.last_seq, l.base + ${fresh.length}), last_message_at = greatest(t.last_message_at, ${lit(last.created_at)}::timestamptz) from legacy_msg_threads l where l.source_id = ${key} and t.id = l.thread_id;`
        )
      }
    }

    if (source.messagingThreads.length) sql.push("select set_config('forge.msg_workflow', 'on', true);", ...statements)
    if (strangers.size) note('industrial_messaging_thread_members', null, `${strangers.size} person(s) in 1.0's conversations have no 2.0 login. Their name stays on what they wrote. If they get a login in 1.0 before the switch, apply again and they are back in.`)
    if (unopened) note('industrial_messaging_threads', null, `${unopened} conversation(s) have nobody in them with a 2.0 login: they are kept, and nobody can open them.`)
    if (cut) note('industrial_messaging_threads', null, `${cut} group(s) have a name over 120 characters or a description over 1,000: they are cut in 2.0, and kept whole in the copy's records.`)
    if (titled) note('industrial_messaging_attachments', null, `${titled} link(s) had their own title in 1.0. 2.0 shows the address; the titles are kept in the copy's records.`)
  }

  // ---- help_desk (port slice 48): tickets, their conversation, history, files, tags and watchers ------------------
  // Nobody is notified, and no response-time (SLA) clock starts: a clock counted from 1.0's dates would be overdue at
  // once and alert Forge staff. People go on using 1.0's Help Desk until the switch, so until then each apply adds what is
  // new on a ticket and brings its status up to date, unless somebody has worked it in 2.0. Notes give the ticket's
  // number, never what it says or a file name, and the links to 1.0's rows leave that out too.
  {
    const count = counts.help_desk
    const note = (table, id, message) => problem('help_desk', table, id, message)
    const loginOf = userId => userTarget.get(String(userId)) || null
    const emailOf = new Map(source.helpPeople.map(row => [String(row.id), map.text(row.email).toLowerCase()]))
    const staffByEmail = new Map(target.helpStaff.map(row => [map.text(row.email).toLowerCase(), row.user_id]))
    // Forge staff aren't the company's users: they are who they are in 2.0's own staff list, by email.
    const staffOf = userId => {
      const id = userId ? staffByEmail.get(emailOf.get(String(userId)) || '') : null

      return id ? lit(id) : null
    }
    const personOf = (userId, staffFirst) => (!userId ? null : (staffFirst ? staffOf(userId) || loginOf(userId) : loginOf(userId) || staffOf(userId)) || null)
    const byTicket = rows => {
      const lists = new Map()

      for (const row of rows) lists.set(String(row.ticket_id), [...(lists.get(String(row.ticket_id)) || []), row])

      return id => lists.get(String(id)) || []
    }
    const rowsInsert = (table, rows, suffix = '') => {
      for (let start = 0; start < rows.length; start += 500) {
        const keys = Object.keys(rows[0])

        sql.push(`insert into ${table} (${keys.join(', ')}) values ${rows.slice(start, start + 500).map(row => `(${keys.map(key => lit(row[key])).join(', ')})`).join(',\n')}${suffix};`)
      }
    }
    const [messagesOf, eventsOf, filesOf, tagsOf, watchersOf] = [source.helpMessages, source.helpEvents, source.helpAttachments, source.helpTicketTags, source.helpWatchers].map(byTicket)
    const copied = new Map(target.helpTickets.map(row => [row.id, row]))
    const linkedAt = new Map(target.links.filter(row => row.source_table === HELP_SOURCE.helpTickets && row.target_table === 'forge_support_tickets').map(row => [row.source_id, row.source_updated_at]))
    const taken = new Set(target.helpNumbers)
    const usedPaths = new Set(target.helpFiles)
    const { products, categories, areas, teams } = target.helpCatalog
    const productIds = new Map(products.map(row => [row.product_key, row.id]))
    const categoryIds = new Map(categories.map(row => [row.category_key, row.id]))
    const areaIds = new Map(areas.map(row => [`${row.product_id}|${row.area_key}`, row.id]))
    const teamIds = new Map(teams.flatMap(row => [[map.nameKey(row.team_key), row.id], [map.nameKey(row.name), row.id]]))
    const tagIds = new Map(target.helpTags.map(row => [row.slug, row.id]))
    const statements = []
    const ids = new Map()
    const highest = new Map()
    const lostTeams = new Set()
    const live = source.helpTickets.filter(row => !row.deleted_at || existing(HELP_SOURCE.helpTickets, row.id, 'forge_support_tickets'))
    let [unassigned, noRequester, unwatched, running, askForge, silent] = [0, 0, 0, 0, 0, 0]

    // A ticket keeps its number unless 2.0 gave that one to another ticket. The counters move past the copied ones first.
    const numbers = new Map()

    for (const row of live) {
      if (existing(HELP_SOURCE.helpTickets, row.id, 'forge_support_tickets')) continue
      const parts = map.ticketNumberParts(row.ticket_number)

      if (!parts || taken.has(parts.number)) continue
      taken.add(parts.number)
      numbers.set(String(row.id), parts.number)
      highest.set(parts.year, Math.max(highest.get(parts.year) || 0, parts.sequence))
    }
    for (const [year, sequence] of [...highest].sort((a, b) => a[0] - b[0])) {
      sql.push(
        `insert into public.forge_support_number_sequences (sequence_key, sequence_year, next_value) values ('ticket', ${year}, ${sequence + 1})` +
          ' on conflict (sequence_key, sequence_year) do update set next_value = greatest(public.forge_support_number_sequences.next_value, excluded.next_value);'
      )
    }

    const deleted = source.helpTickets.length - live.length

    count.source += source.helpTickets.length
    count.skipped += deleted
    if (deleted) note(HELP_SOURCE.helpTickets, null, `${deleted} ticket(s) deleted in 1.0 aren't copied.`)

    for (const row of live) {
      const done = existing(HELP_SOURCE.helpTickets, row.id, 'forge_support_tickets')
      const id = done || crypto.randomUUID()
      const label = map.text(row.ticket_number)
      const mapped = map.mapTicket(row)
      const now = done ? copied.get(done) : null
      const changed = done && linkedAt.get(String(row.id)) && Date.parse(row.updated_at) > Date.parse(linkedAt.get(String(row.id)))
      // Nobody has worked it in 2.0 (each change there moves its row_version), and the company still uses 1.0's.
      const following = Boolean(changed && now && Number(now.row_version) === 1 && !target.helpSwitched)

      ids.set(String(row.id), id)
      if (done && !following) count.copied += 1
      else count.toCopy += 1

      if (!done || following) {
        const productId = productIds.get(mapped.productKey) || productIds.get('forge_industrial_safety')
        const assignee = staffOf(row.assigned_user_id)
        const team = map.nameKey(row.assigned_team)
        const fields = {
          ...mapped.ticket,
          assigned_user_id: assignee ? raw(assignee) : null,
          assigned_team_id: team ? teamIds.get(team) || null : null,
          reopen_count: eventsOf(row.id).filter(event => map.text(event.event_type).toUpperCase() === 'REOPENED').length
        }

        if (!categoryIds.has(mapped.categoryKey)) mapped.notes.push(`its 1.0 request type "${map.text(row.request_type)}" isn't one 2.0 has; it is under Other`)
        if (mapped.areaKey && !areaIds.has(`${productId}|${mapped.areaKey}`)) mapped.notes.push(`its 1.0 product area "${map.text(row.product_area)}" isn't one 2.0 has for that product; left empty`)
        for (const message of mapped.notes) note(HELP_SOURCE.helpTickets, row.id, `Ticket ${label}: ${message}.`)
        if (row.assigned_user_id && !assignee) unassigned += 1
        if (team && !teamIds.has(team)) lostTeams.add(map.cleanName(row.assigned_team))

        const snapshot = Object.fromEntries(HELP_SNAPSHOT.map(key => [key, row[key] ?? null]))

        if (following) {
          refreshing.add(`${HELP_SOURCE.helpTickets}|${row.id}`)
          statements.push(
            `update public.forge_support_tickets set ${Object.keys(fields).map(key => `${key} = ${lit(fields[key])}`).join(', ')} where id = ${lit(id)} and row_version = 1;`,
            `update public.forge_legacy_links set source_updated_at = ${lit(row.updated_at)}, snapshot = ${lit(snapshot)} where organization_id = ${lit(org)} and source_table = ${lit(HELP_SOURCE.helpTickets)} and source_id = ${lit(String(row.id))} and target_table = 'forge_support_tickets';`,
            // Tags and watchers are lists 1.0 keeps no history of here: as they are in 1.0 now.
            `delete from public.forge_support_ticket_tags where ticket_id = ${lit(id)};`,
            `delete from public.forge_support_ticket_watchers where ticket_id = ${lit(id)};`
          )
        } else {
          const number = numbers.get(String(row.id))
          const requester = personOf(row.requester_user_id, false)

          if (!requester) noRequester += 1
          if (mapped.ticket.sla_state !== 'completed') running += 1
          if (!number) note(HELP_SOURCE.helpTickets, row.id, `Ticket ${label}: 2.0 already has a ticket with that number, so it gets the next one. Searching for ${label} in 2.0 finds both.`)
          statements.push(
            insert('public.forge_support_tickets', {
              id,
              organization_id: org,
              ticket_number: number || raw("public.forge_support_next_number('ticket')"),
              legacy_ticket_number: number ? null : label || null,
              ...fields,
              requester_user_id: requester ? raw(requester) : null,
              product_id: productId,
              module_id: (mapped.areaKey && areaIds.get(`${productId}|${mapped.areaKey}`)) || null,
              category_id: categoryIds.get(mapped.categoryKey) || categoryIds.get('other'),
              location_id: (row.location_id && siteLocation.get(row.location_id)) || null
            })
          )
          const context = map.mapTicketContext(row)

          if (context) statements.push(insert('public.forge_support_ticket_technical_context', { ticket_id: id, organization_id: org, product_key: mapped.productKey, ...context }))
          if (Object.keys(map.record(row.ask_forge_context) || {}).length) {
            askForge += 1
            statements.push(insert('public.forge_support_events', { organization_id: org, ticket_id: id, event_type: 'ask_forge_context', detail: 'Sent from Ask Forge in Forge 1.0', visibility: 'internal', metadata: { forge_1x: row.ask_forge_context }, created_at: row.created_at }))
          }
          link(HELP_SOURCE.helpTickets, row, 'forge_support_tickets', id)
          newLinks[newLinks.length - 1].snapshot = snapshot
        }

        // ---- its tags and watchers
        for (const tagged of tagsOf(row.id)) {
          const tag = map.mapTicketTag(tagged)

          if (!tag) continue
          if (!tagIds.has(tag.slug)) {
            tagIds.set(tag.slug, crypto.randomUUID())
            statements.push(insert('public.forge_support_tags', { id: tagIds.get(tag.slug), organization_id: org, ...tag }))
          }
          const by = personOf(tagged.added_by_user_id, true)

          statements.push(insert('public.forge_support_ticket_tags', { organization_id: org, ticket_id: id, tag_id: tagIds.get(tag.slug), added_by: by ? raw(by) : null, created_at: tagged.created_at }, ' on conflict do nothing'))
        }
        for (const watcher of watchersOf(row.id)) {
          const [staff, by] = [staffOf(watcher.user_id), personOf(watcher.added_by_user_id, true)]
          const user = staff || loginOf(watcher.user_id)

          if (!user) unwatched += 1
          else statements.push(insert('public.forge_support_ticket_watchers', { organization_id: org, ticket_id: id, user_id: raw(user), watcher_type: staff ? 'internal' : 'customer', added_by: by ? raw(by) : null, created_at: watcher.created_at }, ' on conflict do nothing'))
        }
      }

      // ---- its messages
      const messageIds = new Map()
      const messages = []

      for (const message of messagesOf(row.id)) {
        const before = existing(HELP_SOURCE.helpMessages, message.id, 'forge_support_messages')
        const written = message.deleted_at ? null : map.mapTicketMessage(message)

        count.source += 1
        if (before) {
          messageIds.set(String(message.id), before)
          count.copied += 1
          continue
        }
        if (!written) {
          silent += 1
          count.skipped += 1
          continue
        }
        const messageId = crypto.randomUUID()
        const author = personOf(message.author_user_id, written.author_kind === 'forge')

        messageIds.set(String(message.id), messageId)
        messages.push({ id: messageId, organization_id: org, ticket_id: id, author_user_id: author ? raw(author) : null, legacy_author_name: author ? null : map.text(message.author_name) || 'Forge 1.0 user', ...written })
        link(HELP_SOURCE.helpMessages, message, 'forge_support_messages', messageId, { untimed: true })
        newLinks[newLinks.length - 1].snapshot = { id: message.id, ticket_id: message.ticket_id, author_user_id: message.author_user_id, message_type: message.message_type, created_at: message.created_at }
        count.toCopy += 1
      }

      // ---- its files, read where 1.0 stored them
      const files = []

      for (const file of filesOf(row.id)) {
        count.source += 1
        if (existing(HELP_SOURCE.helpAttachments, file.id, 'forge_support_attachments')) {
          count.copied += 1
          continue
        }
        const document = documents.get(file.document_id)
        const why = file.deleted_at
          ? 'deleted in 1.0'
          : documentProblem(document, map.MAX_FILE_BYTES) ||
            (!map.text(document.object_key).startsWith(`tenants/${source.tenant.id}/`) ? "it isn't in this company's 1.0 storage" : usedPaths.has(document.object_key) ? 'that 1.0 file is already on a ticket' : null)

        if (why) {
          count.skipped += 1
          note(HELP_SOURCE.helpAttachments, file.id, `Ticket ${label}: a file wasn't copied: ${why}.`)
          continue
        }
        const fileId = crypto.randomUUID()
        const uploader = personOf(file.uploaded_by_user_id, map.text(file.uploaded_by_type).toUpperCase() !== 'CUSTOMER')
        const name = map.evidenceFileName(file.original_filename || document.original_filename)
        const scanned = map.text(document.malware_scan_status).toUpperCase() === 'CLEAN'
        // A file on a message the customer can't see is kept from them too.
        const on = file.message_id ? messagesOf(row.id).find(message => String(message.id) === String(file.message_id)) : null
        const hidden = file.is_internal === true || Boolean(on && map.mapTicketMessage(on)?.visibility === 'internal')

        usedPaths.add(document.object_key)
        files.push({
          id: fileId,
          organization_id: org,
          ticket_id: id,
          message_id: file.message_id ? messageIds.get(String(file.message_id)) || null : null,
          uploaded_by: uploader ? raw(uploader) : null,
          legacy_uploader_name: uploader ? null : map.text(file.uploaded_by_name) || 'Forge 1.0 user',
          visibility: hidden ? 'internal' : 'public',
          storage_bucket: LEGACY_DOCUMENTS_BUCKET,
          storage_path: document.object_key,
          file_name: name,
          original_file_name: name,
          mime_type: (map.text(document.mime_type) || map.text(file.mime_type) || 'application/octet-stream').toLowerCase().slice(0, 150),
          byte_size: Number(document.file_size_bytes),
          scan_status: scanned ? 'clean' : 'not_scanned',
          scan_provider: scanned ? 'forge_1x' : null,
          created_at: file.uploaded_at || file.created_at
        })
        link(HELP_SOURCE.helpAttachments, file, 'forge_support_attachments', fileId, { untimed: true })
        newLinks[newLinks.length - 1].snapshot = { id: file.id, ticket_id: file.ticket_id, message_id: file.message_id, document_id: file.document_id }
        count.toCopy += 1
      }

      // ---- its history (no id of its own to link to: it is linked to its ticket)
      const [events, statuses, priorities] = [[], [], []]

      for (const entry of eventsOf(row.id)) {
        count.source += 1
        if (existing(HELP_SOURCE.helpEvents, entry.id, 'forge_support_tickets.merged')) {
          count.copied += 1
          continue
        }
        const happened = map.mapTicketEvent(entry)
        const actor = personOf(entry.actor_user_id, happened.actorType === 'staff')
        const by = actor ? raw(actor) : null

        events.push({ organization_id: org, ticket_id: id, actor_user_id: by, legacy_actor_name: actor ? null : map.text(entry.actor_name) || null, ...happened.event, metadata: { forge_1x_id: String(entry.id) } })
        if (happened.status) statuses.push({ organization_id: org, ticket_id: id, from_status: happened.status.from, to_status: happened.status.to, changed_by: by, actor_type: happened.actorType, reason: null, created_at: entry.created_at })
        if (happened.priority) priorities.push({ organization_id: org, ticket_id: id, from_priority: happened.priority.from, to_priority: happened.priority.to, changed_by: by, reason: null, created_at: entry.created_at })
        link(HELP_SOURCE.helpEvents, entry, 'forge_support_tickets.merged', id, { untimed: true })
        newLinks[newLinks.length - 1].snapshot = { id: entry.id, ticket_id: entry.ticket_id, event_type: entry.event_type, created_at: entry.created_at }
        count.toCopy += 1
      }

      sql.push(...statements.splice(0))
      rowsInsert('public.forge_support_messages', messages)
      rowsInsert('public.forge_support_attachments', files)
      rowsInsert('public.forge_support_events', events)
      rowsInsert('public.forge_support_ticket_status_history', statuses)
      rowsInsert('public.forge_support_ticket_priority_history', priorities)
    }

    for (const row of live) {
      const into = row.merged_into_ticket_id ? ids.get(String(row.merged_into_ticket_id)) : null

      if (into && into !== ids.get(String(row.id))) sql.push(`update public.forge_support_tickets set merged_into_ticket_id = ${lit(into)} where id = ${lit(ids.get(String(row.id)))} and merged_into_ticket_id is null and row_version = 1;`)
    }

    if (running) note(HELP_SOURCE.helpTickets, null, `${running} ticket(s) are still open. They have no response-time (SLA) clock in 2.0, so nobody is alerted about them: Forge staff should look through the open list.`)
    if (unassigned) note(HELP_SOURCE.helpTickets, null, `${unassigned} ticket(s) were assigned to somebody who isn't on 2.0's Forge staff list: they are unassigned. Add the person there first to keep it.`)
    if (lostTeams.size) note(HELP_SOURCE.helpTickets, null, `2.0 has no support team named ${[...lostTeams].map(name => `"${name}"`).join(', ')}: their tickets have no team.`)
    if (noRequester) note(HELP_SOURCE.helpTickets, null, `${noRequester} ticket(s) were asked by somebody with no 2.0 login. Their name stays on it; people who may see the whole company's tickets can open it.`)
    if (unwatched) note(HELP_SOURCE.helpTickets, null, `${unwatched} watcher(s) have no 2.0 login and aren't copied.`)
    if (askForge) note(HELP_SOURCE.helpTickets, null, `${askForge} ticket(s) came from Ask Forge: what it had said is kept with the ticket's internal history.`)
    if (silent) note(HELP_SOURCE.helpMessages, null, `${silent} message(s) deleted in 1.0 or with nothing in them aren't copied.`)
  }

  // ---- scan: QR codes, their scan log, equipment status changes and issue reports --------------------------------
  // A 1.0 sticker keeps working in 2.0: the copy keeps the hash of its token (legacy_token_hash), and 2.0's scan page
  // sends a 1.0 token to the copied QR (forgeScanContext findQrTokenForLegacyToken).
  const scanUnplaced = mapping.scanUnplaced || 'wait'
  const qrIds = new Map(target.links.filter(row => row.source_table === 'qr_links' && row.target_table === 'forge_qr_codes').map(row => [row.source_id, row.target_id]))
  const qrsBeforeRun = qrIds.size
  const qrTargets = new Map(target.qrCodes.map(row => [row.id, { type: row.target_type, id: row.target_id, accessMode: row.access_mode }]))
  const usedQrNumbers = new Set(target.qrNumbers.map(number => number.toUpperCase()))
  const qrSites = new Map()
  let qrNext = target.qrSequence
  const nextQrNumber = () => {
    let number = null

    do number = `QR-${String(qrNext++).padStart(6, '0')}`
    while (usedQrNumbers.has(number))
    usedQrNumbers.add(number)

    return number
  }

  /** The equipment a QR is for: its asset, or the asset of the LOTO procedure it opens. */
  const placeAsset = place => (place?.type === 'asset' ? place.id : place?.type === 'loto_procedure' ? lotoAsset.get(place.id) || null : null)

  /**
   * Whether a LOTO sticker opens its procedure itself, not the equipment's menu. 1.0 opens a LOTO sticker's procedure
   * whatever its status, and 2.0's equipment menu offers only approved ones.
   */
  const opensLotoItself = (row, procedure) => lotoStatusOf.get(procedure) !== 'approved' && map.mapScanConfig(row.action_config).config.lotoView

  /** Where a QR's issues are filed: its location, its asset's location, else its 1.0 site's location. */
  const qrLocation = qrId => {
    const place = qrTargets.get(qrId)

    if (place?.type === 'location') return place.id
    const asset = placeAsset(place)

    if (asset && assetLocation.get(asset)) return assetLocation.get(asset)

    return siteLocation.get(qrSites.get(qrId)) || null
  }

  // 2.0's supply rooms (copied before, or now) and their locations, for request stations.
  const supplyRoomLocation = new Map(target.supplyRooms.map(row => [row.id, row.location_id]))

  for (const [sourceId, id] of roomIds) if (roomLocation.get(sourceId)) supplyRoomLocation.set(id, roomLocation.get(sourceId))

  let lotoQrs = 0
  let lotoRepointed = 0
  let lotoOpened = 0

  // Stickers the mapping file puts on a form (scanForms): what they open in 1.0 has no place in 2.0.
  const scanForms = mapping.scanForms || {}

  for (const id of Object.keys(scanForms)) {
    if (!source.scanQrs.some(row => String(row.id) === id)) problem('scan', 'qr_links', id, `scanForms names a QR code (${id}) that isn't one of this 1.0 company's.`, { needs_decision: true })
  }

  for (const row of source.scanQrs) {
    counts.scan.source += 1
    const done = existing('qr_links', row.id, 'forge_qr_codes')

    if (done) {
      qrIds.set(String(row.id), done)
      qrSites.set(done, map.text(row.site_id))
      counts.scan.copied += 1

      // A LOTO sticker copied before the copy opened unapproved procedures, or made every LOTO sticker public, as 1.0
      // does: put right, as long as it's still on its procedure's equipment (nobody has pointed it elsewhere in 2.0) and the
      // company hasn't moved to 2.0 for scan, where the QR's settings are then its own.
      const effective = map.scanEffectiveTarget(row)
      const before = qrTargets.get(done)
      const procedure = effective.type === 'LOTO_PROCEDURE' ? existing('industrial_loto_procedures', effective.id, 'forge_loto_procedures') : null

      if (!target.scanSwitched && procedure && before?.type === 'asset' && before.id === lotoAsset.get(procedure)) {
        const repoint = opensLotoItself(row, procedure)
        const open = before.accessMode !== 'public_report'
        const set = [...(repoint ? [`target_type = 'loto_procedure', target_id = ${lit(procedure)}`] : []), ...(open ? ["access_mode = 'public_report'"] : [])]

        if (set.length) sql.push(`update public.forge_qr_codes set ${set.join(', ')}, updated_at = now() where id = ${lit(done)} and target_type = 'asset' and target_id = ${lit(before.id)};`)
        if (repoint) {
          qrTargets.set(done, { type: 'loto_procedure', id: procedure })
          lotoRepointed += 1
        }
        if (open) lotoOpened += 1
      }
      continue
    }

    const status = map.scanStatus(row)
    const label = map.cleanName(row.label) || map.text(row.display_code) || 'QR code'

    if (!status) {
      problem('scan', 'qr_links', row.id, `QR "${label}" not copied: it was deleted (archived) in 1.0.`)
      counts.scan.skipped += 1
      continue
    }

    // What it points at, in 2.0: the copy of its 1.0 target, else why there's none. A LOTO sticker kept without a
    // target opens the procedure its settings name, in 1.0 and here, and one with a form opens that form.
    const chosenForm = map.text(scanForms[row.id])
    const pointsAt = chosenForm ? { type: 'FORM', id: chosenForm } : map.scanEffectiveTarget(row)
    const found = map.scanPlacement(pointsAt.type, pointsAt.id)
    const targetRow = source.scanTargets.get(`${scanTargetTable(row)}|${pointsAt.id}`)
    const siteId = map.text(row.site_id) || map.text(targetRow?.site_id)
    let place = null
    let why = null
    let accessMode = map.scanAccessMode(row.access_mode)
    let stationNotes = []

    if (map.scanTargetKey(pointsAt.type) === map.SMS_SIGNUP_TARGET) {
      // The company's emergency text sign-up sticker: 2.0's sign-up page, for anyone who scans it, as in 1.0.
      place = { type: 'sms_signup', id: org }
      accessMode = 'employee_number'
    } else if (pointsAt.type === map.SUPPLY_STATION_TARGET) {
      // A safety supply request station: in 1.0 the QR is the station. 2.0's station is its own record (at a supply
      // room), and its QR points at it. The sticker opens the request form, as 1.0's does.
      const made = existing('qr_links', row.id, 'forge_supply_stations')
      const mapped = map.mapSupplyStation(row)
      const room = pointsAt.id ? existing('industrial_supply_locations', pointsAt.id, 'forge_supply_locations') : null
      const locationId = siteLocation.get(siteId) || (room && supplyRoomLocation.get(room)) || null
      const onlyRoom = !room && locationId ? [...supplyRoomLocation].filter(([, at]) => at === locationId) : []

      accessMode = mapped.accessMode
      if (made) place = { type: 'supply_station', id: made }
      else if (pointsAt.id && !room) why = `its supply room (${pointsAt.id}) isn't copied to 2.0 (see the supplies notes)`
      else if (!locationId) why = "its site isn't in 2.0, and 2.0 keeps a request station at a location"
      else if (!room && onlyRoom.length !== 1) why = `it names no supply room in 1.0, and its location has ${onlyRoom.length ? 'several' : 'none'} in 2.0; 2.0 keeps a request station at one`
      else {
        const stationId = crypto.randomUUID()
        const mapIds = (ids, table, targetTable, what) => {
          const out = ids.map(id => existing(table, id, targetTable)).filter(Boolean)

          if (out.length < ids.length) stationNotes.push(`${ids.length - out.length} of its ${ids.length} ${what} aren't copied to 2.0, so it doesn't offer them.`)

          return out
        }
        const notify = mapped.notifyUserIds.map(id => userTarget.get(id)).filter(Boolean)

        if (notify.length < mapped.notifyUserIds.length) stationNotes.push(`${mapped.notifyUserIds.length - notify.length} of the people it notified in 1.0 have no 2.0 login, so they aren't notified.`)
        if (!room) stationNotes.push('it names no supply room in 1.0; put on its location\'s only supply room.')
        sql.push(
          insert('public.forge_supply_stations', {
            id: stationId,
            organization_id: org,
            ...mapped.station,
            supply_location_id: room || onlyRoom[0][0],
            location_id: locationId,
            category_ids: raw(`array[${mapIds(mapped.categoryIds, 'industrial_supply_categories', 'forge_supply_categories', 'categories').map(lit).join(', ')}]::uuid[]`),
            item_ids: raw(`array[${mapIds(mapped.itemIds, 'industrial_supply_items', 'forge_supply_items', 'items').map(lit).join(', ')}]::uuid[]`),
            // A login's 2.0 id is SQL (a literal, or a lookup of a login this run makes), as for created_by.
            notify_user_ids: raw(`array[${notify.join(', ')}]::uuid[]`),
            status: 'active',
            created_by: row.created_by_user_id && userTarget.get(row.created_by_user_id) ? raw(userTarget.get(row.created_by_user_id)) : null,
            created_at: row.created_at,
            updated_at: row.updated_at || row.created_at
          })
        )
        link('qr_links', row, 'forge_supply_stations', stationId, { untimed: true })
        stationNotes = [...stationNotes, ...mapped.notes]
        place = { type: 'supply_station', id: stationId }
      }
    } else if ('placement' in found) {
      const { placement } = found
      const targetId = pointsAt.id
      const copied = placement.type === 'location' ? siteLocation.get(targetId) : existing(placement.sourceTable, targetId, placement.targetTable)

      // A LOTO procedure's QR goes on the procedure's equipment, where 2.0's scan menu opens it (View LOTO). That
      // menu offers only approved procedures, so the sticker of any other opens the procedure itself, with a warning:
      // one deleted in 1.0 (copied as retired, see loto), a draft, or one in review.
      const lotoTarget = placement.sourceTable === 'industrial_loto_procedures'

      if (copied && lotoTarget && (targetRow?.archived_at || opensLotoItself(row, copied))) place = { type: 'loto_procedure', id: copied }
      else if (copied && lotoTarget) {
        if (lotoAsset.get(copied)) place = { type: 'asset', id: lotoAsset.get(copied) }
        else why = "its LOTO procedure's 2.0 record is gone"
      } else if (copied) place = { type: placement.type, id: copied }
      else if (placement.type === 'location') why = `its site (${targetId}) isn't in 1.0 any more`
      else if (placement.type === 'form') why = source.formDefinitions.some(form => String(form.id) === targetId) ? "its form wasn't copied (see the forms notes)" : `its form (${targetId}) isn't in 1.0 any more`
      else if (!targetRow) why = `what it points at (${placement.sourceTable} ${targetId}) isn't in 1.0 any more`
      else if (targetRow.archived_at) why = `its ${placement.waitsFor} record was deleted (archived) in 1.0`
      else if (lotoTarget) why = "its LOTO procedure isn't copied (see the loto notes)"
      else why = `its ${placement.waitsFor} record isn't copied to 2.0 yet`
    } else if (!pointsAt.id) {
      // Points at nothing: 1.0's scan page shows its name, and anyone it lets in can report a problem, filed at its site.
      // 2.0 keeps the same sticker (target 'unassigned'), its reports going to its site's location.
      if (siteLocation.get(siteId)) {
        place = { type: 'unassigned', id: siteLocation.get(siteId) }
        problem('scan', 'qr_links', row.id, `QR "${label}" points at nothing in 1.0, where it shows its name and "Report an issue". It does the same in 2.0, its reports going to its site's location.`)
      } else why = "it points at nothing in 1.0 and has no site, so 2.0 has no location for the problems reported from it"
    } else why = found.reason

    // 1.0 opens every LOTO procedure sticker without a sign-in (its scan page upgrades one to public on the first scan).
    if (place?.type === 'loto_procedure' || pointsAt.type === 'LOTO_PROCEDURE') accessMode = 'public_report'

    if (!place && scanUnplaced === 'location' && siteLocation.get(siteId)) {
      place = { type: 'location', id: siteLocation.get(siteId) }
      problem('scan', 'qr_links', row.id, `QR "${label}" is copied as a scan menu on its site's location (scanUnplaced "location"): ${why}.`)
    }

    if (!place) {
      if (map.isLiveScanQr(row) && scanUnplaced !== 'leave') {
        problem('scan', 'qr_links', row.id, `QR "${label}" not copied: ${why}. Its sticker still scans in 1.0. Copy what it points at first, or set scanUnplaced in the mapping file ("leave" or "location").`, { needs_decision: true })
      } else problem('scan', 'qr_links', row.id, `QR "${label}" not copied: ${why}.`)
      counts.scan.skipped += 1
      continue
    }

    // A LOTO procedure the QR opens in 1.0 (its target, or one its settings link): copied onto this QR's asset, 2.0's menu opens it.
    const lotoLinked = map.scanLotoProcedureId(row.action_config) || (pointsAt.type === 'LOTO_PROCEDURE' ? pointsAt.id : '')
    const lotoHere = lotoLinked ? existing('industrial_loto_procedures', lotoLinked, 'forge_loto_procedures') : null
    const lotoCopied = Boolean(lotoHere) && ((place.type === 'asset' && lotoAsset.get(lotoHere) === place.id) || (place.type === 'loto_procedure' && place.id === lotoHere))
    const { config, notes } = map.mapScanConfig(row.action_config, { employeeReturnToService: mapping.scanEmployeeReturnToService === true, lotoCopied, formCopied: place.type === 'form' })

    if (chosenForm && place.type === 'form') {
      // Signing a form takes an employee number, and that's all the sticker is for now.
      accessMode = 'employee_number'
      config.formOnly = true
      notes.push('it opens the form the mapping file names (scanForms), not what it opened in 1.0.')
    }

    notes.push(...stationNotes)
    if (place.type === 'loto_procedure' && !targetRow?.archived_at) notes.push(`its LOTO procedure is ${lotoStatusOf.get(place.id)} in 2.0. As in 1.0, the sticker opens it, with a warning that it isn't approved.`)
    else if (place.type === 'loto_procedure') notes.push("its LOTO procedure was deleted in 1.0, where the sticker still opens it: it's retired in 2.0, and the sticker opens it, as in 1.0.")
    else if (lotoCopied && lotoStatusOf.get(lotoHere) !== 'approved') notes.push(`its LOTO procedure is ${lotoStatusOf.get(lotoHere)} in 2.0. View LOTO shows only approved procedures.`)
    if (lotoCopied && place.type === 'asset' && pointsAt.type === 'LOTO_PROCEDURE') lotoQrs += 1

    for (const note of notes) problem('scan', 'qr_links', row.id, `QR "${label}": ${note}`)
    const code = map.scanQrNumber(row.display_code)
    let number = code

    if (!code || usedQrNumbers.has(code)) {
      number = nextQrNumber()
      if (code) problem('scan', 'qr_links', row.id, `2.0 already has QR code ${code}; this one is ${number}. Its sticker still scans, but shows the old number.`)
    } else usedQrNumbers.add(code)

    const tokenHash = map.text(row.token_hash).toLowerCase()
    const id = crypto.randomUUID()

    sql.push(
      insert('public.forge_qr_codes', {
        id,
        organization_id: org,
        qr_number: number,
        name: label.slice(0, 200),
        description: map.text(row.description) || null,
        status,
        target_type: place.type,
        target_id: place.id,
        default_action: 'scan_menu',
        access_mode: accessMode,
        action_config: config,
        scan_count: Math.max(0, Number(row.scan_count) || 0),
        last_scanned_at: row.last_scanned_at || null,
        legacy_token_hash: /^[0-9a-f]{64}$/.test(tokenHash) ? tokenHash : null,
        created_by: row.created_by_user_id && userTarget.get(row.created_by_user_id) ? raw(userTarget.get(row.created_by_user_id)) : null,
        archived_at: status === 'archived' ? row.updated_at || row.created_at : null,
        created_at: row.created_at,
        updated_at: row.updated_at || row.created_at
      })
    )
    qrIds.set(String(row.id), id)
    qrTargets.set(id, place)
    qrSites.set(id, siteId)
    link('qr_links', row, 'forge_qr_codes', id, { untimed: true })
    counts.scan.toCopy += 1
  }

  if (lotoRepointed) problem('scan', 'qr_links', null, `${lotoRepointed} QR code(s) copied before, on LOTO procedures that aren't approved, now open their procedure with a warning, as in 1.0. They opened the equipment's menu, which doesn't show it.`)
  if (lotoOpened) problem('scan', 'qr_links', null, `${lotoOpened} QR code(s) copied before, on LOTO procedures, now let anyone who scans them report a problem, as in 1.0.`)
  if (lotoQrs) problem('scan', 'qr_links', null, `${lotoQrs} QR code(s) on LOTO procedures are copied onto the procedure's equipment: the sticker opens the equipment's scan menu, where View LOTO shows its approved procedures.`)

  // The scan log. 2.0's entries have no uuid, so each copy carries its 1.0 id (metadata.forge_1x_id), which the link names.
  const issueOutOfService = new Map()
  const newScans = new Map()
  let scansLeft = 0

  for (const row of source.scanEvents) {
    const event = map.mapScanEvent(row)

    if (event.action === 'report_issue' && event.correctiveActionId) issueOutOfService.set(event.correctiveActionId, map.asBool(map.record(row.metadata)?.markOutOfService) === true)
    counts.scan.source += 1
    if (existing('industrial_qr_link_scan_events', row.id, 'forge_qr_scans')) {
      counts.scan.copied += 1
      continue
    }

    const qr = qrIds.get(String(row.qr_link_id))

    if (!qr) {
      scansLeft += 1
      counts.scan.skipped += 1
      continue
    }

    const capa = event.correctiveActionId ? capaIds.get(event.correctiveActionId) || null : null

    sql.push(
      insert('public.forge_qr_scans', {
        organization_id: org,
        qr_code_id: qr,
        auth_user_id: row.user_id && userTarget.get(row.user_id) ? raw(userTarget.get(row.user_id)) : null,
        destination_path: null,
        action: event.action,
        result: event.result,
        personnel_id: row.personnel_id ? personnelIds.get(row.personnel_id) || null : null,
        record_type: capa ? 'corrective_action' : null,
        record_id: capa,
        metadata: event.metadata,
        scanned_at: event.scanned_at
      })
    )
    link('industrial_qr_link_scan_events', row, 'forge_qr_scans', String(row.id))
    if (!newScans.has(qr) || Date.parse(event.scanned_at) > Date.parse(newScans.get(qr))) newScans.set(qr, event.scanned_at)
    counts.scan.toCopy += 1
  }

  if (scansLeft) problem('scan', 'industrial_qr_link_scan_events', null, `${scansLeft} scan log entr${scansLeft === 1 ? 'y' : 'ies'} of QR codes that weren't copied ${scansLeft === 1 ? "isn't" : "aren't"} copied.`)

  // A QR copied by an earlier run whose 1.0 sticker was scanned since: its counters catch up with 1.0's.
  const qrsBefore = new Set(target.qrCodes.map(row => row.id))

  for (const row of source.scanQrs) {
    const qr = qrIds.get(String(row.id))

    if (!qr || !newScans.has(qr) || !qrsBefore.has(qr)) continue
    sql.push(
      `update public.forge_qr_codes set scan_count = greatest(scan_count, ${Math.max(0, Number(row.scan_count) || 0)}), last_scanned_at = greatest(last_scanned_at, ${lit(row.last_scanned_at || newScans.get(qr))}::timestamptz) where id = ${lit(qr)};`
    )
  }

  // Equipment taken out of service or returned from a scan: 1.0 kept these only in the QR's audit log. The rest of
  // that log (created, token issued, settings changed…) stays in 1.0.
  const otherAudit = new Map()
  let changesLeft = 0

  for (const row of source.scanAudit) {
    const change = map.scanStatusChange(row)

    if (!change) {
      const type = map.text(row.event_type).toLowerCase().replace(/_/g, ' ') || 'other'

      otherAudit.set(type, (otherAudit.get(type) || 0) + 1)
      continue
    }

    counts.scan.source += 1
    if (existing('industrial_qr_link_audit_events', row.id, 'forge_asset_status_history') || existing('industrial_qr_link_audit_events', row.id, 'forge_fleet_status_history')) {
      counts.scan.copied += 1
      continue
    }

    const qr = qrIds.get(String(row.qr_link_id))
    const place = qr ? qrTargets.get(qr) : null

    // A vehicle's (port slice 37a) goes in its status history, as 2.0 records a change from a vehicle's QR.
    if (place?.type === 'vehicle') {
      const id = crypto.randomUUID()
      const { personnelId, notes, ...fields } = change

      sql.push(insert('public.forge_fleet_status_history', { id, organization_id: org, vehicle_id: place.id, ...fields, reason: [fields.reason, notes].filter(Boolean).join('\n') || null, qr_code_id: qr, actor_personnel_id: personnelId ? personnelIds.get(personnelId) || null : null }))
      link('industrial_qr_link_audit_events', row, 'forge_fleet_status_history', id)
      counts.scan.toCopy += 1
      continue
    }

    if (!placeAsset(place)) {
      changesLeft += 1
      counts.scan.skipped += 1
      continue
    }

    const id = crypto.randomUUID()
    const { personnelId, ...fields } = change

    sql.push(insert('public.forge_asset_status_history', { id, organization_id: org, asset_id: placeAsset(place), ...fields, qr_code_id: qr, actor_personnel_id: personnelId ? personnelIds.get(personnelId) || null : null }))
    link('industrial_qr_link_audit_events', row, 'forge_asset_status_history', id)
    counts.scan.toCopy += 1
  }

  if (changesLeft) problem('scan', 'industrial_qr_link_audit_events', null, `${changesLeft} equipment status change(s) made from a scan in 1.0 ${changesLeft === 1 ? "isn't" : "aren't"} copied: the equipment's QR code isn't copied, or points elsewhere in 2.0.`)
  if (otherAudit.size) {
    problem('scan', 'industrial_qr_link_audit_events', null, `1.0's QR audit log stays in 1.0 (${[...otherAudit].sort(([a], [b]) => a.localeCompare(b)).map(([type, n]) => `${n} ${type}`).join(', ')}); each copied QR keeps its whole 1.0 record.`)
  }

  for (const [table, what] of Object.entries(SCAN_COUNTED)) {
    if (source.scanCounted[table]) problem('scan', table, null, `${source.scanCounted[table]} ${what} in 1.0 aren't copied: nothing in 1.0 used them.`)
  }

  // Issues reported from a scan: 1.0 kept each as a corrective action (copied above); 2.0 also lists it under its QR,
  // with the photos the copy put in 2.0's storage.
  let issuesLeft = 0

  for (const row of source.correctiveActions) {
    if (!map.isScanIssue(row)) continue
    counts.scan.source += 1
    if (existing('qr_issue_reports', row.id, 'forge_qr_issue_reports')) {
      counts.scan.copied += 1
      continue
    }

    const capa = capaIds.get(row.id)
    const qrSource = map.scanIssueQrId(row)
    const qr = qrSource ? qrIds.get(qrSource) : null

    if (!capa || !qr) {
      issuesLeft += 1
      counts.scan.skipped += 1
      continue
    }

    const issue = map.mapScanIssue(row)
    const place = qrTargets.get(qr)
    const id = crypto.randomUUID()
    const outOfService = issueOutOfService.has(String(row.id)) ? issueOutOfService.get(String(row.id)) : issue.immediate_hazard && !issue.anonymous && place.type === 'asset'

    sql.push(
      insert('public.forge_qr_issue_reports', {
        id,
        organization_id: org,
        qr_code_id: qr,
        target_type: place.type,
        target_id: place.id,
        asset_id: place.type === 'asset' ? place.id : null,
        location_id: qrLocation(qr),
        title: issue.title,
        description: issue.description,
        priority: issue.priority,
        category: issue.category,
        immediate_hazard: issue.immediate_hazard,
        marked_out_of_service: outOfService,
        anonymous: issue.anonymous,
        reporter_name: issue.reporter_name,
        reporter_personnel_id: issue.reporterPersonnelId ? personnelIds.get(issue.reporterPersonnelId) || null : null,
        photos: raw(
          `coalesce((select jsonb_agg(jsonb_build_object('path', e.storage_path, 'name', e.file_name, 'type', e.content_type, 'size', e.size_bytes) order by e.uploaded_at, e.id) from public.forge_record_evidence e where e.resource_type = 'corrective_action' and e.resource_id = ${lit(capa)} and e.storage_bucket = 'forge-evidence' and e.description = 'Photo from Forge 1.0'), '[]'::jsonb)`
        ),
        corrective_action_id: capa,
        created_at: issue.created_at
      })
    )
    link('qr_issue_reports', row, 'forge_qr_issue_reports', id, { untimed: true })
    counts.scan.toCopy += 1
  }

  if (issuesLeft) problem('scan', 'qr_issue_reports', null, `${issuesLeft} issue report(s) from a scan ${issuesLeft === 1 ? "isn't" : "aren't"} listed under a QR code in 2.0: its QR code or corrective action isn't copied.`)

  // QR numbers copied from 1.0 (QR-000123) mustn't be handed out again by 2.0.
  const keepQrNumbers = () =>
    sql.push(
      `insert into public.forge_qr_sequences (organization_id, next_value) select ${lit(org)}, coalesce(max((substring(qr_number from '^QR-(\\d{1,9})$'))::integer), 0) + 1 from public.forge_qr_codes where organization_id = ${lit(org)}` +
        ' on conflict (organization_id) do update set next_value = greatest(public.forge_qr_sequences.next_value, excluded.next_value);'
    )

  if (qrIds.size > qrsBeforeRun) keepQrNumbers()

  // ---- sanitation (port slice 30): set-up, checklists, inspections, findings, dust, cleaning, field reports ----------
  // 1.0's sites are 2.0's locations and 1.0's sanitation "locations" its areas. Every record needs a 2.0 location: its
  // area's, else its site's (or its schedule's, device's or task's). Records are copied as 1.0 holds them, closed ones
  // too, with 1.0's numbers (a number 2.0 already used gets -1X-<id>). Photos are recorded as evidence on the record,
  // where 1.0 stored them (or uploaded, for data URLs), and the record lists them as 1x:<evidence id>, which 2.0's
  // sanitation photo link opens for anyone who may see the record.
  {
    const S = name => `industrial_sanitation_${name}`
    const anything = Object.keys(SANITATION_SOURCE).some(key => source[key].length)
    const where = new Map(target.sanPlaces.map(row => [row.id, row.location_id]))
    const taken = new Set(target.sanNumbers.map(row => row.key))
    const newNumbers = []
    const userName = new Map(source.users.map(row => [String(row.id), map.text(row.name)]))
    const personName = new Map(source.personnel.map(row => [String(row.id), map.text(row.display_name) || [row.first_name, row.last_name].filter(Boolean).join(' ')]))
    const who = id => (id ? userTarget.get(String(id)) : null)
    const actor = id => (who(id) ? raw(who(id)) : null)
    const ids = {}

    if (anything) sql.push("select set_config('forge.sanitation_workflow', 'on', true);")

    // 2.0 id (and location) of a copied 1.0 sanitation row, from this run or an earlier one.
    const copiedId = (name, id, targetTable) => (id ? ids[name]?.get(String(id)) || existing(S(name), String(id), targetTable) : null)
    const locationOf = id => (id ? where.get(id) || null : null)

    // The photos each kind of 1.0 record keeps, and the kind of 2.0 record they are evidence on.
    const PHOTOS = {
      inspections: row => [['sanitation_inspection', Object.values(map.sanitationResponses(row.responses_json, [], new Map()).photos).flat()]],
      dust_measurements: row => [['sanitation_dust', map.jsonList(row.photos_json)]],
      findings: row => [['sanitation_finding', map.jsonList(row.photos_json)]],
      cleaning_tasks: row => [['sanitation_task', [...map.jsonList(row.before_photos_json), ...map.jsonList(row.after_photos_json)]]],
      verifications: row => [['sanitation_task', map.jsonList(row.photos_json)]],
      spills: row => [['sanitation_spill', map.jsonList(row.photos_json)]],
      pest_findings: row => [['sanitation_pest_check', map.jsonList(row.photos_json)]],
      environmental_samples: row => [['sanitation_sample', map.jsonList(row.attachments_json)]],
      concern_reports: row => [['sanitation_concern', map.jsonList(row.photos_json)]]
    }

    /**
     * One 1.0 row: counted, and its 2.0 id when it was copied before. A copied record's photos are counted again (and
     * one 1.0 couldn't give before, now readable, is added to its evidence).
     */
    const before = (name, row, targetTable) => {
      counts.sanitation.source += 1
      const done = existing(S(name), row.id, targetTable)

      if (done) {
        counts.sanitation.copied += 1
        if (!ids[name]) ids[name] = new Map()
        ids[name].set(String(row.id), done)
        const resourceId = name === 'verifications' ? copiedId('cleaning_tasks', row.cleaning_task_id, 'forge_sanitation_tasks') : done

        for (const [resourceType, values] of PHOTOS[name]?.(row) || []) if (resourceId && values.length) copyPhotos({ module: 'sanitation', resourceType, resourceId, sourceTable: S(name), row, values, label: 'Photo from Forge 1.0' })
      }

      return done
    }

    const skip = (name, row, message) => {
      problem('sanitation', S(name), row.id, `Not copied: ${message}.`)
      counts.sanitation.skipped += 1
    }

    const added = (name, row, targetTable, id, location) => {
      if (!ids[name]) ids[name] = new Map()
      ids[name].set(String(row.id), id)
      where.set(id, location)
      link(S(name), row, targetTable, id)
      counts.sanitation.toCopy += 1
    }

    // 2.0 checks numbers per kind; `taken` holds them as <kind>:<number>.
    const free = kind => ({ has: number => taken.has(`${kind}:${number}`) })
    const sanNumber = (kind, name, row, value, fallback) => {
      const result = map.sanitationNumber(value, row.id, free(kind), fallback)

      taken.add(`${kind}:${result.number.toLowerCase()}`)
      newNumbers.push(result.number)
      if (result.changed) problem('sanitation', S(name), row.id, `Its number ${map.text(value)} is already used in 2.0; it is ${result.number} there.`)

      return result.number
    }

    /** Where a 1.0 record goes: its area's location, else its site's. */
    const place = row => {
      const area = copiedId('locations', row.location_id, 'forge_sanitation_areas')
      const areaLocation = locationOf(area)

      if (areaLocation) return { location: areaLocation, area }

      return { location: (row.site_id && siteLocation.get(row.site_id)) || null, area: null }
    }

    /** A zone or record id kept only when it is at the same location (2.0 checks this). */
    const sameLocation = (id, location) => (id && locationOf(id) === location ? id : null)

    /** The record's photos as evidence; returns 1x:<evidence id> for each, up to `max`. */
    const photosOf = (name, row, values, resourceType, resourceId, label, max) => {
      const evidence = copyPhotos({ module: 'sanitation', resourceType, resourceId, sourceTable: S(name), row, values, label })

      if (evidence.length > max) problem('sanitation', S(name), row.id, `It has ${evidence.length} photos; 2.0 shows the first ${max} on the record (all are kept as its evidence).`)

      return evidence.slice(0, max).map(id => `1x:${id}`)
    }

    const textArray = list => raw(list.length ? `array[${list.map(lit).join(', ')}]::text[]` : "'{}'::text[]")
    const uuidArray = list => raw(list.length ? `array[${list.map(lit).join(', ')}]::uuid[]` : "'{}'::uuid[]")

    // Profiles: one per location. 2.0's own profile for a location is kept.
    const profiled = new Map(target.sanProfiles.map(row => [row.location_id, Number(row.dust_threshold_in)]))

    for (const row of source.sanProfiles) {
      if (before('facility_profiles', row, 'forge_sanitation_profiles')) continue
      const location = row.site_id && siteLocation.get(row.site_id)

      if (!location) skip('facility_profiles', row, "its site isn't in 2.0")
      else if (profiled.has(location)) skip('facility_profiles', row, '2.0 already has a sanitation profile for that location; it is kept')
      else {
        const mapped = map.mapSanitationProfile(row)

        for (const note of mapped.notes) problem('sanitation', S('facility_profiles'), row.id, note)
        sql.push(
          insert('public.forge_sanitation_profiles', {
            location_id: location,
            organization_id: org,
            ...mapped.profile,
            facility_types: textArray(mapped.profile.facility_types),
            frameworks: textArray(mapped.profile.frameworks),
            updated_by: actor(row.updated_by_user_id || row.created_by_user_id)
          })
        )
        profiled.set(location, mapped.profile.dust_threshold_in)
        link(S('facility_profiles'), row, 'forge_sanitation_profiles', location)
        counts.sanitation.toCopy += 1
      }
    }

    // Zones: at their site's location; a zone 1.0 kept for the whole company goes where its areas are.
    const zoneCodes = new Set(target.sanZones.map(row => `${row.location_id}|${map.text(row.code).toLowerCase()}`))
    const zoneByCode = new Map(target.sanZones.map(row => [`${row.location_id}|${map.text(row.code).toLowerCase()}`, row.id]))

    for (const row of source.sanZones) {
      if (before('zones', row, 'forge_sanitation_zones')) continue
      const fromAreas = [...new Set(source.sanAreas.filter(area => area.zone_id === row.id && area.site_id).map(area => siteLocation.get(area.site_id)).filter(Boolean))]
      const location = (row.site_id && siteLocation.get(row.site_id)) || (fromAreas.length === 1 ? fromAreas[0] : target.locations.length === 1 && !fromAreas.length ? target.locations[0].id : null)

      if (!location) {
        skip('zones', row, row.site_id ? "its site isn't in 2.0" : fromAreas.length ? 'it has no site in 1.0 and its areas are at several 2.0 locations; add it in 2.0 at each' : "it has no site in 1.0 and no areas that say where it is")
        continue
      }

      const zone = map.mapSanitationZone(row)
      const key = `${location}|${map.text(zone.code).toLowerCase()}`

      if (zone.code && !zone.archived_at && zoneCodes.has(key)) {
        if (zoneByCode.has(key)) {
          problem('sanitation', S('zones'), row.id, `2.0 already has zone ${zone.code} at that location; the 1.0 zone is matched to it.`)
          added('zones', row, 'forge_sanitation_zones', zoneByCode.get(key), location)
          continue
        }

        zone.code = null
      }

      const id = crypto.randomUUID()

      sql.push(insert('public.forge_sanitation_zones', { id, organization_id: org, location_id: location, ...zone }))
      if (zone.code && !zone.archived_at) zoneCodes.add(key)
      added('zones', row, 'forge_sanitation_zones', id, location)
    }

    // Areas (1.0's sanitation locations): rooms, lines, bins.
    for (const row of source.sanAreas) {
      if (before('locations', row, 'forge_sanitation_areas')) continue
      const zone = copiedId('zones', row.zone_id, 'forge_sanitation_zones')
      const location = (row.site_id && siteLocation.get(row.site_id)) || locationOf(zone)

      if (!location) {
        skip('locations', row, row.site_id ? "its site isn't in 2.0" : 'it has no site or zone that says where it is')
        continue
      }

      if (zone && !sameLocation(zone, location)) problem('sanitation', S('locations'), row.id, "Its zone is at another 2.0 location; it is copied without a zone.")
      const id = crypto.randomUUID()

      sql.push(insert('public.forge_sanitation_areas', { id, organization_id: org, location_id: location, zone_id: sameLocation(zone, location), ...map.mapSanitationArea(row), created_by: actor(row.created_by_user_id) }))
      added('locations', row, 'forge_sanitation_areas', id, location)
      newLinks[newLinks.length - 1].snapshot = map.sanitationLabelSnapshot(row)
    }

    // Checklists: the company's own are copied; 1.0's built-in ones are 2.0's built-ins of the same code.
    const builtinByCode = new Map(target.sanTemplates.filter(row => !row.organization_id).map(row => [map.text(row.code).toLowerCase(), row.id]))
    const templateCodes = new Set(target.sanTemplates.filter(row => row.organization_id && !row.archived_at && row.code).map(row => map.text(row.code).toLowerCase()))
    const templateRows = new Map([...source.sanBuiltinTemplates, ...source.sanTemplates].map(row => [String(row.id), row]))

    for (const row of source.sanTemplates) {
      if (before('templates', row, 'forge_sanitation_templates')) continue
      const mapped = map.mapSanitationTemplate(row)

      if (!mapped) {
        skip('templates', row, 'its checklist has no questions')
        continue
      }

      const template = mapped.template
      const code = map.text(template.code).toLowerCase()

      if (code && !template.archived_at && templateCodes.has(code)) {
        problem('sanitation', S('templates'), row.id, `2.0 already has a checklist with code ${template.code}; it is copied without a code.`)
        template.code = null
      } else if (code && !template.archived_at) templateCodes.add(code)

      const id = crypto.randomUUID()

      sql.push(insert('public.forge_sanitation_templates', { id, organization_id: org, ...template, sections: raw(`${lit(JSON.stringify(template.sections))}::jsonb`), created_by: actor(row.created_by_user_id) }))
      added('templates', row, 'forge_sanitation_templates', id, null)
    }

    const templateFor = row => {
      const source1x = templateRows.get(String(row.template_id))

      if (!source1x) return { id: null, source: null }

      return { id: source1x.tenant_id ? copiedId('templates', source1x.id, 'forge_sanitation_templates') : builtinByCode.get(map.text(source1x.code).toLowerCase()) || null, source: source1x }
    }

    // Inspections, with their answers, photos and signature.
    for (const row of source.sanInspections) {
      if (before('inspections', row, 'forge_sanitation_inspections')) continue
      const { location: placeLocation, area } = place(row)
      const zone = copiedId('zones', row.zone_id, 'forge_sanitation_zones')
      const location = placeLocation || locationOf(zone)

      if (!location) {
        skip('inspections', row, "its area and site aren't in 2.0")
        continue
      }

      const template = templateFor(row)
      const checklist = map.sanitationSections(template.source?.template_json ?? [])
      const answers = map.sanitationResponses(row.responses_json, checklist.sections, checklist.ids)
      const category = template.source ? map.sanitationTemplateCategory(template.source.category) : 'general'
      const fields = map.mapSanitationInspection(row, answers.sections, answers.responses, category === 'preop')
      const id = crypto.randomUUID()
      const signer = userName.get(String(row.inspector_user_id)) || personName.get(String(row.inspector_personnel_id)) || ''

      if (row.template_id && !template.id) problem('sanitation', S('inspections'), row.id, "Its checklist isn't in 2.0; the inspection keeps the questions it was done with.")
      if (!answers.sections.length) {
        skip('inspections', row, 'it has no checklist and no answers')
        continue
      }

      for (const [question, values] of Object.entries(answers.photos)) {
        const photos = photosOf('inspections', row, values, 'sanitation_inspection', id, 'Inspection photo from Forge 1.0', 10)

        if (photos.length) answers.responses[question].photos = photos
      }

      sql.push(
        insert('public.forge_sanitation_inspections', {
          id,
          organization_id: org,
          inspection_number: sanNumber('insp', 'inspections', row, row.inspection_number, 'SAN'),
          location_id: location,
          area_id: area,
          zone_id: sameLocation(zone || copiedId('zones', source.sanAreas.find(item => item.id === row.location_id)?.zone_id, 'forge_sanitation_zones'), location),
          template_id: template.id,
          template_name: (map.text(template.source?.name) || fields.title).slice(0, 200),
          template_version: Math.max(1, Number(row.template_version) || Number(template.source?.version_number) || 1),
          category,
          sections: raw(`${lit(JSON.stringify(answers.sections))}::jsonb`),
          is_preop: category === 'preop',
          ...fields,
          responses: raw(`${lit(JSON.stringify(answers.responses))}::jsonb`),
          inspector_user_id: actor(row.inspector_user_id),
          signature: fields.status === 'completed' ? raw(`${lit(JSON.stringify({ ...map.sanitationSignature(row.signatures_json, signer, fields.completed_at), user_id: null }))}::jsonb`) : null
        })
      )
      added('inspections', row, 'forge_sanitation_inspections', id, location)
    }

    // Dust measurements (oldest first, so a re-measurement finds the one it re-measures).
    for (const row of source.sanDust) {
      if (before('dust_measurements', row, 'forge_sanitation_dust')) continue
      const inspection = copiedId('inspections', row.inspection_id, 'forge_sanitation_inspections')
      const fromPlace = place(row)
      const location = fromPlace.location || locationOf(inspection)

      if (!location) {
        skip('dust_measurements', row, "its area, inspection and site aren't in 2.0")
        continue
      }

      const mapped = map.mapSanitationDust(row, profiled.get(location) || 0.125)

      if (mapped.error) {
        skip('dust_measurements', row, mapped.error)
        continue
      }

      for (const note of mapped.notes) problem('sanitation', S('dust_measurements'), row.id, note)
      const id = crypto.randomUUID()

      sql.push(
        insert('public.forge_sanitation_dust', {
          id,
          organization_id: org,
          measurement_number: sanNumber('dust', 'dust_measurements', row, row.measurement_number, 'DUST'),
          location_id: location,
          area_id: fromPlace.area,
          inspection_id: sameLocation(inspection, location),
          ...mapped.dust,
          photos: textArray(photosOf('dust_measurements', row, map.jsonList(row.photos_json), 'sanitation_dust', id, 'Dust photo from Forge 1.0', 10)),
          remeasurement_of_id: copiedId('dust_measurements', row.remeasurement_of_id, 'forge_sanitation_dust')
        })
      )
      added('dust_measurements', row, 'forge_sanitation_dust', id, location)
    }

    // Findings, with their corrective action and the dust measurement that raised them.
    for (const row of source.sanFindings) {
      if (before('findings', row, 'forge_sanitation_findings')) continue
      const inspection = copiedId('inspections', row.inspection_id, 'forge_sanitation_inspections')
      const zone = copiedId('zones', row.zone_id, 'forge_sanitation_zones')
      const fromPlace = place(row)
      const location = fromPlace.location || locationOf(inspection) || locationOf(zone)

      if (!location) {
        skip('findings', row, "its area, inspection and site aren't in 2.0")
        continue
      }

      const dustRow = source.sanDust.find(item => item.finding_id === row.id)
      const dust = dustRow ? sameLocation(copiedId('dust_measurements', dustRow.id, 'forge_sanitation_dust'), location) : null
      const capa = row.corrective_action_id ? capaIds.get(row.corrective_action_id) || null : null
      const fields = map.mapSanitationFinding(row)
      const id = crypto.randomUUID()

      if (row.corrective_action_id && !capa) problem('sanitation', S('findings'), row.id, "Its corrective action isn't in 2.0; the finding is copied without it.")
      sql.push(
        insert('public.forge_sanitation_findings', {
          id,
          organization_id: org,
          finding_number: sanNumber('fnd', 'findings', row, row.finding_number, 'FND'),
          location_id: location,
          area_id: fromPlace.area,
          zone_id: sameLocation(zone, location),
          inspection_id: sameLocation(inspection, location),
          dust_id: dust,
          ...fields,
          regulation_refs: textArray(fields.regulation_refs),
          photos: textArray(photosOf('findings', row, map.jsonList(row.photos_json), 'sanitation_finding', id, 'Finding photo from Forge 1.0', 20)),
          capa_id: capa,
          reported_by: actor(row.reported_by_user_id)
        })
      )
      // The measurement points back at the finding it raised (2.0 lets only that change on a measurement).
      if (dust) sql.push(`update public.forge_sanitation_dust set finding_id = ${lit(id)} where id = ${lit(dust)} and finding_id is null;`)
      added('findings', row, 'forge_sanitation_findings', id, location)
    }

    // Approved chemicals: each must be in the company's 2.0 chemical inventory (by product name) first.
    const sanChemicalFor = new Map(target.sanChemicals.map(row => [row.chemical_id, row.id]))

    for (const row of source.sanChemicals) {
      if (before('chemicals', row, 'forge_sanitation_chemicals')) continue
      const chemical = map.matchSanitationChemical(row, target.chemicals)

      if (!chemical) {
        skip('chemicals', row, `"${map.text(row.name)}" isn't one product in 2.0's chemical inventory; add it there (with its SDS), then copy again`)
        continue
      }

      const fields = map.mapSanitationChemical(row)

      if (sanChemicalFor.has(chemical) && !fields.archived_at) {
        problem('sanitation', S('chemicals'), row.id, `2.0 already approves "${map.text(row.name)}" for sanitation; the 1.0 entry is matched to it.`)
        added('chemicals', row, 'forge_sanitation_chemicals', sanChemicalFor.get(chemical), null)
        continue
      }

      const restricted = map.jsonList(row.restricted_areas).map(value => copiedId('locations', map.text(value), 'forge_sanitation_areas')).filter(Boolean)
      const id = crypto.randomUUID()

      sql.push(insert('public.forge_sanitation_chemicals', { id, organization_id: org, chemical_id: chemical, ...fields, restricted_area_ids: uuidArray(restricted), created_by: actor(row.created_by_user_id) }))
      if (!fields.archived_at) sanChemicalFor.set(chemical, id)
      added('chemicals', row, 'forge_sanitation_chemicals', id, null)
    }

    const chemicalByName = new Map(source.sanChemicals.map(row => [map.text(row.name).toLowerCase(), row.id]))
    const chemicalIds = value =>
      [
        ...new Set(
          map
            .jsonList(value)
            .map(item => {
              const key = typeof item === 'string' ? item : map.text(map.record(item)?.id || map.record(item)?.chemicalId || map.record(item)?.name)

              return copiedId('chemicals', UUID.test(key) ? key : chemicalByName.get(key.toLowerCase()), 'forge_sanitation_chemicals')
            })
            .filter(Boolean)
        )
      ].slice(0, 20)

    const asset = id => (id ? existing('industrial_equipment', id, 'forge_assets') : null)

    // The master sanitation schedule.
    for (const row of source.sanSchedules) {
      if (before('master_schedule', row, 'forge_sanitation_schedules')) continue
      const zone = copiedId('zones', row.zone_id, 'forge_sanitation_zones')
      const fromPlace = place(row)
      const location = fromPlace.location || locationOf(zone)

      if (!location) {
        skip('master_schedule', row, "its area, zone and site aren't in 2.0")
        continue
      }

      const mapped = map.mapSanitationSchedule(row)
      const id = crypto.randomUUID()

      for (const note of mapped.notes) problem('sanitation', S('master_schedule'), row.id, note)
      if (row.equipment_id && !asset(row.equipment_id)) problem('sanitation', S('master_schedule'), row.id, "Its equipment isn't in 2.0; the schedule is copied without it.")
      sql.push(
        insert('public.forge_sanitation_schedules', {
          id,
          organization_id: org,
          location_id: location,
          zone_id: sameLocation(zone, location),
          area_id: fromPlace.area,
          asset_id: asset(row.equipment_id),
          ...mapped.schedule,
          ppe: textArray(mapped.schedule.ppe),
          tools: textArray(mapped.schedule.tools),
          chemical_ids: uuidArray(chemicalIds(row.chemicals_required)),
          assigned_personnel_id: (row.assigned_personnel_id && personnelIds.get(row.assigned_personnel_id)) || null,
          created_by: actor(row.created_by_user_id)
        })
      )
      added('master_schedule', row, 'forge_sanitation_schedules', id, location)
    }

    // Cleaning tasks, with their before and after photos and the cleaner's signature.
    const scheduleRows = new Map(source.sanSchedules.map(row => [row.id, row]))

    for (const row of source.sanTasks) {
      if (before('cleaning_tasks', row, 'forge_sanitation_tasks')) continue
      const plan = scheduleRows.get(row.master_schedule_id) || {}
      const schedule = copiedId('master_schedule', row.master_schedule_id, 'forge_sanitation_schedules')
      const fromPlace = place({ ...plan, ...Object.fromEntries(Object.entries(row).filter(([, value]) => value != null)) })
      const location = locationOf(schedule) || fromPlace.location

      if (!location) {
        skip('cleaning_tasks', row, "its schedule, area and site aren't in 2.0")
        continue
      }

      const cleaner = userName.get(String(row.assigned_user_id)) || personName.get(String(row.assigned_personnel_id)) || ''
      const fields = map.mapSanitationTask(row, cleaner)
      const id = crypto.randomUUID()
      const mapped = plan.id ? map.mapSanitationSchedule(plan).schedule : null

      sql.push(
        insert('public.forge_sanitation_tasks', {
          id,
          organization_id: org,
          task_number: sanNumber('task', 'cleaning_tasks', row, row.task_number, 'CLN'),
          schedule_id: schedule,
          location_id: location,
          zone_id: sameLocation(copiedId('zones', row.zone_id || plan.zone_id, 'forge_sanitation_zones'), location),
          area_id: sameLocation(fromPlace.area, location),
          asset_id: asset(row.equipment_id || plan.equipment_id),
          procedure: mapped?.procedure || null,
          food_contact: mapped?.food_contact || false,
          verification_method: mapped?.verification_method || 'visual',
          ...fields,
          chemicals_used: raw(`${lit(JSON.stringify(fields.chemicals_used))}::jsonb`),
          signature: fields.signature ? raw(`${lit(JSON.stringify({ ...fields.signature, user_id: null }))}::jsonb`) : null,
          assigned_personnel_id: (row.assigned_personnel_id && personnelIds.get(row.assigned_personnel_id)) || null,
          started_by: fields.started_at ? actor(row.assigned_user_id) : null,
          completed_by: fields.completed_at ? actor(row.assigned_user_id) : null,
          before_photos: textArray(photosOf('cleaning_tasks', row, map.jsonList(row.before_photos_json), 'sanitation_task', id, 'Before photo from Forge 1.0', 10)),
          after_photos: textArray(photosOf('cleaning_tasks', row, map.jsonList(row.after_photos_json), 'sanitation_task', id, 'After photo from Forge 1.0', 10))
        })
      )
      added('cleaning_tasks', row, 'forge_sanitation_tasks', id, location)
    }

    // Verifications of cleaning (2.0 verifies cleaning tasks; one 1.0 made on an inspection or finding isn't copied).
    for (const row of source.sanVerifications) {
      if (before('verifications', row, 'forge_sanitation_verifications')) continue
      const task = copiedId('cleaning_tasks', row.cleaning_task_id, 'forge_sanitation_tasks')

      if (!task) {
        skip('verifications', row, row.cleaning_task_id ? "its cleaning task isn't in 2.0" : "it isn't on a cleaning task (2.0 verifies cleaning tasks; inspections and findings keep their own record)")
        continue
      }

      const verifier = userName.get(String(row.verified_by_user_id)) || personName.get(String(row.verified_by_personnel_id)) || ''
      const mapped = map.mapSanitationVerification(row, verifier)
      const location = locationOf(task)
      const id = crypto.randomUUID()

      for (const note of mapped.notes) problem('sanitation', S('verifications'), row.id, note)
      sql.push(
        insert('public.forge_sanitation_verifications', {
          id,
          organization_id: org,
          task_id: task,
          location_id: location,
          ...mapped.verification,
          signature: raw(`${lit(JSON.stringify({ ...mapped.verification.signature, user_id: null }))}::jsonb`),
          photos: textArray(photosOf('verifications', row, map.jsonList(row.photos_json), 'sanitation_task', task, 'Verification photo from Forge 1.0', 10)),
          finding_id: copiedId('findings', row.finding_id, 'forge_sanitation_findings'),
          verified_by: actor(row.verified_by_user_id)
        })
      )
      added('verifications', row, 'forge_sanitation_verifications', id, location)
    }

    // Spills.
    for (const row of source.sanSpills) {
      if (before('spills', row, 'forge_sanitation_spills')) continue
      const fromPlace = place(row)

      if (!fromPlace.location) {
        skip('spills', row, "its area and site aren't in 2.0")
        continue
      }

      const fields = map.mapSanitationSpill(row)
      const id = crypto.randomUUID()
      const reporter = actor(row.reported_by_user_id)

      if (row.corrective_action_id) problem('sanitation', S('spills'), row.id, '1.0 linked a corrective action to it; 2.0 links corrective actions to findings, so that link is not copied.')
      sql.push(
        insert('public.forge_sanitation_spills', {
          id,
          organization_id: org,
          spill_number: sanNumber('spill', 'spills', row, row.spill_number, 'SPL'),
          location_id: fromPlace.location,
          area_id: fromPlace.area,
          ...fields,
          photos: textArray(photosOf('spills', row, map.jsonList(row.photos_json), 'sanitation_spill', id, 'Spill photo from Forge 1.0', 10)),
          reported_by: reporter
        })
      )
      added('spills', row, 'forge_sanitation_spills', id, fromPlace.location)
    }

    // Pest devices, then their checks (1.0's pest findings).
    for (const row of source.sanPestDevices) {
      if (before('pest_devices', row, 'forge_sanitation_pest_devices')) continue
      const zone = copiedId('zones', row.zone_id, 'forge_sanitation_zones')
      const fromPlace = place(row)
      const location = fromPlace.location || locationOf(zone)

      if (!location) {
        skip('pest_devices', row, "its area, zone and site aren't in 2.0")
        continue
      }

      const fields = map.mapSanitationPestDevice(row)
      const id = crypto.randomUUID()

      if (!fields.device_number) {
        skip('pest_devices', row, 'it has no device number')
        continue
      }

      fields.device_number = sanNumber('device', 'pest_devices', row, fields.device_number, 'PD').slice(0, 40)
      sql.push(insert('public.forge_sanitation_pest_devices', { id, organization_id: org, location_id: location, zone_id: sameLocation(zone, location), area_id: fromPlace.area, ...fields, created_by: actor(row.created_by_user_id) }))
      added('pest_devices', row, 'forge_sanitation_pest_devices', id, location)
      newLinks[newLinks.length - 1].snapshot = map.sanitationLabelSnapshot(row)
    }

    for (const row of source.sanPestChecks) {
      if (before('pest_findings', row, 'forge_sanitation_pest_checks')) continue
      const device = copiedId('pest_devices', row.device_id, 'forge_sanitation_pest_devices')
      const fromPlace = place(row)
      const location = locationOf(device) || fromPlace.location

      if (!location) {
        skip('pest_findings', row, "its device, area and site aren't in 2.0")
        continue
      }

      const id = crypto.randomUUID()

      sql.push(
        insert('public.forge_sanitation_pest_checks', {
          id,
          organization_id: org,
          device_id: device,
          location_id: location,
          area_id: sameLocation(fromPlace.area, location),
          ...map.mapSanitationPestCheck(row),
          photos: textArray(photosOf('pest_findings', row, map.jsonList(row.photos_json), 'sanitation_pest_check', id, 'Pest photo from Forge 1.0', 10)),
          recorded_by: actor(row.reported_by_user_id)
        })
      )
      added('pest_findings', row, 'forge_sanitation_pest_checks', id, location)
    }

    // Environmental samples.
    for (const row of source.sanSamples) {
      if (before('environmental_samples', row, 'forge_sanitation_samples')) continue
      const zone = copiedId('zones', row.zone_id, 'forge_sanitation_zones')
      const fromPlace = place(row)
      const location = fromPlace.location || locationOf(zone)

      if (!location) {
        skip('environmental_samples', row, "its area, zone and site aren't in 2.0")
        continue
      }

      const fields = map.mapSanitationSample(row)
      const id = crypto.randomUUID()

      sql.push(
        insert('public.forge_sanitation_samples', {
          id,
          organization_id: org,
          sample_number: sanNumber('sample', 'environmental_samples', row, row.sample_number, 'EM'),
          location_id: location,
          zone_id: sameLocation(zone, location),
          area_id: fromPlace.area,
          ...fields,
          collected_by: actor(row.collected_by_user_id),
          result_by: fields.result_at ? actor(row.collected_by_user_id) : null,
          photos: textArray(photosOf('environmental_samples', row, map.jsonList(row.attachments_json), 'sanitation_sample', id, 'Sample attachment from Forge 1.0', 10))
        })
      )
      added('environmental_samples', row, 'forge_sanitation_samples', id, location)
    }

    // Compressed-air cleaning requests.
    for (const row of source.sanAir) {
      if (before('compressed_air_requests', row, 'forge_sanitation_air_requests')) continue
      const fromPlace = place(row)
      const mapped = map.mapSanitationAirRequest(row)

      if (!fromPlace.location || mapped.error) {
        skip('compressed_air_requests', row, mapped.error || "its area and site aren't in 2.0")
        continue
      }

      const id = crypto.randomUUID()

      sql.push(
        insert('public.forge_sanitation_air_requests', {
          id,
          organization_id: org,
          request_number: sanNumber('air', 'compressed_air_requests', row, row.request_number, 'CAIR'),
          location_id: fromPlace.location,
          area_id: fromPlace.area,
          ...mapped.request,
          requested_by: actor(row.requested_by_user_id),
          decided_by: mapped.request.decided_at ? actor(row.approved_by_user_id) : null
        })
      )
      added('compressed_air_requests', row, 'forge_sanitation_air_requests', id, fromPlace.location)
    }

    // Concern reports (1.0 didn't number them: 2.0 numbers them as it does its own).
    for (const row of source.sanConcerns) {
      if (before('concern_reports', row, 'forge_sanitation_concerns')) continue
      const fromPlace = place(row)

      if (!fromPlace.location) {
        skip('concern_reports', row, "its area and site aren't in 2.0")
        continue
      }

      const finding = sameLocation(copiedId('findings', row.finding_id, 'forge_sanitation_findings'), fromPlace.location)
      const fields = map.mapSanitationConcern(row, !!finding)
      const id = crypto.randomUUID()

      sql.push(
        insert('public.forge_sanitation_concerns', {
          id,
          organization_id: org,
          concern_number: raw(`public.forge_sanitation_next_number(${lit(org)}, 'CON')`),
          location_id: fromPlace.location,
          area_id: fromPlace.area,
          ...fields,
          photos: textArray(photosOf('concern_reports', row, map.jsonList(row.photos_json), 'sanitation_concern', id, 'Concern photo from Forge 1.0', 10)),
          reported_by: actor(row.reported_by_user_id),
          finding_id: finding
        })
      )
      added('concern_reports', row, 'forge_sanitation_concerns', id, fromPlace.location)
    }

    // 2.0 numbers each kind per year (SAN-2025-000123): its counters move past the numbers copied.
    for (const counter of map.sanitationCounters(newNumbers).filter(item => SANITATION_NUMBER_KINDS.includes(item.kind))) {
      sql.push(
        `insert into public.forge_sanitation_counters (organization_id, kind, year, last_value) values (${lit(org)}, ${lit(counter.kind)}, ${counter.year}, ${counter.last})` +
          ' on conflict (organization_id, kind, year) do update set last_value = greatest(public.forge_sanitation_counters.last_value, excluded.last_value);'
      )
    }

  }

  // ---- scan: 1.0's DVIR stickers and sanitation labels ------------------------------------------------------------
  // They aren't 1.0 QR codes (qr_links): their token is on the vehicle, sanitation location or pest device itself. Each
  // becomes a 2.0 QR code on the copied record, with the token's hash, so 2.0's scan page finds it as it finds 1.0's
  // other stickers. After fleet and sanitation, whose copied records they point at. Copied records from an earlier run
  // get theirs too, and a sticker replaced or turned off in 1.0 since is brought up to date.
  {
    const hashBefore = new Map(target.qrCodes.map(row => [row.id, row.legacy_token_hash || null]))
    const rotated = new Set(target.qrCodes.filter(row => row.rotated === true).map(row => row.id))
    const dotRegulated = new Map(target.fleetVehicles.map(row => [row.id, row.dot_regulated === true]))
    const stickers = [
      ...source.fleetVehicles.map(row => {
        const name = map.cleanName(row.asset_number) || map.text(row.vin) || String(row.id)

        return {
          row,
          table: STICKER_SOURCE.vehicle,
          what: `The DVIR sticker of vehicle ${name}`,
          name: `DVIR: ${name}`,
          ...map.dvirStickerHash(row),
          type: 'vehicle',
          targetId: existing('industrial_fleet_vehicles', row.id, 'forge_fleet_vehicles'),
          // Anyone could file a DVIR from the sticker in 1.0. 2.0 always asks who the driver is.
          accessMode: 'employee_number',
          config: { reportIssue: true, history: true }
        }
      }),
      ...[
        [source.sanAreas, STICKER_SOURCE.area, 'sanitation_area', 'industrial_sanitation_locations', 'forge_sanitation_areas', row => map.mapSanitationArea(row).name, 'area'],
        [source.sanPestDevices, STICKER_SOURCE.device, 'pest_device', 'industrial_sanitation_pest_devices', 'forge_sanitation_pest_devices', row => `Pest device ${map.mapSanitationPestDevice(row).device_number || row.id}`, 'pest device']
      ].flatMap(([list, table, type, sourceTable, targetTable, nameOf, kind]) =>
        list.map(row => ({
          row,
          table,
          what: `The label of sanitation ${kind} "${nameOf(row)}"`,
          name: `Sanitation: ${nameOf(row)}`,
          ...map.sanitationLabelHash(row),
          type,
          targetId: existing(sourceTable, row.id, targetTable),
          // As in 1.0, and as 2.0's own sanitation stickers.
          accessMode: 'signed_in',
          config: { reportIssue: false, history: false }
        }))
      )
    ]
    let made = 0

    for (const sticker of stickers) {
      const { row, table, what, hash } = sticker
      const done = existing(table, row.id, 'forge_qr_codes')

      if (!hash && !sticker.problem && !done) continue
      counts.scan.source += 1
      if (sticker.problem) problem('scan', table, row.id, `${what} can't be used in 2.0: ${sticker.problem}. Print a new one from 2.0.`)

      if (done) {
        // One deleted in 2.0 is reported by verify.
        if (!hashBefore.has(done) || hashBefore.get(done) === hash) {
          counts.scan.copied += 1
          continue
        }

        // Replaced in 2.0, so its 1.0 sticker (maybe a lost one) must not work again.
        if (rotated.has(done)) {
          problem('scan', table, row.id, `${what} was replaced in 2.0, so the one from 1.0 no longer opens there.`)
          counts.scan.copied += 1
          continue
        }

        sql.push(`update public.forge_qr_codes set legacy_token_hash = ${lit(hash)}, updated_at = now() where id = ${lit(done)};`)
        problem('scan', table, row.id, `${what} was ${hash ? 'replaced' : 'turned off'} in 1.0 after it was copied: ${hash ? 'the new one opens in 2.0, and the old one no longer does' : 'it no longer opens in 2.0'}.`)
        counts.scan.toCopy += 1
        continue
      }

      if (!hash) {
        counts.scan.skipped += 1
        continue
      }

      if (!sticker.targetId) {
        problem('scan', table, row.id, `${what} not copied: ${sticker.type === 'vehicle' ? "its vehicle isn't copied (see the fleet notes)" : "what it's on isn't copied (see the sanitation notes)"}. It still works in 1.0.`, scanUnplaced === 'wait' ? { needs_decision: true } : {})
        counts.scan.skipped += 1
        continue
      }

      if (sticker.type === 'vehicle' && !(dotRegulated.has(sticker.targetId) ? dotRegulated.get(sticker.targetId) : map.asBool(row.dot_regulated) === true)) {
        problem('scan', table, row.id, `${what}: its vehicle isn't DOT-regulated in 2.0, which offers DVIRs only on those. Mark it DOT-regulated in 2.0 for its sticker to open the DVIR.`)
      }

      const id = crypto.randomUUID()

      sql.push(
        insert('public.forge_qr_codes', {
          id,
          organization_id: org,
          qr_number: nextQrNumber(),
          name: sticker.name.slice(0, 200),
          status: 'active',
          target_type: sticker.type,
          target_id: sticker.targetId,
          default_action: 'scan_menu',
          access_mode: sticker.accessMode,
          action_config: { ...sticker.config, markOutOfService: false, returnToService: false, lotoView: false },
          legacy_token_hash: hash
        })
      )
      link(table, row, 'forge_qr_codes', id, { untimed: true })
      // The record's own link keeps the 1.0 row. This one keeps neither the token nor its hash.
      newLinks[newLinks.length - 1].snapshot = { id: row.id }
      counts.scan.toCopy += 1
      made += 1
    }

    if (made) keepQrNumbers()
  }

  // ---- printing (port slice 32e): label media and templates, bridges, printers, groups, routing, supplies, history ----
  // 1.0's sites are 2.0's locations. Bridges stay paired (1.0 kept the plain SHA-256 of each bridge's token, as 2.0 does)
  // and come across offline until they reach 2.0. Printers come across offline and not ready: their bridge reports
  // them. A bridge or printer 2.0 already has (paired or reported in 2.0 first) is kept and linked. Print history is
  // copied as history: 2.0 never prints a copied job, and a job's label is read where 1.0 stored it.
  {
    const P = PRINT_SOURCE
    const anything = Object.keys(PRINT_SOURCE).some(key => source[key].length)
    const ids = {}
    const groupBy = (rows, key) => rows.reduce((all, row) => all.set(String(row[key]), [...(all.get(String(row[key])) || []), row]), new Map())
    const remember = (name, sourceId, id) => (ids[name] || (ids[name] = new Map())).set(String(sourceId), id)
    const copiedId = (name, table, sourceId, targetTable) => (sourceId ? ids[name]?.get(String(sourceId)) || existing(table, String(sourceId), targetTable) : null)
    const note = (table, id, message) => problem('printing', table, id, message)

    const skip = (table, row, message) => {
      note(table, row.id, `Not copied: ${message}.`)
      counts.printing.skipped += 1
    }

    // One 1.0 row: counted, and its 2.0 id when it was copied before.
    const before = (name, table, row, targetTable) => {
      counts.printing.source += 1
      const done = existing(table, row.id, targetTable)

      if (done) {
        counts.printing.copied += 1
        remember(name, row.id, done)
      }

      return done
    }

    const added = (name, table, row, targetTable, id, options) => {
      remember(name, row.id, id)
      link(table, row, targetTable, id, options)
      counts.printing.toCopy += 1
    }

    const who = id => (id ? userTarget.get(String(id)) || null : null)
    const actor = id => (who(id) ? raw(who(id)) : null)
    const locationOfSite = id => (id && siteLocation.get(id)) || null

    if (anything) sql.push("select set_config('forge.label_copy', 'on', true);")

    // Media profiles (label stock): one 2.0 already has by that name is kept and linked.
    const mediaByName = new Map(target.labelMedia.map(row => [row.name, row.id]))

    for (const row of source.printMedia) {
      if (before('media', P.printMedia, row, 'forge_label_media_profiles')) continue
      const mapped = map.mapPrintMedia(row)

      if (mapped.skip) {
        skip(P.printMedia, row, mapped.skip)
        continue
      }

      const same = mediaByName.get(mapped.media.name.toLowerCase())

      if (same) {
        note(P.printMedia, row.id, `2.0 already has media named "${mapped.media.name}"; that one is kept.`)
        added('media', P.printMedia, row, 'forge_label_media_profiles', same)
        continue
      }

      const id = crypto.randomUUID()

      sql.push(insert('public.forge_label_media_profiles', { id, organization_id: org, ...mapped.media, created_at: row.created_at, updated_at: row.updated_at }))
      mediaByName.set(mapped.media.name.toLowerCase(), id)
      added('media', P.printMedia, row, 'forge_label_media_profiles', id)
    }

    // Label templates, each with its versions and their fields. 2.0 keeps one published version and one draft.
    const codes = new Set(target.labelCodes)
    const versionsOf = groupBy(source.labelVersions, 'template_id')
    const fieldsOf = groupBy(source.labelFields, 'template_version_id')
    const versionTarget = new Map()

    for (const row of source.labelTemplates) {
      const versions = [...(versionsOf.get(String(row.id)) || [])].sort((a, b) => Number(a.version) - Number(b.version))

      if (before('templates', P.labelTemplates, row, 'forge_label_templates')) {
        for (const version of versions) {
          const done = existing(P.labelVersions, version.id, 'forge_label_template_versions')

          if (done) versionTarget.set(`${row.id}|${version.version}`, done)
          else note(P.labelVersions, version.id, `Not copied: version ${version.version} was made in 1.0 after its template was copied. Make it again in 2.0 if it's needed.`)
        }

        continue
      }

      const code = map.labelTemplateCode(row.code, row.id, codes)

      codes.add(code.code.toLowerCase())
      if (code.taken) note(P.labelTemplates, row.id, `Its code ${map.text(row.code)} is already used in 2.0; it is ${code.code} there.`)
      else if (code.changed) note(P.labelTemplates, row.id, `Its code ${map.text(row.code)} has characters 2.0 doesn't take in a code; it is ${code.code}.`)
      const id = crypto.randomUUID()

      sql.push(
        insert('public.forge_label_templates', {
          id,
          organization_id: org,
          code: code.code,
          name: map.cleanName(row.name).slice(0, 300) || code.code,
          category: map.cleanName(row.category).slice(0, 120) || 'Custom Labels',
          description: map.text(row.description).slice(0, 2000) || null,
          enabled: row.enabled !== false,
          created_at: row.created_at,
          updated_at: row.updated_at
        })
      )
      added('templates', P.labelTemplates, row, 'forge_label_templates', id)

      const kept = []

      for (const version of versions) {
        const mapped = Number.isInteger(Number(version.version)) && Number(version.version) > 0 ? map.mapLabelVersion(version, fieldsOf.get(String(version.id)) || []) : { skip: 'it has no version number' }

        if (mapped.skip) note(P.labelVersions, version.id, `Not copied: version ${version.version}: ${mapped.skip}.`)
        else kept.push({ row: version, mapped })
      }

      const statuses = map.labelVersionStatuses(kept.map(item => item.row))

      for (const { row: version, mapped } of kept) {
        const status = statuses.get(String(version.id))
        const was = map.text(version.status).toLowerCase()
        const versionId = crypto.randomUUID()

        for (const message of mapped.notes) note(P.labelVersions, version.id, message)
        if (status !== was) note(P.labelVersions, version.id, `Version ${version.version} was ${was || 'unmarked'} in 1.0; 2.0 keeps one published version and one draft, so it is ${status}.`)
        sql.push(
          insert('public.forge_label_template_versions', {
            id: versionId,
            organization_id: org,
            template_id: id,
            ...mapped.version,
            status,
            published_at: status === 'draft' ? null : version.updated_at || version.created_at,
            created_at: version.created_at,
            updated_at: version.updated_at
          })
        )
        link(P.labelVersions, version, 'forge_label_template_versions', versionId)
        versionTarget.set(`${row.id}|${version.version}`, versionId)
      }
    }

    // Bridges. A device paired to another 2.0 company isn't copied.
    const bridgeByDevice = new Map(target.printBridges.map(row => [row.device_id, row]))

    for (const row of source.printBridges) {
      if (before('bridges', P.printBridges, row, 'forge_printer_bridges')) continue
      const mapped = map.mapPrintBridge(row)

      if (mapped.skip) {
        skip(P.printBridges, row, mapped.skip)
        continue
      }

      const there = bridgeByDevice.get(mapped.bridge.device_id)

      if (there && there.organization_id !== org) {
        skip(P.printBridges, row, 'its computer is paired to another 2.0 company')
        continue
      }

      if (there) {
        note(P.printBridges, row.id, 'It is already paired in 2.0; that bridge is kept.')
        added('bridges', P.printBridges, row, 'forge_printer_bridges', there.id, { untimed: true })
        continue
      }

      for (const message of mapped.notes) note(P.printBridges, row.id, message)
      if (row.location_id && !locationOfSite(row.location_id)) note(P.printBridges, row.id, "Its site isn't in 2.0, so it has no location.")
      const id = crypto.randomUUID()

      sql.push(
        insert('public.forge_printer_bridges', {
          id,
          organization_id: org,
          location_id: locationOfSite(row.location_id),
          ...mapped.bridge,
          created_by: actor(row.registered_by),
          created_at: row.created_at,
          updated_at: row.updated_at
        })
      )
      bridgeByDevice.set(mapped.bridge.device_id, { id, organization_id: org })
      // A bridge's and printer's updated_at move with every check-in, so verify doesn't go by them.
      added('bridges', P.printBridges, row, 'forge_printer_bridges', id, { untimed: true })
    }

    // Printers, with their 1.0 printer profile (DPI, media, fallback printer).
    const profileOf = new Map(source.printerProfiles.map(row => [String(row.printer_id), row]))
    const onBridge = new Map(target.printers.filter(row => row.bridge_id).map(row => [`${row.bridge_id}|${row.device_identifier}`, row.id]))
    const onBluetooth = new Map(target.printers.filter(row => !row.bridge_id && !row.archived_at && row.bluetooth_saved_id).map(row => [row.bluetooth_saved_id, row.id]))
    const defaults = new Set(target.printers.filter(row => row.is_default && !row.archived_at).map(row => row.location_id || ''))
    const printerLocation = new Map(target.printers.map(row => [row.id, row.location_id]))
    const newPrinters = new Set()

    for (const row of source.printers) {
      if (before('printers', P.printers, row, 'forge_printers')) continue
      const profile = profileOf.get(String(row.id)) || null
      const mapped = map.mapPrinter(row, profile)
      const bridge = row.bridge_id ? copiedId('bridges', P.printBridges, row.bridge_id, 'forge_printer_bridges') : null

      if (row.bridge_id && !bridge) {
        skip(P.printers, row, "its bridge isn't in 2.0")
        continue
      }

      const same = bridge ? onBridge.get(`${bridge}|${mapped.printer.device_identifier}`) : mapped.bluetooth ? onBluetooth.get(mapped.printer.bluetooth_saved_id) : null

      if (same) {
        note(P.printers, row.id, '2.0 already has this printer; that one is kept.')
        if (profile) link(P.printerProfiles, profile, 'forge_printers', same, { untimed: true })
        added('printers', P.printers, row, 'forge_printers', same, { untimed: true })
        continue
      }

      for (const message of mapped.notes) note(P.printers, row.id, message)
      const location = locationOfSite(row.location_id)
      let isDefault = mapped.printer.is_default

      if (row.location_id && !location) note(P.printers, row.id, "Its site isn't in 2.0, so it has no location.")
      if (isDefault && defaults.has(location || '')) {
        isDefault = false
        note(P.printers, row.id, '2.0 already has a default printer there, which stays the default.')
      }

      if (isDefault) defaults.add(location || '')
      const media = profile?.default_media_id ? copiedId('media', P.printMedia, profile.default_media_id, 'forge_label_media_profiles') : null
      const id = crypto.randomUUID()

      sql.push(
        insert('public.forge_printers', {
          id,
          organization_id: org,
          bridge_id: bridge,
          location_id: location,
          media_profile_id: media,
          ...mapped.printer,
          is_default: isDefault,
          created_at: row.created_at,
          updated_at: row.updated_at
        })
      )
      if (bridge) onBridge.set(`${bridge}|${mapped.printer.device_identifier}`, id)
      else if (mapped.bluetooth && mapped.printer.bluetooth_saved_id) onBluetooth.set(mapped.printer.bluetooth_saved_id, id)
      printerLocation.set(id, location)
      newPrinters.add(id)
      if (profile) link(P.printerProfiles, profile, 'forge_printers', id, { untimed: true })
      added('printers', P.printers, row, 'forge_printers', id, { untimed: true })
    }

    // Fallback printers, once every printer is there.
    for (const profile of source.printerProfiles) {
      const printer = copiedId('printers', P.printers, profile.printer_id, 'forge_printers')

      if (!profile.fallback_printer_id || !newPrinters.has(printer)) continue
      const fallback = copiedId('printers', P.printers, profile.fallback_printer_id, 'forge_printers')

      if (fallback && fallback !== printer) sql.push(`update public.forge_printers set fallback_printer_id = ${lit(fallback)} where id = ${lit(printer)};`)
      else note(P.printers, profile.printer_id, "Its fallback printer isn't in 2.0, so it has none.")
    }

    // Printer groups, with their printers in the order 2.0 tries them.
    const membersOf = groupBy(source.printerGroupMembers, 'group_id')

    for (const row of source.printerGroups) {
      if (before('groups', P.printerGroups, row, 'forge_printer_groups')) continue
      const members = membersOf.get(String(row.id)) || []
      const printers = [...new Set(map.printerGroupOrder(members).map(id => copiedId('printers', P.printers, id, 'forge_printers')).filter(Boolean))]

      if (!printers.length) {
        skip(P.printerGroups, row, "none of its printers are in 2.0")
        continue
      }

      const strategy = map.printerGroupStrategyNote(row.strategy)

      if (strategy) note(P.printerGroups, row.id, strategy)
      if (printers.length < members.length) note(P.printerGroups, row.id, `${members.length - printers.length} of its printers aren't in 2.0, so the group has ${printers.length}.`)
      if (row.division_id) note(P.printerGroups, row.id, "Its department isn't kept: 2.0 places printer groups by location.")
      if (row.location_id && !locationOfSite(row.location_id)) note(P.printerGroups, row.id, "Its site isn't in 2.0, so it has no location.")
      const id = crypto.randomUUID()

      sql.push(
        insert('public.forge_printer_groups', {
          id,
          organization_id: org,
          name: map.cleanName(row.name).slice(0, 200) || 'Printer group',
          location_id: locationOfSite(row.location_id),
          enabled: row.enabled !== false,
          created_at: row.created_at,
          updated_at: row.updated_at
        })
      )
      sql.push(`insert into public.forge_printer_group_members (group_id, printer_id, position) values ${printers.map((printer, index) => `(${lit(id)}, ${lit(printer)}, ${index + 1})`).join(', ')};`)
      added('groups', P.printerGroups, row, 'forge_printer_groups', id)
    }

    // Routing rules. A rule whose site, department, printer or group isn't in 2.0 isn't copied: it would send labels
    // somewhere else, or apply more widely, than it did in 1.0.
    for (const row of source.printRules) {
      if (before('rules', P.printRules, row, 'forge_print_routing_rules')) continue
      const rule = map.mapPrintRoutingRule(row)
      const location = rule.siteId ? locationOfSite(rule.siteId) : null
      const division = rule.departmentId ? departmentDivision.get(rule.departmentId) || null : null
      const printer = rule.printerId ? copiedId('printers', P.printers, rule.printerId, 'forge_printers') : null
      const group = !printer && rule.groupId ? copiedId('groups', P.printerGroups, rule.groupId, 'forge_printer_groups') : null

      if (rule.siteId && !location) skip(P.printRules, row, "the site it applies to isn't in 2.0")
      else if (rule.departmentId && !division) skip(P.printRules, row, 'the department it applies to has no division in 2.0')
      else if (!printer && !group) skip(P.printRules, row, "the printer or group it sends labels to isn't in 2.0")
      else {
        if (division) note(P.printRules, row.id, "It applied to a 1.0 department; in 2.0 it applies to that department's division.")
        const id = crypto.randomUUID()

        sql.push(
          insert('public.forge_print_routing_rules', {
            id,
            organization_id: org,
            name: rule.name,
            priority: rule.priority,
            enabled: rule.enabled,
            location_id: location,
            division_id: division,
            source_module: rule.module,
            record_type: rule.recordType,
            printer_id: printer,
            group_id: group,
            created_by: actor(row.created_by),
            created_at: row.created_at,
            updated_at: row.updated_at
          })
        )
        added('rules', P.printRules, row, 'forge_print_routing_rules', id)
      }
    }

    // Supplies, at the level 1.0 last counted. 1.0 counted one with no printer against every printer's jobs.
    for (const row of source.printSupplies) {
      if (before('supplies', P.printSupplies, row, 'forge_print_supplies')) continue
      const mapped = map.mapPrintSupply(row)
      const printer = row.printer_id ? copiedId('printers', P.printers, row.printer_id, 'forge_printers') : null
      const people = mapped.alertUsers.map(who).filter(Boolean)

      for (const message of mapped.notes) note(P.printSupplies, row.id, message)
      if (row.printer_id && !printer) note(P.printSupplies, row.id, "Its printer isn't in 2.0, so it has none (it counts no labels until it is given one).")
      if (people.length < mapped.alertUsers.length) note(P.printSupplies, row.id, `${mapped.alertUsers.length - people.length} of the people it alerts aren't 2.0 users, so they aren't alerted.`)
      const id = crypto.randomUUID()

      sql.push(
        insert('public.forge_print_supplies', {
          id,
          organization_id: org,
          printer_id: printer,
          all_printers: !row.printer_id,
          ...mapped.supply,
          alert_user_ids: raw(people.length ? `array_remove(array[${people.join(', ')}]::uuid[], null)` : "'{}'::uuid[]"),
          created_at: row.created_at
        })
      )
      // Each print moves a supply's level (and updated_at) in 1.0, so verify doesn't go by it.
      added('supplies', P.printSupplies, row, 'forge_print_supplies', id, { untimed: true })
    }

    // Batches, then jobs (each with its events). A job keeps its place in its batch; 2.0 keeps 200 labels in a batch.
    const batchJobs = groupBy(source.printJobs.filter(row => row.batch_id), 'batch_id')
    const batchIndex = new Map([...batchJobs.values()].flatMap(list => list.map((row, index) => [String(row.id), index + 1])))

    for (const row of source.printBatches) {
      if (before('batches', P.printBatches, row, 'forge_print_batches')) continue
      const jobs = batchJobs.get(String(row.id)) || []
      const mapped = map.mapPrintBatch(row)
      const printer = copiedId('printers', P.printers, row.printer_id, 'forge_printers')
      const one = key => {
        const values = [...new Set(jobs.map(job => map.text(job[key]).slice(0, 64)))]

        return values.length === 1 && values[0] ? values[0] : null
      }

      const id = crypto.randomUUID()

      if (jobs.length > 200) note(P.printBatches, row.id, `It had ${jobs.length} labels; 2.0 keeps 200 in a batch, so the rest are copied on their own.`)
      sql.push(
        insert('public.forge_print_batches', {
          id,
          organization_id: org,
          printer_id: printer,
          location_id: printer ? printerLocation.get(printer) || null : null,
          name: mapped.name,
          source_module: one('module'),
          record_type: one('record_type'),
          copies_per_item: mapped.copies_per_item,
          stop_on_fail: mapped.stop_on_fail,
          // Its counts and status follow its jobs as they are copied.
          status: jobs.length ? 'QUEUED' : 'CANCELLED',
          requested_by: actor(row.requested_by),
          created_at: mapped.created_at,
          finished_at: mapped.finished_at
        })
      )
      added('batches', P.printBatches, row, 'forge_print_batches', id)
    }

    // The 2.0 record a job printed the label of, when it was copied (one 2.0 record per 1.0 id).
    const printTables = new Set(Object.values(PRINT_SOURCE))
    const recordOf = new Map()
    const twice = new Set()

    for (const row of [...target.links, ...newLinks]) {
      if (typeof row.target_id !== 'string' || printTables.has(row.source_table)) continue
      const key = String(row.source_id)

      if (recordOf.has(key) && recordOf.get(key) !== row.target_id) twice.add(key)
      else recordOf.set(key, row.target_id)
    }

    const templateRow = new Map(source.labelTemplates.map(row => [String(row.id), row]))
    const versionRow = new Map(source.labelVersions.map(row => [`${row.template_id}|${row.version}`, row]))
    const eventsOf = groupBy(source.printJobEvents, 'print_job_id')
    const unfinished = new Map()

    for (const row of source.printJobs) {
      if (before('jobs', P.printJobs, row, 'forge_print_jobs')) continue
      const mapped = map.mapPrintJob(row, { template: templateRow.get(String(row.template_id)), version: versionRow.get(`${row.template_id}|${row.template_version}`) })
      const printer = copiedId('printers', P.printers, row.printer_id, 'forge_printers')
      const batch = copiedId('batches', P.printBatches, row.batch_id, 'forge_print_batches')
      const index = batch ? batchIndex.get(String(row.id)) : null
      const record = row.record_id && !twice.has(String(row.record_id)) ? recordOf.get(String(row.record_id)) || null : null
      const id = crypto.randomUUID()

      if (mapped.unfinished) unfinished.set(mapped.unfinished, (unfinished.get(mapped.unfinished) || 0) + 1)
      sql.push(
        insert('public.forge_print_jobs', {
          id,
          organization_id: org,
          printer_id: printer,
          bridge_id: copiedId('bridges', P.printBridges, row.bridge_id, 'forge_printer_bridges'),
          location_id: printer ? printerLocation.get(printer) || null : null,
          template_id: copiedId('templates', P.labelTemplates, row.template_id, 'forge_label_templates'),
          template_version_id: versionTarget.get(`${row.template_id}|${row.template_version}`) || null,
          template_version: row.template_version ?? null,
          ...mapped.job,
          source_record_id: record,
          reprint_of_id: copiedId('jobs', P.printJobs, row.parent_job_id, 'forge_print_jobs'),
          requested_by: actor(row.requested_by),
          batch_id: index && index <= 200 ? batch : null,
          batch_index: index && index <= 200 ? index : null
        })
      )

      const events = (eventsOf.get(String(row.id)) || []).map(map.mapPrintJobEvent)

      if (events.length) {
        sql.push(
          'insert into public.forge_print_job_events (organization_id, job_id, event, status, message, source, metadata, created_at) values ' +
            events.map(event => `(${[org, id, event.event, event.status, event.message, event.source, event.metadata, event.created_at].map(lit).join(', ')})`).join(', ') +
            ';'
        )
      }

      added('jobs', P.printJobs, row, 'forge_print_jobs', id)
    }

    for (const [status, n] of unfinished) {
      note(P.printJobs, `status:${status}`, `${n} print job(s) were ${status.toLowerCase().replace(/_/g, ' ')} in 1.0, not finished: they are copied as expired, so 2.0 never prints them.`)
    }
  }

  // ---- 1.0's titled records (port slices 44 and 45), kept to read ---------------------------------------------------
  // They lack what 2.0's trucks, permits, chemicals and the rest need, so none becomes one. Only a location or person 1.0 linked is
  // linked in 2.0; one that was only typed stays as it was typed.
  // 1.0's starter library isn't the company's history: 2.0 would show it as compliance records for work nobody did.
  for (const [module, table] of Object.entries(RECORD_SOURCE)) {
    let starters = 0

    for (const row of source[`${module}Records`]) {
      const count = counts[module]

      const done = existing(table, row.id, 'forge_legacy_records')
      const mapped = map.mapSafetyRecord(row, timeZone)
      const filesOf = resourceId => copyPhotos({ module, resourceType: 'legacy_record', resourceId, sourceTable: table, row, files: mapped.files })

      count.source += 1
      if (done) {
        // Its files too, when it was copied before they were.
        if (!mapped.deleted) filesOf(done)
        count.copied += 1
        continue
      }
      const note = message => problem(module, table, row.id, `"${mapped.fields.title.slice(0, 80)}": ${message}`)

      if (mapped.deleted) {
        note('not copied: deleted in 1.0.')
        count.skipped += 1
        continue
      }
      if (map.isStarterRecord(row)) {
        starters += 1
        count.skipped += 1
        continue
      }
      const locationId = row.site_id ? siteLocation.get(row.site_id) || null : null
      const personnelId = row.personnel_id ? personnelIds.get(row.personnel_id) || null : null
      const id = crypto.randomUUID()

      if (row.site_id && !locationId) note("its 1.0 site isn't in 2.0; only people who see the whole company will see it.")
      if (row.personnel_id && !personnelId) note("the person it is about isn't in 2.0's Personnel.")
      for (const message of mapped.notes) note(message)
      sql.push(
        insert('public.forge_legacy_records', {
          id,
          organization_id: org,
          module,
          ...mapped.fields,
          location_id: locationId,
          personnel_id: personnelId,
          details: mapped.details,
          search_text: mapped.searchText
        })
      )
      link(table, map.safetyRecordSnapshot(row), 'forge_legacy_records', id)
      filesOf(id)
      count.toCopy += 1
    }
    if (starters) problem(module, table, null, `${starters} starter record(s) not copied: 1.0's job safety analysis library ("JSA Library Seed"), unchanged since and with no place or person on them, not the company's own records.`)
  }

  // ---- tasks (port slice 43): with their subtasks, checklist and history ---------------------------------------------
  // What was deleted in 1.0 isn't copied. Nobody is notified. A task on a calendar event or reminder copied before tasks
  // were is linked to it now; the calendar below links the rest.
  const taskIds = new Map()

  {
    const count = counts.tasks
    const note = (table, id, message) => problem('tasks', table, id, message)
    const actor = id => (id && userTarget.get(String(id)) ? raw(userTarget.get(String(id))) : null)
    const numbers = new Set(target.taskNumbers)
    const departments = new Map(source.departments.map(row => [row.id, row]))
    const items = [
      ...source.taskSubtasks.map(row => ({ row, kind: 'subtask', table: TASK_SOURCE.taskSubtasks })),
      ...source.taskChecklist.map(row => ({ row, kind: 'checklist', table: TASK_SOURCE.taskChecklist }))
    ]
    const itemTitles = new Map(items.map(({ row }) => [String(row.id), map.text(row.title)]))
    // Who last completed each task and ticked each item, from 1.0's history (oldest first).
    const completedBy = new Map()
    const tickedBy = new Map()
    const fresh = []
    let next = target.taskSequence
    let [acknowledged, deletedItems] = [0, 0]

    for (const row of source.taskActivity) {
      if (row.action === 'task.complete') completedBy.set(String(row.task_id), row)
      if (['subtask.done', 'checklist.done'].includes(row.action)) tickedBy.set(map.taskActivityItem(row), row)
    }

    for (const row of source.tasks) {
      const done = existing(TASK_SOURCE.tasks, row.id, 'forge_tasks')

      count.source += 1
      if (done) {
        taskIds.set(String(row.id), done)
        count.copied += 1
        continue
      }
      if (row.archived_at || map.text(row.status).toUpperCase() === 'ARCHIVED') {
        note(TASK_SOURCE.tasks, row.id, 'Not copied: deleted in 1.0.')
        count.skipped += 1
        continue
      }

      const payload = map.unwrapPayload(row.source_payload)
      const department = departments.get(row.department_id)
      const siteId = row.site_id || (UUID.test(map.text(payload.siteId)) ? map.text(payload.siteId) : null) || department?.site_id || null
      const assignee = row.assignee_personnel_id ? personnelIds.get(row.assignee_personnel_id) || null : null
      const division = divisionOf(payload.divisionName)
      const mapped = map.mapTask(row, { timeZone, assigneeCopied: Boolean(assignee), departmentName: map.cleanName(department?.name) || map.cleanName(payload.departmentName) || null, divisionCopied: Boolean(division) })
      const id = crypto.randomUUID()
      let number

      do {
        number = `TASK-${String(next).padStart(6, '0')}`
        next += 1
      } while (numbers.has(number))

      for (const message of mapped.notes) note(TASK_SOURCE.tasks, row.id, `${number}: ${message}`)
      if (mapped.acknowledged) acknowledged += 1
      sql.push(
        insert('public.forge_tasks', {
          id,
          organization_id: org,
          task_number: number,
          ...mapped.task,
          assigned_personnel_id: assignee,
          // The assignee's 2.0 login, as 2.0 sets it when a task is assigned ("my tasks" goes by it).
          assigned_user_id: assignee ? raw(`(select auth_user_id from public.forge_personnel where id = ${lit(assignee)})`) : null,
          location_id: siteId ? siteLocation.get(siteId) || null : null,
          division_id: division || (row.department_id && departmentDivision.get(row.department_id)) || null,
          completed_by: mapped.task.completed_at ? actor(completedBy.get(String(row.id))?.actor_user_id) : null,
          source_type: 'manual',
          created_by: actor(mapped.createdBy)
        }),
        insert('public.forge_task_activity', {
          organization_id: org,
          task_id: id,
          activity_type: 'created',
          message: `Copied from Forge 1.0 (status there: ${map.text(row.status) || 'none'}).`,
          metadata: { source_system: 'forge_1x', source_id: row.id }
        })
      )
      taskIds.set(String(row.id), id)
      fresh.push(row)
      link(TASK_SOURCE.tasks, row, 'forge_tasks', id)
      count.toCopy += 1
    }
    if (fresh.length) {
      sql.push(
        `insert into public.forge_task_sequences (organization_id, next_value) values (${lit(org)}, ${next})` +
          ' on conflict (organization_id) do update set next_value = greatest(public.forge_task_sequences.next_value, excluded.next_value);'
      )
    }

    for (const { row, kind, table } of items) {
      const taskId = taskIds.get(String(row.task_id))

      // What was on a deleted task goes with it.
      if (!taskId) continue
      count.source += 1
      if (existing(table, row.id, 'forge_task_items')) {
        count.copied += 1
        continue
      }
      if (row.archived_at || !map.text(row.title)) {
        deletedItems += 1
        count.skipped += 1
        continue
      }

      const id = crypto.randomUUID()
      const ticked = row.is_done ? tickedBy.get(String(row.id)) : null

      sql.push(
        insert('public.forge_task_items', {
          id,
          organization_id: org,
          task_id: taskId,
          kind,
          title: map.text(row.title),
          sort_order: Number(row.sort_order) || 0,
          done_at: row.is_done ? ticked?.created_at || row.updated_at : null,
          done_by: ticked ? actor(ticked.actor_user_id) : null,
          created_by: actor(row.created_by_user_id),
          created_at: row.created_at,
          updated_at: row.updated_at
        })
      )
      link(table, row, 'forge_task_items', id)
      count.toCopy += 1
    }

    for (const row of source.taskActivity) {
      const taskId = taskIds.get(String(row.task_id))

      if (!taskId) continue
      count.source += 1
      if (existing(TASK_SOURCE.taskActivity, row.id, 'forge_tasks.merged')) {
        count.copied += 1
        continue
      }
      sql.push(
        insert('public.forge_task_activity', {
          organization_id: org,
          task_id: taskId,
          ...map.mapTaskActivity(row, itemTitles.get(map.taskActivityItem(row)) || null),
          actor_user_id: actor(row.actor_user_id),
          metadata: { source_system: 'forge_1x', source_id: row.id }
        })
      )
      // History has no id of its own to link to: it is linked to its task.
      link(TASK_SOURCE.taskActivity, row, 'forge_tasks.merged', taskId, { untimed: true })
      count.toCopy += 1
    }

    // Calendar events and reminders copied before their task was.
    const isFresh = new Set(fresh.map(row => String(row.id)))
    const late = [
      [source.calEvents, 'industrial_calendar_events', 'forge_calendar_events'],
      [source.calReminders, 'industrial_reminders', 'forge_calendar_reminders']
    ].flatMap(([rows, table, targetTable]) => rows.filter(row => row.task_id && isFresh.has(String(row.task_id))).map(row => [targetTable, existing(table, row.id, targetTable), taskIds.get(String(row.task_id))]))

    if (late.some(([, id]) => id)) sql.push("select set_config('forge.calendar_workflow', 'on', true);")
    for (const [table, id, taskId] of late) if (id) sql.push(`update public.${table} set task_id = ${lit(taskId)} where id = ${lit(id)} and task_id is null;`)

    if (acknowledged) note(TASK_SOURCE.tasks, null, `${acknowledged} task(s) were acknowledged in 1.0 but not started: they are Open in 2.0, with who acknowledged them in their history.`)
    if (deletedItems) note(TASK_SOURCE.taskSubtasks, null, `${deletedItems} subtask(s) or checklist item(s) deleted in 1.0 aren't copied.`)
  }

  // ---- calendar (port slice 31): categories, events and reminders ---------------------------------------------------
  // A 1.0 site is a 2.0 location; an event with no site is the whole company's. Archived categories aren't copied (their
  // events keep going without one, as 2.0 does when a category is archived). A link to a task deleted in 1.0 is
  // reported. Reminders: see map.mapCalendarReminder.
  {
    const C = { categories: 'industrial_calendar_categories', events: 'industrial_calendar_events', reminders: 'industrial_reminders' }
    const now = new Date()
    const byName = new Map(target.calCategories.map(row => [map.nameKey(row.name), row.id]))
    const categoryIds = new Map()
    const eventIds = new Map()
    const eventTiming = new Map()
    const who = id => (id ? userTarget.get(String(id)) || null : null)
    const actor = id => (who(id) ? raw(who(id)) : null)

    if (source.calReminders.length) sql.push("select set_config('forge.calendar_workflow', 'on', true);")

    for (const row of source.calCategories) {
      counts.calendar.source += 1
      const done = existing(C.categories, row.id, 'forge_calendar_categories')

      if (done) {
        categoryIds.set(String(row.id), done)
        counts.calendar.copied += 1
        continue
      }

      const mapped = map.mapCalendarCategory(row)

      if (!mapped) {
        if (row.archived_at) problem('calendar', C.categories, row.id, `Not copied: "${map.text(row.name)}" was archived in 1.0; its events are copied without a category.`)
        else problem('calendar', C.categories, row.id, 'Not copied: it has no name.')
        counts.calendar.skipped += 1
        continue
      }

      for (const note of mapped.notes) problem('calendar', C.categories, row.id, note)
      const same = byName.get(map.nameKey(mapped.category.name))

      if (same) {
        problem('calendar', C.categories, row.id, `2.0 already has a category "${mapped.category.name}"; the 1.0 category is matched to it.`)
        categoryIds.set(String(row.id), same)
        link(C.categories, row, 'forge_calendar_categories', same)
        counts.calendar.toCopy += 1
        continue
      }

      const id = crypto.randomUUID()

      sql.push(insert('public.forge_calendar_categories', { id, organization_id: org, ...mapped.category }))
      byName.set(map.nameKey(mapped.category.name), id)
      categoryIds.set(String(row.id), id)
      link(C.categories, row, 'forge_calendar_categories', id)
      counts.calendar.toCopy += 1
    }

    for (const row of source.calEvents) {
      counts.calendar.source += 1
      const mapped = map.mapCalendarEvent(row, timeZone)

      if (!mapped.error) eventTiming.set(String(row.id), { ...mapped.event, cancelled: mapped.cancelled })
      const done = existing(C.events, row.id, 'forge_calendar_events')

      if (done) {
        eventIds.set(String(row.id), done)
        counts.calendar.copied += 1
        continue
      }

      const location = row.site_id ? siteLocation.get(row.site_id) || null : null

      if (mapped.error || (row.site_id && !location)) {
        problem('calendar', C.events, row.id, `Not copied: ${mapped.error || "its site wasn't copied"}.`)
        counts.calendar.skipped += 1
        continue
      }

      for (const note of mapped.notes) problem('calendar', C.events, row.id, `"${mapped.event.title}": ${note}`)
      const category = row.category_id ? categoryIds.get(String(row.category_id)) || null : null

      if (row.category_id && !category && !source.calCategories.some(item => String(item.id) === String(row.category_id) && item.archived_at)) {
        problem('calendar', C.events, row.id, `"${mapped.event.title}": its category isn't in 2.0; it is copied without one.`)
      }

      const task = row.task_id ? taskIds.get(String(row.task_id)) || null : null

      if (row.task_id && !task) problem('calendar', C.events, row.id, `"${mapped.event.title}": it was linked to a task that was deleted in 1.0; it is copied without the link.`)
      const id = crypto.randomUUID()
      const creator = actor(row.created_by_user_id)

      sql.push(
        insert('public.forge_calendar_events', {
          id,
          organization_id: org,
          location_id: location,
          category_id: category,
          task_id: task,
          ...mapped.event,
          created_by: creator,
          updated_by: creator,
          archived_by: null
        })
      )
      eventIds.set(String(row.id), id)
      link(C.events, row, 'forge_calendar_events', id)
      counts.calendar.toCopy += 1
    }

    for (const row of source.calReminders) {
      counts.calendar.source += 1
      if (existing(C.reminders, row.id, 'forge_calendar_reminders')) {
        counts.calendar.copied += 1
        continue
      }

      const skip = why => {
        problem('calendar', C.reminders, row.id, `Not copied: ${why}.`)
        counts.calendar.skipped += 1
      }

      const eventId = row.event_id ? eventIds.get(String(row.event_id)) || null : null

      if (row.event_id && !eventId) {
        skip("its event wasn't copied")
        continue
      }

      const mapped = map.mapCalendarReminder(row, { event: row.event_id ? eventTiming.get(String(row.event_id)) || null : null, timeZone, now, hasTask: Boolean(row.task_id) })

      if (mapped.error) {
        skip(mapped.error)
        continue
      }

      // The people to remind, as 2.0 users; anyone not copied is left out (the one who set it, when nobody is left).
      const listed = map.jsonList(row.recipient_user_ids).map(String)
      const people = [...new Set(listed.map(who).filter(Boolean))]

      if (listed.length > people.length) problem('calendar', C.reminders, row.id, `${listed.length - people.length} of the people it reminds weren't copied; it reminds the rest.`)
      if (!people.length && who(row.created_by_user_id)) people.push(who(row.created_by_user_id))
      if (!people.length) {
        skip('nobody it reminds was copied')
        continue
      }

      for (const note of mapped.notes) problem('calendar', C.reminders, row.id, note)
      const task = row.task_id ? taskIds.get(String(row.task_id)) || null : null

      if (row.task_id && !task) problem('calendar', C.reminders, row.id, 'It was about a task that was deleted in 1.0; it is copied with its title.')
      const id = crypto.randomUUID()

      sql.push(
        insert('public.forge_calendar_reminders', {
          id,
          organization_id: org,
          event_id: eventId,
          task_id: task,
          ...mapped.reminder,
          // One with no title of its own goes by its task's.
          ...(task && !map.text(row.title) ? { title: null } : {}),
          recipient_user_ids: raw(`array[${people.slice(0, 50).join(', ')}]::uuid[]`),
          created_by: actor(row.created_by_user_id)
        })
      )
      link(C.reminders, row, 'forge_calendar_reminders', id)
      counts.calendar.toCopy += 1
    }
  }

  // ---- workers' comp (port slice 34): carriers, cases, work status, restrictions, visits, weekly notes, forms ----------
  // Every 1.0 case is copied, archived ones as archived; what was deleted inside a case isn't. Notes here never repeat
  // what a claim, visit or form says (the report is read by people without medical access), and the links of visits
  // and signed forms keep only their ids. See map.mapWcCase and the mappers after it.
  {
    const W = WORKERS_COMP_SOURCE
    const count = counts.workers_comp
    const note = (table, row, message, extra) => problem('workers_comp', table, row.id, message, extra)
    const skip = (table, row, message, extra) => {
      note(table, row, `Not copied: ${message}`, extra)
      count.skipped += 1
    }
    const actor = id => (id && userTarget.get(String(id)) ? raw(userTarget.get(String(id))) : null)
    const textArray = values => raw(`array[${values.map(lit).join(', ')}]::text[]`)
    /** Counts a child row; true when there is nothing more to do with it (copied before, or deleted in 1.0). */
    const settledRow = (table, row, targetTable) => {
      count.source += 1
      if (existing(table, row.id, targetTable)) {
        count.copied += 1

        return true
      }

      if (row.archived_at) skip(table, row, 'deleted in 1.0.')

      return Boolean(row.archived_at)
    }
    const linkBare = (table, row, targetTable, id) => {
      link(table, row, targetTable, id)
      newLinks[newLinks.length - 1].snapshot = { id: row.id, case_id: row.case_id, left_out: 'Medical and signed content is only in the 2.0 record.' }
    }

    // Lets the copy add to cases that are archived already (the case's guards).
    if (source.wcCases.length) sql.push("select set_config('forge.workers_comp_workflow', 'on', true);")

    // Carriers, matched by name to 2.0's. An active one wins over an inactive one of the same name.
    const carrierByName = new Map()
    const carrierIds = new Map()

    for (const row of [...target.wcCarriers].sort((a, b) => Number(a.is_active) - Number(b.is_active))) carrierByName.set(map.nameKey(row.name), row.id)

    const addCarrier = fields => {
      const id = crypto.randomUUID()

      sql.push(insert('public.forge_wc_carriers', { id, organization_id: org, ...fields }))
      carrierByName.set(map.nameKey(fields.name), id)

      return id
    }

    for (const row of [...source.wcCarriers].sort((a, b) => Number(Boolean(a.archived_at)) - Number(Boolean(b.archived_at)))) {
      count.source += 1
      const done = existing(W.wcCarriers, row.id, 'forge_wc_carriers')

      if (done) {
        carrierIds.set(String(row.id), done)
        count.copied += 1
        continue
      }

      const carrier = map.mapWcCarrier(row)

      if (!carrier) {
        skip(W.wcCarriers, row, 'it has no name.')
        continue
      }

      const same = carrierByName.get(map.nameKey(carrier.name))

      if (same) note(W.wcCarriers, row, `There is already a carrier "${carrier.name}" in 2.0; the 1.0 one is matched to it.`)
      const id = same || addCarrier(carrier)

      carrierIds.set(String(row.id), id)
      link(W.wcCarriers, row, 'forge_wc_carriers', id)
      count.toCopy += 1
    }

    // Cases. The live ones go first: 2.0 keeps one live case for a person and injury date, and one case per OSHA case.
    const copiedCases = new Map(target.wcCases.map(row => [row.id, row]))
    const caseIds = new Map()
    const livePairs = new Set(target.wcCases.filter(row => row.status !== 'archived' && row.personnel_id).map(row => `${row.personnel_id}|${row.injury_date}`))
    const oshaTaken = new Set(target.wcCases.map(row => row.osha_case_id).filter(Boolean))
    const numbers = new Set(target.wcCases.map(row => map.text(row.case_number).toLowerCase()))
    const counters = map.wcCaseCounters([...target.wcCases, ...source.wcCases].map(row => row.case_number))
    const countersTouched = new Set()

    for (const row of target.wcSequences) counters.set(row.case_year, Math.max(counters.get(row.case_year) || 0, Number(row.next_value) - 1))
    const oshaRows = new Map(source.oshaCases.map(row => [String(row.id), row]))
    const oshaByCase = new Map(source.oshaCases.filter(row => !row.archived_at).map(row => [map.text(map.unwrapPayload(row.source_payload).workersCompCaseId), row]))
    const locationName = new Map(source.sites.map(site => [siteLocation.get(site.id), map.cleanName(site.name)]))
    const periodsByCase = new Map()

    for (const row of source.wcPeriods) periodsByCase.set(String(row.case_id), [...(periodsByCase.get(String(row.case_id)) || []), row])
    const isRecordable = row => map.asBool(map.unwrapPayload(row.source_payload).oshaRecordable) === true
    const isArchived = row => Boolean(row.archived_at) || map.text(row.status).toUpperCase() === 'ARCHIVED'
    const isClosed = row => map.text(row.status).toUpperCase() === 'CLOSED'
    const caseRows = [...source.wcCases].sort(
      (a, b) =>
        Number(isArchived(a)) - Number(isArchived(b)) ||
        Number(isRecordable(b)) - Number(isRecordable(a)) ||
        Number(isClosed(a)) - Number(isClosed(b)) ||
        String(a.created_at).localeCompare(String(b.created_at)) ||
        String(a.id).localeCompare(String(b.id))
    )

    for (const row of caseRows) {
      count.source += 1
      const done = existing(W.wcCases, row.id, 'forge_wc_cases')

      if (done) {
        const copied = copiedCases.get(done)

        if (copied) caseIds.set(String(row.id), { id: done, injuryDate: copied.injury_date, isNew: false })
        count.copied += 1
        continue
      }

      const payload = map.unwrapPayload(row.source_payload)
      const linkedOsha = oshaRows.get(map.text(payload.oshaCaseId)) || oshaByCase.get(String(row.id)) || null
      const oshaIncident = linkedOsha ? incidentOf(map.unwrapPayload(linkedOsha.source_payload)) : null
      const sourceIncident = [row.incident_id, row.incident_id ? null : oshaIncident].map(map.text).find(id => id && incidentIds.get(id)) || null
      const incidentId = sourceIncident ? incidentIds.get(sourceIncident) : null
      const readIncident = sourceIncident ? readIncidents.get(sourceIncident) : null
      let sourcePerson = [row.personnel_id, payload.personnelId].map(map.text).find(id => id && personnelIds.get(id)) || null

      if (row.incident_id && !incidentId) note(W.wcCases, row, "Its incident wasn't copied; the case is copied without the link.")
      let locationId = (row.site_id && siteLocation.get(row.site_id)) || (incidentId && incidentLocation.get(incidentId)) || null
      const read = map.mapWcCase(row, {
        today,
        personName: sourcePerson ? personnelName.get(sourcePerson) : null,
        incidentDate: readIncident ? map.asDate(readIncident.dateOccurred ?? readIncident.payload?.dateOccurred) : null,
        locationName: locationName.get(locationId) || null
      })

      for (const message of read.notes) note(W.wcCases, row, message)

      if (!sourcePerson && read.workerName) {
        const byName = names.get(map.nameKey(read.workerName))

        if (byName && personnelIds.get(byName)) {
          sourcePerson = byName
          note(W.wcCases, row, 'It named its employee without linking their record; matched to the one person with that name.')
        } else note(W.wcCases, row, `Its employee isn't linked to a person in 2.0${byName === null ? ' (more than one has that name)' : ''}; the name is kept.`)
      }

      const personnelId = sourcePerson ? personnelIds.get(sourcePerson) : null

      if (!locationId && sourcePerson) locationId = siteLocation.get(personSite.get(sourcePerson)) || null
      if (!locationId) note(W.wcCases, row, 'Nothing in 1.0 says which site it belongs to; copied without a location.')

      const wcCase = { ...read.wcCase }

      // One live case for a person and injury date: a second one is kept, archived.
      if (personnelId && wcCase.status !== 'archived') {
        const pair = `${personnelId}|${wcCase.injury_date}`

        if (livePairs.has(pair)) {
          wcCase.status = 'archived'
          note(W.wcCases, row, 'Another case covers the same person and injury date, and 2.0 keeps one; this one is copied archived. Move anything still needed onto the other.')
        } else livePairs.add(pair)
      }

      // OSHA. A linked OSHA case follows its workers' comp case from the first change in 2.0, so the link is made only
      // when 1.0 has the claim marked recordable; 2.0 also needs the incident for that.
      const oshaCopied = linkedOsha ? existing('industrial_osha_cases', linkedOsha.id, 'forge_osha_cases') : null
      let recordable = read.osha.recordable
      let oshaCaseId = null

      if (recordable && !incidentId) {
        recordable = false
        note(W.wcCases, row, 'Marked OSHA recordable in 1.0, but 2.0 needs its incident for that; copied not marked and without a link to its OSHA case, which stays on the OSHA log as it was. Link the incident and mark it recordable in 2.0.')
      } else if (recordable && oshaCopied && oshaTaken.has(oshaCopied)) note(W.wcCases, row, "Its OSHA case is already linked to another workers' comp case; copied without the link.")
      else if (recordable && oshaCopied) {
        oshaCaseId = oshaCopied
        oshaTaken.add(oshaCopied)
      } else if (recordable) note(W.wcCases, row, `Marked OSHA recordable, but ${linkedOsha ? "its OSHA case wasn't copied" : '1.0 has no OSHA case for it'}. Check the OSHA log before changing it in 2.0, which opens one.`)
      else if (linkedOsha) note(W.wcCases, row, "It has an OSHA case but isn't marked recordable; copied without the link, so changing it in 2.0 can't change the OSHA log.")

      // Carrier: the catalog's, else one named on the claim (added to the catalog), else self-pay.
      let carrierId = (read.carrier.id && carrierIds.get(read.carrier.id)) || (read.carrier.name && carrierByName.get(map.nameKey(read.carrier.name))) || null

      if (!carrierId && read.carrier.name) {
        carrierId = addCarrier({ name: read.carrier.name })
        note(W.wcCases, row, `Its carrier "${read.carrier.name}" wasn't in 1.0's carrier list; added to 2.0's.`)
      }

      // Its number, kept unless 2.0 has it; a case without one gets 2.0's next for its year.
      let number = null

      if (read.sourceNumber) {
        const kept = map.sanitationNumber(read.sourceNumber, row.id, numbers, '')

        number = kept.number
        if (kept.changed) note(W.wcCases, row, `Another case has the number ${read.sourceNumber}; this one is ${number}.`)
      } else {
        const year = Number(wcCase.injury_date.slice(0, 4))
        const value = (counters.get(year) || 0) + 1

        counters.set(year, value)
        number = `WC-${year}-${String(value).padStart(4, '0')}`
        note(W.wcCases, row, `It had no number; it is ${number}.`)
      }

      numbers.add(number.toLowerCase())
      const own = /^WC-(\d{4})-\d+$/.exec(number)

      if (own) countersTouched.add(Number(own[1]))
      const id = crypto.randomUUID()

      const fields = {
        id,
        organization_id: org,
        case_number: number,
        incident_id: incidentId,
        personnel_id: personnelId,
        location_id: locationId,
        division_id: row.department_id ? departmentDivision.get(row.department_id) || null : null,
        carrier_id: carrierId,
        is_self_pay: !carrierId && read.carrier.selfPay,
        osha_recordable: recordable,
        osha_privacy_case: recordable && read.osha.privacy,
        osha_case_type: read.osha.type,
        osha_case_outcome_override: read.osha.outcome,
        osha_case_id: oshaCaseId,
        ...wcCase
      }
      const slot = sql.length

      // Written once its work status is read (below), which can take the OSHA link off again.
      sql.push('', insert('public.forge_wc_case_activity', { organization_id: org, case_id: id, activity_type: 'copied', message: 'Copied from Forge 1.0.' }))
      caseIds.set(String(row.id), { id, injuryDate: wcCase.injury_date, isNew: true, read, fields, slot, over: wcCase.stage === 'closed' || wcCase.status === 'archived' })
      link(W.wcCases, row, 'forge_wc_cases', id)
      count.toCopy += 1
    }

    for (const year of [...countersTouched].sort()) {
      sql.push(
        `insert into public.forge_wc_case_sequences (organization_id, case_year, next_value) values (${lit(org)}, ${year}, ${(counters.get(year) || 0) + 1})` +
          ' on conflict (organization_id, case_year) do update set next_value = greatest(public.forge_wc_case_sequences.next_value, excluded.next_value);'
      )
    }

    // Work status: 2.0 has one a day (map.settleWcPeriods). On a case copied before, one that overlaps what 2.0 has
    // is left for a person to settle.
    const periodsIn = new Map()

    for (const row of target.wcPeriods) periodsIn.set(row.case_id, [...(periodsIn.get(row.case_id) || []), row])

    for (const row of caseRows) {
      const into = caseIds.get(String(row.id))
      const rows = periodsByCase.get(String(row.id)) || []
      const byId = new Map(rows.map(period => [String(period.id), period]))
      const read = []

      for (const period of rows) {
        if (settledRow(W.wcPeriods, period, 'forge_wc_work_status_periods')) continue
        if (!into) {
          skip(W.wcPeriods, period, "its case isn't in 2.0.")
          continue
        }

        const mapped = map.mapWcPeriod(period, into.injuryDate)

        if (mapped.error) {
          skip(W.wcPeriods, period, `${mapped.error}.`)
          continue
        }

        const { start_date: start, end_date: end } = mapped.period

        if ((periodsIn.get(into.id) || []).some(kept => (!kept.end_date || kept.end_date >= start) && (!end || end >= kept.start_date))) {
          skip(W.wcPeriods, period, 'its days overlap a work status the 2.0 case already has. Add it there by hand if it is still needed.')
          continue
        }

        for (const message of mapped.notes) note(W.wcPeriods, period, message)
        read.push(mapped.period)
      }

      if (!into) continue
      const settled = map.settleWcPeriods(read)

      for (const id of settled.replaced) skip(W.wcPeriods, byId.get(id), 'a later entry covers the same days.')
      for (const id of settled.trimmed) note(W.wcPeriods, byId.get(id), 'It overlapped a later entry; 2.0 has one work status a day, so it gives way on those days.')

      // The claim's lost-time dates, when 1.0 has no work status for the case: 2.0 counts days away from work status.
      const lostTime = into.isNew ? into.read.lostTime : null
      const extra = []

      if (lostTime?.start && !settled.periods.length) {
        const start = lostTime.start < into.injuryDate ? into.injuryDate : lostTime.start

        if (!lostTime.end && into.over) note(W.wcCases, row, `Its lost time starts ${lostTime.start} with no end, and the case is over; no work status is made from it. Add one in 2.0 so its days away count.`)
        else if (lostTime.end && lostTime.end < start) note(W.wcCases, row, 'Its lost time ends before it starts; no work status is made from it.')
        else {
          extra.push({ work_status: 'off_work', start_date: start, end_date: lostTime.end, notes: "From the claim's lost-time dates in Forge 1.0.", created_at: into.read.wcCase.created_at })
          note(W.wcCases, row, 'It had lost-time dates and no work status; copied as an off-work period, which 2.0 counts days away from.')
        }
      }

      for (const { sourceId, author, ...period } of [...settled.periods, ...extra]) {
        const id = crypto.randomUUID()

        sql.push(insert('public.forge_wc_work_status_periods', { id, organization_id: org, case_id: into.id, ...period, created_by: actor(author) }))
        // The second part of one a later entry splits belongs to the same 1.0 row, which is linked to the first.
        if (!sourceId || existing(W.wcPeriods, sourceId, 'forge_wc_work_status_periods')) continue
        link(W.wcPeriods, byId.get(sourceId), 'forge_wc_work_status_periods', id)
        count.toCopy += 1
      }

      // 1.0's days were typed in; 2.0 counts them from work status, and every night puts its count for a linked active
      // case on the OSHA log. An active case is linked only when that would change nothing.
      if (into.isNew) {
        const { fields, read: claim } = into
        const counted = wcRules.calculateWorkDays([...settled.periods, ...extra], into.injuryDate, today)
        const differs = (value, days) => value !== null && value !== days
        const typed = claim.typedDays
        const osha = fields.osha_case_id ? oshaCopies.get(fields.osha_case_id) : null
        let onLog = ''

        if (osha) {
          const capped = wcRules.capOshaDays(counted.daysAway, counted.restrictedDays)
          const outcome = wcRules.deriveOshaOutcome({ override: fields.osha_case_outcome_override, severity: fields.severity, ...counted })
          const same =
            osha.recordability === 'recordable' &&
            osha.case_outcome === outcome &&
            Boolean(osha.is_privacy_case) === fields.osha_privacy_case &&
            Number(osha.days_away) === capped.daysAway &&
            Number(osha.restricted_days) === capped.restrictedDays

          if (!same && fields.status === 'active') {
            fields.osha_case_id = null
            onLog = ` 2.0 would put ${capped.daysAway} away, ${capped.restrictedDays} restricted and "${outcome}" on the OSHA log, which isn't what its OSHA case has, so the two aren't linked and the log stays as it was. Correct the case's work status and OSHA details in 2.0; saving them links and updates its OSHA case.`
          } else if (!same) onLog = " Its OSHA case keeps 1.0's days until the case is changed in 2.0, which sends 2.0's count: correct its work status first."
        }

        if (onLog || differs(typed.away, counted.daysAway) || differs(typed.restricted, counted.restrictedDays)) {
          note(W.wcCases, row, `1.0 had ${typed.away ?? 'no'} day(s) away and ${typed.restricted ?? 'no'} restricted typed in; 2.0 counts ${counted.daysAway} and ${counted.restrictedDays} from its work status.${onLog}`)
        }

        sql[into.slot] = insert('public.forge_wc_cases', fields)
      }
    }

    for (const row of source.wcRestrictions) {
      if (settledRow(W.wcRestrictions, row, 'forge_wc_restrictions')) continue
      const into = caseIds.get(String(row.case_id))

      if (!into) {
        skip(W.wcRestrictions, row, "its case isn't in 2.0.")
        continue
      }

      const { restriction, notes } = map.mapWcRestriction(row, into.injuryDate)
      const id = crypto.randomUUID()

      for (const message of notes) note(W.wcRestrictions, row, message)
      sql.push(
        insert('public.forge_wc_restrictions', {
          id,
          organization_id: org,
          case_id: into.id,
          ...restriction,
          upper_extremity: textArray(restriction.upper_extremity),
          lower_extremity: textArray(restriction.lower_extremity)
        })
      )
      link(W.wcRestrictions, row, 'forge_wc_restrictions', id)
      count.toCopy += 1
    }

    const livePeriods = new Set(source.wcPeriods.filter(row => !row.archived_at).map(row => String(row.id)))

    for (const row of source.wcEncounters) {
      if (settledRow(W.wcEncounters, row, 'forge_wc_medical_encounters')) continue
      const into = caseIds.get(String(row.case_id))

      if (!into) {
        skip(W.wcEncounters, row, "its case isn't in 2.0.")
        continue
      }

      const { encounter, author, notes } = map.mapWcEncounter(row, { hasPeriod: livePeriods.has(map.text(map.unwrapPayload(row.source_payload).workStatusPeriodId)) })
      const id = crypto.randomUUID()

      for (const message of notes) note(W.wcEncounters, row, message)
      sql.push(insert('public.forge_wc_medical_encounters', { id, organization_id: org, case_id: into.id, ...encounter, created_by: actor(author) }))
      linkBare(W.wcEncounters, row, 'forge_wc_medical_encounters', id)
      count.toCopy += 1
    }

    const weeksIn = new Set(target.wcWeekly.map(row => `${row.case_id}|${row.week_of}`))
    const weekly = new Map()

    for (const row of source.wcWeekly) {
      if (settledRow(W.wcWeekly, row, 'forge_wc_weekly_updates')) continue
      const key = String(row.case_id)

      if (!caseIds.get(key)) skip(W.wcWeekly, row, "its case isn't in 2.0.")
      else if (!map.text(row.notes)) skip(W.wcWeekly, row, 'it is blank.')
      else weekly.set(key, [...(weekly.get(key) || []), row])
    }

    for (const [key, rows] of weekly) {
      const into = caseIds.get(key)

      for (const { rows: from, author, ...week } of map.wcWeeklyNotes(rows)) {
        if (weeksIn.has(`${into.id}|${week.week_of}`)) {
          for (const row of from) skip(W.wcWeekly, row, `the 2.0 case already has a note for the week of ${week.week_of}. Add this one to it by hand if it is still needed.`)
          continue
        }

        const id = crypto.randomUUID()

        sql.push(insert('public.forge_wc_weekly_updates', { id, organization_id: org, case_id: into.id, ...week, created_by: actor(author) }))
        if (from.length > 1) note(W.wcWeekly, from[0], `${from.length} notes for the week of ${week.week_of} are one note in 2.0.`)
        for (const row of from) {
          link(W.wcWeekly, row, 'forge_wc_weekly_updates', id)
          count.toCopy += 1
        }
      }
    }

    // Signed forms. 2.0 prints them on the company's own PDF, so each kind waits for that PDF to be uploaded. They are
    // recorded as they happened: started, signed, emailed, voided. The signature becomes a file.
    const templates = new Map(target.wcTemplates.map(row => [row.form_key, row.id]))

    for (const row of source.wcForms) {
      if (settledRow(W.wcForms, row, 'forge_wc_case_forms')) continue
      const into = caseIds.get(String(row.case_id))

      if (!into) {
        skip(W.wcForms, row, "its case isn't in 2.0.")
        continue
      }

      const mapped = map.mapWcForm(row, timeZone)

      if (mapped.error) {
        skip(W.wcForms, row, `${mapped.error}.`)
        continue
      }

      if (!templates.has(mapped.form.form_key)) {
        skip(W.wcForms, row, `2.0 doesn't have the company's ${mapped.form.form_key === 'hipaa_authorization' ? 'HIPAA Authorization' : 'Employee Injury Guidelines'} PDF yet. Upload it in 2.0, then apply again.`, { needs_decision: true })
        continue
      }

      for (const message of mapped.notes) note(W.wcForms, row, message)
      const id = crypto.randomUUID()
      const { signed_at: signedAt, ...draft } = mapped.form
      const hash = crypto.createHash('sha256').update(mapped.signature.bytes).digest('hex').slice(0, 40)
      const signaturePath = `${org}/legacy-1x/${row.id}/signature-${hash}.${map.photoExtension(mapped.signature.contentType)}`
      const by = actor(row.created_by_user_id)
      const event = (type, at, who, detail = {}) =>
        sql.push(insert('public.forge_wc_case_form_events', { organization_id: org, case_id: into.id, case_form_id: id, event_type: type, actor_user_id: who, detail: { ...detail, source: 'forge_1x' }, created_at: at }))

      uploads.push({ bucket: 'forge-wc-forms', path: signaturePath, bytes: mapped.signature.bytes, contentType: mapped.signature.contentType })
      sql.push(
        insert('public.forge_wc_case_forms', { id, organization_id: org, case_id: into.id, template_id: templates.get(draft.form_key), ...draft, created_by: by, updated_by: by }),
        `update public.forge_wc_case_forms set status = 'signed', signature_path = ${lit(signaturePath)}, signed_at = ${lit(signedAt)}, signed_by = ${lit(by)} where id = ${lit(id)};`
      )
      event('created', draft.created_at, by, { form_key: draft.form_key })
      event('signed', signedAt, by, { form_key: draft.form_key })
      for (const email of mapped.emails) event(email.recipients.some(item => item.ok) ? 'emailed' : 'email_failed', email.at, actor(email.by), { recipients: email.recipients })

      if (mapped.voided) {
        const voidedBy = actor(row.voided_by_user_id)

        sql.push(`update public.forge_wc_case_forms set status = 'voided', void_reason = ${lit(mapped.voided.reason)}, voided_at = ${lit(mapped.voided.at)}, voided_by = ${lit(voidedBy)} where id = ${lit(id)};`)
        event('voided', mapped.voided.at, voidedBy, { reason: mapped.voided.reason })
      }

      linkBare(W.wcForms, row, 'forge_wc_case_forms', id)
      count.toCopy += 1
    }

    // Files of cases (port slice 47). 1.0 kept them without showing them, or saying which are medical, so in 2.0 they
    // need the medical permission too. The notes never name one: a name can say what the claim is about.
    const caseReferences = map.caseReferences(source.wcCases)

    for (const row of source.attachments) {
      const caseId = map.attachmentInline(row) ? null : map.attachmentCase(row, caseReferences)

      if (!caseId && !map.isCaseAttachment(row)) continue
      count.source += 1
      if (existing(ATTACHMENTS, row.id, 'forge_record_evidence')) {
        count.copied += 1
        continue
      }
      const into = caseId ? caseIds.get(caseId) : null
      const listed = listedFile(map.text(row.storage_key))
      const file = map.attachmentFile(row, listed)
      const document = documentsByKey.get(file.key)
      const why = map.attachmentGone(row)
        ? 'deleted in 1.0.'
        : !caseId
          ? "nothing on it says which case it is on. It stays in 1.0's storage; add it to its case by hand."
          : !into
            ? "its case isn't in 2.0."
            : !file.key.startsWith(tenantPrefix)
              ? "its storage key isn't in this company's 1.0 storage."
              : document && documentProblem(document, map.MAX_FILE_BYTES)
                ? `${documentProblem(document, map.MAX_FILE_BYTES)}.`
                : file.size > map.MAX_FILE_BYTES
                  ? `its size (${file.size} bytes) is over 25 MB.`
                  : legacyPaths.has(file.key)
                    ? 'that 1.0 file is already recorded on another 2.0 record.'
                    : null

      if (why) {
        skip(ATTACHMENTS, row, why)
        continue
      }
      if (!file.size) {
        skip(ATTACHMENTS, row, '1.0 recorded no size for it. List it under firebaseFiles in the mapping file, then apply again.', { needs_decision: true })
        continue
      }
      const id = crypto.randomUUID()

      legacyPaths.add(file.key)
      sql.push(
        insert('public.forge_record_evidence', {
          id,
          organization_id: org,
          resource_type: 'workers_comp_case',
          resource_id: into.id,
          file_name: file.fileName,
          storage_bucket: LEGACY_DOCUMENTS_BUCKET,
          storage_path: file.key,
          content_type: file.contentType,
          size_bytes: file.size,
          evidence_type: map.evidenceType(file.contentType),
          description: 'From Forge 1.0. Only people who may see medical records see this file.',
          uploaded_by: null,
          uploaded_at: row.created_at,
          source_system: 'forge_1x',
          view_permission: 'workers_comp.medical.view'
        })
      )
      link(ATTACHMENTS, row, 'forge_record_evidence', id, { untimed: true })
      newLinks[newLinks.length - 1].snapshot = map.attachmentSnapshot(row)
      count.toCopy += 1
    }

    // The rest of the table has no place of its own in 2.0: said, not dropped silently.
    const others = new Map()
    let inspectionPhotos = 0

    for (const row of source.attachments) {
      if (map.attachmentGone(row)) continue
      if (map.attachmentInline(row)) inspectionPhotos += 1
      else if (!map.isCaseAttachment(row) && !map.attachmentCase(row, caseReferences)) others.set(map.attachmentKind(row), [...(others.get(map.attachmentKind(row)) || []), row.id])
    }
    if (inspectionPhotos) problem('inspections', ATTACHMENTS, null, `${inspectionPhotos} photo(s) 1.0's field app kept a second time aren't copied from there: each is copied with its inspection.`)
    for (const [kind, ids] of others) problem('files', ATTACHMENTS, ids[0], `${ids.length} file(s) under "${kind}" in 1.0's attachments aren't copied: 1.0 never showed them, and 2.0 has no record they belong to. They stay in 1.0's storage. Ids: ${ids.slice(0, 20).join(', ')}${ids.length > 20 ? ' and more' : ''}.`)

    const weeklyEmail = map.record(source.settings['workers_comp.weekly_status']) || {}

    if (map.asBool(weeklyEmail.enabled) === true) {
      problem('workers_comp', 'tenant_settings', 'workers_comp.weekly_status', `1.0 emails its weekly open-case status to ${map.jsonList(weeklyEmail.recipients).length} address(es). 2.0 sends it to its own users: when the company moves over, turn it on in 2.0 and off in 1.0.`)
    }
  }

  // ---- inspections (port slice 35a) ----------------------------------------------------------------------------------
  // 1.0's own templates (and the EHS audit templates its inspections used), then its inspections: each with its
  // checklist and answers, a finding for each "no" (linked to the corrective action 1.0 opened for it), its photos and
  // signature as evidence, numbered as 2.0 numbers them.
  {
    const count = counts.inspections
    const note = (table, row, message, extra) => problem('inspections', table, row.id, message, extra)
    const skip = (table, row, message, extra) => {
      note(table, row, `Not copied: ${message}`, extra)
      count.skipped += 1
    }
    const textArray = values => raw(values.length ? `array[${values.map(lit).join(', ')}]::text[]` : "'{}'::text[]")
    const templateIds = new Map()
    const templateByName = new Map(target.inspTemplates.map(row => [map.nameKey(row.name), row.id]))
    const used = new Set(source.inspections.filter(row => !map.isInspectionTemplate(row)).map(row => String(row.template_id || map.unwrapPayload(row.source_payload).templateId || '')))

    const addTemplate = (table, row, name, json, active) => {
      count.source += 1
      const done = existing(table, row.id, 'forge_inspection_templates')

      if (done) {
        templateIds.set(String(row.id), done)
        count.copied += 1
        return
      }

      const mapped = map.mapInspectionTemplate(name, json, active)

      if (mapped.error) {
        skip(table, row, `the template ${mapped.error}.`)
        return
      }

      const same = templateByName.get(map.nameKey(mapped.template.name))

      if (same) {
        note(table, row, `2.0 already has an inspection template "${mapped.template.name}"; the 1.0 template is matched to it.`)
        templateIds.set(String(row.id), same)
        link(table, row, 'forge_inspection_templates', same)
        count.toCopy += 1
        return
      }

      const id = crypto.randomUUID()

      sql.push(insert('public.forge_inspection_templates', { id, organization_id: org, ...mapped.template }))
      for (const item of mapped.items) sql.push(insert('public.forge_inspection_template_items', { organization_id: org, template_id: id, ...item, finding_on: textArray(item.finding_on) }))
      templateByName.set(map.nameKey(mapped.template.name), id)
      templateIds.set(String(row.id), id)
      link(table, row, 'forge_inspection_templates', id)
      count.toCopy += 1
    }

    for (const row of source.inspections) {
      const payload = map.unwrapPayload(row.source_payload)

      if (!map.isInspectionTemplate(row, payload)) continue
      if (row.archived_at) {
        count.source += 1
        skip('industrial_inspections', row, 'the template was deleted in 1.0.')
        continue
      }

      addTemplate('industrial_inspections', row, payload.templateName || payload.name || row.title || payload.title, payload, true)
    }

    // EHS audit templates: the company's own copies, and the shared ones its inspections used.
    for (const row of source.ehsTemplates) {
      if (row.tenant_id ? false : !used.has(String(row.id))) continue
      if (row.archived_at || map.text(row.status).toUpperCase() !== 'ACTIVE') {
        if (row.tenant_id) {
          count.source += 1
          skip('platform_ehs_audit_templates', row, 'the template was archived in 1.0.')
        }
        continue
      }

      addTemplate('platform_ehs_audit_templates', row, row.name, map.unwrapPayload(row.template_json), true)
    }

    // Numbers: INSP-YYYY-NNNNNN in the year of the inspection, after any 2.0 already has.
    const counters = new Map()

    for (const row of target.inspSequences) counters.set(Number(row.inspection_year), Number(row.next_value) - 1)
    for (const number of target.inspNumbers) {
      const match = /^INSP-(\d{4})-(\d+)$/.exec(number)

      if (match) counters.set(Number(match[1]), Math.max(counters.get(Number(match[1])) || 0, Number(match[2])))
    }

    const countersTouched = new Set()
    const nextNumber = year => {
      const next = (counters.get(year) || 0) + 1

      counters.set(year, next)
      countersTouched.add(year)

      return `INSP-${year}-${String(next).padStart(6, '0')}`
    }
    const ASSET_TARGETS = ['EQUIPMENT', 'MACHINE', 'TOOL', 'ASSET', 'FORKLIFT', 'CRANE']

    for (const row of source.inspections) {
      const payload = map.unwrapPayload(row.source_payload)

      if (map.isInspectionTemplate(row, payload)) continue
      count.source += 1
      if (existing('industrial_inspections', row.id, 'forge_inspections')) {
        count.copied += 1
        continue
      }

      const mapped = map.mapInspection(row, timeZone)

      if (mapped.skip) {
        skip('industrial_inspections', row, `${mapped.skip}.`)
        continue
      }

      for (const message of mapped.notes) note('industrial_inspections', row, message)
      const id = crypto.randomUUID()
      const number = nextNumber(mapped.year)
      const personnel = sourceId => (sourceId ? personnelIds.get(String(sourceId)) || null : null)
      const inspector = personnel(mapped.people.performer) || personnel(mapped.people.responsible)
      const templateId = mapped.templateId ? templateIds.get(mapped.templateId) || null : null
      const assetId = mapped.target.id && ASSET_TARGETS.includes(mapped.target.type || '') ? existing('industrial_equipment', mapped.target.id, 'forge_assets') : null
      const qrCodeId = mapped.target.qrLinkId ? qrIds.get(mapped.target.qrLinkId) || null : null

      if ((mapped.people.performer || mapped.people.responsible) && !inspector) note('industrial_inspections', row, "Its inspector isn't in 2.0; the name is kept on the record.")
      if (mapped.target.id && !assetId) note('industrial_inspections', row, `It was of a 1.0 ${(mapped.target.type || 'record').toLowerCase()} that isn't in 2.0; it is copied without it.`)
      sql.push(
        insert('public.forge_inspections', {
          id,
          organization_id: org,
          inspection_number: number,
          status: mapped.status,
          template_id: templateId,
          template_version_snapshot: templateId ? 1 : null,
          location_id: row.site_id ? siteLocation.get(row.site_id) || null : null,
          division_id: row.department_id ? departmentDivision.get(row.department_id) || null : null,
          inspector_personnel_id: inspector,
          approved_at: mapped.status === 'approved' || mapped.status === 'closed' ? mapped.inspection.completed_at : null,
          asset_id: assetId,
          qr_code_id: qrCodeId,
          custom_data: { ...mapped.custom, ...(mapped.title ? { title_in_1x: mapped.title } : {}), source: 'forge_1x' },
          ...mapped.inspection
        })
      )

      const findingFor = new Map()

      for (const item of mapped.items) {
        sql.push(
          insert('public.forge_inspection_items', {
            organization_id: org,
            inspection_id: id,
            item_key: item.item_key,
            section_key: item.section_key,
            section_label: item.section_label,
            prompt: item.prompt,
            response_type: map.INSPECTION_RESPONSE_TYPE,
            sort_order: item.sort_order,
            is_required: item.is_required,
            finding_on: textArray(['no']),
            response_value: item.value,
            notes: item.notes,
            responded_at: item.value ? mapped.inspection.completed_at || mapped.inspection.updated_at : null,
            created_at: mapped.inspection.created_at
          })
        )
      }

      // A finding for each "no", on its checklist item. One 1.0 opened a corrective action for becomes that action's
      // source, as 2.0 links them, and is closed when the action is.
      for (const finding of mapped.findings) {
        const findingId = crypto.randomUUID()
        const capaId = finding.correctiveActionId ? capaIds.get(finding.correctiveActionId) || null : null
        const closed = capaId ? `(select status in ('verified', 'closed') from public.forge_corrective_actions where id = ${lit(capaId)})` : null

        findingFor.set(finding.itemKey, findingId)
        sql.push(
          insert('public.forge_inspection_findings', {
            id: findingId,
            organization_id: org,
            inspection_id: id,
            inspection_item_id: raw(`(select i.id from public.forge_inspection_items i where i.inspection_id = ${lit(id)} and i.item_key = ${lit(finding.itemKey)})`),
            title: finding.title,
            description: finding.description,
            severity: 'moderate',
            status: closed ? raw(`case when coalesce(${closed}, false) then 'closed' else 'open' end`) : 'open',
            closed_at: closed ? raw(`case when coalesce(${closed}, false) then ${lit(mapped.inspection.updated_at)}::timestamptz end`) : null,
            created_at: mapped.inspection.created_at,
            updated_at: mapped.inspection.updated_at
          })
        )

        if (capaId) {
          sql.push(
            `update public.forge_corrective_actions set source_type = 'inspection_finding', source_id = ${lit(findingId)}, source_reference = ${lit(`${number} / ${finding.title}`.slice(0, 500))} where id = ${lit(capaId)} and organization_id = ${lit(org)} and source_id is null;`,
            insert('public.forge_record_links', { organization_id: org, source_resource_type: 'inspection_finding', source_resource_id: findingId, target_resource_type: 'corrective_action', target_resource_id: capaId, relationship_type: 'generated_capa' }, ' on conflict do nothing')
          )
        } else if (finding.correctiveActionId) note('industrial_inspections', row, `The corrective action 1.0 opened for "${finding.title}" isn't in 2.0 yet; copy corrective actions first to link it.`)
      }

      for (const item of mapped.items) {
        if (item.photos.length) copyPhotos({ module: 'inspections', resourceType: 'inspection', resourceId: id, sourceTable: 'industrial_inspections', row, values: item.photos, label: `Photo from Forge 1.0: ${item.prompt}`.slice(0, 500) })
      }

      if (mapped.signature) {
        copyPhotos({ module: 'inspections', resourceType: 'inspection', resourceId: id, sourceTable: 'industrial_inspections', row, values: [{ dataUrl: mapped.signature, fileName: 'signature' }], label: `Signature from Forge 1.0${mapped.people.signer ? `: ${mapped.people.signer}` : ''}`, evidenceType: 'signature' })
      }

      sql.push(insert('public.forge_inspection_activity', { organization_id: org, inspection_id: id, activity_type: 'copied', message: 'Copied from Forge 1.0.', created_at: mapped.inspection.updated_at }))
      link('industrial_inspections', row, 'forge_inspections', id)
      // The link keeps the 1.0 record without its photos, signature and close-out links (which carry a sign-in token).
      newLinks[newLinks.length - 1].snapshot = map.inspectionSnapshot(row)
      count.toCopy += 1
    }

    for (const year of [...countersTouched].sort()) {
      sql.push(
        `insert into public.forge_inspection_sequences (organization_id, inspection_year, next_value) values (${lit(org)}, ${year}, ${(counters.get(year) || 0) + 1})` +
          ' on conflict (organization_id, inspection_year) do update set next_value = greatest(public.forge_inspection_sequences.next_value, excluded.next_value);'
      )
    }
  }

  // ---- observations and the risk register (port slice 35b) ---------------------------------------------------------
  // 1.0 keeps both in industrial_observations: a row with no type, an owner and empty details is a risk register entry
  // (2.0 risk), the rest are observations. Each gets 2.0's number for its year; photos and signatures become evidence.
  {
    const count = counts.observations
    const note = (row, message, extra) => problem('observations', 'industrial_observations', row.id, message, extra)
    const skip = (row, message) => {
      note(row, `Not copied: ${message}`)
      count.skipped += 1
    }
    const matrix = target.riskMatrix
    const counter = (numbers, sequences, prefix) => {
      const counters = new Map(sequences.map(row => [Number(row.year), Number(row.next_value) - 1]))
      const pattern = new RegExp(`^${prefix}-(\\d{4})-(\\d+)$`)

      for (const number of numbers) {
        const match = pattern.exec(number)

        if (match) counters.set(Number(match[1]), Math.max(counters.get(Number(match[1])) || 0, Number(match[2])))
      }
      const touched = new Set()

      return {
        next: year => {
          const value = (counters.get(year) || 0) + 1

          counters.set(year, value)
          touched.add(year)

          return `${prefix}-${year}-${String(value).padStart(6, '0')}`
        },
        sql: (table, yearColumn) =>
          [...touched].sort().map(
            year =>
              `insert into public.${table} (organization_id, ${yearColumn}, next_value) values (${lit(org)}, ${year}, ${counters.get(year) + 1})` +
              ` on conflict (organization_id, ${yearColumn}) do update set next_value = greatest(public.${table}.next_value, excluded.next_value);`
          )
      }
    }
    const obsNumbers = counter(target.obsNumbers, target.obsSequences, 'OBS')
    const riskNumbers = counter(target.riskNumbers, target.riskSequences, 'RISK')
    const personnel = sourceId => (sourceId ? personnelIds.get(String(sourceId)) || null : null)
    const userOf = userId => (userId && userTarget.get(userId) ? raw(userTarget.get(userId)) : null)

    for (const row of source.observations) {
      const payload = map.unwrapPayload(row.source_payload)
      const risk = map.isRiskRegisterRow(row, payload)
      const targetTable = risk ? 'forge_risks' : 'forge_observations'

      count.source += 1
      if (existing('industrial_observations', row.id, targetTable)) {
        count.copied += 1
        continue
      }

      if (risk) {
        const mapped = map.mapRisk(row)

        if (mapped.skip) {
          skip(row, `${mapped.skip}.`)
          continue
        }

        const id = crypto.randomUUID()
        const ownerSource = mapped.ownerName ? names.get(map.nameKey(mapped.ownerName)) : null
        const owner = ownerSource ? personnel(ownerSource) : null

        if (mapped.ownerName && !owner) note(row, `Its owner "${mapped.ownerName}" isn't matched to one person in 2.0; the name is kept on the risk.`)
        sql.push(
          insert('public.forge_risks', {
            id,
            organization_id: org,
            risk_number: riskNumbers.next(mapped.year),
            location_id: row.site_id ? siteLocation.get(row.site_id) || null : null,
            division_id: row.department_id ? departmentDivision.get(row.department_id) || null : null,
            risk_matrix_id: matrix ? matrix.id : null,
            risk_matrix_version: matrix ? Number(matrix.version) : null,
            owner_personnel_id: owner,
            custom_data: { source: 'forge_1x', ...(mapped.ownerName ? { owner_name: mapped.ownerName } : {}) },
            ...mapped.risk
          }),
          insert('public.forge_risk_activity', { organization_id: org, risk_id: id, activity_type: 'copied', message: 'Copied from the Forge 1.0 risk register.', created_at: mapped.risk.updated_at })
        )
        link('industrial_observations', row, 'forge_risks', id)
        count.toCopy += 1
        continue
      }

      const mapped = map.mapObservation(row, timeZone)

      if (mapped.skip) {
        skip(row, `${mapped.skip}.`)
        continue
      }

      for (const message of mapped.notes) note(row, message)
      const id = crypto.randomUUID()
      const reporterPersonnel = personnel(mapped.reporterPersonnelId)
      const reporterUser = userOf(mapped.reporterUserId)
      const assignee = personnel(mapped.assigneePersonnelId)

      if (mapped.assigneePersonnelId && !assignee) note(row, "The person it was assigned to isn't in 2.0; the name is kept on the observation.")
      sql.push(
        insert('public.forge_observations', {
          id,
          organization_id: org,
          observation_number: obsNumbers.next(mapped.year),
          location_id: row.site_id ? siteLocation.get(row.site_id) || null : null,
          division_id: row.department_id ? departmentDivision.get(row.department_id) || null : null,
          risk_matrix_id: mapped.observation.initial_risk_band_key && matrix ? matrix.id : null,
          risk_matrix_version: mapped.observation.initial_risk_band_key && matrix ? Number(matrix.version) : null,
          // An anonymous report names no one on the observation; 2.0 keeps who sent it apart, as it does its own.
          reported_by_user_id: mapped.anonymous ? null : reporterUser,
          reported_by_personnel_id: mapped.anonymous ? null : reporterPersonnel,
          created_by: mapped.anonymous ? null : reporterUser,
          assigned_to_personnel_id: assignee,
          custom_data: mapped.custom,
          ...mapped.observation
        })
      )
      if (mapped.anonymous && reporterUser) {
        sql.push(insert('public.forge_observation_reporters', { observation_id: id, organization_id: org, auth_user_id: reporterUser, personnel_id: reporterPersonnel, created_at: mapped.observation.created_at }))
      }

      const evidence = (values, label, evidenceType) => {
        if (values.length) copyPhotos({ module: 'observations', resourceType: 'observation', resourceId: id, sourceTable: 'industrial_observations', row, values, label, evidenceType })
      }

      evidence(mapped.photos, 'Photo from Forge 1.0')
      evidence(mapped.afterPhotos, 'After photo from Forge 1.0')
      if (mapped.signature) evidence([{ dataUrl: mapped.signature, fileName: 'signature' }], `Follow-up signature from Forge 1.0${mapped.signer ? `: ${mapped.signer}` : ''}`, 'signature')
      sql.push(insert('public.forge_observation_activity', { organization_id: org, observation_id: id, activity_type: 'copied', message: 'Copied from Forge 1.0.', created_at: mapped.observation.updated_at }))
      link('industrial_observations', row, 'forge_observations', id)
      newLinks[newLinks.length - 1].snapshot = map.observationSnapshot(row)
      count.toCopy += 1
    }

    sql.push(...obsNumbers.sql('forge_observation_sequences', 'observation_year'), ...riskNumbers.sql('forge_risk_sequences', 'risk_year'))
  }

  // ---- JSAs (port slice 35c) ----------------------------------------------------------------------------------------
  // Each 1.0 JSA becomes a 2.0 draft with its steps, hazards, controls and PPE, to go through 2.0's review and approval
  // before field use. Crew sign-offs are a record of who signed the 1.0 JSA (drawn signatures as evidence), not 2.0
  // acknowledgments, which 2.0 takes only on the approved revision.
  {
    const count = counts.jsas
    const note = (row, message) => problem('jsas', 'industrial_jsas', row.id, message)
    const matrix = target.riskMatrix
    const counters = new Map(target.jsaSequences.map(row => [Number(row.year), Number(row.next_value) - 1]))
    const touched = new Set()

    for (const number of target.jsaNumbers) {
      const match = /^JSA-(\d{4})-(\d+)$/.exec(number)

      if (match) counters.set(Number(match[1]), Math.max(counters.get(Number(match[1])) || 0, Number(match[2])))
    }

    for (const row of source.jsas) {
      count.source += 1
      if (existing('industrial_jsas', row.id, 'forge_jsas')) {
        count.copied += 1
        continue
      }

      const mapped = map.mapJsa(row)

      if (mapped.skip) {
        note(row, `Not copied: ${mapped.skip}.`)
        count.skipped += 1
        continue
      }

      for (const message of mapped.notes) note(row, message)
      const id = crypto.randomUUID()
      const next = (counters.get(mapped.year) || 0) + 1

      counters.set(mapped.year, next)
      touched.add(mapped.year)
      sql.push(
        insert('public.forge_jsas', {
          id,
          organization_id: org,
          jsa_number: `JSA-${mapped.year}-${String(next).padStart(6, '0')}`,
          location_id: row.site_id ? siteLocation.get(row.site_id) || null : null,
          division_id: row.department_id ? departmentDivision.get(row.department_id) || null : null,
          risk_matrix_id: matrix ? matrix.id : null,
          risk_matrix_version: matrix ? Number(matrix.version) : null,
          custom_data: mapped.custom,
          ...mapped.jsa
        })
      )

      const stepIds = mapped.steps.map(step => {
        const stepId = crypto.randomUUID()

        sql.push(insert('public.forge_jsa_steps', { id: stepId, organization_id: org, jsa_id: id, ...step, created_at: mapped.jsa.created_at }))

        return stepId
      })
      const hazardIds = mapped.hazards.map(hazard => {
        const hazardId = crypto.randomUUID()

        sql.push(insert('public.forge_jsa_hazards', { id: hazardId, organization_id: org, jsa_id: id, step_id: stepIds[stepIds.length - 1], ...hazard, created_at: mapped.jsa.created_at }))

        return hazardId
      })

      for (const control of mapped.controls) sql.push(insert('public.forge_jsa_controls', { organization_id: org, jsa_id: id, hazard_id: hazardIds[0], control_status: 'proposed', ...control, created_at: mapped.jsa.created_at }))
      for (const item of mapped.ppe) sql.push(insert('public.forge_jsa_ppe_items', { organization_id: org, jsa_id: id, ...item, created_at: mapped.jsa.created_at }))

      for (const sign of mapped.signOffs) {
        if (sign.personnelId && !personnelIds.get(sign.personnelId)) note(row, `${sign.name || 'A crew member'} signed it in 1.0 but isn't in 2.0; the name is kept.`)
        if (sign.drawing) {
          copyPhotos({ module: 'jsas', resourceType: 'jsa', resourceId: id, sourceTable: 'industrial_jsas', row, values: [{ dataUrl: sign.drawing, fileName: 'signature' }], label: `Crew sign-off in Forge 1.0: ${sign.name || 'crew member'}${sign.at ? `, ${sign.at.slice(0, 10)}` : ''}`, evidenceType: 'signature' })
        }
      }

      sql.push(insert('public.forge_jsa_activity', { organization_id: org, jsa_id: id, activity_type: 'copied', message: 'Copied from Forge 1.0 as a draft for review.', created_at: mapped.jsa.updated_at }))
      link('industrial_jsas', row, 'forge_jsas', id)
      newLinks[newLinks.length - 1].snapshot = map.jsaSnapshot(row)
      count.toCopy += 1
    }

    for (const year of [...touched].sort()) {
      sql.push(
        `insert into public.forge_jsa_sequences (organization_id, jsa_year, next_value) values (${lit(org)}, ${year}, ${counters.get(year) + 1})` +
          ' on conflict (organization_id, jsa_year) do update set next_value = greatest(public.forge_jsa_sequences.next_value, excluded.next_value);'
      )
    }
  }

  // ---- links, then the run's result -----------------------------------------------------------------------------
  for (const row of newLinks) {
    sql.push(
      insert('public.forge_legacy_links', {
        organization_id: org,
        source_tenant_id: source.tenant.id,
        source_table: row.source_table,
        source_id: row.source_id,
        target_table: row.target_table,
        target_id: row.target_id,
        run_id: runId,
        source_updated_at: row.source_updated_at,
        snapshot: row.snapshot
      })
    )
  }

  catchUp.finish()

  const header = [
    '-- Forge 1.0 → 2.0 copy, generated by scripts/legacy-migration/migrate-tenant.cjs',
    `-- 1.0 company ${source.tenant.id} (${source.tenant.display_name}) → 2.0 company ${org} (${target.organization.name})`,
    'begin;',
    insert('public.forge_legacy_migration_runs', { id: runId, organization_id: org, source_tenant_id: source.tenant.id, modules: raw(`array[${MODULES.map(lit).join(', ')}]`), mode: 'apply', operator })
  ]

  const footer = [`update public.forge_legacy_migration_runs set status = 'succeeded', finished_at = now(), counts = ${lit(counts)}, problems = ${lit(problems)} where id = ${lit(runId)};`, 'commit;']

  return { sql: [...header, ...sql, ...footer].join('\n') + '\n', counts, problems, inserts: newLinks.length, refreshing, undecided: catchUp.undecided, leftInSwitched: catchUp.leftInSwitched, form300A: new Map(summaries.map(summary => [summary.sourceId, summary.meta])), uploads }
}

// ---------------------------------------------------------------------------
// Verify: nothing left to copy, every copy still there, nothing changed in 1.0 since
// ---------------------------------------------------------------------------

const TARGET_TABLES = {
  locations: 'public.locations',
  forge_departments: 'public.forge_departments',
  forge_positions: 'public.forge_positions',
  'auth.users': 'auth.users',
  forge_personnel: 'public.forge_personnel',
  forge_incidents: 'public.forge_incidents',
  forge_osha_cases: 'public.forge_osha_cases',
  forge_osha_establishment_years: 'public.forge_osha_establishment_years',
  forge_record_evidence: 'public.forge_record_evidence',
  forge_corrective_actions: 'public.forge_corrective_actions',
  forge_form_templates: 'public.forge_form_templates',
  forge_form_submissions: 'public.forge_form_submissions',
  forge_supply_categories: 'public.forge_supply_categories',
  forge_supply_locations: 'public.forge_supply_locations',
  forge_supply_vendors: 'public.forge_supply_vendors',
  forge_supply_items: 'public.forge_supply_items',
  forge_supply_variants: 'public.forge_supply_variants',
  forge_supply_stock: 'public.forge_supply_stock',
  forge_supply_lots: 'public.forge_supply_lots',
  'forge_supply_lots.merged': 'public.forge_supply_lots',
  forge_supply_serials: 'public.forge_supply_serials',
  forge_supply_assignments: 'public.forge_supply_assignments',
  forge_supply_movements: 'public.forge_supply_movements',
  forge_supply_transfers: 'public.forge_supply_transfers',
  forge_supply_issues: 'public.forge_supply_issues',
  forge_supply_purchase_orders: 'public.forge_supply_purchase_orders',
  forge_supply_purchase_order_lines: 'public.forge_supply_purchase_order_lines',
  forge_supply_receipts: 'public.forge_supply_receipts',
  forge_supply_counts: 'public.forge_supply_counts',
  forge_supply_requests: 'public.forge_supply_requests',
  forge_supply_stations: 'public.forge_supply_stations',
  forge_supply_kits: 'public.forge_supply_kits',
  forge_supply_inspections: 'public.forge_supply_inspections',
  forge_supply_activity: 'public.forge_supply_activity',
  forge_training_courses: 'public.forge_training_courses',
  'forge_training_courses.merged': 'public.forge_training_courses',
  forge_training_assignments: 'public.forge_training_assignments',
  forge_training_completions: 'public.forge_training_completions',
  forge_training_completion_files: 'public.forge_training_completion_files',
  forge_training_course_versions: 'public.forge_training_course_versions',
  forge_training_sections: 'public.forge_training_sections',
  forge_training_questions: 'public.forge_training_questions',
  forge_training_materials: 'public.forge_training_materials',
  forge_training_material_folders: 'public.forge_training_material_folders',
  'forge_training_material_folders.merged': 'public.forge_training_material_folders',
  forge_training_groups: 'public.forge_training_groups',
  'forge_training_groups.merged': 'public.forge_training_groups',
  // A group's member has no id of its own in 2.0: each is linked to the group.
  'forge_training_group_members.merged': 'public.forge_training_groups',
  forge_assets: 'public.forge_assets',
  forge_qr_codes: 'public.forge_qr_codes',
  forge_sms_consents: 'public.forge_sms_consents',
  forge_asset_status_history: 'public.forge_asset_status_history',
  forge_qr_issue_reports: 'public.forge_qr_issue_reports',
  forge_personnel_disciplinary_actions: 'public.forge_personnel_disciplinary_actions',
  forge_loto_procedures: 'public.forge_loto_procedures',
  forge_loto_energy_sources: 'public.forge_loto_energy_sources',
  forge_loto_steps: 'public.forge_loto_steps',
  forge_calendar_categories: 'public.forge_calendar_categories',
  'forge_calendar_categories.merged': 'public.forge_calendar_categories',
  forge_tasks: 'public.forge_tasks',
  'forge_tasks.merged': 'public.forge_tasks',
  forge_task_items: 'public.forge_task_items',
  forge_calendar_events: 'public.forge_calendar_events',
  forge_calendar_reminders: 'public.forge_calendar_reminders',
  forge_wc_carriers: 'public.forge_wc_carriers',
  'forge_wc_carriers.merged': 'public.forge_wc_carriers',
  forge_wc_cases: 'public.forge_wc_cases',
  forge_wc_work_status_periods: 'public.forge_wc_work_status_periods',
  forge_wc_restrictions: 'public.forge_wc_restrictions',
  forge_wc_medical_encounters: 'public.forge_wc_medical_encounters',
  forge_wc_weekly_updates: 'public.forge_wc_weekly_updates',
  'forge_wc_weekly_updates.merged': 'public.forge_wc_weekly_updates',
  forge_wc_case_forms: 'public.forge_wc_case_forms',
  forge_inspection_templates: 'public.forge_inspection_templates',
  'forge_inspection_templates.merged': 'public.forge_inspection_templates',
  forge_inspections: 'public.forge_inspections',
  forge_observations: 'public.forge_observations',
  forge_risks: 'public.forge_risks',
  forge_jsas: 'public.forge_jsas',
  forge_fleet_vehicles: 'public.forge_fleet_vehicles',
  'forge_fleet_vehicles.merged': 'public.forge_fleet_vehicles',
  forge_fleet_meter_readings: 'public.forge_fleet_meter_readings',
  forge_fleet_assignment_history: 'public.forge_fleet_assignment_history',
  forge_fleet_maintenance: 'public.forge_fleet_maintenance',
  forge_fleet_documents: 'public.forge_fleet_documents',
  forge_fleet_status_history: 'public.forge_fleet_status_history',
  forge_dot_company_drivers: 'public.forge_dot_company_drivers',
  'forge_dot_company_drivers.merged': 'public.forge_dot_company_drivers',
  forge_dot_files: 'public.forge_dot_files',
  // A DQF's files: a stored 1.0 document can also be on the roster, under the name above.
  'forge_dot_files.dqf': 'public.forge_dot_files',
  forge_dot_driver_files: 'public.forge_dot_driver_files',
  'forge_dot_driver_files.merged': 'public.forge_dot_driver_files',
  forge_dot_records: 'public.forge_dot_records',
  forge_training_attempts: 'public.forge_training_attempts',
  // Progress is the assignment's (it has no id of its own).
  forge_training_progress: ['public.forge_training_progress', 'assignment_id'],
  forge_training_portal_links: 'public.forge_training_portal_links',
  forge_fleet_dvirs: 'public.forge_fleet_dvirs',
  forge_emergency_alerts: 'public.forge_emergency_alerts',
  forge_emergency_alert_updates: 'public.forge_emergency_alert_updates',
  forge_emergency_alert_templates: 'public.forge_emergency_alert_templates',
  forge_msg_groups: 'public.forge_msg_groups',
  forge_msg_threads: 'public.forge_msg_threads',
  'forge_msg_threads.merged': 'public.forge_msg_threads',
  forge_msg_messages: 'public.forge_msg_messages',
  forge_msg_attachments: 'public.forge_msg_attachments',
  forge_support_tickets: 'public.forge_support_tickets',
  // A ticket's history has no id of its own to link to.
  'forge_support_tickets.merged': 'public.forge_support_tickets',
  forge_support_messages: 'public.forge_support_messages',
  forge_support_attachments: 'public.forge_support_attachments',
  forge_document_folders: 'public.forge_document_folders',
  'forge_document_folders.merged': 'public.forge_document_folders',
  forge_documents: 'public.forge_documents',
  forge_document_versions: 'public.forge_document_versions',
  forge_document_acknowledgments: 'public.forge_document_acknowledgments',
  // An acknowledgment 2.0 can't hold as one (no login, or an older version) is in the document's history.
  forge_document_activity: 'public.forge_document_activity',
  forge_asset_documents: 'public.forge_asset_documents',
  forge_legacy_records: 'public.forge_legacy_records',
  'forge_asset_documents.merged': 'public.forge_asset_documents',
  'forge_sanitation_zones.merged': 'public.forge_sanitation_zones',
  'forge_label_media_profiles.merged': 'public.forge_label_media_profiles',
  'forge_printers.merged': 'public.forge_printers',
  // A sanitation profile is the location's (it has no id of its own).
  forge_sanitation_profiles: ['public.forge_sanitation_profiles', 'location_id'],
  ...Object.fromEntries(['zones', 'areas', 'templates', 'inspections', 'dust', 'findings', 'chemicals', 'schedules', 'tasks', 'verifications', 'spills', 'pest_devices', 'pest_checks', 'samples', 'air_requests', 'concerns'].map(table => [`forge_sanitation_${table}`, `public.forge_sanitation_${table}`])),
  ...Object.fromEntries(
    ['forge_label_media_profiles', 'forge_label_templates', 'forge_label_template_versions', 'forge_printer_bridges', 'forge_printers', 'forge_printer_groups', 'forge_print_routing_rules', 'forge_print_supplies', 'forge_print_batches', 'forge_print_jobs'].map(table => [table, `public.${table}`])
  )
}

const MODULE_OF = { ...Object.fromEntries(Object.entries(RECORD_SOURCE).map(([module, table]) => [table, module])), ...Object.fromEntries(Object.values(TASK_SOURCE).map(table => [table, 'tasks'])), ...Object.fromEntries(Object.values(MESSAGING_SOURCE).map(table => [table, 'messaging'])), ...Object.fromEntries(Object.values(HELP_SOURCE).map(table => [table, 'help_desk'])), ...Object.fromEntries(Object.values(ALERT_SOURCE).map(table => [table, 'emergency_alerts'])), ...Object.fromEntries(Object.values(DOCUMENT_SOURCE).map(table => [table, 'documents'])), industrial_sites: 'structure', industrial_departments: 'structure', industrial_positions: 'structure', users: 'users', industrial_personnel: 'personnel', industrial_incidents: 'incidents', industrial_osha_cases: 'osha', osha_form300a: 'osha', forge_documents: 'files', industrial_corrective_actions: 'corrective_actions', industrial_form_definitions: 'forms', industrial_form_submissions: 'forms', inline_photos: 'photos', industrial_attachments: 'workers_comp', training_course_name: 'training', training_employee_number: 'training_people', industrial_personnel_disciplinary_actions: 'discipline', ...Object.fromEntries(Object.values(SUPPLY_SOURCE).map(table => [table, 'supplies'])), ...Object.fromEntries(Object.values(TRAINING_SOURCE).map(table => [table, 'training'])), ...Object.fromEntries(Object.values(SCAN_SOURCE).map(table => [table, 'scan'])), qr_issue_reports: 'scan', ...Object.fromEntries(Object.values(STICKER_SOURCE).map(table => [table, 'scan'])), industrial_equipment: 'equipment', industrial_equipment_document_links: 'equipment', ...Object.fromEntries([...Object.values(LOTO_SOURCE), ...LOTO_RECORDS, 'loto_equipment'].map(table => [table, 'loto'])), ...Object.fromEntries(Object.values(SANITATION_SOURCE).map(table => [table, 'sanitation'])), ...Object.fromEntries(Object.values(PRINT_SOURCE).map(table => [table, 'printing'])), ...Object.fromEntries(Object.values(CALENDAR_SOURCE).map(table => [table, 'calendar'])), ...Object.fromEntries(Object.values(WORKERS_COMP_SOURCE).map(table => [table, 'workers_comp'])), industrial_personnel_sms_consents: 'text_consents', industrial_personnel_sms_state: 'text_consents', industrial_inspections: 'inspections', platform_ehs_audit_templates: 'inspections', industrial_observations: 'observations', industrial_jsas: 'jsas', industrial_fleet_vehicles: 'fleet', industrial_fleet_mileage_history: 'fleet', industrial_fleet_engine_hours_history: 'fleet', industrial_fleet_assignment_history: 'fleet', industrial_fleet_maintenance: 'fleet', industrial_fleet_documents: 'fleet', industrial_fleet_drivers: 'fleet', industrial_dot_compliance_records: 'fleet', inline_driver_files: 'fleet' }

/** The module a link counts in: its 1.0 table's, except 1.0's one DOT table, which two modules copy, and course content. */
const moduleOfLink = (sourceTable, targetTable) =>
  /^forge_dot_(driver_files|records|files\.dqf)/.test(targetTable)
    ? 'dot'
    : /^forge_training_(course_versions|sections|questions|material|group)/.test(targetTable)
      ? 'training_content'
      : /^forge_training_(attempts|progress|portal_links)/.test(targetTable)
        ? 'training_activity'
        : MODULE_OF[sourceTable]

/**
 * Things only the company can decide, which block switching a module until they're decided (problems marked
 * needs_decision): recordable OSHA cases with no location, lockouts still open in 1.0, alerts still active in 1.0 and the signs that show them, active
 * 1.0 QR codes 2.0 has no place for yet, signed
 * workers' comp forms whose PDF the company hasn't uploaded to 2.0, and case files 1.0 recorded no size for.
 */
const DECISIONS = {
  loto: n => `${n} lockout(s) are still open in 1.0 (close them there, then apply again)`,
  osha: n => `${n} recordable OSHA case(s) have no 2.0 location (set oshaUnplaced.recordable in the mapping file)`,
  emergency_alerts: n => `${n} thing(s) to settle: alerts still active in 1.0 (give the all-clear there, then apply again), and digital signs that read 1.0's address (alertSignFeeds in the mapping file)`,
  scan: n => `${n} active 1.0 QR code(s), DVIR stickers or sanitation labels have no place in 2.0 yet (copy what they point at first, or set scanUnplaced in the mapping file)`,
  workers_comp: n => `${n} thing(s) to settle: signed workers' comp forms waiting for the company's form PDF (upload it in 2.0, then apply again), and case files 1.0 recorded no size for (list them under firebaseFiles in the mapping file)`
}

const printDecisions = (problems, prefix) => {
  for (const module of Object.keys(DECISIONS)) {
    const open = problems.filter(item => item.needs_decision && item.module === module)

    if (!open.length) continue
    console.log(`NEEDS A DECISION before switching ${module}: ${DECISIONS[module](open.length)}${prefix === 'plan' ? ':' : `. ${module} can't be switched until then.`}`)
    if (prefix === 'plan') for (const item of open.slice(0, 50)) console.log(`- ${item.source_table} ${item.source_id}`)
  }
}

const verify = async ({ source, targetDb, organizationId, plan, acceptChanged, evidenceStore }) => {
  const failures = []
  const notes = []
  const o = lit(organizationId)

  for (const [module, count] of Object.entries(plan.counts)) {
    if (count.toCopy) failures.push({ module, message: `${count.toCopy} record(s) still to copy.` })
    if (count.toUpdate) failures.push({ module, message: `${count.toUpdate} copied record(s) changed in 1.0 since: apply again to bring the changes across.` })
  }
  // Changed in both, or not to be changed without a decision: accepted, they stay as 2.0 has them.
  for (const { module, message } of plan.undecided.values()) (acceptChanged ? notes : failures).push({ module, message })

  for (const [table, target] of Object.entries(TARGET_TABLES)) {
    const [qualified, key] = Array.isArray(target) ? target : [target, 'id']
    const missing = targetDb.rows(`select l.source_table, l.source_id from forge_legacy_links l where l.organization_id = ${o} and l.target_table = ${lit(table)} and not exists (select 1 from ${qualified} t where t.${key} = l.target_id)`)

    for (const row of missing) failures.push({ module: table === 'forge_training_completion_files' ? 'certificates' : moduleOfLink(row.source_table, table), message: `${row.source_table} ${row.source_id} was copied, but its 2.0 record is gone.` })
  }

  // 2.0's scan log has no uuid: a copied entry is found by the 1.0 id it carries.
  const missingScans = targetDb.rows(
    `select l.source_table, l.source_id from forge_legacy_links l where l.organization_id = ${o} and l.target_table = 'forge_qr_scans' and not exists (select 1 from forge_qr_scans t where t.organization_id = l.organization_id and t.metadata->>'forge_1x_id' = l.source_id)`
  )

  for (const row of missingScans) failures.push({ module: 'scan', message: `${row.source_table} ${row.source_id} was copied, but its 2.0 scan log entry is gone.` })

  // Photos apply uploaded: each must be in 2.0's storage (1.0's own files are where 1.0 keeps them). LOTO photos are
  // in forge-loto, under legacy-1x/ (the ones the copy made); signatures on workers' comp forms in forge-wc-forms.
  const uploaded = [
    ...targetDb.rows(`select 'photos' as module, 'forge-evidence' as bucket, l.source_id, e.storage_path from forge_legacy_links l join forge_record_evidence e on e.id = l.target_id where l.organization_id = ${o} and l.source_table = 'inline_photos' and e.storage_bucket = 'forge-evidence'`),
    ...targetDb.rows(
      `select 'loto' as module, 'forge-loto' as bucket, l.source_id, p.storage_path from forge_legacy_links l join forge_loto_photos p on p.procedure_id = l.target_id where l.organization_id = ${o} and l.source_table = 'industrial_loto_procedures' and p.storage_path like ${lit(`${organizationId}/legacy-1x/%`)}`
    ),
    ...targetDb.rows(
      `select 'fleet' as module, 'forge-fleet' as bucket, l.source_id, d.storage_path from forge_legacy_links l join forge_fleet_documents d on d.id = l.target_id where l.organization_id = ${o} and l.target_table = 'forge_fleet_documents'`
    ),
    ...targetDb.rows(
      `select 'fleet' as module, 'forge-dot' as bucket, l.source_id, f.storage_path from forge_legacy_links l join forge_dot_files f on f.id = l.target_id where l.organization_id = ${o} and l.source_table = 'inline_driver_files' and f.storage_bucket = 'forge-dot'`
    ),
    ...targetDb.rows(
      `select 'dot' as module, 'forge-dot' as bucket, l.source_id, f.storage_path from forge_legacy_links l join forge_dot_files f on f.id = l.target_id where l.organization_id = ${o} and l.source_table = 'inline_dqf_files' and f.storage_bucket = 'forge-dot'`
    ),
    ...targetDb.rows(
      `select 'workers_comp' as module, 'forge-wc-forms' as bucket, l.source_id, f.signature_path as storage_path from forge_legacy_links l join forge_wc_case_forms f on f.id = l.target_id where l.organization_id = ${o} and l.target_table = 'forge_wc_case_forms'`
    )
  ]

  if (uploaded.length && !evidenceStore) notes.push({ module: 'photos', message: `${uploaded.length} uploaded photo(s) not checked in storage: no evidence store is set (--evidence-store).` })
  else {
    for (const row of uploaded) {
      if (!(await evidenceStore.exists(row.storage_path, row.bucket))) failures.push({ module: row.module, message: `Photo ${row.source_id} is recorded in 2.0, but ${row.storage_path} isn't in ${evidenceStore.describe(row.bucket)}.` })
    }
  }

  const current = new Map()

  for (const [table, rows] of [...Object.entries(RECORD_SOURCE).map(([module, table]) => [table, source[`${module}Records`]]), [MESSAGING_SOURCE.messagingMessages, source.messagingMessages], [HELP_SOURCE.helpTickets, source.helpTickets], ...['tasks', 'taskSubtasks', 'taskChecklist'].map(key => [TASK_SOURCE[key], source[key]]), ...['alerts', 'alertVersions', 'alertTemplates', 'alertGroups'].map(key => [ALERT_SOURCE[key], source[key]]), ...['documentFolders', 'controlledDocuments', 'documentVersions', 'companyDocuments', 'equipmentDocumentLinks'].map(key => [DOCUMENT_SOURCE[key], source[key]]), ...['trainingVersions', 'trainingSections', 'trainingQuestions', 'trainingMaterials', 'trainingFolders', 'trainingGroups'].map(key => [TRAINING_SOURCE[key], source[key]]), ['industrial_sites', source.sites], ['industrial_departments', source.departments], ['industrial_positions', source.positions], ['industrial_personnel', source.personnel], ['industrial_incidents', source.incidents], ['industrial_osha_cases', source.oshaCases], ['users', source.users], ['forge_documents', source.documents], ['industrial_corrective_actions', source.correctiveActions], ['industrial_form_definitions', source.formDefinitions], ['industrial_form_submissions', source.formSubmissions], ...Object.entries(SUPPLY_SOURCE).map(([key, table]) => [table, source[key]]), ...Object.entries(TRAINING_SOURCE).map(([key, table]) => [table, source[key]]), ...Object.entries(EQUIPMENT_SOURCE).map(([key, table]) => [table, source[key]]), [LOTO_SOURCE.lotoProcedures, source.lotoProcedures], ...Object.entries(SCAN_SOURCE).map(([key, table]) => [table, source[key]]), ...Object.entries(SANITATION_SOURCE).map(([key, table]) => [table, source[key]]), ['industrial_loto_records', source.lotoLockouts], ['industrial_inspections', source.inspections], ['platform_ehs_audit_templates', source.ehsTemplates], ['industrial_observations', source.observations], ['industrial_jsas', source.jsas], ['industrial_fleet_vehicles', source.fleetVehicles], ['industrial_fleet_maintenance', source.fleetMaintenance], ['industrial_fleet_documents', source.fleetDocuments], ['industrial_fleet_drivers', source.fleetDrivers], ['industrial_dot_compliance_records', [...source.dvirs, ...source.dotRecords]], ...Object.entries(PRINT_SOURCE).map(([key, table]) => [table, source[key]]), ...Object.entries(CALENDAR_SOURCE).map(([key, table]) => [table, source[key]]), ...Object.entries(WORKERS_COMP_SOURCE).map(([key, table]) => [table, source[key]])]) {
    for (const row of rows) current.set(`${table}|${row.id}`, row.updated_at)
  }

  const changed = row =>
    (acceptChanged ? notes : failures).push({
      module: moduleOfLink(row.source_table, row.target_table || ''),
      message: plan.leftInSwitched.has(`${row.source_table}|${row.source_id}`)
        ? `${row.source_table} ${row.source_id} changed in 1.0 after it was copied, and ${plan.leftInSwitched.get(`${row.source_table}|${row.source_id}`)} is switched to 2.0, so the copy leaves it alone. If 2.0 needs the change, make it there, then verify with --accept-changed.`
        : `${row.source_table} ${row.source_id} changed in 1.0 after it was copied. This kind of record is copied once: bring the change across in 2.0 by hand, then verify with --accept-changed.`
    })

  const links = targetDb.rows(`select source_table, source_id, target_table, source_updated_at from forge_legacy_links where organization_id = ${o} and source_updated_at is not null`)

  for (const row of links) {
    const now = current.get(`${row.source_table}|${row.source_id}`)

    // One the next apply brings up to date is already counted (to copy, to update or to decide).
    if (now && Date.parse(now) > Date.parse(row.source_updated_at) && !plan.refreshing.has(`${row.source_table}|${row.source_id}`)) changed(row)
  }

  // Some changes leave no timestamp: a role revoked or removed (the membership's updated_at doesn't move), and Form 300A
  // details kept in a setting or a site's payload. For those, compare what was copied with 1.0 as it is now.
  const userAccess = user => JSON.stringify([map.text(user.membership_status).toUpperCase(), map.text(user.user_status).toUpperCase(), [...(user.roles || [])].sort()])
  const users = new Map(source.users.map(user => [String(user.id), user]))
  const snapshots = targetDb.rows(`select source_table, source_id, snapshot from forge_legacy_links where organization_id = ${o} and source_table in ('users', 'osha_form300a', 'qr_links') and target_table <> 'forge_supply_stations'`)
  // Each scan in 1.0 moves its QR's updated_at: a QR has changed when its settings have.
  const qrs = new Map(source.scanQrs.map(row => [String(row.id), row]))

  for (const row of snapshots) {
    if (row.source_table === 'users') {
      const now = users.get(row.source_id)

      if (now && userAccess(now) !== userAccess(row.snapshot)) changed(row)
    } else if (row.source_table === 'qr_links') {
      const now = qrs.get(row.source_id)

      if (now && map.scanQrSettings(now) !== map.scanQrSettings(row.snapshot)) changed(row)
    } else {
      const now = plan.form300A.get(row.source_id)

      if (!now || Object.keys(now).some(key => JSON.stringify(now[key] ?? null) !== JSON.stringify(row.snapshot[key] ?? null))) changed(row)
    }
  }

  return { failures, notes }
}

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

const printCounts = counts => {
  console.log('module              in 1.0  copied  to copy  not copied  to update  to decide')
  for (const [module, count] of Object.entries(counts)) {
    console.log(
      `${module.padEnd(18)} ${String(count.source).padStart(7)} ${String(count.copied).padStart(7)} ${String(count.toCopy).padStart(8)} ${String(count.skipped).padStart(11)} ${String(count.toUpdate || 0).padStart(10)} ${String(count.toDecide || 0).padStart(10)}`
    )
  }
}

/** Copied records changed in 1.0 since: what apply does with them, by field names and counts only. */
const printCatchUp = plan => {
  for (const item of plan.problems.filter(entry => entry.catch_up === 'summary')) console.log(`CHANGED IN 1.0 [${item.module}] ${item.source_table}: ${item.message}`)
  const open = plan.problems.filter(entry => entry.catch_up === 'decision')

  if (open.length) console.log(`${open.length} changed record(s) need a decision (catchUp in the mapping file):`)
  for (const item of open.slice(0, 50)) console.log(`- ${item.source_table} ${item.source_id}${item.fields.length ? `: ${item.fields.join(', ')}` : ''}`)
  if (open.length > 50) console.log(`- and ${open.length - 50} more, in the report`)
  const left = new Map()

  for (const module of plan.leftInSwitched.values()) left.set(module, (left.get(module) || 0) + 1)
  for (const [module, n] of left) console.log(`${n} ${module} record(s) changed in 1.0 are left alone: ${module} is switched to 2.0.`)
}

/** The apply SQL with its commit swapped for a rollback, deferred constraints checked first (they fire at commit). */
const rehearsalSql = sql => {
  if (!sql.endsWith('\ncommit;\n')) throw new Error('The apply SQL does not end with its commit; not rehearsing it.')

  return `${sql.slice(0, -'commit;\n'.length)}set constraints all immediate;\nrollback;\n`
}

const main = async () => {
  const { command, options } = parseArgs(process.argv.slice(2))

  if (!['inventory', 'plan', 'apply', 'rehearse', 'verify', 'switch'].includes(command)) {
    console.error('Usage: migrate-tenant.cjs <inventory|plan|apply|rehearse|verify|switch> --tenant <1.0 tenant id> --org <2.0 organization id> [--map file] [--out dir] [--operator name] [--module name]')
    process.exit(2)
  }

  const tenantId = options.tenant
  const organizationId = options.org

  if (!UUID.test(tenantId || '') || !UUID.test(organizationId || '')) throw new Error('--tenant and --org must be ids.')

  const out = options.out || '.legacy-migration'
  const mapPath = options.map || files.join(out, `${tenantId}-map.json`)
  const operator = map.text(options.operator)
  const today = new Date().toISOString().slice(0, 10)

  if (!files.isS3(out)) fs.mkdirSync(out, { recursive: true })

  const { sourceDb, targetDb, describe: connections } = await openConnections({ tenantId, sourceDatabase: options['source-db'] })

  console.log(`Connections: ${connections}`)

  if (!['inventory', 'plan', 'rehearse'].includes(command) && !operator) throw new Error('--operator is required to record who ran it.')

  if (command === 'switch') {
    if (!MODULES.includes(options.module)) throw new Error(`--module must be one of ${MODULES.join(', ')}.`)
    const [run] = targetDb.rows(`select id, mode, status from forge_legacy_migration_runs where organization_id = ${lit(organizationId)} order by started_at desc limit 1`)

    if (!run || run.mode !== 'verify' || run.status !== 'succeeded') throw new Error('The latest run must be a successful verify. Run verify first.')
    if (DECISIONS[options.module]) {
      const [open] = targetDb.rows(
        `select count(*)::int as n from forge_legacy_migration_runs r, jsonb_array_elements(r.problems) p where r.id = ${lit(run.id)} and (p->>'needs_decision')::boolean and p->>'module' = ${lit(options.module)}`
      )

      if (Number(open.n) > 0) throw new Error(`${options.module} can't be switched: ${DECISIONS[options.module](open.n)}. Then apply, and verify again.`)
    }
    targetDb.run(
      insert('public.forge_legacy_module_cutover', { organization_id: organizationId, module: options.module, source_tenant_id: tenantId, verified_run_id: run.id, switched_by: operator }, ' on conflict (organization_id, module) do update set verified_run_id = excluded.verified_run_id, switched_by = excluded.switched_by, switched_at = now()')
    )
    console.log(`${options.module} is recorded as moved to 2.0 for this company (verify run ${run.id}).`)

    return
  }

  const source = loadSource(sourceDb, tenantId)
  const target = loadTarget(targetDb, organizationId)
  const other = target.pairing.find(row => row.source_tenant_id !== tenantId)

  if (other) throw new Error(`This 2.0 company was already copied from 1.0 company ${other.source_tenant_id}.`)

  if (command === 'inventory') {
    const draft = draftMapping(source, target)

    if (await files.exists(mapPath)) throw new Error(`${mapPath} already exists; review or remove it first.`)
    await files.write(mapPath, JSON.stringify(draft, null, 2) + '\n', 'application/json')
    console.log(`1.0 company: ${source.tenant.display_name} (${source.tenant.id})`)
    console.log(`2.0 company: ${target.organization.name} (${target.organization.id})`)
    console.log(`sites ${source.sites.length}, departments ${source.departments.length}, positions ${source.positions.length}, people ${source.personnel.length}, users ${source.users.length}, incidents ${source.incidents.length}, OSHA cases ${source.oshaCases.length}, corrective actions ${source.correctiveActions.length}, forms ${source.formDefinitions.length}, form submissions ${source.formSubmissions.length}, supply items ${source.supplyItems.length}, supply transactions ${source.supplyTransactions.length}, training records ${source.trainingRecords.length}, training courses ${source.trainingCourses.length}, training assignments ${source.trainingAssignees.length}, training completions ${source.trainingCompletions.length}, equipment ${source.equipment.length}, LOTO procedures ${source.lotoProcedures.length}, QR codes ${source.scanQrs.length}, scan log ${source.scanEvents.length}`)
    console.log(`Draft mapping written to ${mapPath}. Review the sites, OSHA divisions and roles before running plan.`)

    return
  }

  if (!(await files.exists(mapPath))) throw new Error(`No mapping file at ${mapPath}. Run inventory and review it first.`)
  const mapping = JSON.parse(await files.read(mapPath))

  if (mapping.sourceTenantId !== tenantId || mapping.organizationId !== organizationId) throw new Error('The mapping file is for a different pair of companies.')
  const mappingProblems = map.checkMapping(mapping, {
    locationIds: target.locations.map(row => row.id),
    siteIds: source.sites.map(row => row.id),
    divisions: oshaDivisions(source),
    roleCodes: [...new Set(source.users.flatMap(user => user.roles))]
  }).concat(checkCatchUp(mapping.catchUp))

  if (mappingProblems.length) throw new Error(`Fix the mapping file first:\n- ${mappingProblems.join('\n- ')}`)

  const runId = crypto.randomUUID()
  const plan = buildPlan({ source, target, mapping, runId, operator: operator || 'plan', today })
  const evidenceStore = openEvidenceStore(options['evidence-store'])
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  const base = files.join(out, `${tenantId}-${command}-${stamp}`)

  await files.write(`${base}.json`, JSON.stringify({ command, runId, counts: plan.counts, problems: plan.problems }, null, 2) + '\n', 'application/json')

  if (command === 'plan' || command === 'apply') await files.write(`${base}.sql`, plan.sql, 'application/sql')
  printCounts(plan.counts)
  console.log(`${plan.problems.length} note(s); report: ${base}.json`)
  printCatchUp(plan)
  printDecisions(plan.problems, 'plan')

  if (command === 'plan') {
    console.log(`Nothing written. The SQL apply would run: ${base}.sql`)

    return
  }

  if (command === 'rehearse') {
    console.log(`Rehearsing: running the SQL apply would run, then rolling it back. ${plan.uploads.length} photo(s) would be uploaded; none are.`)
    try {
      targetDb.run(rehearsalSql(plan.sql))
    } catch (failure) {
      throw new Error(`Rehearsal failed; nothing was kept.\n${String(failure.stderr || failure.message).trim()}`)
    }
    console.log('Rehearsal passed: every statement ran, then it was rolled back. Nothing was kept.')

    return
  }

  if (command === 'apply') {
    // Photos first, at paths fixed by their 1.0 record and bytes: if the transaction then fails, the next apply writes
    // the same objects again and nothing points at a stray one.
    if (plan.uploads.length) {
      if (!evidenceStore) throw new Error(`${plan.uploads.length} photo(s) kept inside 1.0 records need uploading: set --evidence-store or FORGE_2X_EVIDENCE_STORE (see the header). Nothing was copied.`)
      for (const upload of plan.uploads) await evidenceStore.put(upload.path, upload.bytes || fs.readFileSync(upload.file), upload.contentType, upload.bucket)
      console.log(`${plan.uploads.length} photo(s) uploaded to ${[...new Set(plan.uploads.map(upload => evidenceStore.describe(upload.bucket)))].join(' and ')}`)
    }

    try {
      targetDb.run(plan.sql)
    } catch (failure) {
      const message = String(failure.stderr || failure.message).trim()

      targetDb.run(
        insert('public.forge_legacy_migration_runs', { id: runId, organization_id: organizationId, source_tenant_id: tenantId, modules: raw(`array[${MODULES.map(lit).join(', ')}]`), mode: 'apply', status: 'failed', operator, problems: [{ message }], finished_at: raw('now()') })
      )
      throw new Error(`Nothing was copied; the transaction was rolled back.\n${message}`)
    }

    console.log(`Copied. Run ${runId}. Next: verify.`)

    return
  }

  // verify
  const { failures, notes } = await verify({ source, targetDb, organizationId, plan, acceptChanged: options['accept-changed'] === 'yes', evidenceStore })

  targetDb.run(
    insert('public.forge_legacy_migration_runs', {
      id: runId,
      organization_id: organizationId,
      source_tenant_id: tenantId,
      modules: raw(`array[${MODULES.map(lit).join(', ')}]`),
      mode: 'verify',
      status: failures.length ? 'failed' : 'succeeded',
      operator,
      counts: plan.counts,
      problems: [...failures, ...notes, ...plan.problems],
      finished_at: raw('now()')
    })
  )

  if (failures.length) {
    console.log(`Verify failed (${failures.length}):`)
    for (const failure of failures.slice(0, 50)) console.log(`- [${failure.module}] ${failure.message}`)
    process.exitCode = 1
  } else console.log(`Verified: everything is copied and unchanged. Run ${runId}. Modules can now be switched.`)

  printDecisions(plan.problems, 'verify')
}

if (require.main === module) {
  main().catch(failure => {
    console.error(failure.message)
    process.exit(1)
  })
}

module.exports = { rehearsalSql, buildPlan, draftMapping, loadSource, loadTarget, verify, connect, openConnections, psqlRunner, oshaDivisions, lit, insert }
