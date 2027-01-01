/**
 * End-to-end check of the Forge 1.0 → 2.0 copy (scripts/legacy-migration/migrate-tenant.cjs), against the local
 * Supabase database and a local 1.0 database (`forge1x_source`, built by dev-source-db.cjs when missing).
 *
 * A 1.0 company is seeded with the awkward cases real data has: payloads stored as JSON strings, spreadsheet-import
 * field names and US dates with a zone, an archived incident and case, an employee number that clashes, a supervisor
 * known only by name, a user who never signed in and one whose access was suspended, OSHA cases kept by division
 * (one division mapped to a site, one to a new location), a recordable case missing its outcome, a duplicate case
 * number, too many days, and Form 300A details in both places 1.0 kept them. OSHA cases with no site or division are
 * placed by their incident, employee (record or name) or establishment, or by the mapping file's oshaUnplaced. Training
 * (LMS courses, assignments, graded completions, training records with certificates) and photos kept inside corrective
 * actions and form answers (data URLs, 1.0 storage keys, links) are copied too, and so are Equipment (a forklift
 * imported from Firebase, a tag 2.0 already uses, a status 2.0 doesn't have, retired and deleted equipment), LOTO
 * procedures (one with 1.0's energy source, isolation point and step rows and photos, on equipment deleted and then
 * restored; one from the Firebase import that names its equipment without linking it and was sent back for correction;
 * one with no equipment record at all; a deleted one) and Scan: a location QR with its scan log and issue report, an
 * equipment QR and a LOTO procedure's QR that wait until the (deleted, then restored) pump and its procedure are in
 * 2.0, and a training-board QR that blocks switching scan until the mapping file's scanUnplaced says where it goes. And
 * the stickers that open in 2.0 what they open in 1.0: one on a LOTO procedure deleted in 1.0 (with its equipment),
 * one that points at nothing, one with no target whose settings name a procedure, and a supply request station.
 *
 * It then runs inventory, plan, apply, apply again (nothing new), verify, switch, a change in 1.0 that blocks the
 * switch, and a different 1.0 company refused for the same 2.0 company. A throwaway 2.0 company is used and removed.
 *
 *   node --experimental-strip-types scripts/legacy-migration/legacy-migration-db.cjs   (needs Docker)
 *
 * On another layout, e.g. 2.0 inside 1.0's Aurora (scripts/aurora/aurora-tools-db.cjs runs it this way): set
 * FORGE_2X_LAYOUT=aurora, FORGE_2X_DATABASE_URL (the login the copy runs as), FORGE_1X_DATABASE_URL (1.0, already
 * built) and FORGE_TEST_ADMIN_URL (a superuser, for seeding and clean-up). FORGE_PSQL_DOCKER runs psql in a container.
 */
const fs = require('fs')
const os = require('os')
const path = require('path')
const assert = require('node:assert/strict')
const crypto = require('crypto')
const { execFileSync } = require('child_process')

const sourceDb = require('./dev-source-db.cjs')
const { layoutNamed, toLayout, parseUrl, pgOptions, runPsql } = require('../aurora/connection.cjs')
const { openDockerPsql } = require('./dockerPsqlSession.cjs')

const CONTAINER = process.env.FORGE_DB_CONTAINER || 'supabase_db_forge-industrial-safety-2-0'
const CLI = path.join(__dirname, 'migrate-tenant.cjs')
const ADMIN = '20000000-0000-4000-8000-000000000001'
const RUN = Date.now().toString(36)
const OUT = fs.mkdtempSync(path.join(os.tmpdir(), 'legacy-migration-'))
// Photos the copy uploads go to a folder standing in for 2.0's forge-evidence storage.
const EVIDENCE = path.join(OUT, 'evidence')

const id = () => crypto.randomUUID()
const T = id()
const OTHER_T = id()
const ORG = id()
const SITE_MILL = id()
const SITE_YARD = id()
const DEPT_PACK = id()
const DEPT_LOAD = id()
const POSITION = id()
const TYPE_FULL = id()
const P_PAT = id()
const P_SAM = id()
const P_JO = id()
const P_CLASH = id()
const U_ADMIN = id()
const U_NEVER = id()
const U_SUSPENDED = id()
const I_APP = id()
const I_IMPORT = id()
const I_ARCHIVED = id()
const I_NODATE = id()
const I_REFUSAL = id()
// 1.0's signature pad saved JPEG data URLs.
const REFUSAL_SIGNATURE = 'data:image/jpeg;base64,' + '/9j/'.repeat(80)
const REFUSAL_FORM = {
  confirmations: { voluntary: true, askedQuestions: true, understandsRisks: true, documentsDecision: true, mayRequestLater: true, doesNotWaiveRights: true },
  servicesOffered: ['clinic', 'ambulance'],
  employeeDecision: 'decline-ambulance',
  employeeStatementAck: true,
  employeeSignature: REFUSAL_SIGNATURE,
  employeeSignedAt: '2025-10-01T08:15',
  witnessName: 'Sam Ortiz',
  witnessTitle: 'Supervisor',
  witnessSignature: REFUSAL_SIGNATURE,
  witnessSignedAt: '2025-10-01T08:20',
  additionalComments: 'Will see own doctor.'
}
const C_DAYS = id()
const C_PRIVACY = id()
const C_DUPLICATE = id()
const C_SITE = id()
const C_ARCHIVED = id()
const C_IMPORTED = id()
const D_PHOTO = id()
const D_PDF = id()
const D_INFECTED = id()
const D_GONE = id()
const D_LATER = id()
const D_WRITEUP = id()
const D_NO_WRITEUP = id()
const DA_WRITTEN = id()
const DA_RESCINDED = id()
const DA_ODD = id()
const DA_DEMOTION = id()
const D_FOREIGN = id()
const CA_INSPECTION = id()
const CA_MANUAL = id()
const CA_QR = id()
const CA_ODD = id()
const CA_ARCHIVED = id()
const F_CHECK = id()
const F_FIREBASE = id()
const F_EMPTY = id()
const F_IMPORTED = id()
const S_SIGN = id()
const S_PERSON = id()
const S_FIREBASE = id()
const S_DRAFT = id()
const S_ORPHAN = id()
const S_ON_IMPORTED = id()
const IMPORTED_TEMPLATE = id()
const IMPORTED_VERSION = id()
const SC_PPE = id()
const SC_HEAR = id()
const R_MAIN = id()
const R_NOSITE = id()
const V_ACME = id()
const IT_GLOVES = id()
const IT_EAR = id()
const IT_HARNESS = id()
const IT_BOTH = id()
const VA_LARGE = id()
const LOT_A = id()
const LOT_A2 = id()
const U_H1 = id()
const U_H2 = id()
const A_GLOVES = id()
const A_LOST = id()
const X_RECEIVE = id()
const X_ISSUE = id()
const X_SCRAP = id()
const X_RESERVE = id()
const R_SIDE = id()
const TF_1 = id()
const X_TOUT = id()
const X_TIN = id()
const PO_1 = id()
const POL_1 = id()
const RC_1 = id()
const CN_1 = id()
const CNL_1 = id()
const CNL_OTHER = id()
const RQ_1 = id()
const RQL_1 = id()
const RQL_CUSTOM = id()
const RQ_2 = id()
const RQL_2 = id()
const KT_1 = id()
const KT_NOSITE = id()
const IN_1 = id()
const X_COUNT_ADJ = id()
const C_BY_INCIDENT = id()
const C_BY_PERSON = id()
const C_BY_NAME = id()
const C_BY_ESTABLISHMENT = id()
const C_UNPLACED = id()
const C_UNPLACED_RECORDABLE = id()
const TS_LOTO = id()
const TS_LOTO_OLD = id()
const TS_LOTO_OLDEST = id()
const TA_1 = id()
const TA_2 = id()
const TAA_PAT = id()
const TAA_SAM = id()
const TAA_LOGIN = id()
const TAA_GONE = id()
const TC_PAT = id()
const TC_ONLINE = id()
const TC_PAPER = id()
const TR_ONLINE = id()
const TR_PAPER = id()
const TQ = id()
const TAT_ONLINE = id()
const TR_FORK = id()
const TR_NUMBER = id()
const TR_NODATE = id()
const TR_ARCHIVED = id()
// Training records for an employee number with no 1.0 personnel record (a former employee), and the cases that keep
// today's behaviour: no employee number at all, an unknown number never completed, and one deleted.
const TR_FORMER = id()
const TR_FORMER_CERT = id()
const TR_NOBODY = id()
const TR_FORMER_NODATE = id()
const TR_FORMER_ARCHIVED = id()
const D_CERT = id()
const D_CERT_WRONG = id()
const D_CERT_FORMER = id()
// Scan: 1.0 QR links with the tokens printed on their stickers (1.0 keeps only the sha256), what they point at, and
// their scan log and audit events.
const QR_LOC = id()
const QR_PUMP = id()
const QR_LOTO = id()
const QR_KIT = id()
const QR_GONE = id()
const EQ_PUMP = id()
const [LK_OPEN, LK_CLOSED, LK_IMPORTED, LK_DELETED] = [id(), id(), id(), id()]
const EQ_LIFT = id()
const EQ_PRESS = id()
const EQ_OLD = id()
const LP_PUMP = id()
const LP_PRESS = id()
const LP_MIXER = id()
const LP_GONE = id()
const LE_PUMP = id()
const LI_PUMP = id()
const LS_SHUT = id()
const LS_ISO = id()
const LS_VERIFY = id()
const QR_TRAIN = id()
// Training activity (port slice 39b).
const TX = Object.fromEntries(['FAIL', 'OPEN', 'PRACTICE', 'GONE', 'PROGRESS', 'ACK_PAT', 'ACK_SAM', 'ACK_LOST', 'PORTAL', 'SITE', 'DEPT', 'OFF', 'NO_QR'].map(name => [name, id()]))
const kioskToken = name => `Kiosk_${name}-${RUN}`
// Training content (port slice 39a).
const TC = Object.fromEntries(['V1', 'V2', 'V3', 'S1', 'S2', 'S3', 'Q1', 'Q2', 'Q_BAD', 'Q_USED', 'Q_DELETED', 'Q_OLD', 'Q_LATE', 'FOLDER', 'M_SLIDES', 'M_PINNED', 'M_HIDDEN', 'M_LOOSE', 'M_LOST', 'D_SLIDES', 'D_PINNED', 'D_HIDDEN', 'D_LOOSE', 'BUILDER', 'Q_BUILDER', 'G_PACK', 'G_YARD', 'GM_PAT', 'GM_SAM', 'GM_GONE', 'GM_LOGIN'].map(name => [name, id()]))
// The three kinds of active 1.0 sticker that once had no place in 2.0 (PRM's last 131): a LOTO procedure deleted in 1.0
// (on equipment deleted too), a sticker that points at nothing, and a safety supply request station. And a LOTO
// sticker kept without a target whose settings still name its procedure.
const EQ_GONE = id()
const LP_DELETED = id()
const LE_DELETED = id()
const QR_LOTO_DELETED = id()
const QR_NOTHING = id()
const QR_NAMED = id()
const QR_STATION = id()
const QR_FORM = id()
const QR_CHOSEN = id()
const QR_SMS = id()
const TOKEN_SMS = crypto.randomBytes(24).toString('base64url')
const SMS_PAT = id()
const SMS_KIM = id()
const TOKEN_LOTO_DELETED = crypto.randomBytes(24).toString('base64url')
const TOKEN_NOTHING = crypto.randomBytes(24).toString('base64url')
const TOKEN_STATION = crypto.randomBytes(24).toString('base64url')
const EV_OPEN = id()
const EV_IDENTIFY = id()
const EV_ISSUE = id()
const EV_PUMP_OUT = id()
const EV_LOTO = id()
const EV_LATER = id()
const AU_PUMP_OUT = id()
const TOKEN_LOC = crypto.randomBytes(24).toString('base64url')
const TOKEN_PUMP = crypto.randomBytes(24).toString('base64url')
const sha256 = value => crypto.createHash('sha256').update(value).digest('hex')
// A 1x1 PNG, as 1.0's apps sent photos (data URLs).
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='
const PNG_URL = `data:image/png;base64,${PNG}`
const SUBJECT = `pw-legacy-sub-${RUN}`
const DOMAIN = `pw-legacy-${RUN}.test`

const LAYOUT = layoutNamed(process.env.FORGE_2X_LAYOUT)
// URL mode: the copy's own connections, plus an administrator for seeding and clean-up.
const URLS = process.env.FORGE_2X_DATABASE_URL
  ? { target: parseUrl(process.env.FORGE_2X_DATABASE_URL), source: parseUrl(process.env.FORGE_1X_DATABASE_URL || ''), admin: process.env.FORGE_TEST_ADMIN_URL }
  : null

if (URLS && !URLS.admin) throw new Error('Set FORGE_TEST_ADMIN_URL (a superuser) along with FORGE_2X_DATABASE_URL.')
if (!URLS && LAYOUT.name !== 'supabase') throw new Error(`The ${LAYOUT.name} layout needs FORGE_2X_DATABASE_URL.`)

const PSQL_ARGS = ['-v', 'ON_ERROR_STOP=1', '-q', '-At', '-F', '|']
const ON_TARGET = { search_path: LAYOUT.searchPath }

// The admin URL, pointed at the database of `connection`.
const adminFor = connection => {
  const url = new URL(URLS.admin)

  url.pathname = new URL(connection.url).pathname

  return parseUrl(url.toString())
}

const psql = (sql, database, user = 'postgres') =>
  execFileSync('docker', ['exec', '-i', CONTAINER, 'psql', '-X', '-U', user, '-d', database || 'postgres', ...PSQL_ARGS], { input: sql, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).trim()

// SQL against 2.0 is written for Supabase's layout (public.x, auth.users) and rewritten for the one under test.
const target = sql => (URLS ? runPsql(URLS.target, PSQL_ARGS, { input: toLayout(sql, LAYOUT), settings: ON_TARGET }).trim() : psql(sql))
// The test plays 1.0 here (seeding, changing records), so it writes as the administrator; the copy itself reads 1.0
// through FORGE_1X_DATABASE_URL, which may be a read-only login.
const source = sql => (URLS ? runPsql(adminFor(URLS.source), PSQL_ARGS, { input: sql }).trim() : psql(sql, sourceDb.DATABASE))
// Replica mode (skip triggers and foreign keys while deleting) needs a superuser; Supabase's postgres login isn't one.
const asSuperuser = (sql, database) => {
  if (!URLS) return psql(sql, database, 'supabase_admin')
  if (database) return runPsql(adminFor(URLS.source), PSQL_ARGS, { input: sql }).trim()

  return runPsql(adminFor(URLS.target), PSQL_ARGS, { input: toLayout(sql, LAYOUT), settings: ON_TARGET }).trim()
}
// Local runs read 1.0 from the Supabase container's forge1x_source; URL runs from FORGE_1X_DATABASE_URL.
const SOURCE_ARGS = URLS ? [] : ['--source-db', sourceDb.DATABASE]
// Reads through a container share one psql session: a `docker exec` for each of these hundreds of checks takes minutes.
let sharedRead = null
const read = sql => {
  if ((URLS && !process.env.FORGE_PSQL_DOCKER) || !/^\s*(select|with)\b/i.test(sql)) return target(sql)
  sharedRead = sharedRead || openDockerPsql(URLS ? { container: process.env.FORGE_PSQL_DOCKER, connection: URLS.target, pgOptions: pgOptions(ON_TARGET) } : { container: CONTAINER })

  return sharedRead(URLS ? toLayout(sql, LAYOUT) : sql).trim()
}
const rows = sql => {
  const output = read(sql)

  return output ? output.split('\n') : []
}
const one = read

const cli = (args, { fail = false, env = {} } = {}) => {
  try {
    const output = execFileSync(process.execPath, ['--experimental-strip-types', '--no-warnings', CLI, ...args, '--tenant', T, '--org', ORG, ...SOURCE_ARGS, '--out', OUT], {
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'pipe'],
      // LOTO procedures read one at a time, so the batched reading of their whole rows runs across batches.
      env: { ...process.env, FORGE_2X_EVIDENCE_STORE: EVIDENCE, FORGE_S3_BUCKET: '', FORGE_COPY_LOTO_BATCH: '1', ...env }
    })

    if (fail) assert.fail(`Expected ${args[0]} to fail:\n${output}`)

    return output
  } catch (failure) {
    if (!fail || failure.code === 'ERR_ASSERTION') throw failure

    return String(failure.stdout) + String(failure.stderr)
  }
}

const q = value => (value === null ? 'null' : `'${String(value).replace(/'/g, "''")}'`)
const json = value => `${q(typeof value === 'string' ? value : JSON.stringify(value))}::jsonb`

// ---------------------------------------------------------------------------
// 1.0 company
// ---------------------------------------------------------------------------

const seedSource = () => {
  const form300A = (overrides = {}) => ({ establishmentName: 'Main Mill', street: '1 Mill Rd', city: 'Stuttgart', state: 'AR', zip: '72160', naics: '311212', annualAverageEmployees: 40, totalHoursWorked: 81000, companyExecutive: 'Dana Reyes', executiveTitle: 'Plant Manager', phone: '555-0100', certificationDate: '2026-01-15', ...overrides })

  // The import stored some payloads as JSON text, and one of them twice over.
  const importPayload = JSON.stringify(JSON.stringify({ IncidentDateTime: '07/21/2025 04:16 PM CDT', PersonAffected: 'Jo Smith', category: 'near-misses', severity: 'low', status: 'in-workflow', Division: 'Shipping', IncidentDescription: 'Pallet slid off the forks.' }))

  source(`
    insert into tenants (id, tenant_key, slug, legal_name, display_name, timezone) values
      (${q(T)}, 'pw-legacy-${RUN}', 'pw-legacy-${RUN}', 'PW Legacy Mill LLC', 'PW Legacy Mill', 'America/Chicago'),
      (${q(OTHER_T)}, 'pw-legacy-other-${RUN}', 'pw-legacy-other-${RUN}', 'PW Other', 'PW Other', 'America/Chicago');

    insert into tenant_settings (id, tenant_id, namespace, setting_key, value_json) values
      (${q(id())}, ${q(T)}, 'industrial', 'personnel.divisions', ${json(['Milling', 'Shipping', 'Office'])}),
      (${q(id())}, ${q(T)}, 'industrial', 'osha.form300A.divisions', ${json({ milling: { 2025: form300A() }, shipping: { 2025: form300A({ establishmentName: 'Shipping', certificationDate: '' }) } })});

    insert into industrial_sites (id, tenant_id, name, status, site_key, city, state_province, source_payload) values
      (${q(SITE_MILL)}, ${q(T)}, 'Main  Mill', 'ACTIVE', 'MM', 'Stuttgart', 'AR', ${json({ oshaForm300A: { 2025: form300A() } })}),
      (${q(SITE_YARD)}, ${q(T)}, 'North Yard', 'ACTIVE', 'NY', null, null, '{}'::jsonb);

    insert into industrial_departments (id, tenant_id, site_id, name, status, division_name, archived_at) values
      (${q(DEPT_PACK)}, ${q(T)}, ${q(SITE_MILL)}, 'Packing', 'ACTIVE', 'Milling', null),
      (${q(DEPT_LOAD)}, ${q(T)}, ${q(SITE_YARD)}, 'Loading', 'ARCHIVED', 'Shipping', now());

    insert into industrial_positions (id, tenant_id, department_id, name, status) values (${q(POSITION)}, ${q(T)}, ${q(DEPT_PACK)}, 'Operator', 'ACTIVE');
    insert into industrial_employment_types (id, tenant_id, name, status) values (${q(TYPE_FULL)}, ${q(T)}, 'Full Time', 'ACTIVE');

    insert into persons (id, tenant_id, forge_person_number, first_name, last_name, display_name, email) values
      (${q(U_ADMIN)}, ${q(T)}, 'FP-${RUN}A', 'Dana', 'Reyes', 'Dana Reyes', 'dana@${DOMAIN}');
    insert into users (id, tenant_id, person_id, primary_email, status) values
      (${q(U_ADMIN)}, ${q(T)}, ${q(U_ADMIN)}, 'dana@${DOMAIN}', 'ACTIVE'),
      (${q(U_NEVER)}, ${q(T)}, null, 'never@${DOMAIN}', 'INVITED'),
      (${q(U_SUSPENDED)}, ${q(T)}, null, 'gone@${DOMAIN}', 'ACTIVE');
    insert into authentication_identities (id, tenant_id, user_id, provider, provider_subject) values
      (${q(id())}, ${q(T)}, ${q(U_ADMIN)}, 'COGNITO', ${q(SUBJECT)}),
      (${q(id())}, ${q(T)}, ${q(U_SUSPENDED)}, 'COGNITO', ${q(SUBJECT + '-gone')});
  `)

  const membership = { admin: id(), never: id(), suspended: id() }
  const role = id()

  source(`
    insert into user_tenant_memberships (id, tenant_id, user_id, status) values
      (${q(membership.admin)}, ${q(T)}, ${q(U_ADMIN)}, 'ACTIVE'),
      (${q(membership.never)}, ${q(T)}, ${q(U_NEVER)}, 'ACTIVE'),
      (${q(membership.suspended)}, ${q(T)}, ${q(U_SUSPENDED)}, 'SUSPENDED');
    insert into roles (id, tenant_id, code, name) values (${q(role)}, ${q(T)}, 'tenant_admin', 'Company admin');
    insert into membership_role_assignments (id, tenant_id, membership_id, role_id, status, granted_by_user_id) values
      (${q(id())}, ${q(T)}, ${q(membership.admin)}, ${q(role)}, 'ACTIVE', ${q(U_ADMIN)});

    insert into industrial_personnel (id, tenant_id, site_id, department_id, position_id, employment_type_id, employee_number, display_name, first_name, last_name,
                                      email, hire_date, date_of_birth, gender, street, city, state, zip, supervisor_name, division_name, user_auth_id, status,
                                      emergency_contact_1_name, emergency_contact_1_phone, emergency_contact_1_relationship, is_company_driver) values
      (${q(P_PAT)}, ${q(T)}, ${q(SITE_MILL)}, ${q(DEPT_PACK)}, ${q(POSITION)}, ${q(TYPE_FULL)}, 'EMP-0042', 'Pat Lee', 'Pat', 'Lee',
       'pat@${DOMAIN}', '2019-04-01', '1988-02-03', 'MALE', '9 Elm St', 'Stuttgart', 'AR', '72160', 'Sam  Ortiz', 'Milling', ${q(U_ADMIN)}, 'ACTIVE',
       'Chris Lee', '555-0111', 'Spouse', true),
      (${q(P_SAM)}, ${q(T)}, ${q(SITE_MILL)}, ${q(DEPT_PACK)}, null, null, '7', 'Sam Ortiz', 'Sam', 'Ortiz',
       null, null, null, null, null, null, null, null, null, 'Milling', null, 'ACTIVE', null, null, null, false),
      (${q(P_JO)}, ${q(T)}, null, null, null, null, null, 'Smith, Jo', null, null,
       null, null, null, null, null, null, null, null, 'Nobody Known', 'Shipping', null, 'TERMINATED', null, null, null, false),
      (${q(P_CLASH)}, ${q(T)}, ${q(SITE_YARD)}, null, null, null, '42', 'Kim Diaz', 'Kim', 'Diaz',
       null, null, null, null, null, null, null, null, null, null, null, 'ACTIVE', null, null, null, false);
    update industrial_personnel set department_name = 'Loading' where id = ${q(P_JO)};

    insert into industrial_incidents (id, tenant_id, site_id, title, status, source_payload, created_at, updated_at, archived_at) values
      (${q(I_APP)}, ${q(T)}, ${q(SITE_MILL)}, 'Hand caught in conveyor', 'ACTIVE',
       ${json({ category: 'injuries', severity: 'serious', status: 'closed', dateOccurred: '2025-07-21T16:04', personnelId: P_PAT, personAffected: 'Pat Lee', witnessNames: 'Kim Diaz, Lee Park & Ana Cruz', reportedBy: 'Sam Ortiz', reportedByTitle: 'Supervisor', division: 'Milling', description: 'Reached past the guard.', incidentTypeName: 'Laceration', attachments: [{ documentId: D_PHOTO, fileName: 'photo.jpg' }, { documentId: D_PDF, fileName: 'statement.pdf' }, { documentId: D_INFECTED, fileName: 'bad.pdf' }, { documentId: D_GONE, fileName: 'lost.jpg' }, { documentId: D_FOREIGN, fileName: 'payroll.xlsx' }, { name: 'old-scan.pdf' }], workersCompRelevant: true })},
       '2025-07-21 22:00+00', '2025-08-01 15:00+00', null),
      (${q(I_IMPORT)}, ${q(T)}, null, null, 'ACTIVE', ${q(importPayload)}::jsonb, '2025-07-22 10:00+00', '2025-07-22 10:00+00', null),
      (${q(I_ARCHIVED)}, ${q(T)}, null, 'Entered twice', 'ACTIVE', '{}'::jsonb, '2025-08-01 10:00+00', '2025-08-01 10:00+00', now()),
      (${q(I_NODATE)}, ${q(T)}, ${q(SITE_YARD)}, 'Spill near dock', 'ACTIVE', ${json({ category: 'environmental' })}, '2025-09-05 14:00+00', '2025-09-05 14:00+00', null),
      (${q(I_REFUSAL)}, ${q(T)}, ${q(SITE_MILL)}, 'Declined the clinic', 'ACTIVE',
       ${json({ category: 'medical-refusals', severity: 'low', dateOccurred: '2025-10-01T08:00', personAffected: 'Kim Diaz', medicalRefusalAcknowledgment: REFUSAL_FORM })},
       '2025-10-01 14:00+00', '2025-10-01 14:00+00', null);

    insert into industrial_osha_cases (id, tenant_id, site_id, title, status, record_date, personnel_id, source_payload, created_at, updated_at, archived_at) values
      (${q(C_DAYS)}, ${q(T)}, ${q(SITE_MILL)}, 'Pat Lee', 'OPEN', '2025-07-21', ${q(P_PAT)},
       ${json({ caseNumber: '3', incidentId: I_APP, recordabilityStatus: 'RECORDABLE', caseOutcome: 'DAYS_AWAY', illnessCategory: '1', daysAway: 200, restrictedDays: 10, division: 'Milling', jobTitle: 'Operator', timeOfEvent: '4:04', timeOfEventAmPm: 'PM', gender: 'M', treatedInEr: 'true' })},
       now(), now(), null),
      (${q(C_PRIVACY)}, ${q(T)}, null, 'Privacy case', 'OPEN', '2025-03-02', null,
       ${json(JSON.stringify({ privacyCase: true, injuryDate: '2025-03-02', employeeName: 'Alex Moore', division: 'Shipping', caseNumber: '1' }))},
       now(), now(), null),
      (${q(C_DUPLICATE)}, ${q(T)}, ${q(SITE_MILL)}, 'Sam Ortiz', 'OPEN', '2025-10-02', ${q(P_SAM)},
       ${json({ caseNumber: '3', recordable: true, caseOutcome: 'other', illnessCategory: 'injury', division: 'Milling', injuryDate: '2025-10-02' })},
       now(), now(), null),
      (${q(C_SITE)}, ${q(T)}, ${q(SITE_YARD)}, 'Kim Diaz', 'OPEN', '2025-11-12', ${q(P_CLASH)},
       ${json({ recordability: 'not recordable', injuryDate: '11/12/2025' })},
       now(), now(), null),
      (${q(C_ARCHIVED)}, ${q(T)}, ${q(SITE_MILL)}, 'Removed', 'OPEN', '2025-05-05', null,
       ${json({ caseNumber: '9', employeeName: 'Removed Case', recordability: 'RECORDABLE', caseOutcome: 'OTHER_RECORDABLE', illnessCategory: '6', division: 'Milling' })},
       now(), now(), now()),
      (${q(C_IMPORTED)}, ${q(T)}, null, 'Jo Smith', 'OPEN', '2025-07-21', null,
       ${json({ incidentId: 'fb-incident-0001', recordability: 'NOT_RECORDABLE' })},
       now(), now(), null),
      -- Drafts with no site or division, as most of a real company's unplaced cases are: placed by their incident, the
      -- employee's record, the employee's name, an establishment path naming a division; one only a room names, and a
      -- complete recordable one nothing places.
      (${q(C_BY_INCIDENT)}, ${q(T)}, null, 'Spill', 'OPEN', null, null, ${json({ incidentId: '', awsIncidentId: I_NODATE, recordabilityStatus: 'PENDING', injuryDate: '2024-06-01', employeeName: 'Dock Hand' })}, now(), now(), null),
      (${q(C_BY_PERSON)}, ${q(T)}, null, 'Sam Ortiz', 'OPEN', null, ${q(P_SAM)}, ${json({ recordabilityStatus: 'PENDING', injuryDate: '2024-06-02' })}, now(), now(), null),
      (${q(C_BY_NAME)}, ${q(T)}, null, 'Kim', 'OPEN', null, null, ${json({ recordabilityStatus: 'PENDING', injuryDate: '2024-06-03', employeeName: 'Kim  Diaz' })}, now(), now(), null),
      (${q(C_BY_ESTABLISHMENT)}, ${q(T)}, null, 'Ana', 'OPEN', null, null, ${json({ recordabilityStatus: 'PENDING', injuryDate: '2024-06-04', employeeName: 'Ana Cruz', establishment: 'PW Legacy Mill / Shipping / Dock 2' })}, now(), now(), null),
      (${q(C_UNPLACED)}, ${q(T)}, null, 'Lee', 'OPEN', null, null, ${json({ recordabilityStatus: 'PENDING', injuryDate: '2024-06-05', employeeName: 'Lee Park', establishmentName: '5th Floor' })}, now(), now(), null),
      (${q(C_UNPLACED_RECORDABLE)}, ${q(T)}, null, 'Max', 'OPEN', null, null, ${json({ recordabilityStatus: 'RECORDABLE', caseOutcome: 'OTHER_RECORDABLE', illnessCategory: '1', injuryDate: '2024-06-06', employeeName: 'Max Hill' })}, now(), now(), null);
    update industrial_incidents set source_document_id = 'fb-incident-0001' where id = ${q(I_IMPORT)};

    -- Incident files as 1.0 stores them (the bytes are in 1.0's S3 bucket, which 2.0 keeps).
    -- One belongs to another part of 1.0 (source isn't INDUSTRIAL_INCIDENT): 1.0 won't serve it from the incident.
    insert into forge_documents (id, tenant_id, original_filename, stored_filename, object_key, bucket_name, mime_type, file_size_bytes, malware_scan_status, upload_status, uploaded_at, uploaded_by_user_id, source) values
      ${[
        [D_PHOTO, 'photo.jpg', 'image/jpeg', 48213, 'CLEAN', U_ADMIN],
        [D_PDF, 'statement.pdf', 'application/pdf', 9120, 'PENDING', U_NEVER],
        [D_INFECTED, 'bad.pdf', 'application/pdf', 777, 'INFECTED', U_ADMIN],
        [D_LATER, 'later.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 30000, 'CLEAN', U_ADMIN],
        [D_FOREIGN, 'payroll.xlsx', 'application/vnd.ms-excel', 5000, 'CLEAN', U_ADMIN, 'RMS_WEB'],
        [D_WRITEUP, 'writeup.pdf', 'application/pdf', 4096, 'CLEAN', U_ADMIN, 'INDUSTRIAL_PERSONNEL_DISCIPLINE']
      ]
        .map(([doc, name, mime, size, scan, user, origin = 'INDUSTRIAL_INCIDENT']) => `(${q(doc)}, ${q(T)}, ${q(name)}, ${q(doc + '-' + name)}, ${q(`tenants/${T}/incidents/${I_APP}/attachments/${doc}-${name}`)}, 'forge-docs-test', ${q(mime)}, ${size}, ${q(scan)}, 'COMPLETE', '2025-07-22 09:00+00', ${q(user)}, ${q(origin)})`)
        .join(',\n      ')};

    -- Corrective actions as 1.0's different writers leave them: inspection completion (no priority, inline photos,
    -- closed out by link), the manual form (ACTIVE, typed priority), a QR issue report (the person is the reporter),
    -- an import with words 2.0 doesn't know, and one deleted in 1.0.
    insert into industrial_corrective_actions (id, tenant_id, site_id, department_id, parent_entity_type, title, finding, required_action, priority, status,
                                               assigned_personnel_id, owner_name, due_date, completed_at, closeout_completed_by_name, evidence_notes,
                                               source_payload, created_at, updated_at, archived_at) values
      (${q(CA_INSPECTION)}, ${q(T)}, ${q(SITE_MILL)}, ${q(DEPT_PACK)}, 'INSPECTION', 'Guard missing on conveyor', 'No guard on the tail pulley', 'Fit a guard', null, 'COMPLETED',
       ${q(P_PAT)}, 'Pat Lee', '2025-08-15', '2025-08-10 15:00+00', 'Close-out link', 'Guard fitted',
       ${json({
         inspectionTitle: 'Weekly walk',
         photos: [{ id: 'p1', fileName: 'guard.png', contentType: 'image/png', dataUrl: PNG_URL }],
         // The same photo again at close-out, one that isn't the image it claims to be, and one kept in 1.0's storage.
         closeoutPhotos: [
           { id: 'p1', dataUrl: PNG_URL },
           { id: 'p2', dataUrl: 'data:image/jpeg;base64,AAAA' },
           { id: 'p3', fileName: 'shelf.jpg', contentType: 'image/jpeg', objectKey: `tenants/${T}/sanitation/insp-1/p3.jpg`, sizeBytes: 5120 }
         ]
       })},
       '2025-08-01 12:00+00', '2025-08-10 15:00+00', null),
      (${q(CA_MANUAL)}, ${q(T)}, null, null, 'MANUAL', 'Repaint walkway lines', null, null, 'High', 'ACTIVE',
       null, 'Jo Who', '2025-09-01', null, null, null, ${json({ title: 'Repaint walkway lines' })}, '2025-08-02 12:00+00', '2025-08-02 12:00+00', null),
      (${q(CA_QR)}, ${q(T)}, ${q(SITE_YARD)}, null, 'QR_ISSUE', 'Leak at pump 3', null, null, 'MEDIUM', 'OPEN',
       ${q(P_SAM)}, 'Sam Ortiz', null, null, null, null, ${json({ source: 'QR_ISSUE', qrLinkId: QR_LOC, category: 'Leak', immediateHazard: true, reporterPersonnelId: P_SAM, reporterName: 'Sam Ortiz', photos: [{ id: 'f1', url: 'https://firebasestorage.example/leak.jpg' }, { id: 'f2', fileName: 'leak.png', contentType: 'image/png', dataUrl: PNG_URL }] })}, '2025-08-03 12:00+00', '2025-08-03 12:00+00', null),
      (${q(CA_ODD)}, ${q(T)}, null, null, 'auditFinding', 'Imported action', null, null, 'P1', 'WAITING',
       null, null, null, null, null, null, '{}'::jsonb, '2025-08-04 12:00+00', '2025-08-04 12:00+00', null),
      (${q(CA_ARCHIVED)}, ${q(T)}, null, null, 'MANUAL', 'Deleted one', null, null, null, 'ARCHIVED',
       null, null, null, null, null, null, '{}'::jsonb, '2025-08-05 12:00+00', '2025-08-05 12:00+00', '2025-08-06 12:00+00');

    -- Forms as 1.0 keeps them: one built in 1.0 (fields in schema_json, on the Main Mill site), one from the Firebase
    -- import (fields only in the payload, as JSON text, named by its Firestore id), one with no fields, and one the
    -- company already brought into 2.0 through Forms → Import from 1.0.
    insert into industrial_form_definitions (id, tenant_id, site_id, title, status, version, schema_json, source_system, source_collection, source_document_id, source_payload, created_at, updated_at) values
      (${q(F_CHECK)}, ${q(T)}, ${q(SITE_MILL)}, 'Guarding check', 'ACTIVE', '1',
       ${json({ category: 'Safety', fields: [{ id: 'employee', label: 'Employee Number', type: 'employeeNumber' }, { id: 'guards', label: 'Guards in place', type: 'yesno', required: true }, { id: 'Supervisor Sig', label: 'Supervisor Signature', type: 'signature' }, { id: 'photos', label: 'Photos', type: 'photo' }] })},
       'FORGE', null, null, '{}'::jsonb, '2025-01-05 12:00+00', '2025-01-05 12:00+00'),
      (${q(F_FIREBASE)}, ${q(T)}, null, 'Toolbox talk', 'ACTIVE', '1', '{}'::jsonb, 'FIREBASE', 'formTemplates', 'fb-form-1',
       ${json(JSON.stringify({ name: 'Toolbox talk', fields: [{ id: 'q1', label: 'Topic', type: 'text' }] }))}, '2024-06-01 12:00+00', '2024-06-01 12:00+00'),
      (${q(F_EMPTY)}, ${q(T)}, null, 'Blank', 'ACTIVE', '1', ${json({ fields: [] })}, 'FORGE', null, null, '{}'::jsonb, '2025-01-06 12:00+00', '2025-01-06 12:00+00'),
      (${q(F_IMPORTED)}, ${q(T)}, null, 'LOTO acknowledgment', 'ACTIVE', '1', ${json({ fields: [{ id: 'ack', label: 'I have read the policy', type: 'checkbox' }] })}, 'FORGE', null, null, '{}'::jsonb, '2025-01-07 12:00+00', '2025-01-07 12:00+00');

    -- Submissions: waiting for a supervisor, found by employee number, with a photo kept inline; linked by 1.0's own
    -- person id; a Firebase one keyed by Firestore form id with answers only in the payload; a draft with an unknown
    -- employee number; one whose form is gone; and one on the form imported into 2.0 earlier.
    insert into industrial_form_submissions (id, tenant_id, form_definition_id, site_id, title, status, answers, source_document_id, source_payload, submitted_at, created_at, updated_at) values
      (${q(S_SIGN)}, ${q(T)}, ${q(F_CHECK)}, ${q(SITE_MILL)}, 'Guarding check', 'PENDING_SIGNATURE',
       ${json({ employee: 'EMP-0007', guards: 'NO', guards__notes: 'Missing on line 2', photos: [{ id: 'p1', fileName: 'a.png', contentType: 'image/png', dataUrl: PNG_URL }] })},
       null, '{}'::jsonb, '2025-03-01 15:00+00', '2025-03-01 15:00+00', '2025-03-01 15:00+00'),
      (${q(S_PERSON)}, ${q(T)}, ${q(F_CHECK)}, null, null, 'SUBMITTED', ${json({ personnel_id: P_PAT, guards: 'YES' })}, null, '{}'::jsonb, '2025-02-01 15:00+00', '2025-02-01 15:00+00', '2025-02-01 15:00+00'),
      (${q(S_FIREBASE)}, ${q(T)}, null, null, 'Toolbox talk', 'SUBMITTED', '{}'::jsonb, 'fb-sub-1',
       ${json({ templateId: 'fb-form-1', responses: { q1: 'Ladders' } })}, '2025-04-01 15:00+00', '2025-04-01 15:00+00', '2025-04-01 15:00+00'),
      (${q(S_DRAFT)}, ${q(T)}, ${q(F_CHECK)}, null, null, 'DRAFT', ${json({ employee: '9999' })}, null, '{}'::jsonb, '2024-12-01 15:00+00', '2024-12-01 15:00+00', '2024-12-01 15:00+00'),
      (${q(S_ORPHAN)}, ${q(T)}, null, null, 'Lost', 'SUBMITTED', ${json({ a: 1 })}, null, ${json({ templateId: 'no-such-form' })}, '2025-05-01 15:00+00', '2025-05-01 15:00+00', '2025-05-01 15:00+00'),
      (${q(S_ON_IMPORTED)}, ${q(T)}, ${q(F_IMPORTED)}, null, null, 'SUBMITTED', ${json({ ack: true })}, null, '{}'::jsonb, '2025-05-02 15:00+00', '2025-05-02 15:00+00', '2025-05-02 15:00+00');

    -- Safety Supplies: a system and a custom category, a supply room on the mill site and one with no site, a vendor
    -- with a two-line address, gloves in sizes (max below min in 1.0), lot-controlled ear plugs with expiry (one lot
    -- entered twice), harnesses (one on the shelf, one with Pat), an item that tracked lots and serials at once, stock
    -- with a reservation, PPE held and PPE lost, and history: a receipt, an issue, a scrap and a reservation.
    insert into industrial_supply_categories (id, tenant_id, code, name, is_system) values
      (${q(SC_PPE)}, ${q(T)}, 'PPE', 'Personal Protective Equipment', true),
      (${q(SC_HEAR)}, ${q(T)}, 'HEARING', 'Hearing protection', false);
    insert into industrial_supply_locations (id, tenant_id, site_id, location_type, code, name) values
      (${q(R_MAIN)}, ${q(T)}, ${q(SITE_MILL)}, 'SUPPLY_ROOM', 'MAIN', 'Main crib'),
      (${q(R_NOSITE)}, ${q(T)}, null, 'VEHICLE', 'TRUCK', 'Truck 9');
    insert into industrial_supply_vendors (id, tenant_id, vendor_number, name, address, sales_rep_name, status) values
      (${q(V_ACME)}, ${q(T)}, 'VEN-000001', 'Acme Safety', E'1 Main St\nSuite 4\nLittle Rock AR', 'Kim', 'ACTIVE');
    insert into industrial_supply_items (id, tenant_id, item_number, name, category_id, inventory_type, unit_of_measure, minimum_quantity, maximum_quantity,
                                         reorder_point, lot_tracking_required, expiration_tracking_required, serial_tracking_required, inspection_required,
                                         inspection_frequency_days, ansi_standard, primary_location_id, average_unit_cost) values
      (${q(IT_GLOVES)}, ${q(T)}, 'SSI-000003', 'Cut gloves', ${q(SC_PPE)}, 'CONSUMABLE', 'pr', 5, 2, 10, false, false, false, false, null, 'ANSI A4', ${q(R_MAIN)}, 2.5),
      (${q(IT_EAR)}, ${q(T)}, 'SSI-000004', 'Ear plugs', ${q(SC_HEAR)}, 'LOT_CONTROLLED', 'BOX', 0, null, 0, true, true, false, false, null, null, null, null),
      (${q(IT_HARNESS)}, ${q(T)}, 'SSI-000005', 'Harness', ${q(SC_PPE)}, 'SERIALIZED', 'EA', 0, null, 0, false, false, true, true, 180, null, null, null),
      (${q(IT_BOTH)}, ${q(T)}, 'SSI-000006', 'Gas monitor', null, 'REUSABLE', 'EA', 0, null, 0, true, false, true, false, null, null, null, null);
    insert into industrial_supply_item_variants (id, tenant_id, item_id, variant_code, name) values (${q(VA_LARGE)}, ${q(T)}, ${q(IT_GLOVES)}, 'L', 'Large');
    insert into industrial_supply_location_inventory (id, tenant_id, item_id, variant_id, location_id, quantity_on_hand, quantity_reserved, quantity_available, reorder_point, average_unit_cost) values
      (${q(id())}, ${q(T)}, ${q(IT_GLOVES)}, ${q(VA_LARGE)}, ${q(R_MAIN)}, 38, 2, 36, 10, 2.5),
      (${q(id())}, ${q(T)}, ${q(IT_EAR)}, null, ${q(R_MAIN)}, 105, 0, 105, null, null);
    insert into industrial_supply_lots (id, tenant_id, item_id, location_id, lot_number, quantity, expiration_date, date_received, status, created_at) values
      (${q(LOT_A)}, ${q(T)}, ${q(IT_EAR)}, ${q(R_MAIN)}, 'LOT-A', 100, '2027-01-01', '2025-01-02', 'CURRENT', '2025-01-02 12:00+00'),
      (${q(LOT_A2)}, ${q(T)}, ${q(IT_EAR)}, ${q(R_MAIN)}, 'lot-a', 5, '2027-01-01', '2025-02-02', 'CURRENT', '2025-02-02 12:00+00');
    insert into industrial_supply_serials (id, tenant_id, item_id, location_id, forge_asset_number, manufacturer_serial_number, assigned_personnel_id, condition, status, next_inspection_at) values
      (${q(U_H1)}, ${q(T)}, ${q(IT_HARNESS)}, ${q(R_MAIN)}, 'FAS-000002', 'HX-1', null, 'GOOD', 'AVAILABLE', '2026-03-01 00:00+00'),
      (${q(U_H2)}, ${q(T)}, ${q(IT_HARNESS)}, null, 'FAS-000003', 'HX-2', ${q(P_PAT)}, 'POOR', 'ASSIGNED', null);
    insert into industrial_supply_employee_assignments (id, tenant_id, personnel_id, item_id, variant_id, serial_id, quantity, issue_date, replacement_due_date, status, return_condition, updated_at) values
      (${q(A_GLOVES)}, ${q(T)}, ${q(P_PAT)}, ${q(IT_GLOVES)}, ${q(VA_LARGE)}, null, 1, '2025-06-01', '2025-12-01', 'ASSIGNED', null, '2025-06-01 12:00+00'),
      (${q(A_LOST)}, ${q(T)}, ${q(P_SAM)}, ${q(IT_HARNESS)}, null, ${q(U_H2)}, 1, '2025-01-01', null, 'LOST', null, '2025-07-01 12:00+00');
    insert into industrial_supply_transactions (id, tenant_id, item_id, variant_id, lot_id, transaction_type, quantity, previous_quantity, new_quantity, source_location_id,
                                                destination_location_id, personnel_id, department_id, unit_cost, reason, performed_by, created_at) values
      (${q(X_RECEIVE)}, ${q(T)}, ${q(IT_GLOVES)}, ${q(VA_LARGE)}, null, 'RECEIVE', 40, 0, 40, null, ${q(R_MAIN)}, null, null, 2.5, null, ${q(U_ADMIN)}, '2025-05-01 14:00+00'),
      (${q(X_ISSUE)}, ${q(T)}, ${q(IT_GLOVES)}, ${q(VA_LARGE)}, null, 'ISSUE', -2, 40, 38, ${q(R_MAIN)}, null, ${q(P_PAT)}, ${q(DEPT_PACK)}, 2.5, null, ${q(U_ADMIN)}, '2025-05-02 14:00+00'),
      (${q(X_SCRAP)}, ${q(T)}, ${q(IT_EAR)}, null, ${q(LOT_A)}, 'SCRAP', -1, 106, 105, ${q(R_MAIN)}, null, null, null, null, 'wet', null, '2025-05-03 14:00+00'),
      (${q(X_RESERVE)}, ${q(T)}, ${q(IT_GLOVES)}, ${q(VA_LARGE)}, null, 'RESERVE', 0, 38, 38, ${q(R_MAIN)}, null, null, null, null, null, null, '2025-05-04 14:00+00');

    -- The work around the stock, open and closed: a second room and a transfer into it, the issue signed for, a
    -- purchase order part received (its receipt written with the RECEIVE above), a count waiting for approval (one
    -- line counted in another room), Pat's approved request holding the 2 reserved above (and a custom line), a
    -- contractor's QR request already fulfilled, a ready first-aid kit and one in the room with no site, a failed
    -- harness inspection with a photo, settings, and a recall 1.0 had no screen for.
    insert into industrial_supply_locations (id, tenant_id, site_id, location_type, code, name) values
      (${q(R_SIDE)}, ${q(T)}, ${q(SITE_MILL)}, 'CABINET', 'SIDE', 'Side cabinet');
    insert into industrial_supply_transfers (id, tenant_id, transfer_number, source_location_id, destination_location_id, status, notes, created_by, created_at) values
      (${q(TF_1)}, ${q(T)}, 'TRF-000003', ${q(R_MAIN)}, ${q(R_SIDE)}, 'COMPLETED', 'Stock the cabinet', ${q(U_ADMIN)}, '2025-05-05 14:00+00');
    insert into industrial_supply_transactions (id, tenant_id, item_id, variant_id, transaction_type, quantity, previous_quantity, new_quantity, source_location_id,
                                                destination_location_id, related_transfer_id, related_count_id, created_at) values
      (${q(X_TOUT)}, ${q(T)}, ${q(IT_EAR)}, null, 'TRANSFER_OUT', -5, 110, 105, ${q(R_MAIN)}, ${q(R_SIDE)}, ${q(TF_1)}, null, '2025-05-05 14:00+00'),
      (${q(X_TIN)}, ${q(T)}, ${q(IT_EAR)}, null, 'TRANSFER_IN', 5, 0, 5, ${q(R_MAIN)}, ${q(R_SIDE)}, ${q(TF_1)}, null, '2025-05-05 14:00:01+00'),
      (${q(X_COUNT_ADJ)}, ${q(T)}, ${q(IT_EAR)}, null, 'ADJUST', 0, 105, 105, ${q(R_MAIN)}, null, null, ${q(CN_1)}, '2025-05-06 15:00+00');
    update industrial_supply_transactions set recipient_printed_name = 'Pat L.', recipient_signature_data_url = 'data:image/png;base64,iVBORw0KGgo=', recipient_signed_at = '2025-05-02 14:00+00'
      where id = ${q(X_ISSUE)};
    insert into industrial_supply_purchase_orders (id, tenant_id, po_number, vendor_id, order_date, ship_to_location_id, subtotal, tax_amount, shipping_amount, total, status, created_at, updated_at) values
      (${q(PO_1)}, ${q(T)}, 'PO-000004', ${q(V_ACME)}, '2025-04-20', ${q(R_MAIN)}, 125, 10, 5, 140, 'PARTIAL', '2025-04-20 14:00+00', '2025-05-01 14:00+00');
    insert into industrial_supply_purchase_order_items (id, tenant_id, purchase_order_id, item_id, variant_id, quantity_ordered, quantity_received, unit_price, line_total) values
      (${q(POL_1)}, ${q(T)}, ${q(PO_1)}, ${q(IT_GLOVES)}, ${q(VA_LARGE)}, 50, 40, 2.5, 125);
    update industrial_supply_transactions set related_po_id = ${q(PO_1)} where id = ${q(X_RECEIVE)};
    insert into industrial_supply_receipts (id, tenant_id, receipt_number, purchase_order_id, location_id, received_by, notes, created_at) values
      (${q(RC_1)}, ${q(T)}, 'RCT-000002', ${q(PO_1)}, ${q(R_MAIN)}, ${q(U_ADMIN)}, 'Short 10', '2025-05-01 14:00:00.2+00');
    insert into industrial_supply_counts (id, tenant_id, count_number, count_type, location_id, blind, status, created_by, submitted_by, submitted_at, created_at) values
      (${q(CN_1)}, ${q(T)}, 'CNT-000007', 'CYCLE', ${q(R_MAIN)}, true, 'PENDING_APPROVAL', ${q(U_ADMIN)}, ${q(U_ADMIN)}, '2025-05-06 15:00+00', '2025-05-06 14:00+00');
    insert into industrial_supply_count_items (id, tenant_id, count_id, item_id, variant_id, location_id, expected_quantity, actual_quantity, variance) values
      (${q(CNL_1)}, ${q(T)}, ${q(CN_1)}, ${q(IT_GLOVES)}, ${q(VA_LARGE)}, ${q(R_MAIN)}, 38, 37, -1),
      (${q(CNL_OTHER)}, ${q(T)}, ${q(CN_1)}, ${q(IT_EAR)}, null, ${q(R_SIDE)}, 5, 5, 0);
    insert into industrial_supply_requests (id, tenant_id, request_number, personnel_id, department_id, location_id, reason, status, priority, source, requestor_type,
                                            approved_by, approved_at, created_by, submitted_at, created_at, updated_at) values
      (${q(RQ_1)}, ${q(T)}, 'SSR-2025-0001', ${q(P_PAT)}, ${q(DEPT_PACK)}, ${q(R_MAIN)}, 'Worn out', 'APPROVED', 'HIGH', 'ADMIN_CREATED', 'EMPLOYEE',
       ${q(U_ADMIN)}, '2025-05-07 15:00+00', ${q(U_ADMIN)}, '2025-05-07 14:00+00', '2025-05-07 14:00+00', '2025-05-07 15:00+00');
    insert into industrial_supply_requests (id, tenant_id, request_number, site_id, status, priority, source, requestor_type, contractor_name, contractor_company,
                                            public_status_token_hash, fulfilled_at, created_at, updated_at) values
      (${q(RQ_2)}, ${q(T)}, 'SSR-2025-0002', ${q(SITE_MILL)}, 'FULFILLED', 'URGENT', 'QR_CODE', 'CONTRACTOR', 'Lee Ray', 'Ray Electric',
       ${q(crypto.createHash('sha256').update(`status-token-${RUN}`).digest('hex'))}, '2025-05-08 16:00+00', '2025-05-08 14:00+00', '2025-05-08 16:00+00');
    insert into industrial_supply_request_items (id, tenant_id, request_id, item_id, variant_id, quantity_requested, quantity_approved, quantity_reserved, quantity_issued,
                                                 status, custom_item, custom_item_name, created_at) values
      (${q(RQL_1)}, ${q(T)}, ${q(RQ_1)}, ${q(IT_GLOVES)}, ${q(VA_LARGE)}, 3, 2, 2, 0, 'APPROVED', false, null, '2025-05-07 14:00+00'),
      (${q(RQL_CUSTOM)}, ${q(T)}, ${q(RQ_1)}, null, null, 1, 0, 0, 0, 'PENDING', true, 'Rain suit', '2025-05-07 14:00:01+00'),
      (${q(RQL_2)}, ${q(T)}, ${q(RQ_2)}, ${q(IT_EAR)}, null, 2, 2, 1, 2, 'FULFILLED', false, null, '2025-05-08 14:00+00');
    insert into industrial_supply_request_events (id, tenant_id, request_id, event_type, previous_status, new_status, user_id, metadata_json, created_at) values
      (${q(id())}, ${q(T)}, ${q(RQ_1)}, 'REQUEST_CREATED', null, 'SUBMITTED', ${q(U_ADMIN)}, '{}'::jsonb, '2025-05-07 14:00+00'),
      (${q(id())}, ${q(T)}, ${q(RQ_1)}, 'REQUEST_APPROVED', 'SUBMITTED', 'APPROVED', ${q(U_ADMIN)}, ${json({ note: 'Two for now' })}, '2025-05-07 15:00+00');
    insert into industrial_supply_kits (id, tenant_id, kit_number, name, kit_type, location_id, status) values
      (${q(KT_1)}, ${q(T)}, 'KIT-000002', 'Dock first aid', 'FIRST_AID', ${q(R_MAIN)}, 'READY'),
      (${q(KT_NOSITE)}, ${q(T)}, 'KIT-000003', 'Truck kit', 'FIRST_AID', ${q(R_NOSITE)}, 'READY');
    insert into industrial_supply_kit_items (id, tenant_id, kit_id, item_id, expected_quantity) values (${q(id())}, ${q(T)}, ${q(KT_1)}, ${q(IT_EAR)}, 2);
    insert into industrial_supply_inspections (id, tenant_id, serial_id, item_id, inspection_type, inspector_personnel_id, inspection_date, condition, result, photos_json) values
      (${q(IN_1)}, ${q(T)}, ${q(U_H1)}, ${q(IT_HARNESS)}, 'PERIODIC', ${q(P_SAM)}, '2025-05-09', 'POOR', 'FAIL', ${json([{ fileName: 'strap.png', dataUrl: PNG_URL }])});
    -- 1.0's supply audit log: the gloves added, the harness inspected, settings changed (copied); a request created and
    -- the room with no site changed (2.0 keeps request history as events; that room isn't copied).
    insert into industrial_supply_audit_log (id, tenant_id, actor_user_id, action, resource_type, resource_id, previous_value, new_value, reason, created_at) values
      (${q(id())}, ${q(T)}, ${q(U_ADMIN)}, 'CREATE', 'supply_item', ${q(IT_GLOVES)}, null, ${json({ name: 'Cut gloves' })}, null, '2025-01-01 12:00+00'),
      (${q(id())}, ${q(T)}, ${q(U_ADMIN)}, 'INSPECT', 'supply_inspection', ${q(IN_1)}, null, ${json({ result: 'FAIL' })}, 'Frayed strap', '2025-05-09 12:00+00'),
      (${q(id())}, ${q(T)}, null, 'UPDATE', 'supply_settings', null, ${json({ allowNegativeInventory: false })}, ${json({ allowNegativeInventory: true })}, null, '2025-01-02 12:00+00'),
      (${q(id())}, ${q(T)}, ${q(U_ADMIN)}, 'CREATE', 'supply_request', ${q(RQ_1)}, null, null, null, '2025-05-07 14:00+00'),
      (${q(id())}, ${q(T)}, ${q(U_ADMIN)}, 'UPDATE', 'supply_location', ${q(R_NOSITE)}, null, null, null, '2025-01-03 12:00+00');
    -- Disciplinary actions: Pat's written warning with a signed write-up (and one whose file is gone), a verbal warning
    -- rescinded in 1.0, Sam's coaching in a category 2.0 doesn't have, and a type 2.0 doesn't have.
    insert into industrial_personnel_disciplinary_actions (id, tenant_id, personnel_id, action_type, category, action_date, reason, details, issued_by_name, points, counts_until, status, rescinded_at, rescinded_reason, rescinded_by_user_id, attachments, created_by_user_id, created_at, updated_at) values
      (${q(DA_WRITTEN)}, ${q(T)}, ${q(P_PAT)}, 'WRITTEN_WARNING', 'PPE', '2025-03-10', 'No hearing protection in the mill', 'Second time this month.', 'Dana Supervisor', 10, '2026-03-10', 'ACTIVE', null, null, null,
       ${json([{ documentId: D_WRITEUP, fileName: 'writeup.pdf', contentType: 'application/pdf' }, { documentId: D_NO_WRITEUP, fileName: 'missing.pdf' }])}, ${q(U_ADMIN)}, '2025-03-10 15:00+00', '2025-03-10 15:00+00'),
      (${q(DA_RESCINDED)}, ${q(T)}, ${q(P_PAT)}, 'VERBAL_WARNING', 'ATTENDANCE', '2025-02-01', 'Late', null, null, 5, '2026-02-01', 'RESCINDED', '2025-02-03 10:00+00', 'Shift change was not posted', ${q(U_ADMIN)}, '[]', ${q(U_ADMIN)}, '2025-02-01 15:00+00', '2025-02-03 10:00+00'),
      (${q(DA_ODD)}, ${q(T)}, ${q(P_SAM)}, 'COACHING', 'HOUSEKEEPING', '2024-02-29', 'Left the aisle blocked', null, null, 2, '2025-02-28', 'ACTIVE', null, null, null, '[]', null, '2024-02-29 15:00+00', '2024-02-29 15:00+00'),
      (${q(DA_DEMOTION)}, ${q(T)}, ${q(P_SAM)}, 'DEMOTION', 'SAFETY', '2025-04-01', 'Imported', null, null, 0, null, 'ACTIVE', null, null, null, '[]', null, '2025-04-01 15:00+00', '2025-04-01 15:00+00');
    insert into industrial_supply_settings (id, tenant_id, allow_negative_inventory, require_adjustment_approval, expiration_warning_days) values
      (${q(id())}, ${q(T)}, true, true, '[90, 30]'::jsonb);
    insert into industrial_supply_recall_events (id, tenant_id, title) values (${q(id())}, ${q(T)}, 'Glove recall');

    -- Training: an LMS course assigned twice (Pat finished and was graded; Sam hasn't started; Pat again through their
    -- login; someone with no 2.0 record), and training records: Pat's forklift card with a certificate (and an upload
    -- that belongs elsewhere in 1.0), Sam's found by employee number, one never completed and one deleted. Then a
    -- former employee 1.0 knows only from two training records (EMP-0500 and 500, one with a certificate), and three
    -- that stay out: one with no person or employee number, an unknown number never completed, and one deleted. An
    -- two older editions of the LMS course have the same title, so all three become one 2.0 course.
    insert into industrial_training_sources (id, tenant_id, title, edition, description, status, created_at, updated_at) values
      (${q(TS_LOTO)}, ${q(T)}, 'Lockout basics', '2024', 'LOTO for operators', 'PUBLISHED', '2025-01-01 12:00+00', '2025-01-01 12:00+00'),
      (${q(TS_LOTO_OLD)}, ${q(T)}, 'Lockout basics', '2023', 'LOTO for operators', 'PUBLISHED', '2024-01-01 12:00+00', '2024-01-01 12:00+00'),
      (${q(TS_LOTO_OLDEST)}, ${q(T)}, 'Lockout basics', '2022', 'LOTO for operators', 'PUBLISHED', '2023-01-01 12:00+00', '2023-01-01 12:00+00');
    insert into industrial_training_assignments (id, tenant_id, title, source_id, due_at, passing_percent, status, created_at, updated_at) values
      (${q(TA_1)}, ${q(T)}, 'Lockout 2025', ${q(TS_LOTO)}, '2025-02-01 05:59+00', 80, 'ACTIVE', '2025-01-05 12:00+00', '2025-01-05 12:00+00'),
      (${q(TA_2)}, ${q(T)}, 'Lockout refresher', ${q(TS_LOTO)}, null, 80, 'ACTIVE', '2025-06-05 12:00+00', '2025-06-05 12:00+00');
    insert into industrial_training_assignment_assignees (id, tenant_id, assignment_id, user_id, personnel_id, employee_number, status, best_percent, completed_at, created_at, updated_at) values
      (${q(TAA_PAT)}, ${q(T)}, ${q(TA_1)}, null, ${q(P_PAT)}, 'EMP-0042', 'COMPLETED', 90, '2025-01-09 15:00+00', '2025-01-05 12:00+00', '2025-01-09 15:00+00'),
      (${q(TAA_SAM)}, ${q(T)}, ${q(TA_1)}, null, ${q(P_SAM)}, '7', 'NOT_STARTED', null, null, '2025-01-05 12:00+00', '2025-01-05 12:00+00'),
      (${q(TAA_LOGIN)}, ${q(T)}, ${q(TA_2)}, ${q(U_ADMIN)}, null, null, 'IN_PROGRESS', null, null, '2025-06-05 12:00+00', '2025-06-05 12:00+00'),
      (${q(TAA_GONE)}, ${q(T)}, ${q(TA_1)}, ${q(U_NEVER)}, null, '9999', 'NOT_STARTED', null, null, '2025-01-05 12:00+00', '2025-01-05 12:00+00');
    insert into industrial_training_completions (id, tenant_id, assignment_id, assignee_id, personnel_id, employee_number, source_id, attempt_number, score_percent, passing_percent, result, completed_at, created_at) values
      (${q(TC_PAT)}, ${q(T)}, ${q(TA_1)}, ${q(TAA_PAT)}, ${q(P_PAT)}, 'EMP-0042', ${q(TS_LOTO)}, 2, 90, 80, 'PASSED', '2025-01-09 15:00+00', '2025-01-09 15:00+00');
    -- 1.0 writes a pass twice, as a completion and a training record: Pat's online quiz (someone added an expiry and a
    -- note to the record later), and Sam's paper quiz, typed in a week after it was taken.
    insert into industrial_training_quizzes (id, tenant_id, source_id) values (${q(TQ)}, ${q(T)}, ${q(TS_LOTO)});
    insert into industrial_training_attempts (id, tenant_id, quiz_id, source_id, status) values (${q(TAT_ONLINE)}, ${q(T)}, ${q(TQ)}, ${q(TS_LOTO)}, 'COMPLETED');
    insert into industrial_training_completions (id, tenant_id, assignment_id, assignee_id, personnel_id, employee_number, source_id, attempt_id, attempt_number, score_percent, passing_percent, result, completed_at, created_at) values
      (${q(TC_ONLINE)}, ${q(T)}, ${q(TA_2)}, ${q(TAA_LOGIN)}, ${q(P_PAT)}, 'EMP-0042', ${q(TS_LOTO)}, ${q(TAT_ONLINE)}, 1, 85, 80, 'PASSED', '2025-06-10 15:00+00', '2025-06-10 15:00+00'),
      (${q(TC_PAPER)}, ${q(T)}, ${q(TA_1)}, ${q(TAA_SAM)}, ${q(P_SAM)}, '7', ${q(TS_LOTO)}, null, 1, 95, 80, 'PASSED', '2025-02-10 15:00+00', '2025-02-10 15:00+00');
    insert into industrial_training_records (id, tenant_id, title, status, course_name, completed_at, expires_at, personnel_id, source_collection, source_document_id, source_payload, created_at, updated_at) values
      (${q(TR_ONLINE)}, ${q(T)}, 'Lockout basics', 'ACTIVE', 'Lockout basics', '2025-06-10 15:00+00', '2026-06-10 15:00+00', ${q(P_PAT)}, 'industrial_training_assignments', ${q(TAT_ONLINE)},
       ${json({ attemptId: TAT_ONLINE, assignmentId: TA_2, attemptNumber: 1, percent: 85, result: 'PASSED', employeeNumber: 'EMP-0042', notes: 'Night shift' })}, '2025-06-10 15:00+00', '2025-06-10 15:00+00'),
      (${q(TR_PAPER)}, ${q(T)}, 'Lockout basics', 'ACTIVE', 'Lockout basics', '2025-02-03 15:00+00', null, ${q(P_SAM)}, 'industrial_training_paper_quiz', ${q(`${TA_1}:7`)},
       ${json({ assignmentId: TA_1, attemptNumber: 1, percent: 95, result: 'PASSED', employeeNumber: '7', via: 'paper-quiz' })}, '2025-02-10 15:00+00', '2025-02-10 15:00+00');
    insert into industrial_training_records (id, tenant_id, title, status, course_name, completed_at, expires_at, personnel_id, source_collection, source_payload, created_at, updated_at, archived_at) values
      (${q(TR_FORK)}, ${q(T)}, 'Forklift', 'ACTIVE', 'Forklift  Operator', '2025-03-04 15:00+00', '2028-03-04 05:00+00', ${q(P_PAT)}, 'manual_entry',
       ${json({ percent: 88, result: 'PASSED', courseCode: 'FL-1', instructorName: 'Dana Reyes', certificateNumber: 'FL-2025-0042', certificateUploads: [{ documentId: D_CERT, fileName: 'card.pdf', contentType: 'application/pdf' }, { documentId: D_CERT_WRONG, fileName: 'other.pdf' }] })},
       '2025-03-04 15:00+00', '2025-03-04 15:00+00', null),
      (${q(TR_NUMBER)}, ${q(T)}, 'Forklift operator', 'ACTIVE', null, '2025-04-04 15:00+00', null, null, 'training_database_xlsx', ${json({ employeeNumber: 'EMP-7' })}, '2025-04-04 15:00+00', '2025-04-04 15:00+00', null),
      (${q(TR_NODATE)}, ${q(T)}, 'Ladders', 'ACTIVE', 'Ladders', null, null, ${q(P_SAM)}, 'manual_entry', '{}'::jsonb, '2025-04-05 15:00+00', '2025-04-05 15:00+00', null),
      (${q(TR_ARCHIVED)}, ${q(T)}, 'Ladders', 'ACTIVE', 'Ladders', '2025-04-06 15:00+00', null, ${q(P_SAM)}, 'manual_entry', '{}'::jsonb, '2025-04-06 15:00+00', '2025-04-06 15:00+00', '2025-04-07 15:00+00'),
      (${q(TR_FORMER)}, ${q(T)}, 'Lockout basics', 'ACTIVE', null, '2023-05-02 15:00+00', null, null, 'training_database_xlsx',
       ${json({ employeeNumber: 'EMP-0500', importEmployeeName: 'Morgan,  Riley', pendingPersonnelLink: true })}, '2025-05-02 15:00+00', '2025-05-02 15:00+00', null),
      (${q(TR_FORMER_CERT)}, ${q(T)}, 'Forklift', 'ACTIVE', 'Forklift Operator', '2023-06-02 15:00+00', null, null, 'manual_entry',
       ${json({ employeeNumber: '500', certificateUploads: [{ documentId: D_CERT_FORMER, fileName: 'riley-card.pdf', contentType: 'application/pdf' }] })}, '2025-05-03 15:00+00', '2025-05-03 15:00+00', null),
      (${q(TR_NOBODY)}, ${q(T)}, 'Ladders', 'ACTIVE', 'Ladders', '2023-06-03 15:00+00', null, null, 'manual_entry', '{}'::jsonb, '2025-05-04 15:00+00', '2025-05-04 15:00+00', null),
      (${q(TR_FORMER_NODATE)}, ${q(T)}, 'Ladders', 'ACTIVE', 'Ladders', null, null, null, 'manual_entry', ${json({ employeeNumber: 'EMP-0600' })}, '2025-05-05 15:00+00', '2025-05-05 15:00+00', null),
      (${q(TR_FORMER_ARCHIVED)}, ${q(T)}, 'Ladders', 'ACTIVE', 'Ladders', '2023-06-05 15:00+00', null, null, 'manual_entry', ${json({ employeeNumber: 'EMP-0700' })}, '2025-05-06 15:00+00', '2025-05-06 15:00+00', '2025-05-07 15:00+00');
    insert into forge_documents (id, tenant_id, original_filename, stored_filename, object_key, bucket_name, mime_type, file_size_bytes, malware_scan_status, upload_status, uploaded_at, uploaded_by_user_id, source) values
      (${q(D_CERT)}, ${q(T)}, 'card.pdf', 'card.pdf', ${q(`tenants/${T}/training-records/${TR_FORK}/card.pdf`)}, 'forge-docs-test', 'application/pdf', 20480, 'CLEAN', 'COMPLETE', '2025-03-04 16:00+00', ${q(U_ADMIN)}, 'INDUSTRIAL_TRAINING_RECORD'),
      (${q(D_CERT_FORMER)}, ${q(T)}, 'riley-card.pdf', 'riley-card.pdf', ${q(`tenants/${T}/training-records/${TR_FORMER_CERT}/riley-card.pdf`)}, 'forge-docs-test', 'application/pdf', 10240, 'CLEAN', 'COMPLETE', '2023-06-02 16:00+00', ${q(U_ADMIN)}, 'INDUSTRIAL_TRAINING_RECORD'),
      (${q(D_CERT_WRONG)}, ${q(T)}, 'other.pdf', 'other.pdf', ${q(`tenants/${T}/incidents/x/other.pdf`)}, 'forge-docs-test', 'application/pdf', 2048, 'CLEAN', 'COMPLETE', '2025-03-04 16:00+00', ${q(U_ADMIN)}, 'INDUSTRIAL_INCIDENT');

    -- Training content: the lockout course has two published versions and a draft, questions (one with a correct answer
    -- it doesn't have, one deleted but used in Pat's quiz, one deleted and unused), and slides beside the video its
    -- refresher assignment pins. An older edition has a question. A course from 1.0's builder has only a question.
    -- One material is on no course and one was never uploaded. Two groups, one 2.0 already has.
    insert into industrial_training_sources (id, tenant_id, title, status, created_at, updated_at) values
      (${q(TC.BUILDER)}, ${q(T)}, 'Ladder basics', 'PUBLISHED', '2025-02-01 12:00+00', '2025-02-01 12:00+00');
    insert into industrial_training_course_versions (id, tenant_id, source_id, version_number, version_label, passing_percent, status, published_at, created_at, updated_at) values
      (${q(TC.V1)}, ${q(T)}, ${q(TS_LOTO)}, 1, 'First', 70, 'PUBLISHED', '2025-01-02 12:00+00', '2025-01-02 12:00+00', '2025-01-02 12:00+00'),
      (${q(TC.V2)}, ${q(T)}, ${q(TS_LOTO)}, 2, 'Second', 70, 'PUBLISHED', '2025-01-03 12:00+00', '2025-01-03 12:00+00', '2025-01-03 12:00+00'),
      (${q(TC.V3)}, ${q(T)}, ${q(TS_LOTO)}, 3, 'Next', 75, 'DRAFT', null, '2025-07-03 12:00+00', '2025-07-03 12:00+00');
    insert into industrial_training_course_sections (id, tenant_id, version_id, title, sort_order, required, content_json, estimated_minutes, created_at, updated_at) values
      (${q(TC.S1)}, ${q(T)}, ${q(TC.V1)}, 'Old intro', 0, true, '["Old text"]', null, '2025-01-02 12:00+00', '2025-01-02 12:00+00'),
      (${q(TC.S2)}, ${q(T)}, ${q(TC.V2)}, 'Verify zero energy', 1, true, '[{"text":"Try the start button."}]', 5, '2025-01-03 12:00+00', '2025-01-03 12:00+00'),
      (${q(TC.S3)}, ${q(T)}, ${q(TC.V2)}, 'Why lock out', 0, false, '["It''s the law.",{"body":"It saves lives."}]', 0, '2025-01-03 12:00+00', '2025-01-03 12:00+00');
    insert into industrial_training_questions (id, tenant_id, source_id, stem, choices, correct_index, explanation, status, created_at, updated_at, archived_at) values
      (${q(TC.Q1)}, ${q(T)}, ${q(TS_LOTO)}, 'Who may remove a lock?', '["Anyone","The person who''s lock it is"]', 1, 'One person, one lock.', 'PUBLISHED', '2025-01-01 12:00+00', '2025-01-01 12:00+00', null),
      (${q(TC.Q2)}, ${q(T)}, ${q(TS_LOTO)}, 'Still being written?', '["Yes","No"]', 0, null, 'DRAFT', '2025-01-01 12:01+00', '2025-01-01 12:01+00', null),
      (${q(TC.Q_BAD)}, ${q(T)}, ${q(TS_LOTO)}, 'No right answer?', '["Yes","No"]', 5, null, 'PUBLISHED', '2025-01-01 12:02+00', '2025-01-01 12:02+00', null),
      (${q(TC.Q_USED)}, ${q(T)}, ${q(TS_LOTO)}, 'Deleted after the quiz?', '["Yes","No"]', 0, null, 'PUBLISHED', '2025-01-01 12:03+00', '2025-06-20 12:00+00', '2025-06-20 12:00+00'),
      (${q(TC.Q_DELETED)}, ${q(T)}, ${q(TS_LOTO)}, 'Deleted, never used?', '["Yes","No"]', 0, null, 'PUBLISHED', '2025-01-01 12:04+00', '2025-06-20 12:00+00', '2025-06-20 12:00+00'),
      (${q(TC.Q_OLD)}, ${q(T)}, ${q(TS_LOTO_OLD)}, 'From the 2023 edition?', '["Yes","No"]', 0, null, 'PUBLISHED', '2024-01-01 12:00+00', '2024-01-01 12:00+00', null),
      (${q(TC.Q_BUILDER)}, ${q(T)}, ${q(TC.BUILDER)}, 'Three points of contact?', '["Yes","No"]', 0, null, 'PUBLISHED', '2025-02-01 12:00+00', '2025-02-01 12:00+00', null);
    update industrial_training_attempts set question_ids = ${json([TC.Q1, TC.Q_USED])} where id = ${q(TAT_ONLINE)};
    insert into forge_documents (id, tenant_id, original_filename, stored_filename, object_key, bucket_name, mime_type, file_size_bytes, malware_scan_status, upload_status, uploaded_at, uploaded_by_user_id, source) values
      ${[['SLIDES', 'loto.pptx', 'application/vnd.openxmlformats-officedocument.presentationml.presentation', 4096], ['PINNED', 'loto.mp4', 'video/mp4', 200000000], ['HIDDEN', 'draft.pdf', 'application/pdf', 1024], ['LOOSE', 'handbook.pdf', 'application/pdf', 1024]]
        .map(([name, file, type, size]) => `(${q(TC[`D_${name}`])}, ${q(T)}, '${file}', '${file}', ${q(`tenants/${T}/training-materials/${file}`)}, 'forge-docs-test', '${type}', ${size}, 'PENDING', 'COMPLETE', '2025-01-02 12:00+00', ${q(U_ADMIN)}, 'INDUSTRIAL_TRAINING')`)
        .join(', ')};
    -- Training activity: Pat's quiz above, at sign-in; the one they failed on the kiosk before passing, with its
    -- acknowledgement and progress; Sam's, never finished; a practice quiz; and one by a person 2.0 doesn't have.
    update industrial_training_attempts set user_id = ${q(U_ADMIN)}, score_correct = 2, score_total = 2, started_at = '2025-06-10 14:50+00', completed_at = '2025-06-10 15:00+00', updated_at = '2025-06-10 15:00+00',
      answers = ${json([{ questionId: TC.Q_USED, selectedIndex: 0, correct: true }, { questionId: TC.Q1, selectedIndex: 1, correct: true }])} where id = ${q(TAT_ONLINE)};
    insert into industrial_training_attempts (id, tenant_id, quiz_id, source_id, assignment_id, user_id, employee_number, course_version_id, attempt_number, status, question_ids, answers, score_correct, score_total, started_at, completed_at, updated_at) values
      (${q(TX.FAIL)}, ${q(T)}, ${q(TQ)}, ${q(TS_LOTO)}, ${q(TA_1)}, null, 'EMP-0042', ${q(TC.V1)}, 1, 'COMPLETED', ${json([TC.Q1, TC.Q_BAD])}, ${json([{ questionId: TC.Q1, selectedIndex: 0, correct: false }, { questionId: TC.Q_BAD, selectedIndex: 1, correct: true }])}, 1, 2, '2025-01-08 15:00+00', '2025-01-08 15:10+00', '2025-01-08 15:10+00'),
      (${q(TX.OPEN)}, ${q(T)}, ${q(TQ)}, ${q(TS_LOTO)}, ${q(TA_1)}, null, '7', null, 1, 'IN_PROGRESS', ${json([TC.Q1])}, '[]', 0, 1, '2025-01-20 15:00+00', null, '2025-01-20 15:00+00'),
      (${q(TX.PRACTICE)}, ${q(T)}, ${q(TQ)}, ${q(TS_LOTO)}, null, ${q(U_ADMIN)}, null, null, 1, 'COMPLETED', ${json([TC.Q1])}, '[]', 1, 1, '2025-01-21 15:00+00', '2025-01-21 15:05+00', '2025-01-21 15:05+00'),
      (${q(TX.GONE)}, ${q(T)}, ${q(TQ)}, ${q(TS_LOTO)}, ${q(TA_1)}, null, '9999', null, 1, 'COMPLETED', ${json([TC.Q1])}, '[]', 1, 1, '2025-01-22 15:00+00', '2025-01-22 15:05+00', '2025-01-22 15:05+00');
    insert into industrial_training_progress (id, tenant_id, assignment_id, assignee_id, personnel_id, employee_number, version_id, percent_complete, sections_completed, first_opened_at, last_accessed_at, content_completed_at, quiz_available, created_at, updated_at) values
      (${q(TX.PROGRESS)}, ${q(T)}, ${q(TA_1)}, ${q(TAA_PAT)}, ${q(P_PAT)}, 'EMP-0042', ${q(TC.V2)}, 100, ${json([TC.S2, 'gone'])}, '2025-01-08 14:00+00', '2025-01-08 14:50+00', '2025-01-08 14:50+00', true, '2025-01-08 14:00+00', '2025-01-08 14:50+00');
    insert into industrial_training_acknowledgements (id, tenant_id, progress_id, personnel_id, employee_number, acknowledgement_text, acknowledged_at, request_metadata) values
      (${q(TX.ACK_PAT)}, ${q(T)}, ${q(TX.PROGRESS)}, ${q(P_PAT)}, 'EMP-0042', 'I acknowledge it.', '2025-01-08 14:55+00', '{}'),
      (${q(TX.ACK_SAM)}, ${q(T)}, null, ${q(P_SAM)}, '7', 'I acknowledge it too.', '2025-01-20 14:55+00', ${json({ assignmentId: TA_1, accessLink: true })}),
      (${q(TX.ACK_LOST)}, ${q(T)}, null, null, '9999', 'Nobody.', '2025-01-20 14:55+00', ${json({ assignmentId: TA_1, accessLink: true })});
    insert into industrial_training_access_links (id, tenant_id, title, site_id, department_id, status, public_token_hash, public_token_issued_at, policy_json, created_by_user_id) values
      ${[['PORTAL', 'Company kiosk', null, null, 'ACTIVE'], ['SITE', 'Yard kiosk', SITE_YARD, null, 'ACTIVE'], ['DEPT', 'Packing kiosk', null, DEPT_PACK, 'ACTIVE'], ['OFF', 'Old kiosk', null, null, 'INACTIVE'], ['NO_QR', 'Never printed', null, null, 'ACTIVE']]
        .map(([name, title, site, dept, status]) => `(${q(TX[name])}, ${q(T)}, '${title}', ${q(site)}, ${q(dept)}, '${status}', ${name === 'NO_QR' ? 'null' : q(sha256(kioskToken(name)))}, '2025-01-02 12:00+00', ${json({ sealedPortalToken: 'sealed-secret' })}, ${q(U_ADMIN)})`)
        .join(', ')};
    update industrial_training_assignments set public_token_hash = ${q(sha256(kioskToken('TA_2')))}, public_token_issued_at = '2025-06-05 12:00+00' where id = ${q(TA_2)};
    insert into industrial_training_source_folders (id, tenant_id, source_id, name, sort_order) values (${q(TC.FOLDER)}, ${q(T)}, ${q(TS_LOTO)}, 'Slides', 2);
    insert into industrial_training_materials (id, tenant_id, document_id, title, category, mime_type, original_filename, byte_size, status, visibility, source_id, folder_id, created_by_user_id, created_at, updated_at) values
      (${q(TC.M_SLIDES)}, ${q(T)}, ${q(TC.D_SLIDES)}, 'Lockout slides', 'LOTO', 'application/vnd.openxmlformats-officedocument.presentationml.presentation', 'loto.pptx', 4096, 'ACTIVE', 'PUBLISHED', ${q(TS_LOTO)}, ${q(TC.FOLDER)}, ${q(U_ADMIN)}, '2025-01-02 12:00+00', '2025-01-02 12:00+00'),
      (${q(TC.M_PINNED)}, ${q(T)}, ${q(TC.D_PINNED)}, 'Lockout video', 'VIDEO', 'video/quicktime', 'loto.mp4', 200000000, 'ACTIVE', 'PUBLISHED', ${q(TS_LOTO)}, null, null, '2025-01-03 12:00+00', '2025-01-03 12:00+00'),
      (${q(TC.M_HIDDEN)}, ${q(T)}, ${q(TC.D_HIDDEN)}, 'Draft handout', 'GENERAL', 'application/pdf', 'draft.pdf', 1024, 'ACTIVE', 'DRAFT', ${q(TC.BUILDER)}, null, null, '2025-02-02 12:00+00', '2025-02-02 12:00+00'),
      (${q(TC.M_LOOSE)}, ${q(T)}, ${q(TC.D_LOOSE)}, 'Handbook', 'SAFETY', 'application/pdf', 'handbook.pdf', 1024, 'ACTIVE', 'PUBLISHED', null, null, null, '2025-02-03 12:00+00', '2025-02-03 12:00+00'),
      (${q(TC.M_LOST)}, ${q(T)}, ${q(id())}, 'Never uploaded', 'GENERAL', 'application/pdf', 'lost.pdf', 1024, 'PENDING_UPLOAD', 'PUBLISHED', ${q(TS_LOTO)}, null, null, '2025-02-04 12:00+00', '2025-02-04 12:00+00');
    update industrial_training_assignments set material_id = ${q(TC.M_PINNED)} where id = ${q(TA_2)};
    insert into industrial_training_groups (id, tenant_id, name, description) values (${q(TC.G_PACK)}, ${q(T)}, 'Packing crew', 'Line 1 and 2'), (${q(TC.G_YARD)}, ${q(T)}, 'yard  CREW', null);
    insert into industrial_training_group_members (id, tenant_id, group_id, user_id, personnel_id) values
      (${q(TC.GM_PAT)}, ${q(T)}, ${q(TC.G_PACK)}, null, ${q(P_PAT)}), (${q(TC.GM_LOGIN)}, ${q(T)}, ${q(TC.G_PACK)}, ${q(U_ADMIN)}, null),
      (${q(TC.GM_GONE)}, ${q(T)}, ${q(TC.G_PACK)}, ${q(U_NEVER)}, null), (${q(TC.GM_SAM)}, ${q(T)}, ${q(TC.G_YARD)}, null, ${q(P_SAM)});
    insert into industrial_training_source_groups (id, tenant_id, source_id, group_id) values (${q(id())}, ${q(T)}, ${q(TS_LOTO)}, ${q(TC.G_PACK)});

    -- Scan: a location QR on employee numbers (its daily checklist and a JSA link don't carry over), the yard pump's
    -- QR (the pump was deleted in 1.0 after it was taken out of service: restored later), a LOTO procedure's QR (2.0
    -- has no place for it), a retired supply-kit QR and a deleted one. The Packing QR was scanned, an employee
    -- identified and Sam reported the leak (CA_QR) from it; the pump was taken out of service from its QR.
    -- Equipment: a forklift imported from Firebase (placeholder name, payload stored as JSON text), a press whose tag
    -- 2.0 already uses, with a status 2.0 doesn't have and only a department, and a retired compressor.
    insert into industrial_equipment (id, tenant_id, site_id, department_id, name, equipment_number, equipment_type, status, source_payload, created_at, updated_at, archived_at) values
      (${q(EQ_PUMP)}, ${q(T)}, ${q(SITE_YARD)}, null, 'Pump 3', 'P-3', null, 'ARCHIVED', ${json({ outOfService: true, outOfServiceReason: 'Leaking seal' })}, '2025-06-01 12:00+00', '2025-08-10 12:00+00', '2025-08-10 12:00+00'),
      (${q(EQ_LIFT)}, ${q(T)}, ${q(SITE_YARD)}, null, 'imported-lift-7', null, null, 'OUT_OF_SERVICE',
       to_jsonb(${q(JSON.stringify({ equipmentName: 'Forklift  7', assetTag: 'FL-7', category: 'Forklift', make: 'Toyota', model: '8FGU25', serialNumber: 'T123', areaName: 'dock', condition: 'Fair', divisionName: 'Shipping', notes: 'Propane', outOfServiceReason: 'Brake fault' }))}::text),
       '2025-02-01 12:00+00', '2025-07-15 12:00+00', null),
      (${q(EQ_PRESS)}, ${q(T)}, null, ${q(DEPT_PACK)}, 'Old press', 'AST-000001', 'Press', 'Spare', ${json({ locationDetail: 'Back wall' })}, '2025-03-01 12:00+00', '2025-03-01 12:00+00', null),
      (${q(EQ_OLD)}, ${q(T)}, ${q(SITE_MILL)}, null, 'Old compressor', 'C-1', null, 'RETIRED', '{}'::jsonb, '2024-01-01 12:00+00', '2025-05-01 12:00+00', null),
      (${q(EQ_GONE)}, ${q(T)}, ${q(SITE_MILL)}, null, 'Screw conveyor', null, null, 'ARCHIVED', '{}'::jsonb, '2024-02-01 12:00+00', '2025-05-02 12:00+00', '2025-05-02 12:00+00');
    -- LOTO: the pump's procedure as 1.0's editor saves it (the form in the payload, and a row in each child table whose
    -- payload is the editor's step), with an equipment photo and a point photo (a GIF 2.0 doesn't keep beside it). The
    -- press's came from the Firebase import (payload only, as JSON text) and names its equipment without linking it.
    -- The mixer's names equipment 1.0 has no record of. One was deleted.
    insert into industrial_loto_procedures (id, tenant_id, site_id, department_id, equipment_id, title, procedure_number, revision, status, scope, notes, effective_at, approved_at, source_payload, created_at, updated_at, archived_at) values
      (${q(LP_PUMP)}, ${q(T)}, ${q(SITE_YARD)}, null, ${q(EQ_PUMP)}, 'Pump 3 lockout', 'LOTO-7', '3', 'ACTIVE', 'Seal replacement and PMs', 'Keep the spare seal kit at the pump.', '2025-06-10 12:00+00', '2025-06-09 15:00+00',
       ${json({
         equipmentName: 'Pump 3',
         equipmentTypeName: 'Pump',
         notes: [
           { id: 'machine-general', category: 'General', shortName: 'Machine / general', text: 'Ensure machine has come to a complete stop before proceeding.' },
           { id: 'pump-hot', category: 'Thermal', text: 'The casing can be hot.' },
           { id: 'pump-hot', category: 'Thermal', text: 'The casing can be hot.' }
         ],
         printPurpose: 'Protect the yard crew.',
         shutdownSequence: [{ step: 'Notify', description: 'Tell the yard crew.' }, { step: '', description: 'Stop the pump at the HMI.' }],
         restorationChecks: [{ checkKey: 'clearance', label: 'Guards replaced / personnel clear' }],
         equipmentImages: [{ imageUrl: PNG_URL, fileName: 'pump.png', caption: 'Pump 3 from the east', annotations: [{ id: 'a1', x1: 0.1, y1: 0.1, x2: 0.5, y2: 0.5 }] }],
         approvedByUserId: U_ADMIN,
         approvedByName: 'Dana Reyes',
         reviewDueAt: '2026-06-09T15:00:00Z',
         attachments: [{ filename: 'pump-manual.pdf', url: 'https://example.com/manual.pdf' }],
         tags: ['yard']
       })}, '2025-06-02 12:00+00', '2025-06-10 12:00+00', null),
      (${q(LP_PRESS)}, ${q(T)}, null, ${q(DEPT_PACK)}, null, 'Press LOTO', null, 'Rev B', 'NEEDS_CORRECTION', null, null, null, null,
       to_jsonb(${q(JSON.stringify({
         equipmentName: 'Old press',
         reviewReturnNotes: 'Add the air valve',
         reviewReturnHistory: [{ notes: 'Add the air valve', returnedAt: '2025-03-05T12:00:00Z', returnedByUserId: U_ADMIN, returnedByName: 'Dana Reyes' }],
         steps: [
           { energySourceName: 'Pneumatic', descriptionCode: 'P-1', energyMagnitude: '90 psi', isolationLocationText: 'Back wall valve', lockoutDeviceName: 'Valve Lock', isolationAction: 'Close valve and lock', verificationMethodName: 'Bleed and gauge reads 0', stepImages: [{ imageUrl: 'https://firebasestorage.example/valve.jpg' }] },
           { energySourceName: 'Water', descriptionCode: 'W-1' }
         ]
       }))}::text), '2025-03-02 12:00+00', '2025-03-06 12:00+00', null),
      (${q(LP_MIXER)}, ${q(T)}, ${q(SITE_MILL)}, null, null, 'Mixer 2 LOTO', 'MX-2', '1', 'IN_REVIEW', null, null, null, null, ${json({ equipmentName: 'Mixer 2', equipmentTypeName: 'Mixer' })}, '2025-04-01 12:00+00', '2025-04-01 12:00+00', null),
      (${q(LP_GONE)}, ${q(T)}, ${q(SITE_MILL)}, null, null, 'Old lockout', null, '1', 'DRAFT', null, null, null, null, '{}'::jsonb, '2025-01-01 12:00+00', '2025-01-02 12:00+00', '2025-01-02 12:00+00'),
      -- Deleted in 1.0 (1.0's archive keeps its child rows), as was its equipment; its sticker still opens it.
      (${q(LP_DELETED)}, ${q(T)}, ${q(SITE_MILL)}, null, ${q(EQ_GONE)}, 'Screw conveyor LOTO', 'SC-1', '1', 'ARCHIVED', null, null, null, null, ${json({ equipmentName: 'Screw conveyor' })}, '2025-05-01 12:00+00', '2025-05-03 12:00+00', '2025-05-03 12:00+00');
    insert into industrial_loto_energy_sources (id, tenant_id, procedure_id, energy_type, description, magnitude, sort_order, source_payload) values
      (${q(LE_PUMP)}, ${q(T)}, ${q(LP_PUMP)}, 'Electrical', 'Motor feed', '480V', 0, '{}'::jsonb),
      (${q(LE_DELETED)}, ${q(T)}, ${q(LP_DELETED)}, 'Electrical', 'Drive motor', '240V', 0, '{}'::jsonb);
    insert into industrial_loto_isolation_points (id, tenant_id, procedure_id, energy_source_id, label, location_description, isolation_method, sort_order, source_payload) values
      (${q(LI_PUMP)}, ${q(T)}, ${q(LP_PUMP)}, ${q(LE_PUMP)}, 'Lock and Hasp', 'MCC-2 bucket 4', 'Open breaker and lock', 0,
       ${json({ energySourceName: 'Electrical', descriptionCode: 'E-1', energyMagnitude: '480V', isolationLocationText: 'MCC-2 bucket 4', lockoutDeviceName: 'Lock and Hasp', isolationAction: 'Open breaker and lock', verificationMethodName: 'Try start at the local station', printedProcedureDescription: 'Location: MCC-2 bucket 4 — Device: Lock and Hasp', stepImages: [{ imageUrl: PNG_URL, fileName: 'mcc.png', annotations: [] }, { imageUrl: 'data:image/gif;base64,R0lGODlhAQABAAAAACw=', fileName: 'old.gif' }] })});
    insert into industrial_loto_steps (id, tenant_id, procedure_id, step_phase, step_number, instruction, isolation_point_id, is_verification) values
      (${q(LS_SHUT)}, ${q(T)}, ${q(LP_PUMP)}, 'SHUTDOWN', 1, 'Stop the pump at the HMI.', null, false),
      (${q(LS_ISO)}, ${q(T)}, ${q(LP_PUMP)}, 'ISOLATION', 2, 'Location: MCC-2 bucket 4 — Device: Lock and Hasp', ${q(LI_PUMP)}, false),
      (${q(LS_VERIFY)}, ${q(T)}, ${q(LP_PUMP)}, 'VERIFICATION', 3, 'Verify zero energy: Try start at the local station', ${q(LI_PUMP)}, true);
    -- Lockouts: one still on the pump, one closed as 1.0 closes them (its site is the procedure's), one an import left
    -- open, which 1.0 can't close, and a deleted one.
    insert into industrial_loto_records (id, tenant_id, procedure_id, equipment_id, title, status, worker_name, source_payload, created_at, updated_at, archived_at) values
      (${q(LK_OPEN)}, ${q(T)}, ${q(LP_PUMP)}, ${q(EQ_PUMP)}, 'Seal swap', 'ISSUED', null, ${json({ authorizedEmployee: 'Sam Ortiz', issuedAt: '2025-08-10T12:00:00Z' })}, '2025-08-10 12:00+00', '2025-08-10 12:00+00', null),
      (${q(LK_CLOSED)}, ${q(T)}, ${q(LP_PUMP)}, null, 'LOTO-7 lockout', 'CLOSED', null, ${json({
        authorizedEmployee: 'Sam Ortiz', affectedEmployees: 'Yard crew', lockTagId: 'L-14', tryStartRequired: true, procedureNumber: 'LOTO-7', equipmentName: 'Pump 3',
        issuedAt: '2025-07-02T03:30:00Z', issuedByUserId: U_ADMIN, zeroEnergyConfirmed: true, closedAt: '2025-07-02T05:00:00Z', closedByUserId: U_ADMIN, photo: PNG_URL, medicalNotes: 'private-lockout',
        energySources: [{ id: LE_PUMP, energyType: 'Electrical', magnitude: '480V', sortOrder: 0 }]
      })}, '2025-07-02 03:30+00', '2025-07-02 05:00+00', null),
      (${q(LK_IMPORTED)}, ${q(T)}, null, null, 'Old import', 'OPEN', 'Lee', '{}'::jsonb, '2024-01-02 12:00+00', '2024-01-02 12:00+00', null),
      (${q(LK_DELETED)}, ${q(T)}, null, null, 'Mistake', 'CLOSED', null, '{}'::jsonb, '2024-01-02 12:00+00', '2024-01-03 12:00+00', '2024-01-03 12:00+00');
    insert into industrial_loto_procedure_revisions (id, tenant_id, procedure_id, revision) values (${q(id())}, ${q(T)}, ${q(LP_PUMP)}, '2');
    insert into qr_links (id, tenant_id, site_id, label, status, token_hash, target_type, target_id, display_code, description, access_mode, action_config, created_by_user_id, last_scanned_at, scan_count, metadata, source_system, created_at, updated_at, archived_at) values
      (${q(QR_LOC)}, ${q(T)}, ${q(SITE_MILL)}, 'Packing  floor', 'ACTIVE', ${q(sha256(TOKEN_LOC))}, 'LOCATION', ${q(SITE_MILL)}, 'QR-00A1B2', 'By the north door', 'EMPLOYEE_NUMBER',
       ${json({ returnToService: true, viewLoto: false, dailyInspection: true, inspectionTemplates: { DAILY: id() }, jsaId: id() })}, ${q(U_ADMIN)}, '2025-08-03 12:00+00', 3, ${json({ portalTokenSealed: 'v1:sealed-token' })}, 'FORGE', '2025-07-01 12:00+00', '2025-08-03 12:00+00', null),
      (${q(QR_TRUCK)}, ${q(T)}, null, 'Truck T-4', 'ACTIVE', ${q(sha256('truck-token-' + RUN))}, 'VEHICLE', ${q(VEH.TRUCK)}, 'QR-00V1V2', null, 'EMPLOYEE_NUMBER', '{}'::jsonb, null, '2025-08-07 12:00+00', 1, '{}'::jsonb, 'FORGE', '2025-07-01 12:00+00', '2025-08-07 12:00+00', null),
      (${q(QR_PUMP)}, ${q(T)}, null, 'Pump 3', 'ACTIVE', ${q(sha256(TOKEN_PUMP))}, 'EQUIPMENT', ${q(EQ_PUMP)}, 'QR-000001', null, 'PUBLIC_ACTION', '{}'::jsonb, null, '2025-08-05 12:00+00', 1, '{}'::jsonb, 'FORGE', '2025-07-01 12:00+00', '2025-08-05 12:00+00', null),
      (${q(QR_LOTO)}, ${q(T)}, null, 'Pump 3 lockout', 'ACTIVE', ${q(sha256('loto-token-' + RUN))}, 'LOTO_PROCEDURE', ${q(LP_PUMP)}, 'QR-00C3D4', null, 'PUBLIC_ACTION', '{}'::jsonb, null, '2025-08-06 12:00+00', 1, '{}'::jsonb, 'FORGE', '2025-07-01 12:00+00', '2025-08-06 12:00+00', null),
      (${q(QR_TRAIN)}, ${q(T)}, ${q(SITE_YARD)}, 'Training board', 'ACTIVE', ${q(sha256('train-token-' + RUN))}, 'TRAINING', ${q(id())}, 'QR-00T1T2', null, 'EMPLOYEE_NUMBER', '{}'::jsonb, null, null, 0, '{}'::jsonb, 'FORGE', '2025-07-01 12:00+00', '2025-07-01 12:00+00', null),
      (${q(QR_KIT)}, ${q(T)}, ${q(SITE_MILL)}, 'Dock kit', 'INACTIVE', ${q(sha256('kit-token-' + RUN))}, 'SUPPLY_KIT', ${q(KT_1)}, 'QR-00E5F6', null, 'AUTHENTICATED_ONLY', '{}'::jsonb, null, null, 0, '{}'::jsonb, 'FORGE', '2025-07-01 12:00+00', '2025-07-01 12:00+00', null),
      (${q(QR_GONE)}, ${q(T)}, ${q(SITE_MILL)}, 'Old sticker', 'ACTIVE', null, 'LOCATION', ${q(SITE_MILL)}, 'QR-00F7F8', null, 'AUTHENTICATED_ONLY', '{}'::jsonb, null, null, 0, '{}'::jsonb, 'FORGE', '2025-07-01 12:00+00', '2025-07-02 12:00+00', '2025-07-02 12:00+00'),
      (${q(QR_LOTO_DELETED)}, ${q(T)}, null, 'Screw conveyor lockout', 'ACTIVE', ${q(sha256(TOKEN_LOTO_DELETED))}, 'LOTO_PROCEDURE', ${q(LP_DELETED)}, 'QR-00D1D2', null, 'AUTHENTICATED_ONLY', ${json({ viewLoto: true, reportIssue: true, lotoProcedureId: LP_DELETED })}, null, '2025-08-07 12:00+00', 4, '{}'::jsonb, 'FORGE', '2025-04-02 12:00+00', '2025-08-07 12:00+00', null),
      (${q(QR_NOTHING)}, ${q(T)}, ${q(SITE_MILL)}, 'Screw Conveyor LOTO QR', 'ACTIVE', ${q(sha256(TOKEN_NOTHING))}, 'LOTO_PROCEDURE', null, 'QR-00N1N2', null, 'PUBLIC_ACTION', ${json({ viewLoto: true, reportIssue: true })}, null, null, 0, '{}'::jsonb, 'FORGE', '2025-04-03 12:00+00', '2025-04-03 12:00+00', null),
      (${q(QR_NAMED)}, ${q(T)}, null, 'Press lockout', 'ACTIVE', ${q(sha256('named-token-' + RUN))}, null, null, 'QR-00P1P2', null, 'PUBLIC_ACTION', ${json({ viewLoto: true, lotoProcedureId: LP_PRESS })}, null, null, 0, '{}'::jsonb, 'FORGE', '2025-04-04 12:00+00', '2025-04-04 12:00+00', null),
      (${q(QR_FORM)}, ${q(T)}, null, 'Toolbox talk sign-off', 'ACTIVE', ${q(sha256('form-token-' + RUN))}, 'EQUIPMENT', null, 'QR-00G1G2', null, 'EMPLOYEE_NUMBER', ${json({ viewLoto: true, formOnly: true, formDefinitionId: F_FIREBASE })}, null, null, 12, '{}'::jsonb, 'FORGE', '2025-04-05 12:00+00', '2025-04-05 12:00+00', null),
      (${q(QR_CHOSEN)}, ${q(T)}, null, 'Guarding document', 'ACTIVE', ${q(sha256('chosen-token-' + RUN))}, 'FORM', null, 'QR-00H1H2', null, 'PUBLIC_FORM_ONLY', ${json({ documentId: id() })}, null, null, 0, '{}'::jsonb, 'FORGE', '2025-04-06 12:00+00', '2025-04-06 12:00+00', null),
      (${q(QR_STATION)}, ${q(T)}, ${q(SITE_MILL)}, 'Main crib requests', 'ACTIVE', ${q(sha256(TOKEN_STATION))}, 'SUPPLY_REQUEST_STATION', ${q(R_MAIN)}, 'QR-00S1S2', 'Gloves and plugs', 'PUBLIC_ACTION',
       ${json({ supplyRequestStation: { allowAnonymous: true, requireEmployeeId: false, allowUrgent: false, catalogMode: 'ITEMS', itemIds: [IT_GLOVES, id()], inventoryVisibility: 'HIDDEN', notifyUserIds: [U_ADMIN], primaryRecipientUserId: U_ADMIN, workArea: 'Packing' } })}, ${q(U_ADMIN)}, null, 0, ${json({ portalTokenSealed: 'v1:sealed-station' })}, 'FORGE', '2025-04-05 12:00+00', '2025-04-05 12:00+00', null);
    -- The company's emergency text sign-up sticker (no target, no site), and the text consents signed in 1.0: Pat on
    -- the sticker; Sam authorized before 1.0 kept signed records; Kim recorded by an administrator, then opted out.
    insert into qr_links (id, tenant_id, site_id, label, status, token_hash, target_type, target_id, display_code, description, access_mode, action_config, created_by_user_id, last_scanned_at, scan_count, metadata, source_system, created_at, updated_at, archived_at) values
      (${q(QR_SMS)}, ${q(T)}, null, 'Emergency SMS Alerts', 'ACTIVE', ${q(sha256(TOKEN_SMS))}, 'EMERGENCY_SMS_SIGNUP', null, 'QR-00M1M2', 'Sign up for emergency texts', 'PUBLIC_ACTION', '{}'::jsonb, null, null, 4, '{}'::jsonb, 'FORGE', '2025-07-01 12:00+00', '2025-07-01 12:00+00', null);
    update industrial_personnel set phone = '318-555-0142', sms_authorized_at = '2025-07-02 12:00+00' where id = ${q(P_PAT)};
    update industrial_personnel set phone = '(318) 555-0177', sms_authorized_at = '2025-03-01 12:00+00' where id = ${q(P_SAM)};
    update industrial_personnel set phone = '318-555-0188', sms_authorized_at = '2025-07-03 12:00+00', sms_opted_out_at = '2025-07-09 12:00+00' where id = ${q(P_CLASH)};
    insert into industrial_personnel_sms_consents (id, tenant_id, personnel_id, action, method, phone_number, consent_text, consent_version, signature_name, employee_number, qr_link_id, actor_user_id, created_at) values
      (${q(SMS_PAT)}, ${q(T)}, ${q(P_PAT)}, 'AUTHORIZED', 'QR_SELF_SERVICE', '(318) 555-0142', 'I authorize emergency texts.', '2026-09-v1', 'Pat Lee', 'EMP-0042', ${q(QR_SMS)}, null, '2025-07-02 12:00+00'),
      (${q(SMS_KIM)}, ${q(T)}, ${q(P_CLASH)}, 'AUTHORIZED', 'ADMIN', '(318) 555-0188', 'I authorize emergency texts.', '2026-09-v1', 'Kim Diaz', '42', null, ${q(U_ADMIN)}, '2025-07-03 12:00+00');
    insert into industrial_qr_link_scan_events (id, tenant_id, qr_link_id, scanned_at, action, result, anonymous, personnel_id, metadata, source_system) values
      (${q(EV_OPEN)}, ${q(T)}, ${q(QR_LOC)}, '2025-08-01 12:00+00', 'CONTEXT', 'OK', true, null, '{}'::jsonb, 'FORGE'),
      (${q(EV_IDENTIFY)}, ${q(T)}, ${q(QR_LOC)}, '2025-08-03 11:59+00', 'IDENTIFY', 'OK', false, ${q(P_SAM)}, ${json({ employeeNumber: '7' })}, 'FORGE'),
      (${q(EV_ISSUE)}, ${q(T)}, ${q(QR_LOC)}, '2025-08-03 12:00+00', 'REPORT_ISSUE', 'OK', false, ${q(P_SAM)}, ${json({ correctiveActionId: CA_QR, markOutOfService: false })}, 'FORGE'),
      (${q(EV_PUMP_OUT)}, ${q(T)}, ${q(QR_PUMP)}, '2025-08-05 12:00+00', 'OUT_OF_SERVICE', 'OK', false, ${q(P_SAM)}, '{}'::jsonb, 'FORGE'),
      (${q(EV_LOTO)}, ${q(T)}, ${q(QR_LOTO)}, '2025-08-06 12:00+00', 'VIEW_LOTO', 'OK', true, null, '{}'::jsonb, 'FORGE');
    insert into industrial_qr_link_audit_events (id, tenant_id, qr_link_id, event_type, event_at, actor_user_id, details) values
      (${q(id())}, ${q(T)}, ${q(QR_TRUCK)}, 'ASSET_MARKED_OUT_OF_SERVICE', '2025-08-07 12:00+00', null, ${json({ reason: 'Brakes', notes: 'Soft pedal', personnelId: P_SAM, personnelName: 'Sam Ortiz', source: 'QR_SCAN' })}),
      (${q(AU_PUMP_OUT)}, ${q(T)}, ${q(QR_PUMP)}, 'ASSET_MARKED_OUT_OF_SERVICE', '2025-08-05 12:00+00', null, ${json({ reason: 'Leaking seal', personnelId: P_SAM, personnelName: 'Sam Ortiz', source: 'QR_SCAN' })}),
      (${q(id())}, ${q(T)}, ${q(QR_LOC)}, 'CREATED', '2025-07-01 12:00+00', ${q(U_ADMIN)}, '{}'::jsonb),
      (${q(id())}, ${q(T)}, ${q(QR_LOC)}, 'TOKEN_ISSUED', '2025-07-01 12:00+00', ${q(U_ADMIN)}, '{}'::jsonb);
    insert into qr_link_versions (id, tenant_id, qr_link_id, version_number) values (${q(id())}, ${q(T)}, ${q(QR_LOC)}, 1);
    insert into industrial_scan_qr_codes (id, tenant_id, qr_code_id, label_text) values (${q(id())}, ${q(T)}, 'fb-1', 'Firebase sticker');
  `)
}

// Sanitation (port slice 30): a profile, two zones (one 1.0 kept for the whole company), three areas (one at another
// location than its zone, one with no site), a company checklist with a question id 2.0 doesn't accept, a completed
// inspection (a failed answer with an uploaded photo and one 1.0 stored, an answer to a retired question, a drawn
// signature) and one in progress with no checklist, a dust measurement over the action level that raised a finding
// (with a copied corrective action), a resolved finding, a chemical in 2.0's inventory and one that isn't, a schedule
// with a frequency 2.0 lacks, a verified and a scheduled cleaning task, ATP verifications (one on an inspection only),
// a closed spill with a photo, a pest device and a sighting, a failed sample, an approved compressed-air request and one
// approved without its ignition checks, and a concern turned into the resolved finding.
const SAN = Object.fromEntries(
  ['PROFILE', 'Z_MILL', 'Z_CO', 'A_LEG', 'A_DOCK', 'A_NOSITE', 'TPL', 'IN_DONE', 'IN_OPEN', 'DUST', 'F_DUST', 'F_YARD', 'CH_QUAT', 'CH_FOAM', 'MS', 'T_DONE', 'T_OPEN', 'V_TASK', 'V_INSP', 'SPILL', 'PD', 'PC', 'EM', 'AIR', 'AIR_BAD', 'CON'].map(key => [key, id()])
)
const SAN_PHOTO_KEY = () => `tenants/${T}/sanitation/inspections/${SAN.IN_DONE}/photos/p1.jpg`

const seedSanitation = () => {
  const template = { description: 'Checks before start-up', sections: [{ id: 'hk', title: 'Housekeeping', questions: [{ id: 'HK Dust', label: 'Leg dust', riskLevel: 'CRITICAL', autoFail: true }, { id: 'hk-floor', label: 'Floors', riskLevel: 'MINOR' }] }] }
  const responses = {
    'HK Dust': { result: 'FAIL', notes: 'Ledges over 1/8 inch', photos: [{ id: 'a', fileName: 'ledge.jpg', dataUrl: REFUSAL_SIGNATURE }, { id: 'b', fileName: 'leg.jpg', contentType: 'image/jpeg', objectKey: SAN_PHOTO_KEY(), sizeBytes: 2048 }] },
    'hk-floor': { result: 'PASS' },
    'old-q': { result: 'NA', label: 'Retired question' }
  }

  source(`
    insert into industrial_sanitation_facility_profiles (id, tenant_id, site_id, facility_types, compliance_frameworks, dust_action_threshold_inches, dust_measurement_unit) values
      (${q(SAN.PROFILE)}, ${q(T)}, ${q(SITE_MILL)}, ${json(['grain elevator', 'Pet food'])}, ${json(['OSHA 29 CFR 1910.272'])}, 0.125, 'INCHES');
    insert into industrial_sanitation_zones (id, tenant_id, site_id, code, name, is_food_contact, created_at) values
      (${q(SAN.Z_MILL)}, ${q(T)}, ${q(SITE_MILL)}, 'Z1', 'Zone 1', true, '2025-01-01 12:00+00'),
      (${q(SAN.Z_CO)}, ${q(T)}, null, 'CO', 'Company zone', false, '2025-01-01 12:01+00');
    insert into industrial_sanitation_locations (id, tenant_id, site_id, zone_id, building, area, name, location_type, is_priority_housekeeping, priority_reason, created_at, qr_token) values
      (${q(SAN.A_LEG)}, ${q(T)}, ${q(SITE_MILL)}, ${q(SAN.Z_CO)}, 'Mill', 'Head house', 'Leg 1', 'BIN', true, 'Within 35 ft of the leg', '2025-01-02 12:00+00', ${q(TOKEN_AREA)}),
      (${q(SAN.A_DOCK)}, ${q(T)}, ${q(SITE_YARD)}, ${q(SAN.Z_MILL)}, null, null, 'Dock', 'LOADING_DOCK', false, null, '2025-01-02 12:01+00', 'DOCK-1'),
      (${q(SAN.A_NOSITE)}, ${q(T)}, null, null, null, null, 'Somewhere', 'AREA', false, null, '2025-01-02 12:02+00', ${q(TOKEN_AREA_NOSITE)});
    insert into industrial_sanitation_templates (id, tenant_id, ownership_scope, code, name, category, version_number, template_json, status, created_at) values
      (${q(SAN.TPL)}, ${q(T)}, 'TENANT', 'MY-PREOP', 'My pre-op', 'PRE_OP', 3, ${json(template)}, 'ACTIVE', '2025-01-03 12:00+00');
    insert into industrial_sanitation_inspections (id, tenant_id, site_id, location_id, template_id, template_version, inspection_number, title, status, inspector_user_id, started_at, completed_at, responses_json, signatures_json, created_at, updated_at) values
      (${q(SAN.IN_DONE)}, ${q(T)}, ${q(SITE_MILL)}, ${q(SAN.A_LEG)}, ${q(SAN.TPL)}, 3, 'SAN-2025-000005', 'Leg 1 pre-op', 'COMPLETED', ${q(U_ADMIN)}, '2025-04-01 12:00+00', '2025-04-01 12:30+00',
       ${json(responses)}, ${json([{ name: 'Dana Reyes', dataUrl: 'data:image/png;base64,iVBORw0KGgo=', signedAt: '2025-04-01T12:30:00Z' }])}, '2025-04-01 12:00+00', '2025-04-01 12:30+00'),
      (${q(SAN.IN_OPEN)}, ${q(T)}, ${q(SITE_YARD)}, null, null, 1, 'SAN-2025-000006', 'Yard walk', 'IN_PROGRESS', null, '2025-04-02 12:00+00', null, ${json({ walkway: 'PASS' })}, '[]'::jsonb, '2025-04-02 12:00+00', '2025-04-02 12:00+00');
    insert into industrial_sanitation_findings (id, tenant_id, site_id, inspection_id, location_id, finding_number, category, title, severity, status, question_key, regulation_refs, photos_json, recurrence_count, corrective_action_id, reported_by_user_id, closed_at, created_at, updated_at) values
      (${q(SAN.F_DUST)}, ${q(T)}, ${q(SITE_MILL)}, ${q(SAN.IN_DONE)}, ${q(SAN.A_LEG)}, 'FND-2025-000007', 'DUST', 'Leg dust over the action level', 'CRITICAL', 'OPEN', 'HK Dust', ${json(['OSHA 1910.272(j)(2)'])}, '[]'::jsonb, 2, ${q(CA_INSPECTION)}, ${q(U_ADMIN)}, null, '2025-04-01 12:31+00', '2025-04-01 12:31+00'),
      (${q(SAN.F_YARD)}, ${q(T)}, ${q(SITE_YARD)}, null, null, 'FND-2025-000008', 'Pest', 'Droppings by the dock', 'MINOR', 'RESOLVED', null, '[]'::jsonb, '[]'::jsonb, 1, null, null, '2025-04-05 12:00+00', '2025-04-03 12:00+00', '2025-04-05 12:00+00');
    insert into industrial_sanitation_dust_measurements (id, tenant_id, site_id, inspection_id, finding_id, location_id, measurement_number, surface, dust_depth, unit, dust_depth_inches, exceeds_action_level, action_threshold_inches, is_priority_area, measured_at, created_at) values
      (${q(SAN.DUST)}, ${q(T)}, ${q(SITE_MILL)}, ${q(SAN.IN_DONE)}, ${q(SAN.F_DUST)}, ${q(SAN.A_LEG)}, 'DUST-2025-000003', 'Beam', 4, 'MM', 0.1575, true, 0.125, true, '2025-04-01 12:20+00', '2025-04-01 12:20+00');
    insert into industrial_sanitation_chemicals (id, tenant_id, site_id, name, manufacturer, intended_use, concentration, food_contact_approved, restricted_areas, created_at) values
      (${q(SAN.CH_QUAT)}, ${q(T)}, ${q(SITE_MILL)}, 'Quat  Sanitizer', 'Acme', 'Food contact sanitizer', '200 ppm', true, ${json([SAN.A_LEG])}, '2025-01-04 12:00+00'),
      (${q(SAN.CH_FOAM)}, ${q(T)}, ${q(SITE_MILL)}, 'Mystery Foam', null, 'Cleaner', null, false, '[]'::jsonb, '2025-01-04 12:01+00');
    insert into industrial_sanitation_master_schedule (id, tenant_id, site_id, location_id, title, cleaning_task, frequency, frequency_custom, assigned_personnel_id, ppe_required, chemicals_required, verification_method, food_contact_surface, revision_number, status, created_at) values
      (${q(SAN.MS)}, ${q(T)}, ${q(SITE_MILL)}, ${q(SAN.A_LEG)}, 'Clean leg boot', 'Clean leg boot and pit', 'CUSTOM', 'Every 10 days', ${q(P_PAT)}, ${json(['Gloves', 'Respirator'])}, ${json([SAN.CH_QUAT, SAN.CH_FOAM])}, 'ATP', true, 2, 'ACTIVE', '2025-01-05 12:00+00');
    insert into industrial_sanitation_cleaning_tasks (id, tenant_id, site_id, master_schedule_id, location_id, task_number, title, status, due_at, assigned_personnel_id, assigned_user_id, started_at, completed_at, chemicals_used, verification_required, created_at, updated_at) values
      (${q(SAN.T_DONE)}, ${q(T)}, ${q(SITE_MILL)}, ${q(SAN.MS)}, ${q(SAN.A_LEG)}, 'CLN-2025-000004', 'Clean leg boot', 'VERIFIED', '2025-04-10 12:00+00', ${q(P_PAT)}, ${q(U_ADMIN)}, '2025-04-10 11:00+00', '2025-04-10 11:45+00', ${json([{ name: 'Quat Sanitizer' }])}, true, '2025-04-09 12:00+00', '2025-04-10 13:00+00'),
      (${q(SAN.T_OPEN)}, ${q(T)}, ${q(SITE_MILL)}, ${q(SAN.MS)}, null, 'CLN-2025-000005', 'Clean leg boot', 'SCHEDULED', '2025-04-20 12:00+00', null, null, null, null, '[]'::jsonb, true, '2025-04-11 12:00+00', '2025-04-11 12:00+00');
    insert into industrial_sanitation_verifications (id, tenant_id, site_id, cleaning_task_id, inspection_id, method, result, verified_by_user_id, verified_at, result_data, created_at) values
      (${q(SAN.V_TASK)}, ${q(T)}, ${q(SITE_MILL)}, ${q(SAN.T_DONE)}, null, 'ATP', 'PASS', ${q(U_ADMIN)}, '2025-04-10 13:00+00', ${json({ rlu: 40 })}, '2025-04-10 13:00+00'),
      (${q(SAN.V_INSP)}, ${q(T)}, ${q(SITE_MILL)}, null, ${q(SAN.IN_DONE)}, 'VISUAL', 'PASS', ${q(U_ADMIN)}, '2025-04-01 13:00+00', '{}'::jsonb, '2025-04-01 13:00+00');
    insert into industrial_sanitation_spills (id, tenant_id, site_id, spill_number, building, area, product, status, photos_json, reported_by_user_id, reported_at, cleaned_at, verified_at, corrective_action_id, created_at, updated_at) values
      (${q(SAN.SPILL)}, ${q(T)}, ${q(SITE_MILL)}, 'SPILL-2025-000001', 'Mill', 'Bay 2', 'Corn', 'CLOSED', ${json([REFUSAL_SIGNATURE])}, ${q(U_ADMIN)}, '2025-05-01 12:00+00', '2025-05-01 13:00+00', '2025-05-01 14:00+00', ${q(CA_MANUAL)}, '2025-05-01 12:00+00', '2025-05-01 15:00+00');
    insert into industrial_sanitation_pest_devices (id, tenant_id, site_id, device_number, qr_token, device_type, pest_type, building, area, service_frequency, status, created_at) values
      (${q(SAN.PD)}, ${q(T)}, ${q(SITE_YARD)}, 'PD-0001', ${q(TOKEN_DEVICE)}, 'BAIT', 'MICE', 'Warehouse', 'North wall', 'WEEKLY', 'ACTIVE', '2025-01-06 12:00+00');
    insert into industrial_sanitation_pest_findings (id, tenant_id, site_id, device_id, activity_level, number_observed, droppings, observed_at, reported_by_user_id, created_at) values
      (${q(SAN.PC)}, ${q(T)}, ${q(SITE_YARD)}, ${q(SAN.PD)}, 'MEDIUM', 2, true, '2025-04-15 12:00+00', ${q(U_ADMIN)}, '2025-04-15 12:00+00');
    insert into industrial_sanitation_environmental_samples (id, tenant_id, site_id, sample_number, sample_point, sample_type, collected_at, collected_by_user_id, result, pass_fail, status, created_at, updated_at) values
      (${q(SAN.EM)}, ${q(T)}, ${q(SITE_MILL)}, 'EM-2025-000002', 'Leg boot door', 'ATP', '2025-04-16 12:00+00', ${q(U_ADMIN)}, '450 RLU', 'FAIL', 'COMPLETED', '2025-04-16 12:00+00', '2025-04-17 12:00+00');
    insert into industrial_sanitation_compressed_air_requests (id, tenant_id, site_id, request_number, area_identified, equipment_status_confirmed, ignition_sources_addressed, other_ignition_controlled, status, requested_by_user_id, approved_by_user_id, approved_at, created_at) values
      (${q(SAN.AIR)}, ${q(T)}, ${q(SITE_MILL)}, 'CAIR-2025-000001', 'Head house beams', true, true, true, 'APPROVED', ${q(U_ADMIN)}, ${q(U_ADMIN)}, '2025-04-18 12:00+00', '2025-04-18 11:00+00'),
      (${q(SAN.AIR_BAD)}, ${q(T)}, ${q(SITE_MILL)}, 'CAIR-2025-000002', 'Gallery', true, false, false, 'APPROVED', ${q(U_ADMIN)}, ${q(U_ADMIN)}, '2025-04-19 12:00+00', '2025-04-19 11:00+00');
    insert into industrial_sanitation_concern_reports (id, tenant_id, site_id, concern_type, description, status, finding_id, reported_by_user_id, reported_at, created_at) values
      (${q(SAN.CON)}, ${q(T)}, ${q(SITE_YARD)}, 'PESTS', 'Droppings by the dock door', 'CONVERTED', ${q(SAN.F_YARD)}, ${q(U_ADMIN)}, '2025-04-03 11:00+00', '2025-04-03 11:00+00');
  `)
}

// Labels & Printing (port slice 32e): media (two of one name 2.0 already has, one too large), a template whose code needs
// cleaning (two published versions and a draft, fields on the published one) and one whose code 2.0 already uses, a
// paired bridge and one that never finished pairing, a printer on the bridge (with a profile: DPI, media, darkness,
// fallback), a Bluetooth printer listed twice and one on the unpaired bridge, a round-robin group, three routing rules (by site, by
// department, to a printer not copied), two supplies (one per printer, one for all), and history: a batch with a
// printed and a failed label, a label still queued, and a reprint.
const PR = Object.fromEntries(
  ['M_A', 'M_DUP', 'M_DUP2', 'M_BAD', 'TPL_A', 'TPL_B', 'V1', 'V2', 'V3', 'VB', 'F1', 'F2', 'BR_OK', 'BR_PAIR', 'P_SPOOL', 'P_BT', 'P_BT2', 'P_LOST', 'PROFILE', 'G1', 'GM1', 'GM2', 'GM3', 'R_SITE', 'R_DEPT', 'R_LOST', 'S_LABELS', 'S_RIBBON', 'B1', 'J1', 'J2', 'J3', 'J4', 'E1', 'E2', 'E3'].map(key => [key, id()])
)
const BRIDGE_TOKEN = crypto.randomBytes(32).toString('base64url')
const PRINT_KEY = () => `tenants/${T}/print-jobs/${PR.J1}.png`

const seedPrinting = () => {
  const layout = { kind: 'ELEMENTS', elements: [{ id: 'tag', type: 'dynamicText', fieldKey: 'assetTag', x: 0.2, y: 0.2, width: 3, height: 0.5 }] }

  source(`
    insert into industrial_printer_media_profiles (id, tenant_id, manufacturer, printer_model, part_number, name, width_inches, height_inches, orientation, created_at) values
      (${q(PR.M_A)}, ${q(T)}, 'Brady', 'i4311', 'B-427', '1.0 Tag 3x1', 3, 1, 'LANDSCAPE', '2025-05-01 12:00+00'),
      (${q(PR.M_DUP)}, ${q(T)}, 'Brady', 'i4311', null, 'Asset Label 2x1', 2, 1, null, '2025-05-01 12:01+00'),
      (${q(PR.M_DUP2)}, ${q(T)}, 'Brady', 'i4311', null, 'ASSET LABEL 2X1', 2, 1, null, '2025-05-01 12:01:30+00'),
      (${q(PR.M_BAD)}, ${q(T)}, 'Brady', 'i4311', null, 'Banner', 40, 2, null, '2025-05-01 12:02+00');
    insert into industrial_label_templates (id, tenant_id, code, name, category, description, created_at) values
      (${q(PR.TPL_A)}, ${q(T)}, 'ASSET TAG', 'Asset tag', 'Equipment', 'Tag for equipment', '2025-05-02 12:00+00'),
      (${q(PR.TPL_B)}, ${q(T)}, 'LOTO-TAG', 'Lockout tag', 'LOTO', null, '2025-05-02 12:01+00');
    insert into industrial_label_template_versions (id, tenant_id, template_id, version, layout_json, dpi, width_inches, height_inches, status, created_at, updated_at) values
      (${q(PR.V1)}, ${q(T)}, ${q(PR.TPL_A)}, 1, ${json(layout)}, 300, 3, 1, 'PUBLISHED', '2025-05-02 12:00+00', '2025-05-02 12:00+00'),
      (${q(PR.V2)}, ${q(T)}, ${q(PR.TPL_A)}, 2, ${json(JSON.stringify(layout))}, 300, 3, 1, 'PUBLISHED', '2025-05-03 12:00+00', '2025-05-03 13:00+00'),
      (${q(PR.V3)}, ${q(T)}, ${q(PR.TPL_A)}, 3, '{}'::jsonb, 300, 3, 1, 'DRAFT', '2025-05-04 12:00+00', '2025-05-04 12:00+00'),
      (${q(PR.VB)}, ${q(T)}, ${q(PR.TPL_B)}, 1, ${json({ kind: 'FIELDS', title: 'DANGER' })}, 203, 2, 4, 'PUBLISHED', '2025-05-02 12:01+00', '2025-05-02 12:01+00');
    insert into industrial_label_template_fields (id, tenant_id, template_version_id, field_key, field_type, label, required, default_value) values
      (${q(PR.F1)}, ${q(T)}, ${q(PR.V2)}, 'assetTag', 'string', 'Asset tag', true, null),
      (${q(PR.F2)}, ${q(T)}, ${q(PR.V2)}, 'bad key', 'string', null, false, null);
    insert into industrial_printer_bridges (id, tenant_id, name, device_id, computer_name, location_id, status, enabled, access_token_hash, registered_by, registered_at, last_seen_at, created_at) values
      (${q(PR.BR_OK)}, ${q(T)}, 'Mill office PC', 'DEVICE-MILL-${RUN}', 'MILL-PC', ${q(SITE_MILL)}, 'ONLINE', true, ${q(sha256(BRIDGE_TOKEN))}, ${q(U_ADMIN)}, '2025-05-05 12:00+00', '2025-06-01 12:00+00', '2025-05-05 12:00+00'),
      (${q(PR.BR_PAIR)}, ${q(T)}, 'Yard PC', 'DEVICE-YARD-${RUN}', null, ${q(SITE_YARD)}, 'PAIRING', true, null, null, null, null, '2025-05-05 12:01+00');
    insert into industrial_printers (id, tenant_id, bridge_id, name, manufacturer, model, connection_type, transport_type, windows_queue_name, bluetooth_saved_id, dpi, location_id, online, ready, is_default, enabled, created_at) values
      (${q(PR.P_SPOOL)}, ${q(T)}, ${q(PR.BR_OK)}, 'Mill i4311', 'Brady', 'i4311', 'USB', 'WINDOWS_SPOOLER', 'BRADY-I4311', null, 203, ${q(SITE_MILL)}, true, true, true, true, '2025-05-06 12:00+00'),
      (${q(PR.P_BT)}, ${q(T)}, null, 'Yard M211', 'Brady', 'M211', 'BLUETOOTH_BLE', 'BRADY_WEB_BLUETOOTH', null, 'bt-${RUN}', 300, ${q(SITE_YARD)}, false, false, false, true, '2025-05-06 12:01+00'),
      (${q(PR.P_BT2)}, ${q(T)}, null, 'Yard M211 (again)', 'Brady', 'M211', 'BLUETOOTH_BLE', 'BRADY_WEB_BLUETOOTH', null, 'bt-${RUN}', 300, ${q(SITE_YARD)}, false, false, false, true, '2025-05-06 12:01:30+00'),
      (${q(PR.P_LOST)}, ${q(T)}, ${q(PR.BR_PAIR)}, 'Yard i4311', 'Brady', 'i4311', 'USB', 'WINDOWS_SPOOLER', 'BRADY-YARD', null, 300, ${q(SITE_YARD)}, false, false, false, true, '2025-05-06 12:02+00');
    insert into industrial_printer_profiles (id, tenant_id, printer_id, dpi, default_media_id, darkness, fallback_printer_id) values
      (${q(PR.PROFILE)}, ${q(T)}, ${q(PR.P_SPOOL)}, 300, ${q(PR.M_A)}, 10, ${q(PR.P_BT)});
    insert into industrial_printer_groups (id, tenant_id, name, strategy, location_id, created_at) values
      (${q(PR.G1)}, ${q(T)}, 'Mill printers', 'ROUND_ROBIN', ${q(SITE_MILL)}, '2025-05-07 12:00+00');
    insert into industrial_printer_group_members (id, tenant_id, group_id, printer_id, sort_order, is_primary) values
      (${q(PR.GM1)}, ${q(T)}, ${q(PR.G1)}, ${q(PR.P_BT)}, 1, false),
      (${q(PR.GM2)}, ${q(T)}, ${q(PR.G1)}, ${q(PR.P_SPOOL)}, 2, true),
      (${q(PR.GM3)}, ${q(T)}, ${q(PR.G1)}, ${q(PR.P_LOST)}, 0, false);
    insert into industrial_print_routing_rules (id, tenant_id, name, priority, conditions_json, action_json, created_by, created_at) values
      (${q(PR.R_SITE)}, ${q(T)}, 'Mill equipment', 10, ${json({ locationId: SITE_MILL, module: 'equipment' })}, ${json({ printerId: PR.P_SPOOL })}, ${q(U_ADMIN)}, '2025-05-08 12:00+00'),
      (${q(PR.R_DEPT)}, ${q(T)}, 'Packing', 20, ${json(JSON.stringify({ divisionId: DEPT_PACK }))}, ${json({ printerGroupId: PR.G1 })}, null, '2025-05-08 12:01+00'),
      (${q(PR.R_LOST)}, ${q(T)}, 'Yard', 30, '{}'::jsonb, ${json({ printerId: PR.P_LOST })}, null, '2025-05-08 12:02+00');
    insert into industrial_print_supplies (id, tenant_id, printer_id, supply_type, name, unit, starting_quantity, estimated_remaining, units_consumed, warning_threshold, critical_threshold, alert_user_ids, created_at) values
      (${q(PR.S_LABELS)}, ${q(T)}, ${q(PR.P_SPOOL)}, 'LABELS', 'B-427 roll', 'labels', 500, 40, 460, 50, 15, ${json([U_ADMIN, U_NEVER])}, '2025-05-09 12:00+00'),
      (${q(PR.S_RIBBON)}, ${q(T)}, null, 'RIBBON', 'Black ribbon', 'labels', 1000, 900, 100, 50, 15, '[]'::jsonb, '2025-05-09 12:01+00');
    insert into industrial_print_batches (id, tenant_id, requested_by, printer_id, total_jobs, completed_jobs, failed_jobs, status, name, stop_on_fail, copies_per_item, created_at, completed_at) values
      (${q(PR.B1)}, ${q(T)}, ${q(U_ADMIN)}, ${q(PR.P_SPOOL)}, 2, 1, 1, 'PARTIAL', 'Press tags', false, 1, '2025-06-01 12:00+00', '2025-06-01 12:05+00');
    insert into industrial_print_jobs (id, tenant_id, printer_id, bridge_id, batch_id, template_id, template_version, module, record_type, record_id, requested_by, copies, width_inches, height_inches, dpi, artifact_type, artifact_storage_key, artifact_sha256, status, created_at, queued_at, completed_at, failed_at, parent_job_id, reprint_reason, error_code, error_message) values
      (${q(PR.J1)}, ${q(T)}, ${q(PR.P_SPOOL)}, ${q(PR.BR_OK)}, ${q(PR.B1)}, ${q(PR.TPL_A)}, 2, 'equipment', 'equipment', ${q(EQ_PRESS)}, ${q(U_ADMIN)}, 1, 3, 1, 300, 'PNG', ${q(PRINT_KEY())}, ${q('C'.repeat(64))}, 'COMPLETED', '2025-06-01 12:00+00', '2025-06-01 12:00+00', '2025-06-01 12:01+00', null, null, null, null, null),
      (${q(PR.J2)}, ${q(T)}, ${q(PR.P_SPOOL)}, ${q(PR.BR_OK)}, ${q(PR.B1)}, ${q(PR.TPL_A)}, 2, 'equipment', 'equipment', null, ${q(U_ADMIN)}, 1, 3, 1, 300, 'PNG', null, null, 'FAILED', '2025-06-01 12:00:01+00', '2025-06-01 12:00:01+00', null, '2025-06-01 12:05+00', null, null, 'MEDIA_OUT', 'Out of labels'),
      (${q(PR.J3)}, ${q(T)}, ${q(PR.P_SPOOL)}, ${q(PR.BR_OK)}, null, ${q(PR.TPL_B)}, 1, 'loto', null, null, ${q(U_ADMIN)}, 2, null, null, null, 'PNG', null, null, 'QUEUED', '2025-06-02 12:00+00', '2025-06-02 12:00+00', null, null, null, null, null, null),
      (${q(PR.J4)}, ${q(T)}, ${q(PR.P_SPOOL)}, ${q(PR.BR_OK)}, null, ${q(PR.TPL_A)}, 2, 'equipment', 'equipment', ${q(EQ_PRESS)}, ${q(U_ADMIN)}, 1, 3, 1, 300, 'PNG', ${q(`tenants/${T}/print-jobs/${PR.J4}.png`)}, null, 'COMPLETED', '2025-06-03 12:00+00', '2025-06-03 12:00+00', '2025-06-03 12:01+00', null, ${q(PR.J1)}, 'Tag was torn', null, null);
    insert into industrial_print_job_events (id, print_job_id, tenant_id, event, status, message, metadata_json, source, created_at) values
      (${q(PR.E1)}, ${q(PR.J1)}, ${q(T)}, 'job.created', 'QUEUED', null, '{}'::jsonb, 'user', '2025-06-01 12:00+00'),
      (${q(PR.E2)}, ${q(PR.J1)}, ${q(T)}, 'job.completed', 'COMPLETED', 'Printed', ${json({ ms: 900 })}, 'bridge', '2025-06-01 12:01+00'),
      (${q(PR.E3)}, ${q(PR.J2)}, ${q(T)}, 'job.failed', 'FAILED', 'Out of labels', '{}'::jsonb, 'BRIDGE', '2025-06-01 12:05+00');
  `)
}

// 2.0 already has media named like one of 1.0's and a template with one of 1.0's codes.
const seedPrintingTarget = () => {
  target(`
    insert into public.forge_label_media_profiles (organization_id, name, width_in, height_in) values (${q(ORG)}, 'Asset Label 2x1', 2, 1);
    insert into public.forge_label_templates (organization_id, code, name) values (${q(ORG)}, 'loto-tag', 'Lockout tag (2.0)');
  `)
}
// Calendar (port slice 31c): a category 2.0 already has (matched), one with a color 2.0 can't read, an archived one; a
// weekly event at the mill, an all-day audit at the yard, a cancelled company-wide event linked to a 1.0 task; and
// reminders: before the weekly event (for a copied user and one who isn't), one sent, one on the cancelled event, one
// about the task (nobody listed: it reminds the one who set it), and one for nobody 2.0 has.
const CAL = Object.fromEntries(['CAT_SAFETY', 'CAT_AUDIT', 'CAT_OLD', 'TASK', 'EV_WEEKLY', 'EV_ALLDAY', 'EV_CANCELLED', 'R_BEFORE', 'R_SENT', 'R_CANCEL', 'R_TASK', 'R_NOBODY'].map(key => [key, id()]))

const seedCalendar = () =>
  source(`
    insert into industrial_tasks (id, tenant_id, created_at) values (${q(CAL.TASK)}, ${q(T)}, now());
    insert into industrial_calendar_categories (id, tenant_id, name, color, sort_order, archived_at) values
      (${q(CAL.CAT_SAFETY)}, ${q(T)}, 'safety', '#FF3E1D', 50, null),
      (${q(CAL.CAT_AUDIT)}, ${q(T)}, 'Audits', 'navy', 90, null),
      (${q(CAL.CAT_OLD)}, ${q(T)}, 'Old stuff', '#696cff', 99, now());
    insert into industrial_calendar_events (id, tenant_id, site_id, title, description, starts_at, ends_at, all_day, status, category_id, recurrence_rule, recurrence_until, recurrence_count, series_id, task_id, created_by_user_id, archived_at) values
      (${q(CAL.EV_WEEKLY)}, ${q(T)}, ${q(SITE_MILL)}, 'Toolbox talk', 'Every Monday', '2026-01-05T15:00:00Z', '2026-01-05T15:30:00Z', false, 'SCHEDULED', ${q(CAL.CAT_SAFETY)}, 'FREQ=WEEKLY', null, null, ${q(CAL.EV_WEEKLY)}, null, ${q(U_ADMIN)}, null),
      (${q(CAL.EV_ALLDAY)}, ${q(T)}, ${q(SITE_YARD)}, 'Yard audit', null, '2026-03-03T15:00:00Z', '2026-03-03T23:00:00Z', true, 'SCHEDULED', ${q(CAL.CAT_AUDIT)}, null, null, null, null, null, null, null),
      (${q(CAL.EV_CANCELLED)}, ${q(T)}, null, 'Fire drill', null, '2026-02-10T20:00:00Z', '2026-02-10T21:00:00Z', false, 'CANCELLED', ${q(CAL.CAT_OLD)}, null, null, null, null, ${q(CAL.TASK)}, ${q(U_ADMIN)}, '2026-02-01T00:00:00Z');
    insert into industrial_reminders (id, tenant_id, event_id, task_id, title, remind_at, channel, status, recipient_user_ids, created_by_user_id, sent_at) values
      (${q(CAL.R_BEFORE)}, ${q(T)}, ${q(CAL.EV_WEEKLY)}, null, 'Reminder: Toolbox talk', '2026-01-05T14:45:00Z', 'BOTH', 'PENDING', ${json([U_ADMIN, U_NEVER])}, ${q(U_ADMIN)}, null),
      (${q(CAL.R_SENT)}, ${q(T)}, ${q(CAL.EV_ALLDAY)}, null, 'Reminder: Yard audit', '2026-03-02T15:00:00Z', 'EMAIL', 'SENT', ${json([U_ADMIN])}, null, '2026-03-02T15:01:00Z'),
      (${q(CAL.R_CANCEL)}, ${q(T)}, ${q(CAL.EV_CANCELLED)}, null, null, '2026-02-10T19:00:00Z', 'IN_APP', 'PENDING', ${json([U_ADMIN])}, ${q(U_ADMIN)}, null),
      (${q(CAL.R_TASK)}, ${q(T)}, null, ${q(CAL.TASK)}, null, '2030-01-07T15:00:00Z', 'IN_APP', 'PENDING', '[]'::jsonb, ${q(U_ADMIN)}, null),
      (${q(CAL.R_NOBODY)}, ${q(T)}, null, ${q(CAL.TASK)}, 'Check extinguishers', '2030-01-07T15:00:00Z', 'IN_APP', 'PENDING', ${json([U_NEVER])}, null, null);
  `)

// Workers' comp (port slice 34): a carrier 2.0 already has (twice in 1.0) and an archived one; Pat's claim (off work since the day after,
// as its OSHA case says), a second claim for the same injury, Sam's (named, not linked; its OSHA case says otherwise),
// and one for somebody 1.0 has no record of, marked recordable with no incident. Then what hangs off them, with some
// deleted, a visit whose words must never reach the report, and two signed forms.
const WC = Object.fromEntries(
  ['CAR_ACME', 'CAR_ACME_AGAIN', 'CAR_OLD', 'PAT', 'PAT_AGAIN', 'SAM', 'NOBODY', 'P_OFF', 'P_DELETED', 'P_NOCHANGE', 'P_RESTRICTED', 'P_INSIDE', 'RESTRICTION', 'VISIT', 'VISIT_DELETED', 'WEEK', 'WEEK_AGAIN', 'WEEK_BLANK', 'F_ACK', 'F_HIPAA'].map(key => [key, id()])
)

// Files of cases in 1.0's attachments table (port slice 47): one that names its case by its Firebase id, one whose size only
// the mapping file has, one with no size, one with no case and a deleted one. And a certificate image and an inspection
// photo, which aren't a case's.
const ATT = Object.fromEntries(['CASE', 'LISTED', 'NO_SIZE', 'NO_CASE', 'DELETED', 'IMAGE', 'PHOTO'].map(key => [key, id()]))

const seedAttachments = () =>
  source(`
    update industrial_workers_comp_cases set source_document_id = 'fb-claim-1' where id = ${q(WC.PAT)};
    insert into industrial_attachments (id, tenant_id, entity_type, entity_id, original_filename, content_type, size_bytes, storage_bucket, storage_key, status, source_collection, source_payload, created_at, archived_at) values
      (${q(ATT.CASE)}, ${q(T)}, 'attachment', null, 'SECRETSURGERY.pdf', 'application/pdf', 5000, null, 'tenants/${T}/claims/a.pdf', 'ACTIVE', 'workersCompDocuments', ${json({ caseId: 'fb-claim-1', description: 'SECRETDOC' })}, '2025-08-01 12:00+00', null),
      (${q(ATT.LISTED)}, ${q(T)}, 'attachment', ${q(WC.SAM)}, 'Letter.pdf', null, 0, null, ${q(firebaseKey('claim-listed.pdf'))}, 'ACTIVE', 'workersCompDocuments', '{}'::jsonb, '2025-08-01 12:00+00', null),
      (${q(ATT.NO_SIZE)}, ${q(T)}, 'attachment', ${q(WC.SAM)}, 'SECRETSCAN.jpg', null, 0, null, 'tenants/${T}/claims/b.jpg', 'ACTIVE', 'workersCompDocuments', '{}'::jsonb, '2025-08-01 12:00+00', null),
      (${q(ATT.NO_CASE)}, ${q(T)}, 'attachment', null, 'SECRETLOST.pdf', 'application/pdf', 10, null, 'tenants/${T}/claims/c.pdf', 'ACTIVE', 'workersCompDocuments', '{}'::jsonb, '2025-08-01 12:00+00', null),
      (${q(ATT.DELETED)}, ${q(T)}, 'attachment', ${q(WC.SAM)}, 'x.pdf', 'application/pdf', 10, null, 'tenants/${T}/claims/d.pdf', 'ACTIVE', 'workersCompDocuments', '{}'::jsonb, '2025-08-01 12:00+00', now()),
      (${q(ATT.IMAGE)}, ${q(T)}, 'attachment', null, 'seal.png', 'image/png', 10, null, 'tenants/${T}/certificates/seal.png', 'ACTIVE', 'certificate_image_library', '{}'::jsonb, '2025-08-01 12:00+00', null),
      (${q(ATT.PHOTO)}, ${q(T)}, 'INSPECTION_ITEM', null, 'photo.jpg', 'image/jpeg', 10, 'inline', 'inline:x', 'ACTIVE', null, ${json({ dataUrl: PNG_URL })}, '2025-08-01 12:00+00', null);
  `)

const checkAttachments = report => {
  const kept = key =>
    one(`select concat_ws('|', e.resource_type, e.resource_id = ${q('CASE_ID')}, e.file_name, e.storage_bucket, e.storage_path, e.content_type, e.size_bytes, e.evidence_type, e.view_permission) from forge_record_evidence e where e.id = ${q(linkOf('industrial_attachments', ATT[key]))}`.replace('CASE_ID', linkOf('industrial_workers_comp_cases', key === 'CASE' ? WC.PAT : WC.SAM)))
  const about = report.problems.filter(item => item.source_table === 'industrial_attachments')
  const said = about.map(item => `[${item.module}] ${item.message}`).join('\n')

  assert.equal(kept('CASE'), `workers_comp_case|t|SECRETSURGERY.pdf|forge-1x-documents|tenants/${T}/claims/a.pdf|application/pdf|5000|document|workers_comp.medical.view`)
  assert.equal(kept('LISTED'), `workers_comp_case|t|Letter.pdf|forge-1x-documents|${firebaseKey('claim-listed.pdf')}|application/pdf|2048|document|workers_comp.medical.view`)
  for (const left of ['NO_SIZE', 'NO_CASE', 'DELETED', 'IMAGE', 'PHOTO']) assert.equal(linkOf('industrial_attachments', ATT[left]), '')
  assert.deepEqual(about.filter(item => item.needs_decision).map(item => item.source_id), [ATT.NO_SIZE])
  for (const expected of [/recorded no size for it/, /says which case it is on/, /Not copied: deleted in 1\.0/, /\[files\] 1 file\(s\) under "Certificate image library"/, /\[inspections\] 1 photo\(s\) 1\.0's field app kept/]) assert.match(said, expected)
  assert.doesNotMatch(JSON.stringify(report.problems), /SECRET(SURGERY|DOC|SCAN|LOST)/, 'a file of a claim is never named in the report')
  assert.equal(one(`select count(*) from forge_legacy_links where organization_id = ${q(ORG)} and source_table = 'industrial_attachments' and snapshot::text ~ 'SECRET'`), '0')
}

const seedWorkersComp = () =>
  source(`
    insert into industrial_workers_comp_carriers (id, tenant_id, name, status, contact, archived_at) values
      (${q(WC.CAR_ACME)}, ${q(T)}, 'Acme Mutual', 'ACTIVE', ${json({ phone: '555-0101' })}, null),
      (${q(WC.CAR_ACME_AGAIN)}, ${q(T)}, 'ACME MUTUAL', 'ACTIVE', '{}'::jsonb, null),
      (${q(WC.CAR_OLD)}, ${q(T)}, 'Old Insurance', 'ACTIVE', ${json({ adjuster: 'Rae Fox', email: 'rae@old.test' })}, now());
    insert into industrial_workers_comp_cases (id, tenant_id, site_id, department_id, personnel_id, incident_id, case_number, status, severity, workflow_stage, reported_at, days_away, restricted_days, claim_summary, source_payload, created_at, updated_at) values
      (${q(WC.PAT)}, ${q(T)}, ${q(SITE_MILL)}, ${q(DEPT_PACK)}, ${q(P_PAT)}, ${q(I_APP)}, 'CLM-88', 'OPEN', 'LOST_TIME', 'TREATMENT', '2025-07-22 12:00+00', 200, 10,
       ${json({ carrierId: WC.CAR_ACME, claimNumber: 'CLM-88', adjuster: 'Rae Fox', dateOfInjury: '2025-07-21', bodyParts: 'Left hand', notes: 'Hand caught in conveyor' })},
       ${json({ workerName: 'Pat Lee', oshaRecordable: true, oshaCaseId: C_DAYS, oshaCaseOutcome: 'DAYS_AWAY', oshaIllnessCategory: '1', nextAction: { label: 'Call clinic', dueDate: '2025-08-01', priority: 'HIGH' } })},
       '2025-07-22 12:00+00', '2025-08-01 12:00+00'),
      (${q(WC.PAT_AGAIN)}, ${q(T)}, null, null, ${q(P_PAT)}, null, null, 'CLOSED', null, 'CLOSED', null, null, null, ${json({ dateOfInjury: '2025-07-21', carrierName: 'Self pay' })}, '{}'::jsonb, '2025-07-23 12:00+00', '2025-08-23 12:00+00'),
      (${q(WC.SAM)}, ${q(T)}, null, null, null, ${q(I_REFUSAL)}, 'CLM-90', 'ACTIVE', 'Severe', 'INTAKE', '2025-10-03 12:00+00', 0, 0, ${json({ dateOfInjury: '2025-10-02', claimNumber: 'CLM-90' })},
       ${json(JSON.stringify({ workerName: 'Sam Ortiz', oshaRecordable: 'true', oshaCaseId: C_DUPLICATE }))}, '2025-10-03 12:00+00', '2025-10-03 12:00+00'),
      (${q(WC.NOBODY)}, ${q(T)}, null, null, null, null, 'WC-2025-0041', 'OPEN', 'MINOR', 'INTAKE', '2025-09-02 12:00+00', null, null,
       ${json({ dateOfInjury: '2025-09-01', carrierName: 'New Mutual', lostTimeStart: '2025-09-02', lostTimeEnd: '2025-09-05' })}, ${json({ workerName: 'Taylor Brook', oshaRecordable: true })}, '2025-09-02 12:00+00', '2025-09-02 12:00+00');
    insert into industrial_workers_comp_work_status_periods (id, tenant_id, case_id, status, start_date, end_date, notes, created_by_user_id, created_at, archived_at) values
      (${q(WC.P_OFF)}, ${q(T)}, ${q(WC.PAT)}, 'OFF_WORK', '2025-07-22', null, 'Off until cleared', ${q(U_ADMIN)}, '2025-07-22 12:00+00', null),
      (${q(WC.P_DELETED)}, ${q(T)}, ${q(WC.PAT)}, 'FULL_DUTY', '2025-07-22', null, null, null, '2025-07-22 11:00+00', now()),
      (${q(WC.P_NOCHANGE)}, ${q(T)}, ${q(WC.PAT)}, 'No Change', '2025-08-01', null, null, null, '2025-08-01 12:00+00', null),
      (${q(WC.P_RESTRICTED)}, ${q(T)}, ${q(WC.SAM)}, 'RESTRICTED', '2025-10-03', '2025-10-31', null, null, '2025-10-03 12:00+00', null),
      (${q(WC.P_INSIDE)}, ${q(T)}, ${q(WC.SAM)}, 'LOST_TIME', '2025-10-10', '2025-10-12', null, null, '2025-10-10 12:00+00', null);
    insert into industrial_workers_comp_restrictions (id, tenant_id, case_id, description, start_date, end_date, status, source_payload) values
      (${q(WC.RESTRICTION)}, ${q(T)}, ${q(WC.PAT)}, 'One-handed work', '2025-07-22', null, 'ACTIVE',
       ${json({ accommodations: { standWalk: '4-6', sit: 'unlimited', liftingLevel: 'light', upperExtremities: ['no-vibratory', 'limit-push-pull'], pushPullLimitLbs: '25', lowerExtremities: [], injurySides: ['left'], injuryParts: ['hand'], transitionalHours: '4' } })});
    insert into industrial_workers_comp_medical_encounters (id, tenant_id, case_id, appointment_date, provider, provider_specialty, diagnosis, treatment, notes, restricted_payload, created_by_user_id, source_payload, created_at, archived_at) values
      (${q(WC.VISIT)}, ${q(T)}, ${q(WC.PAT)}, '2025-07-22', 'Dr. Yu', 'Hand surgery', 'SECRETDIAGNOSIS', 'Splint', 'SECRETNOTE', '{}'::jsonb, ${q(U_ADMIN)}, ${json({ workStatus: { status: 'OFF_WORK', startDate: '2025-07-22' }, workStatusPeriodId: WC.P_OFF })}, '2025-07-22 18:00+00', null),
      (${q(WC.VISIT_DELETED)}, ${q(T)}, ${q(WC.PAT)}, '2025-07-23', 'Dr. Yu', null, 'SECRETDELETED', null, null, '{}'::jsonb, null, '{}'::jsonb, '2025-07-23 18:00+00', now());
    insert into industrial_workers_comp_weekly_updates (id, tenant_id, case_id, week_of, notes, created_by_user_id, created_at) values
      (${q(WC.WEEK)}, ${q(T)}, ${q(WC.PAT)}, '2025-07-31', 'On plan', ${q(U_ADMIN)}, '2025-07-31 12:00+00'),
      (${q(WC.WEEK_AGAIN)}, ${q(T)}, ${q(WC.PAT)}, '2025-07-28', 'Therapy booked', null, '2025-08-01 12:00+00'),
      (${q(WC.WEEK_BLANK)}, ${q(T)}, ${q(WC.PAT)}, '2025-08-07', ' ', null, '2025-08-07 12:00+00');
    insert into industrial_workers_comp_forms (id, tenant_id, case_id, form_key, status, form_data, signature_data_url, signer_name, signer_relationship, signed_at, created_by_user_id, voided_at, voided_by_user_id, void_reason, email_log, created_at, updated_at) values
      (${q(WC.F_ACK)}, ${q(T)}, ${q(WC.PAT)}, 'INJURY_GUIDELINES_ACK', 'SIGNED', ${json({ employeeName: 'Pat Lee', signedDate: '2025-07-22' })}, 'data:image/png;base64,${PNG}', 'Pat Lee', 'Self', '2025-07-22 15:00+00', ${q(U_ADMIN)}, null, null, null,
       ${json([{ at: '2025-07-22T16:00:00Z', byUserId: U_ADMIN, to: [{ email: 'hr@mill.test', accepted: true }] }])}, '2025-07-22 15:00+00', '2025-07-22 15:00+00'),
      (${q(WC.F_HIPAA)}, ${q(T)}, ${q(WC.PAT_AGAIN)}, 'HIPAA_AUTHORIZATION', 'VOIDED', ${json({ patientName: 'Pat Lee', dateOfBirth: '1988-02-03', providerName: 'SECRETPROVIDER', initials: { releaseRecords: 'PL' }, signedDate: '2025-07-23' })}, ${q(REFUSAL_SIGNATURE)}, 'Pat Lee', 'Self', '2025-07-23 15:00+00', ${q(U_ADMIN)}, '2025-07-24 15:00+00', ${q(U_ADMIN)}, 'Wrong clinic', '[]'::jsonb, '2025-07-23 15:00+00', '2025-07-24 15:00+00');
  `)

/** The company's own form PDF, as 2.0's Workers' comp settings records an uploaded one. */
// Inspections (port slice 35a): 1.0's own template (and one with no questions), a shared EHS audit template one
// inspection used and one nobody did, the company's own EHS copy (2.0 already has one of that name). A completed
// inspection on the forklift, started from the Mill floor sticker: a "no" with a photo and the corrective action 1.0 opened, a close-out
// token, a drawn signature. One in progress on the shared template, signed by typing, by someone 2.0 doesn't have. One
// from the Firebase import (a JSON string, a wrapped date, no checklist), one deleted, a fleet one, and a demo one.
const INS = Object.fromEntries(['TPL', 'TPL_EMPTY', 'EHS_USED', 'EHS_UNUSED', 'EHS_OWN', 'DONE', 'OPEN', 'FIREBASE', 'DELETED', 'FLEET', 'DEMO'].map(key => [key, id()]))

const seedInspections = () =>
  source(`
    insert into industrial_inspections (id, tenant_id, title, status, inspection_type, source_system, source_collection, source_payload, created_at, updated_at) values
      (${q(INS.TPL)}, ${q(T)}, 'Weekly walk', 'TEMPLATE', 'TEMPLATE', 'FORGE', 'inspectionTemplates',
       ${json({ isTemplate: true, title: 'Weekly walk', items: [{ id: 'guards', label: 'Guards in place', section: 'Equipment', required: true }, { id: 'exits', label: 'Exits clear', required: true }] })}, '2025-01-02 12:00+00', '2025-01-02 12:00+00'),
      (${q(INS.TPL_EMPTY)}, ${q(T)}, 'Blank', 'TEMPLATE', 'TEMPLATE', 'FORGE', 'inspectionTemplates', ${json({ isTemplate: true, title: 'Blank', items: [] })}, '2025-01-02 12:00+00', '2025-01-02 12:00+00');
    insert into platform_ehs_audit_templates (id, tenant_id, ownership_scope, name, status, template_json, created_at, updated_at) values
      (${q(INS.EHS_USED)}, null, 'PLATFORM_GLOBAL', 'Shared yard audit ${RUN}', 'ACTIVE', ${json({ sections: [{ title: 'Yard', questions: [{ question: 'Trip hazards removed?' }] }] })}, '2025-01-01 12:00+00', '2025-01-01 12:00+00'),
      (${q(INS.EHS_UNUSED)}, null, 'PLATFORM_GLOBAL', 'Shared unused ${RUN}', 'ACTIVE', ${json({ items: [{ label: 'Nobody asks this' }] })}, '2025-01-01 12:00+00', '2025-01-01 12:00+00'),
      (${q(INS.EHS_OWN)}, ${q(T)}, 'TENANT_COPY', 'Forklift daily', 'ACTIVE', ${json({ items: [{ label: 'Horn works' }] })}, '2025-01-01 12:00+00', '2025-01-01 12:00+00');
    insert into industrial_inspections (id, tenant_id, site_id, department_id, title, status, template_id, inspection_type, completed_at, source_system, source_payload, created_at, updated_at, archived_at) values
      (${q(INS.DONE)}, ${q(T)}, ${q(SITE_MILL)}, ${q(DEPT_PACK)}, '25-08-04 Mill, Packaging', 'COMPLETED', ${q(INS.TPL)}, 'AREA', '2025-08-04 16:00+00', 'FORGE',
       ${json({
         title: '25-08-04 Mill, Packaging', inspectionDate: '2025-08-04', templateId: INS.TPL, templateName: 'Weekly walk',
         performerPersonnelId: P_PAT, performerName: 'Pat Lee', responsiblePersonnelId: P_SAM, responsibleName: 'Sam Ortiz',
         signature: REFUSAL_SIGNATURE, signatureName: 'Pat Lee', targetType: 'EQUIPMENT', targetId: EQ_LIFT, qrLinkId: QR_LOC, inspectionFrequency: 'WEEKLY',
         closeoutToken: 'SECRETTOKEN',
         items: [
           { id: 'guards', label: 'Guards in place', section: 'Equipment', required: true, answer: 'NO', notes: 'Tail pulley guard off', photos: [{ id: 'g1', fileName: 'pulley.png', contentType: 'image/png', dataUrl: PNG_URL }], correctiveActionId: CA_INSPECTION, closeoutUrl: 'https://x/closeout/?token=SECRETTOKEN', closeoutToken: 'SECRETTOKEN' },
           { id: 'exits', label: 'Exits clear', required: true, answer: 'YES' },
           { id: 'lights', label: 'Lights working', required: false, answer: 'NA' }
         ]
       })}, '2025-08-04 14:00+00', '2025-08-04 16:00+00', null),
      (${q(INS.OPEN)}, ${q(T)}, ${q(SITE_YARD)}, null, 'Yard audit', 'IN_PROGRESS', ${q(INS.EHS_USED)}, 'AREA', null, 'FORGE',
       ${json({ inspectionDate: '2025-09-01', templateId: INS.EHS_USED, performerPersonnelId: id(), performerName: 'Visiting Auditor', signature: 'typed:Visiting Auditor', items: [{ id: 'trip', label: 'Trip hazards removed?', answer: 'YES' }] })},
       '2025-09-01 14:00+00', '2025-09-01 15:00+00', null),
      (${q(INS.FIREBASE)}, ${q(T)}, null, null, 'Old walk', 'completed', null, null, null, 'FIREBASE',
       ${json(JSON.stringify({ title: 'Old walk', site: 'Main Mill', completedAt: { type: 'timestamp', value: '2024-05-02T03:30:00Z' }, _import: { disposition: 'TRANSFORM' } }))}, '2024-05-02 03:00+00', '2024-05-02 03:30+00', null),
      (${q(INS.DELETED)}, ${q(T)}, ${q(SITE_MILL)}, null, 'Started twice', 'DELETED', null, 'AREA', null, 'FORGE', ${json({ items: [] })}, '2025-08-05 14:00+00', '2025-08-05 14:00+00', '2025-08-05 15:00+00'),
      (${q(INS.FLEET)}, ${q(T)}, null, null, 'Truck 4 pre-trip', 'OPEN', null, 'AREA', null, 'FORGE', ${json({ parentEntityType: 'FLEET_ASSET', parentEntityId: VEH.TRUCK, vehicleId: VEH.TRUCK, notes: 'Walkaround', defect: 'Mirror cracked' })}, '2025-08-06 14:00+00', '2025-08-06 14:00+00', null),
      (${q(INS.DEMO)}, ${q(T)}, null, null, 'Demo walk', 'COMPLETED', null, 'AREA', '2025-08-07 14:00+00', 'FORGE_DEMO', ${json({ items: [] })}, '2025-08-07 14:00+00', '2025-08-07 14:00+00', null);
  `)

// Observations and the risk register (port slice 35b), one table in 1.0. A closed unsafe behavior with its follow-up
// (root cause, coaching, an after photo, the supervisor's signature, the link hash), people observed and a photo. An
// anonymous good catch from Dana (her 2.0 login is kept apart). One in progress on Ergonomics (no such 2.0 category),
// assigned to Sam. A Firebase one (a JSON string, a type 2.0 doesn't have). One archived, one deleted, a demo one. Two
// risk register rows (one owned by Pat, matched by name; one closed, owned by someone 2.0 doesn't have) and a deleted one.
const OBS = Object.fromEntries(['CLOSED', 'ANON', 'OPEN', 'FIREBASE', 'ARCHIVED', 'DELETED', 'DEMO', 'RISK_OPEN', 'RISK_CLOSED', 'RISK_DELETED'].map(key => [key, id()]))

const seedObservations = () =>
  source(`
    insert into industrial_observations (id, tenant_id, site_id, department_id, title, status, observation_type, observed_at, observer_personnel_id, source_system, source_payload, created_at, updated_at, archived_at) values
      (${q(OBS.CLOSED)}, ${q(T)}, ${q(SITE_MILL)}, ${q(DEPT_PACK)}, 'Unsafe behavior · Lifting: Twisting while lifting', 'CLOSED', 'UNSAFE_BEHAVIOR', null, ${q(P_PAT)}, 'FORGE',
       ${json({
         observationType: 'UNSAFE_BEHAVIOR', category: 'PPE', description: 'No gloves at the bagger', riskLevel: 'high', observedAt: '2025-07-01T09:30', area: 'Bagger 2',
         immediateActions: 'Stopped the job', reportedBy: 'Pat Lee', createdByUserId: U_ADMIN, assignedToPersonnelId: P_SAM, assignedToName: 'Sam Ortiz',
         peopleObserved: [{ personnelId: P_JO, name: 'Jo Smith' }, { name: 'Kim Diaz', atFault: false }],
         photos: [{ id: 'o1', fileName: 'bagger.png', contentType: 'image/png', dataUrl: PNG_URL }],
         followUp: { rootCause: 'PPE not used', correctiveAction: 'Gloves at the station', employeeCoached: 'yes', completedByName: 'Sam Ortiz', completedDate: '2025-07-03', completedAt: '2025-07-03T14:00:00Z', completedVia: 'link', afterPhotos: [{ id: 'a1', fileName: 'after.png', dataUrl: `data:image/png;base64,${Buffer.concat([Buffer.from(PNG, 'base64'), Buffer.from([0, 0, 0])]).toString('base64')}` }], signatureDataUrl: REFUSAL_SIGNATURE },
         followUpTokens: [{ hash: 'SECRETOBSHASH', expiresAt: '2025-07-10T00:00:00Z' }]
       })}, '2025-07-01 15:00+00', '2025-07-03 14:00+00', null),
      (${q(OBS.ANON)}, ${q(T)}, ${q(SITE_YARD)}, null, 'Good catch: frayed sling', 'OPEN', null, null, null, 'FORGE',
       ${json({ observationType: 'GOOD_CATCH', description: 'Caught a frayed sling before the lift', anonymous: true, reportedBy: 'Dana Reyes', createdByUserId: U_ADMIN, riskLevel: 'medium' })}, '2025-08-01 15:00+00', '2025-08-01 15:00+00', null),
      (${q(OBS.OPEN)}, ${q(T)}, ${q(SITE_MILL)}, null, 'Reaching overhead', 'IN_PROGRESS', 'UNSAFE_CONDITION', '2025-08-02 14:00+00', null, 'FORGE',
       ${json({ observationType: 'Unsafe condition', category: 'Ergonomics', description: 'Bags stacked too high', assignedToPersonnelId: P_SAM, riskLevel: 'moderate' })}, '2025-08-02 15:00+00', '2025-08-02 16:00+00', null),
      (${q(OBS.FIREBASE)}, ${q(T)}, null, null, null, 'ACTIVE', null, null, null, 'FIREBASE',
       ${json(JSON.stringify({ observationType: 'Concern', description: 'Ladder left out', observedAt: '2024-11-05T16:00:00Z' }))}, '2024-11-05 16:30+00', '2024-11-05 16:30+00', null),
      (${q(OBS.ARCHIVED)}, ${q(T)}, null, null, 'Old near miss', 'ARCHIVED', 'NEAR_MISS', null, null, 'FORGE', ${json({ observationType: 'NEAR_MISS', description: 'Forklift and walker' })}, '2025-02-01 15:00+00', '2025-03-01 15:00+00', null),
      (${q(OBS.DELETED)}, ${q(T)}, null, null, 'Entered twice', 'OPEN', 'HAZARD', null, null, 'FORGE', ${json({ observationType: 'HAZARD', description: 'x' })}, '2025-02-01 15:00+00', '2025-02-01 15:00+00', '2025-02-01 16:00+00'),
      (${q(OBS.DEMO)}, ${q(T)}, null, null, 'Demo observation', 'OPEN', 'HAZARD', null, null, 'FORGE_DEMO', ${json({ observationType: 'HAZARD', description: 'demo' })}, '2025-02-01 15:00+00', '2025-02-01 15:00+00', null),
      (${q(OBS.RISK_OPEN)}, ${q(T)}, ${q(SITE_MILL)}, null, 'Silo entry', 'OPEN', null, null, null, 'FORGE', ${json({ title: 'Silo entry', status: 'OPEN', ownerName: 'Pat  Lee', details: {} })}, '2025-01-10 15:00+00', '2025-01-10 15:00+00', null),
      (${q(OBS.RISK_CLOSED)}, ${q(T)}, null, null, 'Dust buildup', 'CLOSED', null, null, null, 'FORGE', ${json({ title: 'Dust buildup', status: 'CLOSED', ownerName: 'Lee Gone', details: { control: 'Weekly vacuum' } })}, '2024-03-01 12:00+00', '2024-05-01 12:00+00', null),
      (${q(OBS.RISK_DELETED)}, ${q(T)}, null, null, 'Old risk', 'OPEN', null, null, null, 'FORGE', ${json({ title: 'Old risk', status: 'OPEN', details: {} })}, '2024-03-01 12:00+00', '2024-03-01 12:00+00', '2024-03-02 12:00+00');
  `)

// JSAs (port slice 35c). One acknowledged by the crew, with steps, two hazards, two controls, PPE as one string, and
// three sign-offs: Pat drew hers, Sam typed his, and Lee isn't in 2.0. A Firebase one, archived, with one hazard and its
// control. One with only a control. One deleted and a demo one.
const JSA = Object.fromEntries(['FULL', 'ONE', 'BARE', 'DELETED', 'DEMO'].map(key => [key, id()]))

const seedJsas = () =>
  source(`
    insert into industrial_jsas (id, tenant_id, site_id, department_id, title, status, source_system, source_payload, created_at, updated_at, archived_at) values
      (${q(JSA.FULL)}, ${q(T)}, ${q(SITE_MILL)}, ${q(DEPT_PACK)}, 'Change the auger', 'ACKNOWLEDGED', 'FORGE',
       ${json({
         title: 'Change the auger', task: 'Replace the auger flighting', location: 'Bin 4',
         steps: ['Lock out the auger', { label: 'Remove the cover' }], hazards: ['Pinch points', 'Falling parts'], controls: ['LOTO', 'Two-person lift'], ppe: 'Gloves\nSafety glasses',
         acknowledgments: [
           { personnelId: P_PAT, name: 'Pat Lee', signature: PNG_URL, acknowledgedAt: '2025-06-02T13:00:00.000Z' },
           { personnelId: P_SAM, name: 'Sam Ortiz', signature: 'typed:Sam Ortiz', acknowledgedAt: '2025-06-02T13:05:00.000Z' },
           { personnelId: id(), name: 'Lee Gone', signature: 'typed:Lee Gone', acknowledgedAt: '2025-06-02T13:06:00.000Z' }
         ],
         acknowledgment: { personnelId: P_PAT, name: 'Pat Lee', signature: PNG_URL }
       })}, '2025-06-01 15:00+00', '2025-06-02 13:06+00', null),
      (${q(JSA.ONE)}, ${q(T)}, null, null, 'Grease the bearings', 'ARCHIVED', 'FIREBASE',
       ${json(JSON.stringify({ title: 'Grease the bearings', hazards: ['Hot surface'], controls: ['Let it cool'] }))}, '2024-04-01 15:00+00', '2024-05-01 15:00+00', null),
      (${q(JSA.BARE)}, ${q(T)}, null, null, 'Sweep the floor', 'ACTIVE', 'FORGE', ${json({ title: 'Sweep the floor', controls: ['Gloves'] })}, '2025-09-01 15:00+00', '2025-09-01 15:00+00', null),
      (${q(JSA.DELETED)}, ${q(T)}, null, null, 'Entered twice', 'ACTIVE', 'FORGE', ${json({ title: 'Entered twice' })}, '2025-02-01 15:00+00', '2025-02-01 15:00+00', '2025-02-01 16:00+00'),
      (${q(JSA.DEMO)}, ${q(T)}, null, null, 'Demo JSA', 'ACTIVE', 'FORGE_DEMO', ${json({ title: 'Demo JSA' })}, '2025-02-01 15:00+00', '2025-02-01 15:00+00', null);
  `)

// Fleet (port slice 37a). A dump truck on the mill site with Pat driving (Sam before her), out of service from a scan of
// its QR, its insurance in the payload, the DVIR sticker's token, mileage readings with a correction and a figure after
// them, engine hours only as a figure, two maintenance entries (and a deleted one), a PDF title, a photo of the
// registration and a document 1.0 kept no file for. A truck whose VIN 2.0 already has, one whose unit number 2.0 already
// uses, a sold trailer with a state that isn't a state, a deleted one and a demo one.
const VEH = Object.fromEntries(['TRUCK', 'MATCHED', 'UNIT', 'SOLD', 'ARCHIVED', 'DEMO'].map(key => [key, id()]))
const QR_TRUCK = id()
const VIN_TRUCK = '1M2AX04C7KM012345'
const VIN_MATCHED = '1FTFW1E50NFA00001'
// Tokens on 1.0's DVIR stickers and sanitation labels, as 1.0 makes them.
const stickerToken = () => crypto.randomBytes(24).toString('base64url')
const TOKEN_DVIR = stickerToken()
const TOKEN_DVIR_NEW = stickerToken()
const TOKEN_DVIR_MATCHED = stickerToken()
const TOKEN_DVIR_ARCHIVED = stickerToken()
const TOKEN_AREA = stickerToken()
const TOKEN_AREA_NOSITE = stickerToken()
const TOKEN_DEVICE = stickerToken()
const PDF_URL = `data:application/pdf;base64,${Buffer.from('%PDF-1.4 title').toString('base64')}`

const seedFleet = () =>
  source(`
    insert into industrial_fleet_vehicles (id, tenant_id, site_id, asset_number, asset_type, year, make, model, vin, license_plate, license_state, renewal_date, registration_renewal_month,
                                           location_name, assigned_driver_personnel_id, assigned_driver_name, insured, county_assessed, mileage, mileage_updated_at, engine_hours, engine_hours_updated_at,
                                           out_of_service, out_of_service_reason, dot_regulated, dvir_public_token_hash, disposition_status, disposition_date, status, source_system, source_payload, created_at, updated_at, archived_at) values
      (${q(VEH.TRUCK)}, ${q(T)}, ${q(SITE_MILL)}, 'T-4', 'DUMP_TRUCK', 2019, 'Mack', 'Granite', ${q(VIN_TRUCK)}, 'ABC123', 'TX', '2026-03-31', 3,
       'North yard', ${q(P_PAT)}, 'Pat Lee', true, '$12,000', 120500, '2025-06-01 12:00+00', 300, '2025-06-01 12:00+00',
       true, 'Brakes', true, ${q(sha256(TOKEN_DVIR))}, null, null, 'OUT_OF_SERVICE', 'FORGE',
       ${json({ insuranceCompany: 'Acme Mutual', insurancePolicyNumber: 'P-1', insuranceExpirationDate: '2026-01-01', dvirPublicToken: TOKEN_DVIR, outOfService: true, outOfServiceReason: 'Brakes', outOfServiceAt: '2025-08-07T12:00:00Z', outOfServiceByName: 'Sam Ortiz' })},
       '2024-01-02 12:00+00', '2025-08-07 12:00+00', null),
      (${q(VEH.MATCHED)}, ${q(T)}, null, 'P-1', 'PASSENGER_VEHICLE', 2022, 'Ford', 'F-150', ${q(VIN_MATCHED)}, null, null, null, null, null, null, null, null, null, 51000, '2025-07-01 12:00+00', null, null,
       false, null, true, ${q(sha256(TOKEN_DVIR_MATCHED))}, null, null, 'ACTIVE', 'FORGE', '{}'::jsonb, '2024-02-01 12:00+00', '2025-07-01 12:00+00', null),
      (${q(VEH.UNIT)}, ${q(T)}, null, 'T-9', 'BOB_TRUCK', 2015, 'Isuzu', 'NPR', null, null, null, null, null, null, null, 'Lee Gone', null, null, null, null, null, null,
       false, null, false, null, null, null, 'INACTIVE', 'FORGE', '{}'::jsonb, '2024-03-01 12:00+00', '2024-03-01 12:00+00', null),
      (${q(VEH.SOLD)}, ${q(T)}, null, 'TR-2', 'TRAILER', 2010, 'Wabash', null, null, 'TRL1', 'Texas', null, null, null, null, null, null, null, null, null, null, null,
       false, null, false, null, 'SOLD', '2025-04-15', 'SOLD', 'FORGE', '{}'::jsonb, '2024-04-01 12:00+00', '2025-04-15 12:00+00', null),
      (${q(VEH.ARCHIVED)}, ${q(T)}, null, 'OLD-1', 'FLEET_VEHICLE', null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, null,
       false, null, true, ${q(sha256(TOKEN_DVIR_ARCHIVED))}, null, null, 'ARCHIVED', 'FORGE', '{}'::jsonb, '2024-05-01 12:00+00', '2024-06-01 12:00+00', '2024-06-01 12:00+00'),
      (${q(VEH.DEMO)}, ${q(T)}, null, 'DEMO-1', 'FLEET_VEHICLE', null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, null,
       false, null, false, null, null, null, 'ACTIVE', 'FORGE_DEMO', '{}'::jsonb, '2024-05-01 12:00+00', '2024-05-01 12:00+00', null);
    insert into industrial_fleet_mileage_history (id, tenant_id, vehicle_id, mileage, recorded_at, notes) values
      (${q(id())}, ${q(T)}, ${q(VEH.TRUCK)}, 118000, '2025-01-10 12:00+00', null),
      (${q(id())}, ${q(T)}, ${q(VEH.TRUCK)}, 119000, '2025-03-01 12:00+00', 'Oil change'),
      (${q(id())}, ${q(T)}, ${q(VEH.TRUCK)}, 117500, '2025-04-01 12:00+00', 'Odometer replaced'),
      (${q(id())}, ${q(T)}, ${q(VEH.MATCHED)}, 49000, '2025-01-01 12:00+00', null),
      (${q(id())}, ${q(T)}, ${q(VEH.MATCHED)}, 51000, '2025-07-01 12:00+00', null);
    insert into industrial_fleet_assignment_history (id, tenant_id, vehicle_id, personnel_id, driver_name, action, effective_at, notes) values
      (${q(id())}, ${q(T)}, ${q(VEH.TRUCK)}, ${q(P_SAM)}, 'Sam Ortiz', 'ASSIGN', '2025-01-01 12:00+00', null),
      (${q(id())}, ${q(T)}, ${q(VEH.TRUCK)}, ${q(P_SAM)}, 'Sam Ortiz', 'UNASSIGN', '2025-02-01 12:00+00', null),
      (${q(id())}, ${q(T)}, ${q(VEH.TRUCK)}, ${q(P_PAT)}, 'Pat Lee', 'ASSIGN', '2025-02-01 13:00+00', 'Day shift'),
      (${q(id())}, ${q(T)}, ${q(VEH.UNIT)}, null, 'Lee Gone', 'ASSIGN', '2024-03-01 12:00+00', null);
    insert into industrial_fleet_maintenance (id, tenant_id, vehicle_id, title, maintenance_type, status, due_date, completed_at, cost_cents, notes, source_system, source_payload, created_at, updated_at, archived_at) values
      (${q(id())}, ${q(T)}, ${q(VEH.TRUCK)}, 'Oil change', 'PM', 'COMPLETED', null, '2025-03-01 18:00+00', 8999, 'Synthetic', 'FORGE', '{}'::jsonb, '2025-03-01 18:00+00', '2025-03-01 18:00+00', null),
      (${q(id())}, ${q(T)}, ${q(VEH.TRUCK)}, 'Wash', 'WASH', 'OPEN', '2025-09-01', null, null, null, 'FORGE', '{}'::jsonb, '2025-05-01 18:00+00', '2025-05-01 18:00+00', null),
      (${q(id())}, ${q(T)}, ${q(VEH.TRUCK)}, 'Entered twice', 'REPAIR', 'COMPLETED', null, '2025-03-02 18:00+00', null, null, 'FORGE', '{}'::jsonb, '2025-03-02 18:00+00', '2025-03-02 18:00+00', '2025-03-02 19:00+00'),
      (${q(id())}, ${q(T)}, ${q(VEH.MATCHED)}, 'Tires', 'TIRES', 'COMPLETED', null, '2024-06-01 18:00+00', 60000, null, 'FORGE', '{}'::jsonb, '2024-06-01 18:00+00', '2024-06-01 18:00+00', null);
    insert into industrial_fleet_documents (id, tenant_id, vehicle_id, title, document_type, storage_key, content_type, source_system, source_payload, created_at, updated_at) values
      (${q(id())}, ${q(T)}, ${q(VEH.TRUCK)}, 'Title', 'TITLE', 'inline:t', 'application/pdf', 'FORGE', ${json({ fileName: 'title.pdf', contentType: 'application/pdf', dataUrl: PDF_URL })}, '2024-01-03 12:00+00', '2024-01-03 12:00+00'),
      (${q(id())}, ${q(T)}, ${q(VEH.TRUCK)}, 'Registration 2025', 'REGISTRATION', 'inline:r', 'image/png', 'FORGE', ${json({ fileName: 'reg.png', contentType: 'image/png', dataUrl: PNG_URL })}, '2025-01-03 12:00+00', '2025-01-03 12:00+00'),
      (${q(id())}, ${q(T)}, ${q(VEH.TRUCK)}, 'Old policy', 'INSURANCE_POLICY', 's3://old-bucket/policy.pdf', 'application/pdf', 'FORGE', '{}'::jsonb, '2024-01-04 12:00+00', '2024-01-04 12:00+00');
  `)

// Company drivers and DVIRs (port slice 37b). Pat on insurance, with her MVR report stored in 1.0, a license front kept
// in the record, a license back only as a web address and a sample audit; a driver 1.0 removed (no person); a demo one.
// DVIRs on the truck: an open one with a mirror defect, and a certified and reviewed one found by its truck number; an
// older one with only defect lists on the trailer; one its import made from an inspection; one on a truck not in 2.0.
const DRV = Object.fromEntries(['PAT', 'GONE', 'DEMO', 'SAM_OLD', 'SAM', 'KIM'].map(key => [key, id()]))
const DVIR = Object.fromEntries(['OPEN', 'DONE', 'OLD', 'FROM_INSPECTION', 'NO_TRUCK', 'NOT_DVIR'].map(key => [key, id()]))
const D_MVR = id()
const D_LICENSE = id()
// Files 1.0 only links to in Firebase: 1.0's import stored them under the company's 1.0 id. The mapping file lists them.
const FB_BUSINESS = 'business-1782'
const firebaseUrl = (file, token = 'a') => `https://firebasestorage.googleapis.com/v0/b/old.firebasestorage.app/o/${encodeURIComponent(`dot-compliance/${FB_BUSINESS}/drivers/${file}`)}?alt=media&token=${token}`
const firebaseKey = file => `tenants/${T}/dot-compliance/${T}/drivers/${file}`
const D_FB_DELETED = id()
const FIREBASE_FILES = {
  business: FB_BUSINESS,
  files: Object.fromEntries([['consent 1.pdf', 'application/pdf'], ['mec.jpg', 'image/jpg'], ['deleted.pdf', 'application/pdf'], ['notes.gif', 'image/gif'], ['lift.pdf', 'application/pdf'], ['claim-listed.pdf', 'application/pdf']].map(([file, contentType]) => [firebaseKey(file), { size: 2048, contentType }]))
}
const SIG_JPG = `data:image/jpeg;base64,${Buffer.from('jpeg-signature-'.repeat(20)).toString('base64')}`
const dvirItems = defect => [
  { id: 'brakes', label: 'Brakes', section: 'truck', answer: 'YES', notes: '' },
  { id: 'mirrors', label: 'Mirrors', section: 'truck', answer: defect ? 'NO' : 'YES', notes: defect ? 'Cracked' : '' },
  { id: 'fire-extinguisher', label: 'Fire Extinguisher', section: 'safety', answer: 'NA', notes: '' }
]

const seedDrivers = () =>
  source(`
    insert into forge_documents (id, tenant_id, original_filename, stored_filename, object_key, bucket_name, mime_type, file_size_bytes, malware_scan_status, upload_status, uploaded_at, uploaded_by_user_id, source) values
      (${q(D_MVR)}, ${q(T)}, 'mvr-2025.pdf', 'mvr-2025.pdf', ${q(`tenants/${T}/fleet/mvr-report/${P_PAT}/mvr-2025.pdf`)}, 'forge-docs-test', 'application/pdf', 30720, 'CLEAN', 'COMPLETE', '2025-02-01 16:00+00', ${q(U_ADMIN)}, 'INDUSTRIAL_MVR_REPORT');
    insert into forge_documents (id, tenant_id, original_filename, stored_filename, object_key, bucket_name, mime_type, file_size_bytes, malware_scan_status, upload_status, uploaded_at, uploaded_by_user_id, source, archived_at) values
      (${q(D_FB_DELETED)}, ${q(T)}, 'deleted.pdf', 'deleted.pdf', ${q(firebaseKey('deleted.pdf'))}, 'forge-docs-test', 'application/pdf', 2048, 'PENDING', 'COMPLETE', '2025-02-01 16:00+00', null, 'INDUSTRIAL_DOT_DQF', '2025-03-01 16:00+00');
    insert into industrial_fleet_drivers (id, tenant_id, personnel_id, personnel_name, employee_number, license_number, license_state, date_of_birth, status, last_mvr_date, source_system, source_payload, created_at, updated_at, archived_at) values
      (${q(DRV.PAT)}, ${q(T)}, ${q(P_PAT)}, 'Pat Lee', 'E-7', 'DL-SECRET-1', 'tx', '1980-02-03', 'ACTIVE', '2024-01-01', 'FORGE',
       ${json({ status: 'on_insurance', lastMvrDate: '2025-02-01', mvrReleaseDate: '2025-01-15', insuranceEffectiveDate: '2024-02-01', notes: 'Day shift', sampleYear: 2025, sampleSelectedAt: '2025-03-01T12:00:00Z',
         mvrUploads: [{ name: 'MVR 2025', fileName: 'mvr-2025.pdf', documentId: D_MVR, contentType: 'application/pdf', uploadedAt: '2025-02-01T16:00:00Z' }],
         licenseFrontUpload: { dataUrl: PNG_URL, fileName: 'drivers-license-front.png', contentType: 'image/png' }, licenseBackUrl: 'https://example.invalid/back.jpg',
         mvrAuditHistory: [{ year: 2024, auditedAt: '2024-03-05T00:00:00Z', auditedByName: 'Sam Ortiz', notes: 'Clean' }], dateOfBirth: '1980-02-03' })},
       '2024-01-05 12:00+00', '2025-03-01 12:00+00', null),
      (${q(DRV.GONE)}, ${q(T)}, null, 'Lee Gone', null, null, null, null, 'on_insurance', null, 'FORGE',
       ${json({
         mvrReleaseUploads: [{ url: firebaseUrl('consent 1.pdf') }, { url: firebaseUrl('consent 1.pdf', 'b') }, { url: firebaseUrl('unlisted.pdf') }, { url: firebaseUrl('deleted.pdf') }, { url: firebaseUrl('notes.gif') }],
         licenseFrontUrl: `https://mill.example.invalid/linked-dqf-license/front/${DOT.PAT}`
       })}, '2023-01-05 12:00+00', '2024-06-01 12:00+00', '2024-06-01 12:00+00'),
      (${q(DRV.DEMO)}, ${q(T)}, null, 'Demo Driver', null, null, null, null, 'on_insurance', null, 'FORGE_DEMO', '{}'::jsonb, '2023-01-05 12:00+00', '2023-01-05 12:00+00', null);
    insert into industrial_fleet_driver_settings (id, tenant_id, insurer_name, insurer_email, email_on_removal, settings, created_at, updated_at) values
      (${q(id())}, ${q(T)}, 'Acme Mutual', 'mvr@acme.invalid', true, ${json({ notificationRecipients: ['ops@mill.invalid'] })}, '2024-01-01 12:00+00', '2024-01-01 12:00+00');
    insert into industrial_dot_compliance_records (id, tenant_id, title, status, record_date, source_system, source_collection, source_payload, created_at, updated_at, archived_at) values
      (${q(DVIR.OPEN)}, ${q(T)}, 'Pre-trip DVIR T-4', 'OPEN', '2025-08-06', 'FORGE', 'dot',
       ${json({ recordType: 'DVIR', category: 'dvirs', tripType: 'PRE_TRIP', inspectionDate: '2025-08-06', truckNumber: 'T-4', vehicleId: VEH.TRUCK, trailerNumbers: 'TR-2', items: dvirItems(true), truckDefects: ['mirrors'], remarks: 'Mirror loose', conditionSatisfactory: false, driverName: 'Pat Lee', workerName: 'Pat Lee', driverSignatureDataUrl: SIG_JPG, driverSignedAt: '2025-08-06T13:00:00Z', submittedVia: 'public-qr' })},
       '2025-08-06 13:00+00', '2025-08-06 13:00+00', null),
      (${q(DVIR.DONE)}, ${q(T)}, 'Post-trip DVIR T-4', 'CLOSED', '2025-07-01', 'FORGE', 'dvirs',
       ${json({ recordType: 'DVIR', tripType: 'POST_TRIP', inspectionDate: '2025-07-01', truckNumber: 'T-4', items: dvirItems(true), conditionSatisfactory: false, driverName: 'Sam Ortiz', driverSignatureDataUrl: SIG_JPG, driverSignedAt: '2025-07-01T22:00:00Z',
         defectsCorrected: true, defectsNeedNotBeCorrected: false, mechanicName: 'Max Wrench', mechanicSignatureDataUrl: SIG_JPG, mechanicSignedAt: '2025-07-02T15:00:00Z', driverReviewSignatureDataUrl: SIG_JPG, driverReviewSignedAt: '2025-07-03T12:00:00Z', submittedVia: 'office' })},
       '2025-07-01 22:00+00', '2025-07-03 12:00+00', null),
      (${q(DVIR.OLD)}, ${q(T)}, 'Pre-trip DVIR TR-2', 'OPEN', '2024-12-01', 'FORGE', 'dvirs',
       ${json({ recordType: 'DVIR', tripType: 'PRE_TRIP', inspectionDate: '2024-12-01', truckNumber: 'TR-2', vehicleId: VEH.SOLD, trailerDefects: ['doors'], remarks: 'Latch broken', driverName: 'Sam Ortiz' })},
       '2024-12-01 13:00+00', '2024-12-01 13:00+00', null),
      (${q(DVIR.FROM_INSPECTION)}, ${q(T)}, 'Truck 4 pre-trip', 'OPEN', '2025-08-06', 'FORGE', 'dotDvirsFromInspections', ${json({ category: 'dvirs', inspectionId: INS.FLEET, seededFrom: 'industrial_inspections' })}, '2025-08-06 14:00+00', '2025-08-06 14:00+00', null),
      (${q(DVIR.NO_TRUCK)}, ${q(T)}, 'Pre-trip DVIR T-77', 'CLOSED', '2025-08-01', 'FORGE', 'dvirs', ${json({ recordType: 'DVIR', tripType: 'PRE_TRIP', inspectionDate: '2025-08-01', truckNumber: 'T-77', items: dvirItems(false), conditionSatisfactory: true, driverName: 'Pat Lee', driverSignatureDataUrl: SIG_JPG })}, '2025-08-01 13:00+00', '2025-08-01 13:00+00', null),
      (${q(DVIR.NOT_DVIR)}, ${q(T)}, 'Roadside inspection', 'CLOSED', '2025-05-01', 'FORGE', 'dot', ${json({ recordType: 'ROADSIDE', notes: 'Not a DVIR' })}, '2025-05-01 13:00+00', '2025-05-01 13:00+00', null);
  `)

// DOT (port slice 38). Pat has two open DQF rows, which 1.0 shows as one: the app's (its payload a JSON string, each file
// repeated under details) and an older one from the spreadsheet import, whose id is the license number. The license photo
// is stored once and used on the DQF; the MVR report is the one on the roster too. Kim's was archived with her. One row
// names nobody 2.0 has. Then the other records: an accident made from an incident, a drug and alcohol one, one filed
// under DVIRs without being one, copies of a roster driver and a vehicle, and a demo row.
const DOT = Object.fromEntries(['PAT', 'PAT_SHEET', 'KIM', 'SAM', 'NOBODY', 'ACCIDENT', 'DRUG', 'MISFILED', 'ROSTER', 'VEHICLE', 'DEMO'].map(key => [key, id()]))
const D_DQF_LICENSE = id()
const D_DQF_MEDICAL = id()
const D_DQF_GIF = id()
const seedDot = () => {
  const file = (documentId, name) => JSON.stringify([{ name, documentId, contentType: 'application/pdf' }])
  const sheet = {
    cdlNumber: 'DL-SECRET-1', cdlExpiry: '2028-03-01', cdlIssuingState: 'ar', driverLicenseClass: 'CDL DRIVER', medicalCertExpiry: '6/30/2027', mvrAnnual: '2026-02-01', mvrCompleted: '2025-02-01',
    driversApplicationForEmployment: '2019-04-01', drugScreenCompleted: 'requested from lab', medicalExaminerNationalRegistryVerificationStatus: 'Yes', medicalExaminerRegistrationNumber: 'MEREG-5',
    certificationComplianceDriverLicense: '2025-04-10', certificationComplianceEvaluatorName: 'Sam Ortiz', dqfReviews: 'All good',
    driversLicenseCopy: file(D_DQF_LICENSE, 'license.pdf'), medicalCertCopy: file(D_DQF_MEDICAL, 'mec.pdf'), mvrAnnualCopy: file(D_MVR, 'mvr-2025.pdf'),
    drugScreenCompletedCopy: JSON.stringify([{ name: 'screen.pdf', dataUrl: 'data:omitted' }]), certificationOfRoadTestCopy: JSON.stringify([{ name: 'road.png', dataUrl: PNG_URL }]), driversApplicationCopy: file(D_DQF_GIF, 'application.gif')
  }

  source(`
    insert into forge_documents (id, tenant_id, original_filename, stored_filename, object_key, bucket_name, mime_type, file_size_bytes, malware_scan_status, upload_status, uploaded_at, uploaded_by_user_id, source) values
      (${q(D_DQF_LICENSE)}, ${q(T)}, 'license.pdf', 'license.pdf', ${q(`tenants/${T}/dot/dqf/driversLicenseCopy/license.pdf`)}, 'forge-docs-test', 'application/pdf', 20480, 'PENDING', 'COMPLETE', '2025-02-01 16:00+00', ${q(U_ADMIN)}, 'INDUSTRIAL_DOT_DQF'),
      (${q(D_DQF_MEDICAL)}, ${q(T)}, 'mec.pdf', 'mec.pdf', ${q(`tenants/${T}/dot/dqf/medicalCertCopy/mec.pdf`)}, 'forge-docs-test', 'application/pdf', 20480, 'PENDING', 'COMPLETE', '2025-02-01 16:00+00', null, 'INDUSTRIAL_DOT_DQF'),
      (${q(D_DQF_GIF)}, ${q(T)}, 'application.gif', 'application.gif', ${q(`tenants/${T}/dot/dqf/driversApplicationCopy/a.gif`)}, 'forge-docs-test', 'image/gif', 20480, 'PENDING', 'COMPLETE', '2025-02-01 16:00+00', null, 'INDUSTRIAL_DOT_DQF');
    insert into industrial_dot_compliance_records (id, tenant_id, site_id, personnel_id, title, status, record_date, source_system, source_collection, source_document_id, source_path, source_payload, created_at, updated_at, archived_at) values
      (${q(DOT.PAT)}, ${q(T)}, ${q(SITE_MILL)}, ${q(P_PAT)}, 'Pat Lee DQF', 'Compliant', null, 'FORGE', null, null, null, ${q(JSON.stringify(JSON.stringify({ category: 'drivers', dqf: true, driverName: 'Pat Lee', ...sheet, details: sheet, notes: 'Night driver' })))}::jsonb, '2024-02-01 12:00+00', '2025-04-10 12:00+00', null),
      (${q(DOT.PAT_SHEET)}, ${q(T)}, null, null, 'Lee, Pat', 'OPEN', null, 'DQF_XLSX', 'dqfWorkbookImport', 'cdl:DL-SECRET-1', 'dqf/cdl:DL-SECRET-1', ${json({ category: 'drivers', dqf: true, employeeNumber: '42x', personnelId: P_PAT, recordNumber: 'DRV-2024-0012', driverRestrictions: 'Diabetic', cdlNumber: 'OLD-NUMBER', lastMvrDate: '2024-02-01', nextMvrDueDate: '2024-02-01', certificationOfRoadTest: '2019-04-03', certificationOfRoadTestDriverSignature: 'Pat Lee' })}, '2024-01-01 12:00+00', '2024-01-01 12:00+00', null),
      (${q(DOT.KIM)}, ${q(T)}, null, ${q(P_CLASH)}, 'Kim Diaz DQF', 'ARCHIVED', null, 'FORGE', null, null, null, ${json({ category: 'drivers', dqf: true, driverName: 'Kim Diaz', driverLicenseClass: 'Non-CDL DRIVER', archivedReason: 'personnel_terminated_or_archived' })}, '2024-02-01 12:00+00', '2025-01-10 12:00+00', '2025-01-10 12:00+00'),
      (${q(DOT.SAM)}, ${q(T)}, null, null, 'Sam Ortiz DQF', 'DRAFT', null, 'FORGE', null, null, null, ${json({ category: 'drivers', driverName: 'Sam Ortiz', employeeNumber: 'EMP-7', medicalCertCopy: [{ url: firebaseUrl('mec.jpg') }, { url: firebaseUrl('mec.jpg', 'b') }] })}, '2024-02-01 12:00+00', '2025-01-10 12:00+00', null),
      (${q(DOT.NOBODY)}, ${q(T)}, null, null, 'Lee Gone DQF', 'OPEN', null, 'FORGE', null, null, null, ${json({ category: 'drivers', dqf: true, driverName: 'Lee Gone', cdlNumber: 'DL-SECRET-1' })}, '2024-02-01 12:00+00', '2024-02-01 12:00+00', null),
      (${q(DOT.ACCIDENT)}, ${q(T)}, null, null, 'Backed into dock', 'OPEN', '2025-03-03', 'FORGE', 'dotAccidentsFromIncidents', 'incident:1', null, ${json({ incidentId: I_APP, seededFrom: 'industrial_incidents', description: 'Broken wrist', injuredBodyPart: 'wrist' })}, '2025-03-03 13:00+00', '2025-03-03 13:00+00', null),
      (${q(DOT.DRUG)}, ${q(T)}, ${q(SITE_MILL)}, null, 'Consortium report', 'COMPLETED', null, 'FORGE', null, null, null, ${json({ category: 'drug-alcohol', recordDate: '2025-02-02', dueDate: '2025-01-01', workerName: 'Outside Driver', notes: 'Annual summary', unitNumber: 'T-4', dateOfBirth: '1980-02-03', licenseNumber: 'DL-SECRET-1' })}, '2025-02-02 13:00+00', '2025-02-05 13:00+00', null),
      (${q(DOT.MISFILED)}, ${q(T)}, null, null, 'Trailer check', 'DRAFT', null, 'FORGE', null, null, null, ${json({ category: 'dvirs', details: {} })}, '2025-02-03 13:00+00', '2025-02-03 13:00+00', null),
      (${q(DOT.ROSTER)}, ${q(T)}, null, ${q(P_PAT)}, 'Pat Lee', 'OPEN', null, 'FORGE', 'companyVehicleDrivers', 'r1', null, '{}'::jsonb, '2024-02-01 12:00+00', '2024-02-01 12:00+00', null),
      (${q(DOT.VEHICLE)}, ${q(T)}, null, null, 'T-4', 'ACTIVE', null, 'FORGE', 'fleetVehicles', 'unit:T-4', null, ${json({ category: 'vehicles', seededFrom: 'industrial_fleet_vehicles' })}, '2024-02-01 12:00+00', '2024-02-01 12:00+00', null),
      (${q(DOT.DEMO)}, ${q(T)}, null, null, 'Demo roadside', 'OPEN', null, 'FORGE_DEMO', null, null, null, ${json({ category: 'roadside' })}, '2024-02-01 12:00+00', '2024-02-01 12:00+00', null);
  `)
}

// Document Control (port slice 40). A policy with a replaced, a current and a submitted version, and one whose upload never
// finished; read by Dana (both versions) and by someone with no 2.0 login. A procedure using the same number in other
// letters, for one site, department and role (and a department that is gone), approved without asking anyone to read it.
// A name with no file, from the Firebase import. One archived. Two company setup uploads. Links from equipment: the lift,
// and the pump, which 2.0 has only once it is restored.
const DC = Object.fromEntries(['FOLDER', 'POLICY', 'P1', 'P2', 'P3', 'P4', 'SITE', 'S1', 'STUB', 'OLD', 'O1', 'ACK_1', 'ACK_2', 'ACK_GONE', 'ACK_LATE', 'CO', 'CO_PENDING', 'CO_FILE', 'CO_PENDING_FILE', 'L_LIFT', 'L_PUMP'].map(key => [key, id()]))
const docKey = (documentId, version) => `tenants/${T}/documents/${documentId}/${version}/file.pdf`

const seedDocuments = () => {
  const version = (key, documentId, number, status, extra = {}) =>
    `(${q(DC[key])}, ${q(T)}, ${q(documentId)}, ${number}, 'v${number}.pdf', 'application/pdf', ${1000 * number}, 'forge-docs-test', ${q(docKey(documentId, key))}, ${q(extra.file || 'ACTIVE')}, ${q(status)}, ${extra.summary ? q(extra.summary) : 'null'}, 'FORGE',
      ${extra.at ? `${q(U_ADMIN)}, ${q(extra.at)}` : 'null, null'}, ${extra.at && status !== 'IN_REVIEW' ? `${q(U_SUSPENDED)}, ${q(extra.at)}` : 'null, null'}, '2025-01-01 12:00+00', '2025-03-01 12:00+00')`

  source(`
    insert into platform_document_folders (id, tenant_id, name, created_by_user_id, created_at, updated_at) values (${q(DC.FOLDER)}, ${q(T)}, 'Safety Policies', ${q(U_ADMIN)}, '2025-01-01 12:00+00', '2025-01-01 12:00+00');
    insert into platform_documents (id, tenant_id, site_id, name, description, category, status, workflow_status, document_number, owner_user_id, review_due_at, source_system, source_payload, created_at, updated_at, archived_at) values
      (${q(DC.POLICY)}, ${q(T)}, null, 'Lockout policy', 'Who may lock out', 'Safety  Policies', 'ACTIVE', 'IN_REVIEW', 'EHS-1', ${q(U_ADMIN)}, '2027-01-15 00:00+00', 'FORGE', '{}'::jsonb, '2025-01-01 12:00+00', '2025-03-01 12:00+00', null),
      (${q(DC.SITE)}, ${q(T)}, ${q(SITE_MILL)}, 'Mill evacuation', null, 'GENERAL', 'ACTIVE', 'PUBLISHED', 'ehs-1', ${q(U_SUSPENDED)}, null, 'FORGE', '{}'::jsonb, '2025-01-02 12:00+00', '2025-03-01 12:00+00', null),
      (${q(DC.STUB)}, ${q(T)}, null, 'lift-manual.pdf', null, 'equipment_document', 'ACTIVE', 'DRAFT', null, null, null, 'FIREBASE', '{"publicDocumentId":"x"}'::jsonb, '2025-01-03 12:00+00', '2025-01-03 12:00+00', null),
      (${q(DC.OLD)}, ${q(T)}, null, 'Old respirator plan', null, null, 'ARCHIVED', 'OBSOLETE', 'EHS-1', null, null, 'FORGE', '{}'::jsonb, '2024-01-01 12:00+00', '2025-02-01 12:00+00', '2025-02-01 12:00+00');
    insert into platform_document_versions (id, tenant_id, document_id, version_number, filename, content_type, content_length, storage_bucket, storage_key, status, workflow_status, change_summary, source_system, submitted_by_user_id, submitted_at, approved_by_user_id, approved_at, created_at, updated_at) values
      ${[
        version('P1', DC.POLICY, 1, 'SUPERSEDED', { at: '2025-01-10 03:00+00' }),
        version('P2', DC.POLICY, 2, 'APPROVED', { at: '2025-02-10 15:00+00', summary: 'Adds group lockout' }),
        version('P3', DC.POLICY, 3, 'IN_REVIEW', { at: '2025-03-01 12:00+00' }),
        version('P4', DC.POLICY, 4, 'DRAFT', { file: 'PENDING_UPLOAD' }),
        version('S1', DC.SITE, 1, 'APPROVED', { at: '2025-02-01 15:00+00' }),
        version('O1', DC.OLD, 1, 'APPROVED', { at: '2024-02-01 15:00+00' })
      ].join(',\n      ')};
    update platform_documents set current_approved_version_id = ${q(DC.P2)} where id = ${q(DC.POLICY)};
    update platform_documents set current_approved_version_id = ${q(DC.S1)} where id = ${q(DC.SITE)};
    update platform_documents set current_approved_version_id = ${q(DC.O1)} where id = ${q(DC.OLD)};
    insert into platform_document_distributions (id, tenant_id, document_id, scope_type, scope_id, enabled) values
      (${q(id())}, ${q(T)}, ${q(DC.POLICY)}, 'TENANT', null, true),
      (${q(id())}, ${q(T)}, ${q(DC.SITE)}, 'TENANT', null, false),
      (${q(id())}, ${q(T)}, ${q(DC.SITE)}, 'SITE', ${q(SITE_MILL)}, true),
      (${q(id())}, ${q(T)}, ${q(DC.SITE)}, 'DEPARTMENT', ${q(DEPT_PACK)}, true),
      (${q(id())}, ${q(T)}, ${q(DC.SITE)}, 'DEPARTMENT', ${q(id())}, true);
    insert into platform_document_distributions (id, tenant_id, document_id, scope_type, scope_id, enabled)
      select ${q(id())}, ${q(T)}, ${q(DC.SITE)}, 'ROLE', id, true from roles where tenant_id = ${q(T)} and code = 'tenant_admin';
    insert into platform_document_ack_requirements (id, tenant_id, document_id, version_id, required) values (${q(id())}, ${q(T)}, ${q(DC.POLICY)}, ${q(DC.P2)}, true);
    insert into platform_document_acknowledgments (id, tenant_id, document_id, version_id, user_id, accepted_at) values
      (${q(DC.ACK_1)}, ${q(T)}, ${q(DC.POLICY)}, ${q(DC.P1)}, ${q(U_ADMIN)}, '2025-01-12 15:00+00'),
      (${q(DC.ACK_2)}, ${q(T)}, ${q(DC.POLICY)}, ${q(DC.P2)}, ${q(U_ADMIN)}, '2025-02-12 15:00+00'),
      (${q(DC.ACK_GONE)}, ${q(T)}, ${q(DC.POLICY)}, ${q(DC.P2)}, ${q(U_SUSPENDED)}, '2025-02-13 15:00+00');
    insert into forge_documents (id, tenant_id, original_filename, stored_filename, object_key, bucket_name, mime_type, file_size_bytes, malware_scan_status, upload_status, uploaded_at, uploaded_by_user_id, source) values
      (${q(DC.CO_FILE)}, ${q(T)}, 'handbook.pdf', 'handbook.pdf', ${q(`tenants/${T}/company-documents/handbook.pdf`)}, 'forge-docs-test', 'application/pdf', 5000, 'PENDING', 'COMPLETE', '2025-01-01 16:00+00', ${q(U_ADMIN)}, 'COMPANY_DOCUMENT'),
      (${q(DC.CO_PENDING_FILE)}, ${q(T)}, 'lost.pdf', 'lost.pdf', ${q(`tenants/${T}/company-documents/lost.pdf`)}, 'forge-docs-test', 'application/pdf', 5000, 'PENDING', 'INITIALIZED', null, ${q(U_ADMIN)}, 'COMPANY_DOCUMENT');
    insert into platform_company_documents (id, tenant_id, document_id, title, category, mime_type, original_filename, byte_size, status, created_by_user_id, created_at, updated_at) values
      (${q(DC.CO)}, ${q(T)}, ${q(DC.CO_FILE)}, 'Employee handbook', 'HR', 'application/pdf', 'handbook.pdf', 5000, 'ACTIVE', ${q(U_ADMIN)}, '2025-01-01 12:00+00', '2025-01-01 12:00+00'),
      (${q(DC.CO_PENDING)}, ${q(T)}, ${q(DC.CO_PENDING_FILE)}, 'Lost upload', 'HR', 'application/pdf', 'lost.pdf', 5000, 'PENDING_UPLOAD', ${q(U_ADMIN)}, '2025-01-01 12:00+00', '2025-01-01 12:00+00');
    insert into industrial_equipment_document_links (id, tenant_id, equipment_id, document_id, link_role, source_system, source_payload, created_at, updated_at) values
      (${q(DC.L_LIFT)}, ${q(T)}, ${q(EQ_LIFT)}, ${q(DC.STUB)}, 'Operator manual', 'FIREBASE', '{}'::jsonb, '2025-02-01 12:00+00', '2025-02-01 12:00+00'),
      (${q(DC.L_PUMP)}, ${q(T)}, ${q(EQ_PUMP)}, ${q(DC.POLICY)}, null, 'FIREBASE', '{}'::jsonb, '2025-02-01 12:00+00', '2025-02-01 12:00+00');
  `)
}

const checkDocuments = report => {
  const [policy, site, stub, old] = [DC.POLICY, DC.SITE, DC.STUB, DC.OLD].map(key => linkOf('platform_documents', key))
  const dana = linkOf('users', U_ADMIN)
  const doc = documentId => one(`select concat_ws('|', document_number, status, category, location_id is not null, owner_user_id is not null, review_due_on, requires_acknowledgment, archived_at is not null, current_version_id is not null) from forge_documents where id = ${q(documentId)}`)

  assert.deepEqual(report.counts.documents, { source: 18, copied: 0, toCopy: 15, skipped: 3 })
  assert.equal(doc(policy), 'EHS-1|in_review|Safety Policies|f|t|2027-01-15|t|f|t')
  assert.equal(doc(site), 'DOC-000001|published|GENERAL|t|f|f|f|t', 'its number was taken, and 1.0 asked nobody to read it')
  assert.equal(doc(stub), 'DOC-000002|draft|equipment_document|f|f|t|f|f')
  assert.equal(doc(old), 'DOC-000003|obsolete|f|f|f|t|t')
  assert.deepEqual(
    rows(`select concat_ws('|', version_number, status, storage_bucket, storage_path, effective_on, submitted_by = ${q(dana)}, approved_by is null, superseded_at at time zone 'UTC') from forge_document_versions where document_id = ${q(policy)} order by version_number`),
    [
      `1|superseded|forge-1x-documents|${docKey(DC.POLICY, 'P1')}|2025-01-09|t|t|2025-02-10 15:00:00`,
      `2|approved|forge-1x-documents|${docKey(DC.POLICY, 'P2')}|2025-02-10|t|t`,
      `3|in_review|forge-1x-documents|${docKey(DC.POLICY, 'P3')}|t|t`
    ],
    "read where 1.0 stored them; approved on the company's own date"
  )
  assert.equal(linkOf('platform_document_versions', DC.P2), one(`select current_version_id from forge_documents where id = ${q(policy)}`))
  assert.deepEqual(
    rows(`select concat_ws('|', v.version_number, a.user_id = ${q(dana)}, a.personnel_id = ${q(linkOf('industrial_personnel', P_PAT))}, a.acknowledged_at at time zone 'UTC') from forge_document_acknowledgments a join forge_document_versions v on v.id = a.version_id where a.document_id = ${q(policy)} order by 1`),
    ['1|t|t|2025-01-12 15:00:00', '2|t|t|2025-02-12 15:00:00'],
    'for the replaced version too'
  )
  assert.match(one(`select message from forge_document_activity where id = ${q(linkOf('platform_document_acknowledgments', DC.ACK_GONE, 'forge_document_activity'))}`), /^Version 2 acknowledged in Forge 1\.0 by .+\.$/)
  assert.deepEqual(rows(`select scope_type from forge_document_distributions where document_id = ${q(policy)}`), ['organization'])
  assert.deepEqual(rows(`select scope_type from forge_document_distributions where document_id = ${q(site)} order by 1`), ['department', 'location', 'role'])
  assert.equal(
    one(`select concat_ws('|', d.name, d.category, d.status, v.status, v.storage_path) from forge_documents d join forge_document_versions v on v.document_id = d.id where d.id = ${q(linkOf('platform_company_documents', DC.CO))}`),
    `Employee handbook|Company documents|draft|draft|tenants/${T}/company-documents/handbook.pdf`
  )
  assert.equal(one(`select concat_ws('|', asset_id = ${q(linkOf('industrial_equipment', EQ_LIFT))}, document_id = ${q(stub)}, link_role) from forge_asset_documents where organization_id = ${q(ORG)}`), 't|t|Operator manual')
  assert.equal(one(`select next_value from forge_document_sequences where organization_id = ${q(ORG)}`), '5')
  assert.equal(one(`select name from forge_document_folders where id = ${q(linkOf('platform_document_folders', DC.FOLDER))}`), 'Safety Policies')
  const notes = report.problems.filter(item => item.module === 'documents').map(item => item.message).join('\n')

  for (const expected of [/Version 4 of "Lockout policy" not copied: its upload never finished/, /already has number ehs-1; this one is DOC-000001/, /it was for a department that isn't in 2\.0/, /1 document\(s\) have no file in 1\.0/, /"Lost upload" not copied/, /its equipment isn't in 2\.0/, /they have no 2\.0 login/]) assert.match(notes, expected)
}

// Emergency alerts (port slice 41): two groups that keep who they reach and an empty one; a template, one whose name 2.0
// already uses and one too long for 2.0 to send; a finished drill with an update, texts and an acknowledgment, an alert
// still active, one written but never sent and one canceled; and a digital sign's address.
const EA = Object.fromEntries(['G_WARDENS', 'G_PACK', 'G_EMPTY', 'G_LATE', 'T_TORNADO', 'T_CLASH', 'T_LONG', 'DONE', 'OPEN', 'DRAFT', 'CANCELED', 'V1', 'V2', 'V3', 'R_PAT', 'R_SAM', 'R_KIM', 'V_OPEN', 'V_CLEAR'].map(name => [name, id()]))
const EA_NUMBER = 'EA-20250610-0A1B2C3D'

const seedAlerts = () =>
  source(`
    insert into industrial_emergency_alert_groups (id, tenant_id, name, description, group_type, location_id, dynamic, rule_json, enabled, created_by_user_id, created_at, updated_at) values
      (${q(EA.G_WARDENS)}, ${q(T)}, 'Fire wardens', 'First floor', 'STATIC', null, false, '{}'::jsonb, true, ${q(U_ADMIN)}, '2025-01-01 12:00+00', '2025-01-01 12:00+00'),
      (${q(EA.G_PACK)}, ${q(T)}, 'Mill packing', null, 'DYNAMIC', ${q(SITE_MILL)}, true, ${json({ locationIds: [SITE_MILL], departmentIds: [DEPT_PACK] })}, false, ${q(U_ADMIN)}, '2025-01-02 12:00+00', '2025-01-02 12:00+00'),
      (${q(EA.G_EMPTY)}, ${q(T)}, 'Nobody yet', null, 'STATIC', null, false, '{}'::jsonb, true, ${q(U_ADMIN)}, '2025-01-03 12:00+00', '2025-01-03 12:00+00');
    insert into industrial_emergency_alert_group_members (id, tenant_id, group_id, personnel_id) values (${q(id())}, ${q(T)}, ${q(EA.G_WARDENS)}, ${q(P_PAT)}), (${q(id())}, ${q(T)}, ${q(EA.G_WARDENS)}, ${q(P_SAM)});
    insert into industrial_emergency_alert_templates (id, tenant_id, name, alert_type, severity, headline, short_message, detailed_message, instructions, requires_acknowledgment, enabled, created_by_user_id, created_at, updated_at) values
      (${q(EA.T_TORNADO)}, ${q(T)}, 'Tornado warning', 'WEATHER', 'EXTREME', 'Tornado warning', 'Take shelter now.', 'Rotation seen nearby.', 'Go to the break room.', true, true, ${q(U_ADMIN)}, '2025-01-01 12:00+00', '2025-01-01 12:00+00'),
      (${q(EA.T_CLASH)}, ${q(T)}, 'Fire drill', 'FIRE', 'MINOR', 'Fire drill', 'Leave the building.', null, null, false, true, ${q(U_ADMIN)}, '2025-01-02 12:00+00', '2025-01-02 12:00+00'),
      (${q(EA.T_LONG)}, ${q(T)}, 'Long one', 'HAZMAT', 'SEVERE', ${q('H'.repeat(130))}, 'Leak.', null, null, false, true, ${q(U_ADMIN)}, '2025-01-03 12:00+00', '2025-01-03 12:00+00');
    insert into industrial_emergency_alerts (id, tenant_id, alert_number, alert_type, severity, headline, short_message, detailed_message, instructions, status, is_drill, requires_acknowledgment, audience_json, channels_json, created_by_user_id, issued_at, effective_at, cleared_at, closed_at, created_at, updated_at) values
      (${q(EA.DONE)}, ${q(T)}, ${q(EA_NUMBER)}, 'EVACUATION', 'SEVERE', 'Leave the mill now', 'Use the north doors.', null, null, 'CLEARED', true, true, ${json({ scope: 'TARGETED', locationIds: [SITE_MILL], departmentIds: [], groupIds: [EA.G_WARDENS], personnelIds: [] })}, '["SMS","IN_APP"]'::jsonb, ${q(U_ADMIN)}, '2025-06-10 15:00+00', '2025-06-10 15:00+00', '2025-06-10 15:30+00', '2025-06-10 15:30+00', '2025-06-10 14:55+00', '2025-06-10 15:30+00'),
      (${q(EA.OPEN)}, ${q(T)}, 'EA-20250701-11111111', 'GENERAL', 'MINOR', 'Water is off', 'Use bottled water.', null, null, 'ACTIVE', false, false, '{"scope":"TENANT"}'::jsonb, '["IN_APP"]'::jsonb, ${q(U_ADMIN)}, '2025-07-01 15:00+00', '2025-07-01 15:00+00', null, null, '2025-07-01 15:00+00', '2025-07-01 15:00+00'),
      (${q(EA.DRAFT)}, ${q(T)}, 'EA-20250702-22222222', 'SECURITY', 'SEVERE', 'Lock the gates', 'Lock the gates.', null, null, 'DRAFT', false, false, '{"scope":"TENANT"}'::jsonb, '["IN_APP"]'::jsonb, ${q(U_ADMIN)}, null, null, null, null, '2025-07-02 15:00+00', '2025-07-02 15:00+00'),
      (${q(EA.CANCELED)}, ${q(T)}, 'EA-20250703-33333333', 'GENERAL', 'MINOR', 'Never mind', 'Never mind.', null, null, 'CANCELLED', false, false, '{"scope":"TENANT"}'::jsonb, '["IN_APP"]'::jsonb, ${q(U_ADMIN)}, null, null, null, '2025-07-03 15:00+00', '2025-07-03 15:00+00', '2025-07-03 15:00+00');
    insert into industrial_emergency_alert_versions (id, tenant_id, alert_id, version_number, change_type, headline, short_message, instructions, severity, created_by_user_id, created_at) values
      (${q(EA.V1)}, ${q(T)}, ${q(EA.DONE)}, 1, 'DRILL', 'Leave the mill', 'Use any door.', null, 'SEVERE', ${q(U_ADMIN)}, '2025-06-10 15:00+00'),
      (${q(EA.V2)}, ${q(T)}, ${q(EA.DONE)}, 2, 'UPDATE', 'Leave the mill now', 'Use the north doors.', null, 'SEVERE', ${q(U_ADMIN)}, '2025-06-10 15:10+00'),
      (${q(EA.V3)}, ${q(T)}, ${q(EA.DONE)}, 3, 'ALL_CLEAR', 'ALL CLEAR: Leave the mill now', 'Come back in.', 'Come back in.', 'MINOR', ${q(U_ADMIN)}, '2025-06-10 15:30+00'),
      (${q(EA.V_OPEN)}, ${q(T)}, ${q(EA.OPEN)}, 1, 'ISSUE', 'Water is off', 'Use bottled water.', null, 'MINOR', ${q(U_ADMIN)}, '2025-07-01 15:00+00');
    insert into industrial_emergency_alert_channels (id, tenant_id, alert_id, channel, enabled, status) values (${q(id())}, ${q(T)}, ${q(EA.DONE)}, 'SMS', true, 'PARTIAL'), (${q(id())}, ${q(T)}, ${q(EA.DONE)}, 'IN_APP', true, 'SENT');
    insert into industrial_emergency_alert_recipients (id, tenant_id, alert_id, user_id, personnel_id, recipient_type, phone_number_snapshot, sms_eligible, exclusion_reason, created_at) values
      (${q(EA.R_PAT)}, ${q(T)}, ${q(EA.DONE)}, ${q(U_ADMIN)}, ${q(P_PAT)}, 'EMPLOYEE', '3185550142', true, null, '2025-06-10 15:00+00'),
      (${q(EA.R_SAM)}, ${q(T)}, ${q(EA.DONE)}, null, ${q(P_SAM)}, 'EMPLOYEE', '3185550177', true, null, '2025-06-10 15:00+00'),
      (${q(EA.R_KIM)}, ${q(T)}, ${q(EA.DONE)}, ${q(U_SUSPENDED)}, ${q(P_CLASH)}, 'EMPLOYEE', '3185550188', false, 'OPTED_OUT', '2025-06-10 15:00+00');
    insert into industrial_emergency_alert_deliveries (id, tenant_id, alert_id, recipient_id, channel, status, failure_code) values
      (${q(id())}, ${q(T)}, ${q(EA.DONE)}, ${q(EA.R_PAT)}, 'SMS', 'SENT', null),
      (${q(id())}, ${q(T)}, ${q(EA.DONE)}, ${q(EA.R_SAM)}, 'SMS', 'FAILED', 'INVALID_DESTINATION');
    insert into industrial_emergency_alert_acknowledgments (id, tenant_id, alert_id, recipient_id, user_id, status, method, acknowledged_at, response_text) values
      (${q(id())}, ${q(T)}, ${q(EA.DONE)}, ${q(EA.R_PAT)}, ${q(U_ADMIN)}, 'ACKNOWLEDGED', 'IN_APP', '2025-06-10 15:04+00', 'At the gate');
    insert into industrial_emergency_alert_cap_feeds (id, tenant_id, public_feed_id, name, enabled) values (${q(id())}, ${q(T)}, ${q(`SECRETFEED${RUN}`)}, 'Lobby sign', true);
    insert into industrial_emergency_alert_settings (id, tenant_id, sms_enabled) values (${q(id())}, ${q(T)}, true);
  `)

const checkAlerts = report => {
  const alert = linkOf('industrial_emergency_alerts', EA.DONE)
  const dana = linkOf('users', U_ADMIN)
  const mill = linkOf('industrial_sites', SITE_MILL)
  const wardens = linkOf('industrial_emergency_alert_groups', EA.G_WARDENS)

  assert.deepEqual(report.counts.emergency_alerts, { source: 10, copied: 0, toCopy: 7, skipped: 3 })
  assert.equal(
    one(`select concat_ws('|', alert_number, alert_type, severity, headline, message, is_drill, requires_response, status, recipient_count, sent_by = ${q(dana)}, cleared_by = ${q(dana)}, sent_at at time zone 'UTC', cleared_at at time zone 'UTC', location_ids = array[${q(mill)}]::uuid[], audience->'groupIds'->>0 = ${q(wardens)}, audience->>'scope') from forge_emergency_alerts where id = ${q(alert)}`),
    `${EA_NUMBER}|evacuation|severe|Leave the mill now|Use the north doors.|t|t|cleared|3|t|t|2025-06-10 15:00:00|2025-06-10 15:30:00|t|t|targeted`
  )
  assert.deepEqual(rows(`select concat_ws('|', kind, headline, message, instructions, created_by = ${q(dana)}) from forge_emergency_alert_updates where alert_id = ${q(alert)} order by created_at`), [
    'issued|Leave the mill|Use any door.|t',
    'update|Leave the mill now|Use the north doors.|t',
    'all_clear|ALL CLEAR: Leave the mill now|Come back in.|t'
  ])
  assert.deepEqual(
    rows(`select concat_ws('|', name, personnel_id is not null, user_id is not null, in_app, text_status, text_note, acknowledged_at at time zone 'UTC', acknowledgment_note) from forge_emergency_alert_legacy_people where alert_id = ${q(alert)} order by name`),
    ['Kim Diaz|t|f|t|not_sent|Opted out of texts', 'Pat Lee|t|t|t|sent|2025-06-10 15:04:00|At the gate', 'Sam Ortiz|t|f|f|failed|Phone number not valid'],
    'everyone it was for, with or without a login'
  )
  assert.deepEqual(rows(`select user_id from forge_emergency_alert_recipients where alert_id = ${q(alert)}`), [dana], 'who still sees it in 2.0')
  assert.equal(one(`select count(*) from forge_emergency_alert_responses where alert_id = ${q(alert)}`), '0', "an acknowledgment in 1.0 isn't \"I'm safe\"")
  assert.equal(one(`select count(*) from forge_notification_events where organization_id = ${q(ORG)} and source_module = 'emergency_alerts'`), '0', 'nobody is told')
  assert.equal(one(`select count(*) from forge_sms_outbox where organization_id = ${q(ORG)}`), '0', 'or texted')
  assert.equal(one(`select count(*) from forge_emergency_alerts where organization_id = ${q(ORG)}`), '1', 'the active, unsent and canceled ones are not alerts here')
  assert.deepEqual(rows(`select concat_ws('|', name, alert_type, severity, message, instructions, requires_response, enabled) from forge_emergency_alert_templates where organization_id = ${q(ORG)} order by lower(name), 1`), [
    'Draft: Lock the gates|security|severe|Lock the gates.|f|f',
    'FIRE DRILL|fire|minor|Made in 2.0|t|t',
    'Fire drill (1.0)|fire|minor|Leave the building.|f|t',
    'Long one|chemical_release|severe|Leak.|f|f',
    'Tornado warning|severe_weather|extreme|Take shelter now.\n\nRotation seen nearby.|Go to the break room.|t|t'
  ].join('\n').split('\n'))
  assert.equal(one(`select concat_ws('|', name, description, cardinality(personnel_ids), cardinality(location_ids), archived_at is null) from forge_msg_groups where id = ${q(wardens)}`), 'Fire wardens|First floor|2|0|t')
  assert.equal(one(`select concat_ws('|', department_ids = array[${q(linkOf('industrial_departments', DEPT_PACK))}]::uuid[], cardinality(location_ids), archived_at is null) from forge_msg_groups where id = ${q(linkOf('industrial_emergency_alert_groups', EA.G_PACK))}`), 't|0|f')
  const notes = report.problems.filter(item => item.module === 'emergency_alerts').map(item => item.message).join('\n')

  for (const expected of [/EA-20250701-11111111 is still active in 1\.0/, /EA-20250702-22222222 was written in 1\.0 but never sent/, /EA-20250703-33333333 not copied: it was canceled/, /"Fire drill" is named "Fire drill \(1\.0\)"/, /"Long one" is longer than 2\.0 sends/, /"Nobody yet" not copied: it has no members/, /texts are off in 2\.0/, /address for "Lobby sign"/]) assert.match(notes, expected)
  assert.doesNotMatch(notes, /SECRETFEED|318555/, "no sign address or phone number in the notes")
}

// Messaging (port slice 42): a direct conversation with somebody who has no 2.0 login yet, a group owned by somebody who
// left, with a file, a deleted message and a file that never finished uploading, and a closed group.
const MSG = Object.fromEntries(['DIRECT', 'GROUP', 'CLOSED', 'BO_1', 'BO_2', 'M1', 'M2', 'M3', 'G1', 'G2', 'G3', 'B1', 'B2', 'F_OK', 'F_PENDING', 'D_OK', 'D_PENDING', 'U_BO'].map(name => [name, id()]))
const MSG_PATH = `tenants/${T}/messaging/${MSG.GROUP}/${MSG.D_OK}-spill.jpg`

const messagingMembers = rows =>
  `insert into industrial_messaging_thread_members (id, tenant_id, thread_id, user_id, role, joined_at, last_read_at) values ${rows.map(([thread, user, role, joined, read]) => `(${q(id())}, ${q(T)}, ${q(thread)}, ${q(user)}, ${q(role)}, ${q(joined)}, ${read ? q(read) : 'null'})`).join(', ')};`
const messagingMessages = rows =>
  `insert into industrial_messaging_messages (id, tenant_id, thread_id, sender_user_id, body, metadata_json, created_at, updated_at, deleted_at) values ${rows.map(([key, thread, user, body, at, reply, deleted]) => `(${q(key)}, ${q(T)}, ${q(thread)}, ${q(user)}, ${q(body)}, ${json(reply ? { replyTo: { messageId: reply, senderName: 'x', bodyPreview: 'SECRETWORDS' } } : {})}, ${q(at)}, ${q(at)}, ${deleted ? q(deleted) : 'null'})`).join(', ')};`

const seedMessaging = () =>
  source(`
    insert into forge_documents (id, tenant_id, original_filename, stored_filename, object_key, bucket_name, mime_type, file_size_bytes, malware_scan_status, upload_status, uploaded_at, uploaded_by_user_id, source) values
      (${q(MSG.D_OK)}, ${q(T)}, 'spill.jpg', 'spill.jpg', ${q(MSG_PATH)}, 'forge-docs-test', 'image/jpeg', 4096, 'CLEAN', 'COMPLETE', '2025-06-01 12:00+00', ${q(U_ADMIN)}, 'INDUSTRIAL_WEB'),
      (${q(MSG.D_PENDING)}, ${q(T)}, 'SECRETNAME.pdf', 'x.pdf', ${q(`tenants/${T}/messaging/${MSG.GROUP}/x.pdf`)}, 'forge-docs-test', 'application/pdf', 4096, 'PENDING', 'INITIALIZED', null, ${q(U_ADMIN)}, 'INDUSTRIAL_WEB');
    insert into industrial_messaging_threads (id, tenant_id, thread_type, title, description, created_by_user_id, last_message_at, last_message_preview, created_at, updated_at, archived_at) values
      (${q(MSG.DIRECT)}, ${q(T)}, 'DIRECT', null, null, ${q(U_ADMIN)}, '2025-06-01 10:01+00', 'SECRETWORDS', '2025-06-01 09:00+00', '2025-06-01 10:01+00', null),
      (${q(MSG.GROUP)}, ${q(T)}, 'GROUP', 'SECRETTITLE crew', 'Nights', ${q(U_SUSPENDED)}, '2025-06-02 10:02+00', null, '2025-06-02 09:00+00', '2025-06-02 10:02+00', null),
      (${q(MSG.CLOSED)}, ${q(T)}, 'GROUP', 'Old crew', null, ${q(U_ADMIN)}, null, null, '2025-05-01 09:00+00', '2025-05-02 09:00+00', '2025-05-02 09:00+00');
    ${messagingMembers([
      [MSG.DIRECT, U_ADMIN, 'OWNER', '2025-06-01 09:00+00', '2025-06-01 10:00+00'],
      [MSG.DIRECT, U_NEVER, 'MEMBER', '2025-06-01 09:00+00', null],
      [MSG.GROUP, U_SUSPENDED, 'OWNER', '2025-06-02 09:00+00', '2025-06-02 10:00+00'],
      [MSG.GROUP, U_ADMIN, 'MEMBER', '2025-06-02 09:00+00', '2025-06-02 10:02+00'],
      [MSG.GROUP, U_NEVER, 'MEMBER', '2025-06-02 09:00+00', null],
      [MSG.CLOSED, U_ADMIN, 'OWNER', '2025-05-01 09:00+00', null]
    ])}
    ${messagingMessages([
      [MSG.M1, MSG.DIRECT, U_ADMIN, 'SECRETWORDS one', '2025-06-01 10:00+00'],
      [MSG.M2, MSG.DIRECT, U_NEVER, 'SECRETWORDS two', '2025-06-01 10:01+00', MSG.M1],
      [MSG.G1, MSG.GROUP, U_SUSPENDED, 'Look at this', '2025-06-02 10:00+00'],
      [MSG.G2, MSG.GROUP, U_ADMIN, 'Deleted words', '2025-06-02 10:01+00', null, '2025-06-02 11:00+00'],
      [MSG.G3, MSG.GROUP, U_ADMIN, '', '2025-06-02 10:02+00']
    ])}
    insert into industrial_messaging_attachments (id, tenant_id, message_id, thread_id, attachment_type, document_id, link_url, link_title, original_filename, mime_type, file_size_bytes, upload_status, created_by_user_id, created_at) values
      (${q(id())}, ${q(T)}, ${q(MSG.M2)}, ${q(MSG.DIRECT)}, 'LINK', null, 'https://example.test/sds', 'The SDS', null, null, 0, 'COMPLETE', ${q(U_NEVER)}, '2025-06-01 10:01+00'),
      (${q(MSG.F_OK)}, ${q(T)}, ${q(MSG.G1)}, ${q(MSG.GROUP)}, 'IMAGE', ${q(MSG.D_OK)}, null, null, 'spill.jpg', 'image/jpeg', 4096, 'COMPLETE', ${q(U_SUSPENDED)}, '2025-06-02 10:00+00'),
      (${q(MSG.F_PENDING)}, ${q(T)}, ${q(MSG.G3)}, ${q(MSG.GROUP)}, 'DOCUMENT', ${q(MSG.D_PENDING)}, null, null, 'SECRETNAME.pdf', 'application/pdf', 4096, 'PENDING', ${q(U_ADMIN)}, '2025-06-02 10:02+00');
  `)

/** A conversation as one of its people sees it in 2.0, or null. */
const conversation = (user, thread) => JSON.parse(one(`select coalesce(public.forge_msg_view(${q(ORG)}, ${q(user)}, ${q(thread)}), 'null'::jsonb)`))
const lines = view => view.messages.map(item => [item.seq, item.sender_name, item.removed, item.body, item.links.length, item.files.length].join('|'))

const checkMessaging = report => {
  const dana = linkOf('users', U_ADMIN)
  const [direct, crew, closed] = [MSG.DIRECT, MSG.GROUP, MSG.CLOSED].map(thread => linkOf('industrial_messaging_threads', thread))

  assert.deepEqual(report.counts.messaging, { source: 10, copied: 0, toCopy: 9, skipped: 1 })
  const talk = conversation(dana, direct)

  assert.deepEqual([talk.thread_type, talk.title, talk.members.length, talk.last_seq, talk.last_read_seq], ['direct', `never@${DOMAIN}`, 1, 2, 1], 'named after the person with no login; the second message is still unread')
  assert.deepEqual(lines(talk), ['1|Dana Reyes|false|SECRETWORDS one|0|0', `2|never@${DOMAIN}|false|SECRETWORDS two|1|0`])
  assert.equal(talk.messages[1].reply.body, 'SECRETWORDS one')
  const group = conversation(dana, crew)

  assert.deepEqual([group.title, group.description, group.owner_user_id, group.last_read_seq], ['SECRETTITLE crew', 'Nights', dana, 3], 'its owner has no login, so the next person owns it')
  assert.deepEqual(lines(group), [`1|gone@${DOMAIN}|false|Look at this|0|1`, '2|Dana Reyes|true||0|0', '3|Dana Reyes|false|(A file sent in Forge 1.0 that could not be copied.)|0|0'])
  assert.equal(one(`select concat_ws('|', storage_bucket, storage_path, file_name, mime_type, size_bytes) from forge_msg_attachments where thread_id = ${q(crew)}`), `forge-1x-documents|${MSG_PATH}|spill.jpg|image/jpeg|4096`)
  assert.equal(conversation(dana, closed), null, 'closed in 1.0')
  assert.throws(() => target(`select public.forge_msg_send(${q(ORG)}, ${q(dana)}, ${q(direct)}, ${json({ client_key: id(), body: 'Anyone there?' })})`), /no longer active/, 'nobody to send it to')
  assert.equal(one(`select count(*) from forge_notification_events where organization_id = ${q(ORG)} and source_module = 'messaging'`), '0', 'nobody is told')
  const notes = report.problems.filter(item => item.module === 'messaging').map(item => item.message).join('\n')

  for (const expected of [/2 person\(s\) in 1\.0's conversations have no 2\.0 login/, /its upload never finished/, /1 link\(s\) had their own title/]) assert.match(notes, expected)
  assert.doesNotMatch(notes, /SECRET|spill|Old crew/, 'nothing said in a conversation is in the notes')
  assert.equal(one(`select count(*) from forge_legacy_links where organization_id = ${q(ORG)} and source_table like 'industrial_messaging_%' and snapshot::text ~ 'SECRETWORDS|SECRETNAME|Deleted words'`), '0', "or in the copy's records")
}

const checkMessagingLater = () => {
  // People go on writing in 1.0. Somebody gets a login: they are in their conversations, and the one named after them is
  // an ordinary conversation between the two. The new message is unread, and only it is copied.
  source(`
    insert into users (id, tenant_id, person_id, primary_email, status) values (${q(MSG.U_BO)}, ${q(T)}, null, 'bo@${DOMAIN}', 'ACTIVE');
    insert into user_tenant_memberships (id, tenant_id, user_id, status) values (${q(id())}, ${q(T)}, ${q(MSG.U_BO)}, 'ACTIVE');
    insert into authentication_identities (id, tenant_id, user_id, provider, provider_subject) values (${q(id())}, ${q(T)}, ${q(U_NEVER)}, 'COGNITO', ${q(SUBJECT + '-never')}), (${q(id())}, ${q(T)}, ${q(MSG.U_BO)}, 'COGNITO', ${q(SUBJECT + '-bo')});
    ${messagingMessages([[MSG.M3, MSG.DIRECT, U_NEVER, 'SECRETWORDS three', '2025-06-03 10:00+00']])}
  `)
  assert.match(cli(['verify', '--operator', 'Test Operator', '--accept-changed', 'yes'], { fail: true }), /\[messaging\] 3 record\(s\) still to copy/)
  assert.match(cli(['apply', '--operator', 'Test Operator']), /messaging\s+11\s+7\s+3\s+1/)
  const [dana, never, bo] = [U_ADMIN, U_NEVER, MSG.U_BO].map(user => linkOf('users', user))
  const [talk, crew] = [MSG.DIRECT, MSG.GROUP].map(thread => linkOf('industrial_messaging_threads', thread))
  const seen = conversation(never, talk)

  assert.deepEqual([seen.title, seen.members.length, seen.last_seq, seen.last_read_seq], [null, 2, 3, 0])
  assert.equal(conversation(dana, talk).last_read_seq, 1, 'still unread from the second message on')
  assert.equal(one(`select direct_key = least(${q(dana)}::uuid, ${q(never)}::uuid)::text || ':' || greatest(${q(dana)}::uuid, ${q(never)}::uuid)::text from forge_msg_threads where id = ${q(talk)}`), 't')
  assert.equal(conversation(never, crew).members.length, 2)

  // Dana and Bo already talk in 2.0; 1.0 has two direct conversations between them. It is one conversation, 1.0's part
  // first. Somebody taken out of a group in 1.0 can't open it in 2.0 either, and the group's new name follows.
  const started = one(`select public.forge_msg_start_thread(${q(ORG)}, ${q(dana)}, 'direct', null, null, array[${q(bo)}]::uuid[])`)

  target(`select public.forge_msg_send(${q(ORG)}, ${q(dana)}, ${q(started)}, ${json({ client_key: id(), body: 'Started in 2.0' })})`)
  source(`
    insert into industrial_messaging_threads (id, tenant_id, thread_type, created_by_user_id, created_at, updated_at) values
      (${q(MSG.BO_1)}, ${q(T)}, 'DIRECT', ${q(U_ADMIN)}, '2025-06-04 09:00+00', '2025-06-04 09:00+00'), (${q(MSG.BO_2)}, ${q(T)}, 'DIRECT', ${q(MSG.U_BO)}, '2025-06-04 09:00:01+00', '2025-06-04 09:00:01+00');
    ${messagingMembers([MSG.BO_1, MSG.BO_2].flatMap(thread => [U_ADMIN, MSG.U_BO].map(user => [thread, user, 'MEMBER', '2025-06-04 09:00+00', null])))}
    ${messagingMessages([[MSG.B2, MSG.BO_2, MSG.U_BO, 'Second', '2025-06-04 10:01+00'], [MSG.B1, MSG.BO_1, U_ADMIN, 'First', '2025-06-04 10:00+00']])}
    delete from industrial_messaging_thread_members where thread_id = ${q(MSG.GROUP)} and user_id = ${q(U_NEVER)};
    update industrial_messaging_threads set title = 'Day crew' where id = ${q(MSG.GROUP)};
  `)
  assert.match(cli(['apply', '--operator', 'Test Operator']), /messaging\s+15\s+9\s+5\s+1/)
  assert.deepEqual([MSG.BO_1, MSG.BO_2].map(thread => linkOf('industrial_messaging_threads', thread)), [started, started])
  const both = conversation(dana, started)

  assert.deepEqual(both.messages.map(item => `${item.seq}|${item.body}`), ['-1|First', '0|Second', '1|Started in 2.0'])
  assert.deepEqual([both.last_seq, both.last_read_seq, conversation(bo, started).last_read_seq], [1, 1, 0])
  assert.equal(conversation(never, crew), null, 'out of the group in 1.0, so out of it here')
  assert.equal(conversation(dana, crew).title, 'Day crew')
  assert.match(cli(['verify', '--operator', 'Test Operator', '--accept-changed', 'yes']), /Verified/)
  assert.match(cli(['switch', '--module', 'messaging', '--operator', 'Test Operator']), /moved to 2\.0/)

  // Once the company uses 2.0's, 2.0 says who is in a conversation: another apply doesn't put anybody back.
  source(messagingMembers([[MSG.GROUP, U_NEVER, 'MEMBER', '2025-06-05 09:00+00', null]]))
  assert.match(cli(['apply', '--operator', 'Test Operator']), /messaging\s+15\s+14\s+0\s+1/)
  assert.equal(conversation(never, crew), null)
}

// Help Desk (port slice 48): an open ticket worked by somebody on 2.0's Forge staff list and by somebody who isn't, a
// closed one asked by a person with no login whose number 2.0 already gave away, merged into the first, and a deleted one.
const HELP = Object.fromEntries(['OPEN', 'CLOSED', 'DELETED', 'M1', 'M2', 'M3', 'M4', 'M5', 'F_OK', 'F_NOTE', 'F_PENDING', 'D_OK', 'D_NOTE', 'D_PENDING', 'U_AGENT', 'U_LOST', 'TAG', 'TAKEN'].map(name => [name, id()]))
const HELP_SEQ = 100000 + crypto.randomInt(800000)
const helpNumber = offset => `SUP-2097-${HELP_SEQ + offset}`
const helpPath = name => `tenants/${T}/support/${name}`
const helpEvents = rows =>
  `insert into support_ticket_events (id, tenant_id, ticket_id, event_type, from_value, to_value, is_internal, actor_user_id, actor_name, actor_type, created_at) values ${rows.map(([ticket, type, from, to, internal, user, name, kind, at]) => `(${q(id())}, ${q(T)}, ${q(ticket)}, ${q(type)}, ${from ? q(from) : 'null'}, ${to ? q(to) : 'null'}, ${internal}, ${user ? q(user) : 'null'}, ${q(name)}, ${q(kind)}, ${q(at)})`).join(', ')};`
const helpMessages = rows =>
  `insert into support_ticket_messages (id, tenant_id, ticket_id, author_user_id, author_name, author_type, message_type, body, is_internal, created_at, deleted_at) values ${rows.map(([key, ticket, user, name, kind, type, body, internal, at, deleted]) => `(${q(key)}, ${q(T)}, ${q(ticket)}, ${user ? q(user) : 'null'}, ${q(name)}, ${q(kind)}, ${q(type)}, ${q(body)}, ${internal}, ${q(at)}, ${deleted ? q(deleted) : 'null'})`).join(', ')};`

const seedHelpDesk = () =>
  source(`
    insert into users (id, tenant_id, person_id, primary_email, status) values (${q(HELP.U_AGENT)}, ${q(T)}, null, 'Agent@${DOMAIN}', 'ACTIVE'), (${q(HELP.U_LOST)}, ${q(T)}, null, 'lost@${DOMAIN}', 'ACTIVE');
    insert into forge_documents (id, tenant_id, original_filename, stored_filename, object_key, bucket_name, mime_type, file_size_bytes, malware_scan_status, upload_status, uploaded_at, uploaded_by_user_id, source) values
      (${q(HELP.D_OK)}, ${q(T)}, 'screen.png', 'screen.png', ${q(helpPath('screen.png'))}, 'forge-docs-test', 'image/png', 2048, 'CLEAN', 'COMPLETE', '2025-07-01 12:00+00', ${q(U_ADMIN)}, 'INDUSTRIAL_WEB'),
      (${q(HELP.D_NOTE)}, ${q(T)}, 'log.txt', 'log.txt', ${q(helpPath('log.txt'))}, 'forge-docs-test', 'text/plain', 512, 'PENDING', 'COMPLETE', '2025-07-01 12:00+00', ${q(HELP.U_LOST)}, 'INDUSTRIAL_WEB'),
      (${q(HELP.D_PENDING)}, ${q(T)}, 'SECRETFILE.pdf', 'x.pdf', ${q(helpPath('x.pdf'))}, 'forge-docs-test', 'application/pdf', 4096, 'PENDING', 'INITIALIZED', null, ${q(U_ADMIN)}, 'INDUSTRIAL_WEB');
    insert into support_tickets (id, tenant_id, product_code, ticket_number, requester_user_id, requester_name, requester_email, request_type, product_area, subject, description, priority, status, disposition, assigned_team, assigned_user_id, assigned_user_name, source, location_id, related_entity_type, technical_context, ask_forge_context, first_response_at, resolved_at, closed_at, created_at, updated_at, deleted_at) values
      (${q(HELP.OPEN)}, ${q(T)}, 'FORGE_INDUSTRIAL', ${q(helpNumber(1))}, ${q(U_ADMIN)}, 'Dana Reyes', 'dana@${DOMAIN}', 'TECHNICAL_ISSUE', 'QR_CODES', 'SECRETSUBJECT scanner', 'SECRETWORDS it never loads', 'P2_HIGH', 'WAITING_ON_CUSTOMER', null, 'Technical Support', ${q(HELP.U_AGENT)}, 'Agent A', 'MOBILE', ${q(SITE_MILL)}, 'incident', ${json({ url: 'https://x.test/scan?token=SECRETTOKEN', deviceType: 'mobile', browser: 'Safari' })}, ${json({ question: 'SECRETWORDS' })}, '2025-07-01 11:00+00', null, null, '2025-07-01 10:00+00', '2025-07-01 13:00+00', null),
      (${q(HELP.CLOSED)}, ${q(T)}, 'FORGE_ACADEMY', ${q(helpNumber(2))}, ${q(U_NEVER)}, 'Never Signed', null, 'HOW_DO_I', null, ${q('S'.repeat(300))}, ${q('d'.repeat(15000))}, 'P4_LOW', 'CLOSED', 'DUPLICATE', 'Night crew', ${q(HELP.U_LOST)}, 'Lost Agent', 'WEB', null, null, '{}'::jsonb, null, null, '2025-06-02 10:00+00', '2025-06-03 10:00+00', '2025-06-01 10:00+00', '2025-06-03 10:00+00', null),
      (${q(HELP.DELETED)}, ${q(T)}, 'FORGE_INDUSTRIAL', ${q(helpNumber(3))}, ${q(U_ADMIN)}, 'Dana Reyes', null, 'OTHER', null, 'A mistake', 'Not needed any more', 'P3_NORMAL', 'NEW', null, null, null, null, 'WEB', null, null, '{}'::jsonb, null, null, null, null, '2025-06-01 10:00+00', '2025-06-01 10:00+00', '2025-06-01 11:00+00');
    update support_tickets set merged_into_ticket_id = ${q(HELP.OPEN)} where id = ${q(HELP.CLOSED)};
    ${helpMessages([
      [HELP.M1, HELP.OPEN, U_ADMIN, 'Dana Reyes', 'CUSTOMER', 'CUSTOMER_MESSAGE', 'SECRETWORDS more', false, '2025-07-01 10:30+00'],
      [HELP.M2, HELP.OPEN, HELP.U_AGENT, 'Agent A', 'SUPPORT', 'SUPPORT_REPLY', 'Try again', false, '2025-07-01 11:00+00'],
      [HELP.M3, HELP.OPEN, HELP.U_LOST, 'Lost Agent', 'SUPPORT', 'INTERNAL_NOTE', 'SECRETNOTE', true, '2025-07-01 12:00+00'],
      [HELP.M4, HELP.OPEN, U_ADMIN, 'Dana Reyes', 'CUSTOMER', 'CUSTOMER_MESSAGE', 'Removed words', false, '2025-07-01 12:30+00', '2025-07-01 12:31+00']
    ])}
    insert into support_ticket_attachments (id, tenant_id, ticket_id, message_id, document_id, original_filename, mime_type, size_bytes, is_internal, status, uploaded_by_user_id, uploaded_by_name, uploaded_by_type, uploaded_at, created_at) values
      (${q(HELP.F_OK)}, ${q(T)}, ${q(HELP.OPEN)}, null, ${q(HELP.D_OK)}, 'screen.png', 'image/png', 2048, false, 'COMPLETE', ${q(U_ADMIN)}, 'Dana Reyes', 'CUSTOMER', '2025-07-01 10:31+00', '2025-07-01 10:31+00'),
      (${q(HELP.F_NOTE)}, ${q(T)}, ${q(HELP.OPEN)}, ${q(HELP.M3)}, ${q(HELP.D_NOTE)}, 'log.txt', 'text/plain', 512, false, 'COMPLETE', ${q(HELP.U_LOST)}, 'Lost Agent', 'SUPPORT', '2025-07-01 12:01+00', '2025-07-01 12:01+00'),
      (${q(HELP.F_PENDING)}, ${q(T)}, ${q(HELP.OPEN)}, null, ${q(HELP.D_PENDING)}, 'SECRETFILE.pdf', 'application/pdf', 4096, false, 'PENDING', ${q(U_ADMIN)}, 'Dana Reyes', 'CUSTOMER', null, '2025-07-01 10:32+00');
    ${helpEvents([
      [HELP.OPEN, 'CREATED', null, 'NEW', false, U_ADMIN, 'Dana Reyes', 'CUSTOMER', '2025-07-01 10:00+00'],
      [HELP.OPEN, 'ASSIGNED', null, 'Agent A', true, HELP.U_LOST, 'Lost Agent', 'SUPPORT', '2025-07-01 10:40+00'],
      [HELP.OPEN, 'STATUS_CHANGED', 'ASSIGNED', 'WAITING_ON_CUSTOMER', false, HELP.U_AGENT, 'Agent A', 'SUPPORT', '2025-07-01 11:00+00'],
      [HELP.CLOSED, 'CLOSED', 'RESOLVED', 'CLOSED', false, HELP.U_LOST, 'Lost Agent', 'SUPPORT', '2025-06-03 10:00+00']
    ])}
    insert into support_tags (id, tenant_id, slug, label) values (${q(HELP.TAG)}, ${q(T)}, 'mill-visit', 'Mill visit');
    insert into support_ticket_tags (tenant_id, ticket_id, tag_id) values (${q(T)}, ${q(HELP.OPEN)}, ${q(HELP.TAG)}), (${q(T)}, ${q(HELP.OPEN)}, (select id from support_tags where slug = 'bug' and tenant_id is null limit 1));
    insert into support_ticket_watchers (tenant_id, ticket_id, user_id, user_name) values (${q(T)}, ${q(HELP.OPEN)}, ${q(HELP.U_AGENT)}, 'Agent A'), (${q(T)}, ${q(HELP.OPEN)}, ${q(HELP.U_LOST)}, 'Lost Agent');
  `)

/** The agent on 2.0's Forge staff list, and a 2.0 ticket that already has a 1.0 ticket's number. */
const seedHelpDeskTarget = () =>
  asSuperuser(`
    insert into auth.users (id, email) values (${q(HELP.U_AGENT)}, 'agent@${DOMAIN}');
    insert into public.forge_platform_users (user_id, platform_role, is_active) values (${q(HELP.U_AGENT)}, 'forge_support', true);
    insert into public.forge_support_tickets (id, organization_id, ticket_number, subject, description, requester_user_id, product_id, category_id)
    select ${q(HELP.TAKEN)}, ${q(ORG)}, ${q(helpNumber(2))}, 'Asked in 2.0', 'Asked in 2.0 already', ${q(HELP.U_AGENT)}, (select id from public.forge_support_products where product_key = 'forge_industrial_safety'), (select id from public.forge_support_categories where category_key = 'other');`)

const ticketLine = (ticket, columns) => one(`select concat_ws('|', ${columns}) from forge_support_tickets t where t.id = ${q(ticket)}`)

const checkHelpDesk = report => {
  const dana = linkOf('users', U_ADMIN)
  const [open, closed] = [HELP.OPEN, HELP.CLOSED].map(ticket => linkOf('support_tickets', ticket))

  assert.deepEqual(report.counts.help_desk, { source: 14, copied: 0, toCopy: 11, skipped: 3 })
  assert.equal(
    ticketLine(open, "ticket_number, legacy_ticket_number is null, status, priority, source, requester_user_id = " + q(dana) + ", assigned_user_id = " + q(HELP.U_AGENT) + ", (select team_key from forge_support_teams where id = assigned_team_id), (select area_key from forge_support_product_areas where id = module_id), location_id = " + q(linkOf('industrial_sites', SITE_MILL)) + ', sla_state, row_version'),
    `${helpNumber(1)}|t|waiting_on_customer|p2_high|mobile|t|t|technical_support|qr_codes|t|on_track|1`
  )
  assert.equal(
    ticketLine(closed, "ticket_number ~ '^SUP-[0-9]{4}-[0-9]{6,}$' and ticket_number <> legacy_ticket_number, legacy_ticket_number, status, disposition, requester_user_id is null, requester_name, assigned_user_id is null, assigned_team_id is null, resolution_summary, merged_into_ticket_id = " + q(open) + ', char_length(subject), char_length(description), sla_state'),
    `t|${helpNumber(2)}|closed|duplicate|t|Never Signed|t|t|Closed in Forge 1.0. See the conversation for how.|t|300|15000|completed`
  )
  assert.equal(one(`select next_value from forge_support_number_sequences where sequence_key = 'ticket' and sequence_year = 2097`), String(HELP_SEQ + 2), "2.0's counter is past the copied number")
  assert.deepEqual(
    rows(`select concat_ws('|', message_type, visibility, author_kind, author_user_id is not null, coalesce(legacy_author_name, '-'), body) as line from forge_support_messages where ticket_id = ${q(open)} order by created_at`),
    ['customer_message|public|customer|t|-|SECRETWORDS more', 'support_reply|public|forge|t|-|Try again', 'internal_note|internal|forge|f|Lost Agent|SECRETNOTE']
  )
  assert.deepEqual(
    rows(`select concat_ws('|', file_name, storage_bucket, storage_path, visibility, scan_status, coalesce(legacy_uploader_name, '-'), message_id is not null) as line from forge_support_attachments where ticket_id = ${q(open)} order by created_at`),
    [`screen.png|forge-1x-documents|${helpPath('screen.png')}|public|clean|-|f`, `log.txt|forge-1x-documents|${helpPath('log.txt')}|internal|not_scanned|Lost Agent|t`],
    'a file on an internal note is internal, whatever 1.0 marked it'
  )
  assert.deepEqual(
    rows(`select concat_ws('|', event_type, visibility, coalesce(legacy_actor_name, '-'), coalesce(to_value, detail)) as line from forge_support_events where ticket_id = ${q(open)} order by created_at, event_type`),
    ['ask_forge_context|internal|-|Sent from Ask Forge in Forge 1.0', 'created|public|-|new', 'assigned|internal|Lost Agent|Agent A', 'status_changed|public|-|waiting_on_customer']
  )
  assert.equal(one(`select string_agg(to_status, ',' order by created_at) from forge_support_ticket_status_history where ticket_id = ${q(open)}`), 'new,waiting_on_customer')
  assert.equal(one(`select page_url || '|' || device_type from forge_support_ticket_technical_context where ticket_id = ${q(open)}`), 'https://x.test/scan|mobile')
  assert.equal(one(`select string_agg(g.slug || (g.organization_id is null)::text, ',' order by g.slug) from forge_support_ticket_tags t join forge_support_tags g on g.id = t.tag_id where t.ticket_id = ${q(open)}`), 'bugtrue,mill-visitfalse')
  assert.equal(one(`select string_agg(watcher_type, ',') from forge_support_ticket_watchers where ticket_id = ${q(open)}`), 'internal')
  assert.equal(one(`select count(*) from forge_notification_events where organization_id = ${q(ORG)} and source_module = 'helpdesk'`), '0', 'nobody is told')
  assert.equal(one(`select count(*) from forge_support_sla_instances where organization_id = ${q(ORG)}`), '0', 'no clock to run out')

  const notes = report.problems.filter(item => item.module === 'help_desk').map(item => item.message).join('\n')

  for (const expected of [/1 ticket\(s\) deleted in 1\.0/, /2\.0 already has a ticket with that number/, /pointed at a 1\.0 record/, /its upload never finished/, /1 ticket\(s\) are still open/, /1 ticket\(s\) were assigned to somebody/, /no support team named "Night crew"/, /asked by somebody with no 2\.0 login/, /1 watcher\(s\)/, /came from Ask Forge/, /1 message\(s\) deleted/]) assert.match(notes, expected)
  assert.doesNotMatch(notes, /SECRET|screen\.png|log\.txt|Never Signed/, 'nothing a ticket says is in the notes')
  assert.equal(one(`select count(*) from forge_legacy_links where organization_id = ${q(ORG)} and source_table like 'support_%' and snapshot::text ~ 'SECRET|Removed words|screen.png|dana@|Never Signed'`), '0', "or in the copy's records")

  // Rules that compare people still hold when 1.0's person has no login here.
  assert.match(one(`select public.forge_support_remove_attachment(${q(linkOf('support_ticket_attachments', HELP.F_NOTE))}, ${q(dana)}, 'customer', ${q(ORG)})->>'error'`), /only remove files you uploaded/)
  assert.match(one(`select public.forge_support_submit_csat(${q(closed)}, ${q(dana)}, ${q(ORG)}, 5)->>'error'`), /Only the requester/)
}

const checkHelpDeskLater = () => {
  const open = linkOf('support_tickets', HELP.OPEN)

  // People go on using 1.0's until the switch: the next apply adds what they wrote, and the ticket's status follows.
  source(`
    ${helpMessages([[HELP.M5, HELP.OPEN, U_ADMIN, 'Dana Reyes', 'CUSTOMER', 'CUSTOMER_MESSAGE', 'Works now', false, '2025-07-02 10:00+00']])}
    ${helpEvents([[HELP.OPEN, 'RESOLVED', 'WAITING_ON_CUSTOMER', 'RESOLVED', false, HELP.U_AGENT, 'Agent A', 'SUPPORT', '2025-07-02 11:00+00']])}
    delete from support_ticket_tags where ticket_id = ${q(HELP.OPEN)} and tag_id = ${q(HELP.TAG)};
    update support_tickets set status = 'RESOLVED', resolved_at = '2025-07-02 11:00+00', updated_at = '2025-07-02 11:00+00' where id = ${q(HELP.OPEN)};`)
  const waiting = cli(['verify', '--operator', 'Test Operator', '--accept-changed', 'yes'], { fail: true })

  assert.match(waiting, /\[help_desk\] 3 record\(s\) still to copy/)
  assert.doesNotMatch(waiting, /support_tickets .* changed in 1\.0/, 'apply brings it across itself')
  assert.match(cli(['apply', '--operator', 'Test Operator']), /help_desk\s+16\s+10\s+3\s+3/)
  assert.equal(ticketLine(open, "status, sla_state, resolution_summary is not null, row_version, (select count(*) from forge_support_messages m where m.ticket_id = t.id), (select count(*) from forge_support_ticket_tags g where g.ticket_id = t.id)"), 'resolved|completed|t|1|4|1')
  assert.match(cli(['verify', '--operator', 'Test Operator', '--accept-changed', 'yes']), /Verified/)

  // Once somebody has worked it in 2.0, 1.0 no longer changes it: verify says so.
  assert.equal(one(`select public.forge_support_add_message(${q(open)}, ${q(HELP.U_AGENT)}, 'staff', 'internal_note', 'Checked in 2.0')->>'ok'`), 'true')
  source(`update support_tickets set status = 'REOPENED', updated_at = '2025-07-03 11:00+00' where id = ${q(HELP.OPEN)}`)
  assert.match(cli(['apply', '--operator', 'Test Operator']), /help_desk\s+16\s+13\s+0\s+3/)
  assert.equal(ticketLine(open, 'status, row_version'), 'resolved|2')
  assert.match(cli(['verify', '--operator', 'Test Operator'], { fail: true }), new RegExp(`support_tickets ${HELP.OPEN} changed in 1\\.0`))
  assert.match(cli(['verify', '--operator', 'Test Operator', '--accept-changed', 'yes']), /Verified/)
  assert.match(cli(['switch', '--module', 'help_desk', '--operator', 'Test Operator']), /moved to 2\.0/)
}

// Tasks (port slice 43): one under way for Pat with both lists and a history, a finished one, one with a status and
// priority 2.0 lacks, a deleted one (as is the item on it), and calendar's untitled one.
const TASK = Object.fromEntries(['WORK', 'DONE', 'ODD', 'DELETED', 'S_DONE', 'S_OPEN', 'S_GONE', 'C_DONE', 'C_LATE', 'X_DELETED', 'LATER', 'EV', 'REM'].map(key => [key, id()]))
const taskActivity = rows =>
  `insert into industrial_task_activity (id, tenant_id, task_id, actor_user_id, action, detail_json, created_at) values ${rows.map(([task, action, detail, at]) => `(${q(id())}, ${q(T)}, ${q(task)}, ${q(U_ADMIN)}, ${q(action)}, ${json(detail)}, ${q(at)})`).join(', ')};`

const seedTasks = () =>
  source(`
    insert into industrial_tasks (id, tenant_id, site_id, title, status, assignee_personnel_id, due_date, completed_at, source_payload, created_at, updated_at, archived_at) values
      (${q(TASK.WORK)}, ${q(T)}, ${q(SITE_MILL)}, 'Fix the auger guard', 'in_progress', (select id from industrial_personnel where tenant_id = ${q(T)} and archived_at is null order by created_at, id limit 1), '2026-07-01', null, ${json({ priority: 'High', description: 'Bolts are loose', createdByUserId: U_ADMIN })}, '2026-06-01 10:00+00', '2026-06-03 10:00+00', null),
      (${q(TASK.DONE)}, ${q(T)}, null, 'Sweep the dock', 'completed', null, null, '2026-06-05 15:00+00', ${json({ priority: 'Low' })}, '2026-06-02 10:00+00', '2026-06-05 15:00+00', null),
      (${q(TASK.ODD)}, ${q(T)}, null, 'Order gloves', 'Parked', null, null, null, ${json({ priority: 'P1', assigneeName: 'Lee Vendor' })}, '2026-06-03 10:00+00', '2026-06-03 10:00+00', null),
      (${q(TASK.DELETED)}, ${q(T)}, null, 'A mistake', 'ARCHIVED', null, null, null, '{}'::jsonb, '2026-06-04 10:00+00', '2026-06-04 11:00+00', '2026-06-04 11:00+00');
    insert into industrial_task_subtasks (id, tenant_id, task_id, title, is_done, sort_order, created_by_user_id, created_at, updated_at, archived_at) values
      (${q(TASK.S_DONE)}, ${q(T)}, ${q(TASK.WORK)}, 'Order bolts', true, 0, ${q(U_ADMIN)}, '2026-06-01 10:05+00', '2026-06-02 09:00+00', null),
      (${q(TASK.S_OPEN)}, ${q(T)}, ${q(TASK.WORK)}, 'Fit bolts', false, 1, ${q(U_NEVER)}, '2026-06-01 10:06+00', '2026-06-01 10:06+00', null),
      (${q(TASK.S_GONE)}, ${q(T)}, ${q(TASK.WORK)}, 'Not needed', false, 2, null, '2026-06-01 10:07+00', '2026-06-01 10:08+00', '2026-06-01 10:08+00'),
      (${q(TASK.X_DELETED)}, ${q(T)}, ${q(TASK.DELETED)}, 'Lost with its task', false, 0, null, '2026-06-04 10:01+00', '2026-06-04 10:01+00', null);
    insert into industrial_task_checklist_items (id, tenant_id, task_id, title, is_done, sort_order, created_at, updated_at) values
      (${q(TASK.C_DONE)}, ${q(T)}, ${q(TASK.WORK)}, 'Locked out', true, 0, '2026-06-01 10:09+00', '2026-06-02 08:00+00');
    ${taskActivity([
      [TASK.WORK, 'task.created', { title: 'Fix the auger guard' }, '2026-06-01 10:00+00'],
      [TASK.WORK, 'task.acknowledge', {}, '2026-06-01 11:00+00'],
      [TASK.WORK, 'subtask.done', { subtaskId: TASK.S_DONE }, '2026-06-02 08:59+00'],
      [TASK.DONE, 'task.complete', {}, '2026-06-05 15:00+00'],
      [TASK.DELETED, 'task.archived', {}, '2026-06-04 11:00+00']
    ])}
  `)

const checkTasks = report => {
  const work = linkOf('industrial_tasks', TASK.WORK)
  const said = report.problems.filter(item => item.module === 'tasks').map(item => item.message).join('\n')
  const dana = `dana@${DOMAIN}`

  // 5 tasks (one deleted), 4 items on copied tasks (one deleted), 4 entries of history on copied tasks.
  assert.deepEqual(report.counts.tasks, { source: 13, copied: 0, toCopy: 11, skipped: 2 })
  assert.equal(
    one(`select concat_ws('|', t.title, t.description, t.status, t.priority, l.name, t.due_at at time zone 'America/Chicago', t.assigned_personnel_id is not null, t.assigned_user_id is not distinct from p.auth_user_id, u.email, t.source_type) from forge_tasks t join locations l on l.id = t.location_id join auth.users u on u.id = t.created_by left join forge_personnel p on p.id = t.assigned_personnel_id where t.id = ${q(work)}`),
    `Fix the auger guard|Bolts are loose|in_progress|high|Main Mill|2026-07-01 23:59:00|t|t|${dana}|manual`
  )
  assert.equal(one(`select concat_ws('|', status, completed_at at time zone 'UTC', u.email) from forge_tasks t join auth.users u on u.id = t.completed_by where t.id = ${q(linkOf('industrial_tasks', TASK.DONE))}`), `completed|2026-06-05 15:00:00|${dana}`)
  assert.equal(one(`select concat_ws('|', status, priority, description) from forge_tasks where id = ${q(linkOf('industrial_tasks', TASK.ODD))}`), 'open|normal|Assigned in 1.0 to: Lee Vendor')
  assert.equal(
    one(`select string_agg(concat_ws('|', i.kind, i.title, i.done_at at time zone 'UTC', u.email), ' ; ' order by i.kind desc, i.sort_order) from forge_task_items i left join auth.users u on u.id = i.done_by where i.organization_id = ${q(ORG)}`),
    `subtask|Order bolts|2026-06-02 08:59:00|${dana} ; subtask|Fit bolts ; checklist|Locked out|2026-06-02 08:00:00`
  )
  assert.equal(one(`select string_agg(message, ' ' order by created_at) from forge_task_activity where task_id = ${q(work)}`), 'Task created. Acknowledged. Subtask done: Order bolts. Copied from Forge 1.0 (status there: in_progress).')
  assert.equal(one(`select count(distinct task_number) || '|' || min(task_number) from forge_tasks where organization_id = ${q(ORG)}`), '4|TASK-000001')
  assert.equal(one(`select public.next_forge_task_number(${q(ORG)})`), 'TASK-000005', "2.0's next task follows on")
  assert.equal(one(`select count(*) from forge_notification_events where organization_id = ${q(ORG)} and source_module = 'tasks'`), '0')
  for (const expected of [/Not copied: deleted in 1\.0/, /Status "Parked" isn't a 2\.0 status/, /Priority "P1" isn't one 2\.0 has/, /Its assignee isn't in 2\.0's Personnel/, /1 subtask\(s\) or checklist item\(s\) deleted/]) assert.match(said, expected)
}

/** After a first copy: an item added since, and a calendar copied before its task was. */
const checkTasksLater = () => {
  source(`
    insert into industrial_tasks (id, tenant_id, title, status, archived_at, created_at, updated_at) values (${q(TASK.LATER)}, ${q(T)}, 'Later', 'assigned', now(), '2026-06-06 10:00+00', '2026-06-06 10:00+00');
    insert into industrial_task_checklist_items (id, tenant_id, task_id, title, sort_order) values (${q(TASK.C_LATE)}, ${q(T)}, ${q(TASK.WORK)}, 'Guard back on', 1);
    insert into industrial_calendar_events (id, tenant_id, title, starts_at, ends_at, status, task_id) values (${q(TASK.EV)}, ${q(T)}, 'Guard check', '2030-01-05T15:00:00Z', '2030-01-05T16:00:00Z', 'SCHEDULED', ${q(TASK.LATER)});
    insert into industrial_reminders (id, tenant_id, task_id, title, remind_at, channel, status, recipient_user_ids) values (${q(TASK.REM)}, ${q(T)}, ${q(TASK.LATER)}, 'Look again', '2030-01-05T15:00:00Z', 'IN_APP', 'CANCELLED', ${json([U_ADMIN])});
  `)
  cli(['apply', '--operator', 'Test Operator'])
  assert.equal(one(`select count(*) from forge_task_items where task_id = ${q(linkOf('industrial_tasks', TASK.WORK))} and title = 'Guard back on'`), '1')
  const [event, reminder] = [linkOf('industrial_calendar_events', TASK.EV), linkOf('industrial_reminders', TASK.REM)]
  const linked = () => one(`select concat_ws('|', (select task_id from forge_calendar_events where id = ${q(event)}), (select task_id from forge_calendar_reminders where id = ${q(reminder)}))`)

  assert.equal(linked(), '', 'without the task it is about')
  source(`update industrial_tasks set archived_at = null where id = ${q(TASK.LATER)};`)
  cli(['apply', '--operator', 'Test Operator'])
  const later = linkOf('industrial_tasks', TASK.LATER)

  assert.equal(linked(), `${later}|${later}`, 'linked once the task is copied, a cancelled reminder too')
  assert.match(cli(['verify', '--operator', 'Test Operator', '--accept-changed', 'yes']), /Verified/)
  assert.match(cli(['switch', '--module', 'tasks', '--operator', 'Test Operator']), /moved to 2\.0/)
}

// Forklift, crane and machine safety records (port slice 44): a forklift one about Pat at the mill with private fields and
// a photo, one with nothing but a title, a deleted one, a Firebase lift plan, and a machine added later.
const REC = Object.fromEntries(['LIFT', 'PLAIN', 'DELETED', 'PLAN', 'MACHINE', 'RESPONSE', 'USED'].map(key => [key, id()]))
const STARTER = { category: 'jsas', reportedBy: 'JSA Library Seed', notes: 'Seed v1', requiredPpe: ['Gloves'] }
// The other modules' (port slice 45): one record each, all alike but emergency response, which has a type and a time.
const OTHER_RECORDS = { hot_work: 'industrial_hot_work_records', confined_space: 'industrial_confined_space_records', heights: 'industrial_working_at_heights_records', electrical: 'industrial_electrical_safety_records', chemicals: 'industrial_chemical_safety_records', warehouse: 'industrial_warehouse_safety_records', manufacturing: 'industrial_manufacturing_safety_records', contractors: 'industrial_contractor_safety_records', process_safety: 'industrial_process_safety_records', environmental: 'industrial_environmental_safety_records' }
const RECORD_TABLES = ['industrial_forklift_records', 'industrial_cranes_rigging_records', 'industrial_machine_safety_records', ...Object.values(OTHER_RECORDS), 'industrial_emergency_response_records']

const seedRecords = () =>
  source(`
    insert into industrial_forklift_records (id, tenant_id, site_id, personnel_id, title, status, record_date, source_payload, created_at, updated_at, archived_at) values
      (${q(REC.LIFT)}, ${q(T)}, ${q(SITE_MILL)}, (select id from industrial_personnel where tenant_id = ${q(T)} and archived_at is null order by created_at, id limit 1), 'Operator evaluation', 'DRAFT', '2026-05-04', ${json({ title: 'Operator evaluation', category: 'operators', locationText: 'Dock 3', truckClass: 'IV', medicalNotes: 'private-medical', photo: PNG_URL, attachments: [{ fileName: 'evaluation.pdf', dataUrl: PDF_URL }, { fileName: 'Lift plan.pdf', url: firebaseUrl('lift.pdf') }, { fileName: 'unlisted.pdf', url: firebaseUrl('unlisted.pdf') }, { fileName: 'bad.png', dataUrl: 'data:image/png;base64,' + 'A'.repeat(80) }], details: { score: 92 } })}, '2026-05-04 10:00+00', '2026-05-05 10:00+00', null),
      (${q(REC.PLAIN)}, ${q(T)}, null, null, 'Truck 9', 'ACTIVE', null, '{}'::jsonb, '2026-05-06 10:00+00', '2026-05-06 10:00+00', null),
      (${q(REC.DELETED)}, ${q(T)}, null, null, 'Mistake', 'ARCHIVED', null, '{}'::jsonb, '2026-05-06 10:00+00', '2026-05-07 10:00+00', '2026-05-07 10:00+00');
    insert into industrial_cranes_rigging_records (id, tenant_id, title, status, source_system, source_payload, created_at, updated_at) values
      (${q(REC.PLAN)}, ${q(T)}, 'Lift the boiler', 'APPROVED', 'FIREBASE', ${json({ category: 'liftPlans', loadWeight: "4,000 lb (Smith's scale)" })}, '2026-05-08 10:00+00', '2026-05-08 10:00+00');
    ${Object.entries(OTHER_RECORDS).map(([module, table]) => `insert into ${table} (id, tenant_id, site_id, title, status, record_date, source_payload) values (${q(id())}, ${q(T)}, ${q(SITE_MILL)}, ${q('1.0 ' + module)}, 'OPEN', '2026-05-09', ${json({ note: module, taxId: 'private-tax' })});`).join('\n')}
    insert into industrial_emergency_response_records (id, tenant_id, site_id, title, status, response_type, activated_at) values (${q(REC.RESPONSE)}, ${q(T)}, ${q(SITE_MILL)}, 'Ammonia leak', 'CLOSED', 'SPILL', '2026-05-10 03:00+00');
    -- 1.0's starter library: two untouched, one the company put at the mill, and one it changed.
    insert into industrial_confined_space_records (id, tenant_id, site_id, title, status, source_payload) values
      (${q(id())}, ${q(T)}, null, 'Starter tank entry', 'COMPLIANT', ${json(STARTER)}),
      (${q(id())}, ${q(T)}, null, 'Starter pit entry', 'COMPLIANT', ${json(STARTER)}),
      (${q(REC.USED)}, ${q(T)}, ${q(SITE_MILL)}, 'Starter bin entry', 'COMPLIANT', ${json(STARTER)});
    insert into industrial_confined_space_records (id, tenant_id, title, status, source_payload, created_at, updated_at) values
      (${q(id())}, ${q(T)}, 'Starter silo entry', 'OPEN', ${json(STARTER)}, '2026-05-08 10:00+00', '2026-05-09 10:00+00');
  `)

const checkRecords = report => {
  const lift = linkOf('industrial_forklift_records', REC.LIFT)
  const said = report.problems.filter(item => ['forklifts', 'cranes', 'machines'].includes(item.module)).map(item => item.message).join('\n')

  assert.deepEqual([report.counts.forklifts, report.counts.cranes, report.counts.machines], [{ source: 3, copied: 0, toCopy: 2, skipped: 1 }, { source: 1, copied: 0, toCopy: 1, skipped: 0 }, { source: 0, copied: 0, toCopy: 0, skipped: 0 }])
  assert.equal(
    one(`select concat_ws('|', r.module, r.title, r.category, r.status, r.record_date, l.name, r.location_text, r.personnel_id is not null, r.details, r.created_at at time zone 'UTC') from forge_legacy_records r join locations l on l.id = r.location_id where r.id = ${q(lift)}`),
    'forklifts|Operator evaluation|Operators|Draft|2026-05-04|Main Mill|Dock 3|t|[{"label": "Details: Score", "value": "92"}, {"label": "Truck class", "value": "IV"}]|2026-05-04 10:00:00'
  )
  assert.equal(one(`select concat_ws('|', module, category, status, details->0->>'value', location_id is null) from forge_legacy_records where id = ${q(linkOf('industrial_cranes_rigging_records', REC.PLAN))}`), "cranes|Lift plans|Approved|4,000 lb (Smith's scale)|t")
  assert.equal(one(`select count(*) from forge_legacy_links where organization_id = ${q(ORG)} and source_table = any(array[${RECORD_TABLES.map(q).join(', ')}]) and (snapshot ? 'source_payload' or snapshot::text like '%private-medical%')`), '0')
  assert.equal(one(`select count(*) from forge_forklifts where organization_id = ${q(ORG)}`), '0', 'none becomes a truck')
  assert.deepEqual(report.counts.confined_space, { source: 5, copied: 0, toCopy: 3, skipped: 2 }, 'not the starter library')
  assert.equal(one(`select string_agg(title, ',' order by title) from forge_legacy_records where organization_id = ${q(ORG)} and title like 'Starter %'`), 'Starter bin entry,Starter silo entry', 'but the ones the company used')
  assert.ok(report.problems.some(item => item.module === 'confined_space' && /^2 starter record\(s\) not copied/.test(item.message)))
  assert.deepEqual([...Object.keys(OTHER_RECORDS), 'emergency_response'].filter(module => module !== 'confined_space' && JSON.stringify(report.counts[module]) !== JSON.stringify({ source: 1, copied: 0, toCopy: 1, skipped: 0 })), [])
  assert.equal(
    one(`select string_agg(concat_ws('|', r.module, r.title, r.status, r.record_date, l.name, r.details->0->>'value'), ',' order by r.module) from forge_legacy_records r join locations l on l.id = r.location_id where r.organization_id = ${q(ORG)} and r.title like '1.0 %'`),
    Object.keys(OTHER_RECORDS).sort().map(module => `${module}|1.0 ${module}|Open|2026-05-09|Main Mill|${module}`).join(',')
  )
  assert.equal(one(`select concat_ws('|', module, title, category, status, record_date) from forge_legacy_records where id = ${q(linkOf('industrial_emergency_response_records', REC.RESPONSE))}`), 'emergency_response|Ammonia leak|Spill|Closed|2026-05-09')
  assert.equal(one(`select count(*) from forge_legacy_records where organization_id = ${q(ORG)} and to_jsonb(forge_legacy_records)::text like '%private-tax%'`), '0')
  // Its files (port slice 47): a photo and a PDF kept in the record, and one linked to in Firebase that the mapping file lists.
  assert.deepEqual(
    rows(`select concat_ws('|', file_name, description, storage_bucket, content_type, evidence_type, view_permission is null) from forge_record_evidence where resource_type = 'legacy_record' and resource_id = ${q(lift)} order by description`),
    ['evaluation.pdf|Attachments 1|forge-evidence|application/pdf|document|t', 'Lift plan.pdf|Attachments 2|forge-1x-documents|application/pdf|document|t', 'photo.png|Photo|forge-evidence|image/png|photo|t']
  )
  for (const expected of [/"Mistake": not copied: deleted in 1\.0/, /A file on industrial_forklift_records .* not copied: it is a link to a file outside 1\.0 .*firebaseFiles/, /A file on industrial_forklift_records .* not copied: its bytes aren't a image\/png image/, /"Operator evaluation": 1 private field\(s\)/]) assert.match(said, expected)
  assert.doesNotMatch(said, /private-medical|unlisted\.pdf|bad\.png/)
}

/** After a first copy: a record added since is copied, and each module can be switched. */
const checkRecordsLater = () => {
  source(`insert into industrial_machine_safety_records (id, tenant_id, title, status) values (${q(REC.MACHINE)}, ${q(T)}, 'Press 4', 'ACTIVE');`)
  cli(['apply', '--operator', 'Test Operator'])
  assert.equal(one(`select module || '|' || title from forge_legacy_records where id = ${q(linkOf('industrial_machine_safety_records', REC.MACHINE))}`), 'machines|Press 4')
  assert.match(cli(['verify', '--operator', 'Test Operator', '--accept-changed', 'yes']), /Verified/)
  for (const module of ['forklifts', 'cranes', 'machines', ...Object.keys(OTHER_RECORDS), 'emergency_response']) assert.match(cli(['switch', '--module', module, '--operator', 'Test Operator']), /moved to 2\.0/)
}

const wcTemplate = key =>
  `insert into public.forge_wc_form_templates (organization_id, form_key, title, storage_path, file_name, size_bytes, sha256, page_count) values (${q(ORG)}, '${key}', 'Company form', '${ORG}/templates/${key}.pdf', '${key}.pdf', 1000, repeat('a', 64), 1);`

// ---------------------------------------------------------------------------
// 2.0 company (as Creator makes one: the six tenant roles)
// ---------------------------------------------------------------------------

const seedTarget = () => {
  // Supabase's seed has the user who creates companies; a fresh Aurora database has no users yet.
  if (LAYOUT.name !== 'supabase') asSuperuser(`insert into auth.users (id, email) values (${q(ADMIN)}, 'creator@${DOMAIN}') on conflict (id) do nothing;`)

  target(`
    insert into public.organizations (id, name, slug, status, created_by, timezone) values (${q(ORG)}, 'PW Legacy Mill', 'pw-legacy-${RUN}', 'active', ${q(ADMIN)}, 'America/Chicago');
    insert into public.forge_tenant_roles (organization_id, name, role_key, is_system_role, is_active)
    select ${q(ORG)}, initcap(replace(k, '-', ' ')), k, true, true
    from unnest(array['company-owner','company-administrator','location-administrator','supervisor','employee','read-only']) k;
    -- An existing location named like a 1.0 site, and an employee number already used in 2.0.
    insert into public.locations (organization_id, name, code) values (${q(ORG)}, 'North Yard', null);
    -- 2.0's starting calendar categories (1.0's "safety" is matched to its Safety).
    select public.forge_calendar_default_categories(${q(ORG)});
    -- A workers' comp carrier 2.0 already has (1.0's "Acme Mutual" is matched to it), and one of the two form PDFs.
    insert into public.forge_wc_carriers (organization_id, name) values (${q(ORG)}, 'ACME Mutual');
    -- An inspection template 2.0 already has (1.0's "Forklift daily" is matched to it), and an inspection number used.
    insert into public.forge_inspection_templates (organization_id, name) values (${q(ORG)}, 'Forklift Daily');
    insert into public.forge_inspections (organization_id, inspection_number, inspection_date, status) values (${q(ORG)}, 'INSP-2025-000003', '2025-01-05', 'draft');
    -- An observation number 2.0 already used.
    insert into public.forge_observations (organization_id, observation_number, title, description) values (${q(ORG)}, 'OBS-2025-000002', 'Made in 2.0', 'Made in 2.0');
    -- A JSA number 2.0 already used.
    insert into public.forge_jsas (organization_id, jsa_number, title) values (${q(ORG)}, 'JSA-2025-000002', 'Made in 2.0');
    -- Two vehicles 2.0 already has: one with the VIN of a 1.0 truck, one with a 1.0 unit number.
    insert into public.forge_fleet_vehicles (organization_id, vehicle_number, unit_number, vin, make, mileage, mileage_updated_at) values
      (${q(ORG)}, 'VEH-000007', 'P-100', ${q(VIN_MATCHED)}, 'Made in 2.0', 50000, '2025-05-01 12:00+00'),
      (${q(ORG)}, 'VEH-000008', 'T-9', null, 'Made in 2.0', null, null);
    ${wcTemplate('injury_guidelines_ack')}
    -- A corrective action 2.0 already has, numbered without the sequence (as an older import might): copies skip it.
    insert into public.forge_corrective_actions (organization_id, action_number, title) values (${q(ORG)}, 'CA-000002', 'Already in 2.0');
    -- An alert template 2.0 already has, named like one of 1.0's.
    insert into public.forge_emergency_alert_templates (organization_id, name, alert_type, severity, headline, message) values (${q(ORG)}, 'FIRE DRILL', 'fire', 'minor', 'Drill', 'Made in 2.0');
    -- A training group 2.0 already has.
    insert into public.forge_training_groups (organization_id, name) values (${q(ORG)}, 'Yard crew');
    -- An asset 2.0 already has, numbered like the press's 1.0 tag, and an area at North Yard.
    insert into public.forge_assets (organization_id, asset_number, name) values (${q(ORG)}, 'AST-000001', 'Yard truck scale');
    insert into public.forge_areas (organization_id, location_id, name)
    select ${q(ORG)}, id, 'Dock' from public.locations where organization_id = ${q(ORG)} and name = 'North Yard';
    -- A LOTO procedure 2.0 already has, numbered like the pump's 1.0 procedure.
    insert into public.forge_loto_procedures (organization_id, procedure_number, asset_id, title)
    select ${q(ORG)}, 'LOTO-7', id, 'Scale lockout' from public.forge_assets where organization_id = ${q(ORG)} and asset_number = 'AST-000001';
    -- The chemical 1.0's sanitation chemical "Quat Sanitizer" is matched to (2.0 approves sanitation chemicals from its inventory).
    select set_config('forge.chemical_workflow', 'on', false);
    insert into public.forge_chemicals (organization_id, chemical_number, product_name, manufacturer, status) values (${q(ORG)}, 'CHM-1X-${RUN}', 'Quat Sanitizer', 'ACME', 'approved');
    -- A QR code 2.0 already has, numbered like the pump's 1.0 sticker.
    insert into public.forge_qr_codes (organization_id, qr_number, name, target_type, target_id, default_action)
    select ${q(ORG)}, 'QR-000001', 'Yard gate', 'location', id, 'scan_menu' from public.locations where organization_id = ${q(ORG)} and name = 'North Yard';
    -- A 1.0 form the company brought in through Forms → Import from 1.0, with a submission numbered in 2.0.
    insert into public.forge_form_templates (id, organization_id, title, status, schema, current_version, source_system, source_id) values
      (${q(IMPORTED_TEMPLATE)}, ${q(ORG)}, 'LOTO acknowledgment', 'active', ${json({ fields: [{ id: 'ack', label: 'I have read the policy', type: 'checkbox' }] })}, 1, 'forge_1x', ${q(F_IMPORTED)});
    insert into public.forge_form_template_versions (id, organization_id, template_id, version, title, schema, published_at) values
      (${q(IMPORTED_VERSION)}, ${q(ORG)}, ${q(IMPORTED_TEMPLATE)}, 1, 'LOTO acknowledgment', ${json({ fields: [{ id: 'ack', label: 'I have read the policy', type: 'checkbox' }] })}, now());
    insert into public.forge_form_submissions (organization_id, submission_number, template_id, template_version_id, title, status, answers, submitted_at) values
      (${q(ORG)}, 'FRM-2025-000002', ${q(IMPORTED_TEMPLATE)}, ${q(IMPORTED_VERSION)}, 'LOTO acknowledgment', 'submitted', ${json({ ack: true })}, now());
  `)
}

const cleanup = () => {
  try {
    const tables = rows(`select table_name from information_schema.columns c join information_schema.tables t using (table_schema, table_name)
      where c.table_schema = ${q(LAYOUT.schema)} and c.column_name = 'organization_id' and t.table_type = 'BASE TABLE' and table_name <> 'organizations'`)

    asSuperuser(`begin; set local session_replication_role = replica;
      delete from public.forge_printer_group_members where group_id in (select id from public.forge_printer_groups where organization_id = ${q(ORG)});
      ${tables.map(table => `delete from public.${table} where organization_id = ${q(ORG)};`).join('\n')}
      delete from public.organizations where id = ${q(ORG)};
      delete from public.forge_identity_links where subject like ${q(SUBJECT + '%')};
      delete from public.user_roles where user_id in (select id from public.users where email like ${q('%@' + DOMAIN)});
      delete from public.users where email like ${q('%@' + DOMAIN)};
      delete from public.forge_platform_users where user_id in (select id from auth.users where email like ${q('%@' + DOMAIN)});
      delete from public.forge_support_number_sequences where sequence_key = 'ticket' and sequence_year = 2097;
      delete from auth.users where email like ${q('%@' + DOMAIN)};
      commit;`)
  } catch (failure) {
    console.error('2.0 clean-up failed:', failure.stderr || failure.message)
  }

  try {
    asSuperuser(`begin; set local session_replication_role = replica;
      delete from platform_ehs_audit_templates where id in (${q(INS.EHS_USED)}, ${q(INS.EHS_UNUSED)});
      ${['acknowledgments', 'deliveries', 'recipients', 'channels', 'versions', 'group_members', 'groups', 'templates', 'cap_feeds', 'settings'].map(name => `delete from industrial_emergency_alert_${name} where tenant_id = ${q(T)};`).join('\n')}
      delete from industrial_emergency_alerts where tenant_id = ${q(T)};
      ${['attachments', 'messages', 'thread_members', 'threads'].map(name => `delete from industrial_messaging_${name} where tenant_id = ${q(T)};`).join('\n')}
      ${['ticket_tags', 'ticket_watchers', 'ticket_attachments', 'ticket_events', 'ticket_messages', 'tickets', 'tags'].map(name => `delete from support_${name} where tenant_id = ${q(T)};`).join('\n')}
      ${[...RECORD_TABLES, 'industrial_attachments'].map(table => `delete from ${table} where tenant_id = ${q(T)};`).join('\n')}
      ${['industrial_equipment_document_links', 'platform_document_acknowledgments', 'platform_document_ack_requirements', 'platform_document_distributions', 'platform_document_versions', 'platform_documents', 'platform_document_folders', 'platform_company_documents', 'industrial_training_access_links', 'industrial_training_acknowledgements', 'industrial_training_progress', 'industrial_training_source_groups', 'industrial_training_group_members', 'industrial_training_groups', 'industrial_training_materials', 'industrial_training_source_folders', 'industrial_training_questions', 'industrial_training_course_sections', 'industrial_training_course_versions', 'industrial_dot_compliance_records', 'industrial_fleet_driver_settings', 'industrial_fleet_drivers', 'industrial_fleet_documents', 'industrial_fleet_maintenance', 'industrial_fleet_mileage_history', 'industrial_fleet_engine_hours_history', 'industrial_fleet_assignment_history', 'industrial_fleet_vehicles', 'industrial_jsas', 'industrial_observations', 'industrial_inspections', 'platform_ehs_audit_templates', 'industrial_print_job_events', 'industrial_print_jobs', 'industrial_print_batches', 'industrial_print_supplies', 'industrial_print_routing_rules', 'industrial_printer_group_members', 'industrial_printer_groups', 'industrial_printer_profiles', 'industrial_printers', 'industrial_printer_bridges', 'industrial_label_template_fields', 'industrial_label_template_versions', 'industrial_label_templates', 'industrial_printer_media_profiles', 'industrial_workers_comp_forms', 'industrial_workers_comp_weekly_updates', 'industrial_workers_comp_medical_encounters', 'industrial_workers_comp_restrictions', 'industrial_workers_comp_work_status_periods', 'industrial_workers_comp_cases', 'industrial_workers_comp_carriers', 'industrial_reminders', 'industrial_calendar_events', 'industrial_calendar_categories', 'industrial_tasks', 'industrial_sanitation_concern_reports', 'industrial_sanitation_compressed_air_requests', 'industrial_sanitation_environmental_samples', 'industrial_sanitation_pest_findings', 'industrial_sanitation_pest_devices', 'industrial_sanitation_spills', 'industrial_sanitation_verifications', 'industrial_sanitation_cleaning_tasks', 'industrial_sanitation_master_schedule', 'industrial_sanitation_chemicals', 'industrial_sanitation_dust_measurements', 'industrial_sanitation_findings', 'industrial_sanitation_inspections', 'industrial_sanitation_templates', 'industrial_sanitation_locations', 'industrial_sanitation_zones', 'industrial_sanitation_facility_profiles', 'industrial_qr_link_audit_events', 'industrial_qr_link_scan_events', 'qr_link_versions', 'qr_links', 'industrial_scan_qr_codes', 'industrial_loto_records', 'industrial_loto_procedure_revisions', 'industrial_loto_steps', 'industrial_loto_isolation_points', 'industrial_loto_energy_sources', 'industrial_loto_procedures', 'industrial_equipment', 'industrial_personnel_disciplinary_actions', 'industrial_training_completions', 'industrial_training_attempts', 'industrial_training_quizzes', 'industrial_training_assignment_assignees', 'industrial_training_assignments', 'industrial_training_sources', 'industrial_training_records', 'industrial_supply_audit_log', 'industrial_supply_recall_events', 'industrial_supply_settings', 'industrial_supply_inspections', 'industrial_supply_kit_items', 'industrial_supply_kits', 'industrial_supply_request_events', 'industrial_supply_request_items', 'industrial_supply_requests', 'industrial_supply_count_items', 'industrial_supply_counts', 'industrial_supply_receipts', 'industrial_supply_purchase_order_items', 'industrial_supply_purchase_orders', 'industrial_supply_transfers', 'industrial_supply_transactions', 'industrial_supply_employee_assignments', 'industrial_supply_serials', 'industrial_supply_lots', 'industrial_supply_location_inventory', 'industrial_supply_item_variants', 'industrial_supply_items', 'industrial_supply_vendors', 'industrial_supply_locations', 'industrial_supply_categories', 'industrial_form_submissions', 'industrial_form_definitions', 'industrial_corrective_actions', 'forge_documents', 'industrial_osha_cases', 'industrial_incidents', 'industrial_personnel', 'industrial_positions', 'industrial_employment_types', 'industrial_departments', 'industrial_sites', 'membership_role_assignments', 'roles', 'user_tenant_memberships', 'authentication_identities', 'users', 'persons', 'tenant_settings']
        .map(table => `delete from ${table} where tenant_id in (${q(T)}, ${q(OTHER_T)});`)
        .join('\n')}
      delete from tenants where id in (${q(T)}, ${q(OTHER_T)});
      commit;`, sourceDb.DATABASE)
  } catch (failure) {
    console.error('1.0 clean-up failed:', failure.stderr || failure.message)
  }

  fs.rmSync(OUT, { recursive: true, force: true })
}

// ---------------------------------------------------------------------------
// The run
// ---------------------------------------------------------------------------

// One 1.0 row can be linked to more than one 2.0 record (an ISSUE transaction is a movement and an issue): name which.
const linkOf = (table, sourceId, targetTable = null) =>
  one(`select target_id from forge_legacy_links where organization_id = ${q(ORG)} and source_table = ${q(table)} and source_id = ${q(sourceId)}${targetTable ? ` and target_table = ${q(targetTable)}` : ''}`)

/** The 2.0 QR code a 1.0 token opens (forgeScanContext findQrTokenForLegacyToken): "<target type>|<target id>|<access>", or ''. */
const opens = token =>
  one(`select concat_ws('|', target_type, target_id, access_mode) from forge_qr_codes where legacy_token_hash = ${q(sha256(token))} and status = 'active' and archived_at is null`)

/**
 * A company still working in 1.0 after its copy: what changed there is brought into the copied records, what was changed
 * on both sides waits for a decision, a switched module is left alone, and a second run changes nothing.
 */
const checkCatchUp = () => {
  const mapping = () => JSON.parse(fs.readFileSync(path.join(OUT, `${T}-map.json`), 'utf8'))
  const decide = catchUp => fs.writeFileSync(path.join(OUT, `${T}-map.json`), JSON.stringify({ ...mapping(), catchUp }, null, 2))
  const counted = (output, module) => output.match(new RegExp(`^${module}\\s+\\d+\\s+\\d+\\s+(\\d+)\\s+\\d+\\s+(\\d+)\\s+(\\d+)$`, 'm')).slice(1).join('/')
  const later = "now() + interval '30 seconds'"
  const person = (sourceId, columns) => one(`select concat_ws('|', ${columns}) from forge_personnel where id = ${q(linkOf('industrial_personnel', sourceId))}`)
  const pat = linkOf('industrial_personnel', P_PAT)
  const press = linkOf('industrial_loto_procedures', LP_PRESS)
  const mixer = linkOf('industrial_loto_procedures', LP_MIXER)
  const incident = linkOf('industrial_incidents', I_APP)
  const check = linkOf('industrial_form_definitions', F_CHECK)
  const linkCurrent = (table, sourceId) =>
    one(`select source_updated_at from forge_legacy_links where organization_id = ${q(ORG)} and source_table = ${q(table)} and source_id = ${q(sourceId)} limit 1`) === source(`select updated_at from ${table} where id = ${q(sourceId)}`)
  // Everything the catch-up may write, times included, so "a second run changes nothing" means just that.
  const fingerprint = () =>
    ['forge_personnel', 'forge_personnel_sensitive', 'forge_personnel_emergency_contacts', 'forge_departments', 'forge_incidents', 'forge_incident_people', 'forge_osha_cases', 'forge_training_courses', 'forge_training_assignments', 'forge_training_completions', 'forge_form_templates', 'forge_form_template_versions', 'forge_loto_procedures', 'forge_loto_energy_sources', 'forge_loto_steps', 'forge_loto_photos', 'forge_legacy_links']
      .map(table => `${table} ${one(`select count(*) || ' ' || coalesce(md5(string_agg(md5(t::text), '' order by md5(t::text))), '-') from ${table} t where organization_id = ${q(ORG)}`)}`)

  // Training plays a module already switched.
  assert.match(cli(['verify', '--operator', 'Test Operator']), /Verified/)
  assert.match(cli(['switch', '--module', 'training', '--operator', 'Test Operator']), /moved to 2\.0/)

  const version = Number(one(`select current_version from forge_form_templates where id = ${q(check)}`))

  source(`
    update industrial_personnel set company_email = 'sam.work@${DOMAIN}', phone = '555-0150', gender = 'FEMALE', source_payload = coalesce(source_payload, '{}'::jsonb) || '{"cprCertificateId":"CPR-1"}'::jsonb, updated_at = ${later} where id = ${q(P_SAM)};
    update industrial_personnel set company_email = 'office@${DOMAIN}', site_id = ${q(SITE_MILL)}, updated_at = ${later} where id = ${q(P_CLASH)};
    update industrial_personnel set company_email = 'office@${DOMAIN}', updated_at = ${later} where id = ${q(P_JO)};
    update industrial_personnel set phone = '555-0142', street = '12 Oak St', emergency_contact_1_phone = '555-0112', updated_at = ${later} where id = ${q(P_PAT)};
    update industrial_departments set contact_email = 'packing@${DOMAIN}', updated_at = ${later} where id = ${q(DEPT_PACK)};
    update industrial_incidents set source_payload = jsonb_set(source_payload, '{description}', '"Reached past the guard, which was open."'), updated_at = ${later} where id = ${q(I_APP)};
    update industrial_osha_cases set source_payload = jsonb_set(source_payload, '{employeeName}', '"Kim A. Diaz"') || '{"whatHappened":"Slipped on the dock."}'::jsonb, updated_at = ${later} where id = ${q(C_SITE)};
    update industrial_osha_cases set source_payload = jsonb_set(source_payload, '{daysAway}', '90'), updated_at = ${later} where id = ${q(C_DAYS)};
    update industrial_training_assignment_assignees set status = 'COMPLETED', best_percent = 95, completed_at = '2025-02-10 15:00+00', updated_at = ${later} where id = ${q(TAA_SAM)};
    update industrial_training_records set source_payload = jsonb_set(source_payload, '{certificateUploads,0,uploadedAt}', '"2025-03-06"'), updated_at = ${later} where id = ${q(TR_FORK)};
    update industrial_form_definitions set schema_json = jsonb_set(schema_json, '{fields}', schema_json->'fields' || '[{"id":"remarks","label":"Remarks","type":"text"}]'::jsonb), updated_at = ${later} where id = ${q(F_CHECK)};
    update industrial_loto_procedures set scope = 'Ram and die area', source_payload = to_jsonb(jsonb_set((source_payload #>> '{}')::jsonb, '{steps,0,energyMagnitude}', '"110 psi"')::text), updated_at = ${later} where id = ${q(LP_PRESS)};
    update industrial_loto_procedures set scope = 'Paddle changes', updated_at = ${later} where id = ${q(LP_MIXER)};
  `)
  // Pat's phone was changed in 2.0 too.
  target(`update forge_personnel set phone = '555-0777' where id = ${q(pat)};`)

  const before = fingerprint()
  const plan = cli(['plan'])
  const rehearsal = cli(['rehearse', '--operator', 'Test Operator'])

  for (const output of [plan, rehearsal]) {
    assert.equal(counted(output, 'personnel'), '0/4/1')
    assert.equal(counted(output, 'structure'), '0/1/0')
    assert.equal(counted(output, 'incidents'), '0/1/0')
    assert.equal(counted(output, 'osha'), '0/1/1')
    assert.equal(counted(output, 'forms'), '0/1/0')
    assert.equal(counted(output, 'loto'), '0/1/1')
    assert.equal(counted(output, 'training'), '0/0/0', 'a switched module is never updated')
    assert.match(output, /2 training record\(s\) changed in 1\.0 are left alone: training is switched to 2\.0/)
    assert.match(output, new RegExp(`- industrial_personnel ${P_PAT}: phone$`, 'm'))
    assert.doesNotMatch(output, /555-0|sam\.work@|office@|Oak St|Kim A/, 'field names and counts only')
  }
  assert.deepEqual(fingerprint(), before, 'plan and rehearse change nothing')
  assert.match(cli(['verify', '--operator', 'Test Operator'], { fail: true }), /\[personnel\] 4 copied record\(s\) changed in 1\.0 since: apply again/)

  cli(['apply', '--operator', 'Test Operator'])
  assert.equal(person(P_SAM, "work_email, coalesce(email, '-'), phone"), `sam.work@${DOMAIN}|-|555-0150`, 'a company email is the work email, not the person\'s own')
  assert.equal(one(`select sex is not null from forge_personnel_sensitive where personnel_id = ${q(linkOf('industrial_personnel', P_SAM))}`), 't')
  for (const shared of [P_CLASH, P_JO]) assert.equal(person(shared, "coalesce(email, '-'), coalesce(work_email, '-')"), '-|-', 'a shared company address is nobody\'s')
  assert.equal(person(P_CLASH, `location_id = (select location_id from forge_personnel where id = ${q(pat)})`), 't', 'moved to the other site')
  assert.equal(person(P_PAT, 'phone'), '555-0777', "2.0's own edit is kept")
  assert.equal(one(`select address_line1 from forge_personnel_sensitive where personnel_id = ${q(pat)}`), '12 Oak St', 'and the rest of the record is brought up to date')
  assert.equal(one(`select phone from forge_personnel_emergency_contacts where personnel_id = ${q(pat)} and priority = 1`), '555-0112')
  assert.equal(linkCurrent('industrial_personnel', P_PAT), false, 'its link waits with the decision')
  assert.equal(linkCurrent('industrial_personnel', P_SAM), true)
  assert.equal(linkCurrent('industrial_departments', DEPT_PACK), true, 'nothing 2.0 keeps changed: only the link moves on')
  assert.equal(one(`select snapshot->>'contact_email' from forge_legacy_links where organization_id = ${q(ORG)} and source_table = 'industrial_departments' and source_id = ${q(DEPT_PACK)}`), `packing@${DOMAIN}`)
  assert.equal(one(`select description like '%which was open%' from forge_incidents where id = ${q(incident)}`), 't')
  assert.equal(one(`select employee_name from forge_osha_cases where id = ${q(linkOf('industrial_osha_cases', C_SITE))}`), 'Kim A. Diaz', 'an open case follows 1.0')
  assert.equal(one(`select days_away from forge_osha_cases where id = ${q(linkOf('industrial_osha_cases', C_DAYS))}`), '180', 'a certified year is never changed')
  assert.equal(Number(one(`select current_version from forge_form_templates where id = ${q(check)}`)), version + 1)
  assert.equal(one(`select count(*) from forge_form_template_versions where template_id = ${q(check)} and schema::text like '%remarks%'`), '1', 'a new version; the earlier ones stay as they were')
  assert.equal(one(`select concat_ws('|', scope_text, status) from forge_loto_procedures where id = ${q(press)}`), 'Ram and die area|draft')
  assert.equal(one(`select string_agg(coalesce(magnitude, '-'), ',' order by sort_order) from forge_loto_energy_sources where procedure_id = ${q(press)}`), '110 psi,-')
  assert.equal(one(`select count(*) from forge_loto_steps where procedure_id = ${q(press)}`), '3')
  assert.equal(one(`select concat_ws('|', coalesce(scope_text, '-'), status) from forge_loto_procedures where id = ${q(mixer)}`), '-|review', 'one in review is only reported')
  assert.equal(one(`select status from forge_training_assignments where id = ${q(linkOf('industrial_training_assignment_assignees', TAA_SAM))}`), 'assigned', 'training is switched: untouched')

  const applied = fingerprint()
  const again = cli(['apply', '--operator', 'Test Operator'])

  for (const [module, counts] of [['personnel', '0/0/1'], ['structure', '0/0/0'], ['incidents', '0/0/0'], ['osha', '0/0/1'], ['forms', '0/0/0'], ['loto', '0/0/1']]) assert.equal(counted(again, module), counts, `${module}: nothing left to bring across`)
  assert.deepEqual(fingerprint(), applied, 'a second run changes nothing')

  const waiting = cli(['verify', '--operator', 'Test Operator'], { fail: true })

  for (const sourceId of [P_PAT, C_DAYS, LP_MIXER]) assert.match(waiting, new RegExp(`${sourceId}[^]*needs a decision|needs a decision[^]*${sourceId}`))

  // Decided: 2.0's phone stays, the certified case stays as it was certified, LOTO follows 1.0. And training, not switched
  // after all, is caught up.
  target(`delete from forge_legacy_module_cutover where organization_id = ${q(ORG)} and module = 'training';`)
  decide({ locked: { loto: 'follow' }, records: { [`industrial_personnel:${P_PAT}`]: '2x', [`industrial_osha_cases:${C_DAYS}`]: '2x' } })
  assert.equal(counted(cli(['apply', '--operator', 'Test Operator']), 'training'), '0/2/0')
  assert.equal(person(P_PAT, 'phone'), '555-0777')
  assert.equal(one(`select days_away from forge_osha_cases where id = ${q(linkOf('industrial_osha_cases', C_DAYS))}`), '180')
  assert.equal(one(`select concat_ws('|', scope_text, status) from forge_loto_procedures where id = ${q(mixer)}`), 'Paddle changes|review')
  assert.equal(one(`select status from forge_training_assignments where id = ${q(linkOf('industrial_training_assignment_assignees', TAA_SAM))}`), 'completed', 'its copied completion alone left it assigned')
  assert.equal(linkCurrent('industrial_training_records', TR_FORK), true)
  decide(undefined)

  const decided = fingerprint()

  cli(['apply', '--operator', 'Test Operator'])
  assert.deepEqual(fingerprint(), decided, 'nor does the next one, with the decisions taken out of the mapping file')

  // Somebody saves a contact and a person on an incident in 2.0 after the plan read them: theirs is kept, and the links
  // wait. The plan's SQL is what apply runs.
  const witnesses = () => one(`select string_agg(coalesce(notes, '-'), ';' order by notes) from forge_incident_people where incident_id = ${q(incident)}`)
  const contact = () => one(`select phone from forge_personnel_emergency_contacts where personnel_id = ${q(pat)} and priority = 1`)
  const peopleBefore = witnesses()

  source(`
    update industrial_personnel set emergency_contact_1_phone = '555-0113', updated_at = now() + interval '40 seconds' where id = ${q(P_PAT)};
    update industrial_incidents set source_payload = jsonb_set(source_payload, '{witnessNames}', '"Kim Diaz, Lee Park & Robin Vale"'), updated_at = now() + interval '40 seconds' where id = ${q(I_APP)};
  `)
  cli(['plan'])
  const planned = fs.readdirSync(OUT).filter(name => name.includes('-plan-') && name.endsWith('.sql')).map(name => path.join(OUT, name)).sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)[0]
  const added = id()

  target(`update forge_personnel_emergency_contacts set phone = '555-0888' where personnel_id = ${q(pat)} and priority = 1;
    insert into forge_incident_people (id, organization_id, incident_id, role, notes) values (${q(added)}, ${q(ORG)}, ${q(incident)}, 'witness', 'Added in 2.0');`)
  const edited = witnesses()

  target(fs.readFileSync(planned, 'utf8'))
  assert.equal(contact(), '555-0888')
  assert.equal(witnesses(), edited, 'nobody is removed, or listed twice')
  assert.equal(linkCurrent('industrial_personnel', P_PAT), false)
  assert.equal(linkCurrent('industrial_incidents', I_APP), false)

  // Without those edits, the next apply brings both across.
  target(`update forge_personnel_emergency_contacts set phone = '555-0112' where personnel_id = ${q(pat)} and priority = 1; delete from forge_incident_people where id = ${q(added)};`)
  assert.equal(witnesses(), peopleBefore)
  cli(['apply', '--operator', 'Test Operator'])
  assert.equal(contact(), '555-0113')
  assert.match(witnesses(), /Robin Vale/)
  assert.doesNotMatch(witnesses(), /Ana Cruz/)
  assert.equal(linkCurrent('industrial_incidents', I_APP), true)
  assert.match(cli(['verify', '--operator', 'Test Operator']), /Verified/)
}

/** 1.0's DVIR stickers and sanitation labels: a 2.0 QR code each, on the copied record. */
const checkStickers = report => {
  assert.equal(opens(TOKEN_DVIR), `vehicle|${linkOf('industrial_fleet_vehicles', VEH.TRUCK)}|employee_number`)
  assert.equal(opens(TOKEN_DVIR_MATCHED), `vehicle|${linkOf('industrial_fleet_vehicles', VEH.MATCHED)}|employee_number`, "on 2.0's own vehicle, which the 1.0 one became")
  assert.equal(opens(TOKEN_AREA), `sanitation_area|${linkOf('industrial_sanitation_locations', SAN.A_LEG)}|signed_in`)
  assert.equal(opens(TOKEN_DEVICE), `pest_device|${linkOf('industrial_sanitation_pest_devices', SAN.PD)}|signed_in`)
  for (const token of [TOKEN_DVIR_ARCHIVED, TOKEN_DVIR_NEW, TOKEN_AREA_NOSITE, 'DOCK-1', stickerToken()]) assert.equal(opens(token), '', 'opens nothing')
  assert.equal(one(`select string_agg(name, ', ' order by name) from forge_qr_codes where organization_id = ${q(ORG)} and (name like 'DVIR:%' or name like 'Sanitation:%')`), 'DVIR: P-1, DVIR: T-4, Sanitation: Leg 1, Sanitation: Pest device PD-0001')

  const notes = report.problems.filter(item => item.module === 'scan')
  const about = pattern => notes.filter(item => pattern.test(item.message))

  assert.equal(about(/label of sanitation area "Somewhere" not copied/)[0]?.needs_decision, true, 'a label that works in 1.0 and has no place in 2.0')
  assert.equal(about(/label of sanitation area "Dock" can't be used in 2\.0: its code isn't one 1\.0 made/).length, 1)
  assert.equal(about(/DVIR sticker of vehicle P-1: its vehicle isn't DOT-regulated in 2\.0/).length, 1)
  assert.equal(about(/DVIR sticker of vehicle T-4/).length, 0)

  // Neither the notes nor the links keep a token.
  const kept = one(`select coalesce(string_agg(snapshot::text, ' '), '') from forge_legacy_links where organization_id = ${q(ORG)} and source_table ~ 'sticker|label$|sanitation|fleet'`) + JSON.stringify(report.problems)

  for (const token of [TOKEN_DVIR, TOKEN_DVIR_MATCHED, TOKEN_AREA, TOKEN_DEVICE]) assert.ok(!kept.includes(token) && !kept.includes(sha256(token)), 'no token kept')
}

const stickerQrs = () => rows(`select concat_ws('|', id, target_type, target_id) from forge_qr_codes where organization_id = ${q(ORG)} and (name like 'DVIR:%' or name like 'Sanitation:%') order by id`)

/** A sticker replaced or turned off in 1.0 after the copy: verify asks for another apply, which brings its QR code up to date. */
const checkStickersLater = () => {
  const before = stickerQrs()

  source(`update industrial_fleet_vehicles set dvir_public_token_hash = ${q(sha256(TOKEN_DVIR_NEW))} where id = ${q(VEH.TRUCK)};
    update industrial_fleet_vehicles set dvir_public_token_hash = null where id = ${q(VEH.MATCHED)};`)
  assert.match(cli(['verify', '--operator', 'Test Operator', '--accept-changed', 'yes'], { fail: true }), /\[scan\] 2 record\(s\) still to copy/)
  assert.match(cli(['apply', '--operator', 'Test Operator']), /scan\s+29\s+24\s+2\s+3/)
  assert.equal(opens(TOKEN_DVIR_NEW), `vehicle|${linkOf('industrial_fleet_vehicles', VEH.TRUCK)}|employee_number`)
  assert.equal(opens(TOKEN_DVIR), '', 'the replaced sticker')
  assert.equal(opens(TOKEN_DVIR_MATCHED), '', 'the one turned off')
  assert.deepEqual(stickerQrs(), before, 'the same QR codes, none added')

  // Its token rotated in 2.0, as qr/actions.ts does: the 1.0 sticker stops working, and no later copy brings it back.
  const rotated = linkOf('fleet_dvir_sticker', VEH.TRUCK)

  target(`update public.forge_qr_codes set token = left(md5(random()::text) || md5(random()::text), 48), legacy_token_hash = null where id = ${q(rotated)};
    insert into public.forge_creator_audit_log (organization_id, action, entity_type, entity_id) values (${q(ORG)}, 'qr.token_rotated', 'managed_qr_code', ${q(rotated)});`)
  assert.match(cli(['apply', '--operator', 'Test Operator']), /scan\s+29\s+26\s+0\s+3/)
  assert.equal(opens(TOKEN_DVIR_NEW), '', 'the sticker replaced in 2.0')
  assert.match(cli(['verify', '--operator', 'Test Operator', '--accept-changed', 'yes']), /Verified/)
}

const main = () => {
  if (URLS) assert.equal(source("select to_regclass('public.tenants') is not null"), 't', 'FORGE_1X_DATABASE_URL has no 1.0 tables')
  else if (!sourceDb.exists()) {
    console.log('Building the local 1.0 database (about a minute)...')
    sourceDb.build()
  }

  seedSource()
  seedSanitation()
  seedPrinting()
  seedCalendar()
  seedWorkersComp()
  seedAttachments()
  seedInspections()
  seedObservations()
  seedJsas()
  seedFleet()
  seedDrivers()
  seedDot()
  seedDocuments()
  seedAlerts()
  seedMessaging()
  seedHelpDesk()
  seedTasks()
  seedRecords()
  seedTarget()
  seedPrintingTarget()
  seedHelpDeskTarget()

  // inventory: a draft mapping to review
  cli(['inventory'])
  const mapPath = path.join(OUT, `${T}-map.json`)
  const draft = JSON.parse(fs.readFileSync(mapPath, 'utf8'))
  const northYard = one(`select id from locations where organization_id = ${q(ORG)} and name = 'North Yard'`)

  assert.equal(draft.sites[SITE_YARD], northYard, 'a site is matched to the 2.0 location with its name')
  assert.equal(draft.sites[SITE_MILL], null, 'a site with no match becomes a new location')
  assert.deepEqual(Object.keys(draft.oshaDivisions).sort(), ['Milling', 'Shipping'])
  assert.equal(draft.oshaDivisions.Milling, 'new', 'no 2.0 location or 1.0 site is named Milling')
  assert.deepEqual(draft.roles, { tenant_admin: 'company-administrator' })
  assert.equal(draft.scanUnplaced, 'wait', 'active stickers with no place in 2.0 wait for a decision')
  assert.equal(draft.scanEmployeeReturnToService, false, "2.0's rule unless the company keeps 1.0's")
  assert.deepEqual(draft.equipmentTypes, { Forklift: 'forklift', Press: 'machine' }, "1.0's equipment types, with a 2.0 type suggested for each")
  assert.match(cli(['inventory'], { fail: true }), /already exists/, "inventory won't overwrite a reviewed mapping")

  // The reviewer puts Milling's log on the Main Mill site and keeps Shipping as a new location. The press isn't a
  // machine 2.0's Machines program inspects: plain equipment.
  fs.writeFileSync(mapPath, JSON.stringify({ ...draft, oshaDivisions: { Milling: `site:${SITE_MILL}`, Shipping: 'new' }, equipmentTypes: { ...draft.equipmentTypes, Press: 'equipment' }, scanForms: { [QR_CHOSEN]: F_CHECK }, firebaseFiles: FIREBASE_FILES }, null, 2))

  // A mapping with a mistake is refused before anything is read into SQL.
  const badPath = path.join(OUT, 'bad-map.json')

  fs.writeFileSync(badPath, JSON.stringify({ ...draft, oshaDivisions: { Milling: 'new' }, roles: { tenant_admin: 'boss' } }))
  const bad = cli(['plan', '--map', badPath], { fail: true })

  assert.match(bad, /"Shipping" has OSHA cases or a Form 300A but no location/)
  assert.match(bad, /maps to "boss", which isn't a 2\.0 role/)
  fs.writeFileSync(badPath, JSON.stringify({ ...draft, oshaDivisions: { Milling: 'new', Shipping: 'new' }, equipmentTypes: { Press: 'presses' } }))
  assert.match(cli(['plan', '--map', badPath], { fail: true }), /equipmentTypes: "Press" maps to "presses"/)

  // plan writes nothing
  const before = one(`select count(*) from forge_personnel where organization_id = ${q(ORG)}`)
  const plan = cli(['plan'])

  assert.match(plan, /Nothing written/)
  assert.equal(one(`select count(*) from forge_personnel where organization_id = ${q(ORG)}`), before)
  assert.match(cli(['apply'], { fail: true }), /--operator is required/)
  assert.match(cli(['apply', '--operator', 'Test Operator'], { fail: true, env: { FORGE_2X_EVIDENCE_STORE: '' } }), /photo\(s\) kept inside 1\.0 records need uploading/, 'photos need somewhere to go')
  assert.equal(one(`select count(*) from forge_personnel where organization_id = ${q(ORG)}`), before, 'and nothing was copied')

  // rehearse runs every statement and keeps nothing: no records, no run
  assert.match(cli(['rehearse'], { env: { FORGE_2X_EVIDENCE_STORE: '' } }), /Rehearsal passed/)
  assert.equal(one(`select count(*) from forge_personnel where organization_id = ${q(ORG)}`), before, 'rehearse keeps nothing')
  assert.equal(one(`select count(*) from forge_legacy_migration_runs where organization_id = ${q(ORG)}`), '0', 'rehearse records no run')

  // apply
  const applied = cli(['apply', '--operator', 'Test Operator'])

  assert.match(applied, /Copied\. Run/)
  const [run] = rows(`select status || '|' || operator from forge_legacy_migration_runs where organization_id = ${q(ORG)} and mode = 'apply'`)

  assert.equal(run, 'succeeded|Test Operator')

  // structure
  const mill = linkOf('industrial_sites', SITE_MILL)

  assert.equal(one(`select name || '|' || code || '|' || city || '|' || is_active from locations where id = ${q(mill)}`), 'Main Mill|MM|Stuttgart|true', 'spaces collapsed, code and address kept')
  assert.equal(linkOf('industrial_sites', SITE_YARD), northYard, 'matched site linked to the existing location')
  assert.equal(one(`select count(*) from locations where organization_id = ${q(ORG)}`), '3', 'Main Mill, North Yard and Shipping (new, from the OSHA division)')
  assert.deepEqual(rows(`select name from divisions where organization_id = ${q(ORG)} order by name`), ['Milling', 'Office', 'Shipping'])
  assert.equal(one(`select d.name || '|' || l.name || '|' || v.name || '|' || d.is_active from forge_departments d join locations l on l.id = d.location_id join divisions v on v.id = d.division_id where d.id = ${q(linkOf('industrial_departments', DEPT_PACK))}`), 'Packing|Main Mill|Milling|true')
  assert.equal(one(`select is_active from forge_departments where id = ${q(linkOf('industrial_departments', DEPT_LOAD))}`), 'f', 'archived department copied inactive')

  // users: only the one who can sign in, linked to their Cognito identity, with the mapped role
  const dana = one(`select user_id from forge_identity_links where provider = 'cognito' and subject = ${q(SUBJECT)}`)

  assert.ok(dana, 'Cognito subject linked')
  // On Aurora the user is a row in the forge2_auth.users stand-in, which records the Cognito user it stands for.
  if (LAYOUT.name === 'aurora') assert.equal(one(`select cognito_sub || '|' || email from auth.users where id = ${q(dana)}`), `${SUBJECT}|dana@${DOMAIN}`)
  assert.equal(linkOf('users', U_ADMIN), dana)
  assert.equal(one(`select role || '|' || is_active from organization_memberships where organization_id = ${q(ORG)} and user_id = ${q(dana)}`), 'admin|true')
  assert.deepEqual(rows(`select r.role_key from forge_tenant_user_roles ur join forge_tenant_roles r on r.id = ur.role_id where ur.organization_id = ${q(ORG)} and ur.user_id = ${q(dana)}`), ['company-administrator'])
  assert.equal(one(`select count(*) from public.users where email in ('never@${DOMAIN}', 'gone@${DOMAIN}')`), '0', 'no login for a user who never signed in, or whose access was suspended')

  // personnel
  const pat = linkOf('industrial_personnel', P_PAT)
  const sam = linkOf('industrial_personnel', P_SAM)

  assert.equal(
    one(`select concat_ws('|', first_name, last_name, employment_status, employment_type, hire_date, auth_user_id = ${q(dana)}, supervisor_personnel_id = ${q(sam)}, is_company_driver, position_id is not null) from forge_personnel where id = ${q(pat)}`),
    'Pat|Lee|active|full_time|2019-04-01|t|t|t|t'
  )
  assert.equal(one(`select concat_ws('|', date_of_birth, sex, address_line1, postal_code) from forge_personnel_sensitive where personnel_id = ${q(pat)}`), '1988-02-03|male|9 Elm St|72160')
  assert.equal(one(`select concat_ws('|', priority, name, phone, relationship) from forge_personnel_emergency_contacts where personnel_id = ${q(pat)}`), '1|Chris Lee|555-0111|Spouse')
  const jo = linkOf('industrial_personnel', P_JO)

  assert.equal(one(`select concat_ws('|', first_name, last_name, employment_status, (select name from forge_departments where id = department_id), supervisor_personnel_id is null) from forge_personnel where id = ${q(jo)}`), 'Jo|Smith|terminated|Loading|t', '"Last, First" split; department found by name')
  assert.equal(
    one(`select count(employee_number) || '/' || count(*) from forge_personnel where id in (${q(pat)}, ${q(linkOf('industrial_personnel', P_CLASH))})`),
    '1/2',
    'EMP-0042 and 42 are the same number: one keeps it, the other is copied without it'
  )

  // incidents
  const app = linkOf('industrial_incidents', I_APP)

  assert.equal(
    one(`select concat_ws('|', incident_number, status, incident_type, severity, occurred_at at time zone 'UTC', location_id = ${q(mill)}, involves_injury, workers_comp_review_flag, osha_review_flag, closed_at is not null) from forge_incidents where id = ${q(app)}`),
    'INC-2025-000001|closed|injury|serious|2025-07-21 21:04:00|t|t|t|t|t',
    '16:04 in Chicago (CDT) is 21:04 UTC; numbered in the year it happened'
  )
  assert.deepEqual(
    rows(`select role || ':' || coalesce(notes, (select first_name from forge_personnel where id = personnel_id)) from forge_incident_people where incident_id = ${q(app)} order by role, notes`),
    ['injured:Pat', 'reporter:Sam Ortiz, Supervisor', 'witness:Ana Cruz', 'witness:Kim Diaz', 'witness:Lee Park']
  )
  assert.match(one(`select description from forge_incidents where id = ${q(app)}`), /Reached past the guard\.\n\nInjury type: Laceration/)

  const imported = linkOf('industrial_incidents', I_IMPORT)

  assert.equal(
    one(`select concat_ws('|', incident_number, status, incident_type, severity, occurred_at at time zone 'UTC', (select name from divisions where id = division_id), summary) from forge_incidents where id = ${q(imported)}`),
    'INC-2025-000002|approved|near_miss|minor|2025-07-21 21:16:00|Shipping|Jo Smith - 2025-07-21',
    'double-encoded payload read; 04:16 PM CDT is 21:16 UTC'
  )
  assert.equal(linkOf('industrial_incidents', I_ARCHIVED), '', 'archived incident not copied')
  assert.equal(one(`select incident_number || '|' || (occurred_at at time zone 'UTC') from forge_incidents where id = ${q(linkOf('industrial_incidents', I_NODATE))}`), 'INC-2025-000003|2025-09-05 14:00:00', 'no date: the date it was entered')
  const refusalForm = { ...REFUSAL_FORM, servicesOther: '', employeeDecisionOther: '', patientStatement: '' }

  assert.equal(
    one(`select concat_ws('|', incident_number, incident_type, severity) from forge_incidents where id = ${q(linkOf('industrial_incidents', I_REFUSAL))}`),
    'INC-2025-000004|medical_refusal|minor',
    "a 1.0 medical refusal is a Medical Refusal, not Other"
  )
  assert.deepEqual(
    JSON.parse(one(`select medical_refusal from forge_incidents where id = ${q(linkOf('industrial_incidents', I_REFUSAL))}`)),
    refusalForm,
    'its acknowledgment comes across, both signatures included; 1.0 had no patient statement'
  )
  assert.equal(one(`select next_value from forge_incident_sequences where organization_id = ${q(ORG)} and incident_year = 2025`), '5', 'new 2025 incidents continue after the copied ones')
  assert.equal(one(`select count(*) from forge_domain_event_outbox where organization_id = ${q(ORG)} and resource_type = 'incident'`), '0', 'old incidents raise no "submitted" events')

  // incident files: recorded as evidence on the incident, where 1.0 stored them
  assert.deepEqual(
    rows(`select concat_ws('|', file_name, storage_bucket, storage_path, content_type, size_bytes, evidence_type, coalesce((uploaded_by = ${q(dana)})::text, 'none'), uploaded_at at time zone 'UTC') from forge_record_evidence where resource_type = 'incident' and resource_id = ${q(app)} order by file_name`),
    [
      `photo.jpg|forge-1x-documents|tenants/${T}/incidents/${I_APP}/attachments/${D_PHOTO}-photo.jpg|image/jpeg|48213|photo|true|2025-07-22 09:00:00`,
      `statement.pdf|forge-1x-documents|tenants/${T}/incidents/${I_APP}/attachments/${D_PDF}-statement.pdf|application/pdf|9120|document|none|2025-07-22 09:00:00`
    ],
    "the uploader is kept when they have a 2.0 login; the file stays at 1.0's key"
  )
  assert.equal(linkOf('forge_documents', D_PHOTO), one(`select id from forge_record_evidence where resource_id = ${q(app)} and file_name = 'photo.jpg'`))
  assert.throws(
    () => target(`insert into forge_record_evidence (organization_id, resource_type, resource_id, file_name, storage_path, content_type, size_bytes) values (${q(ORG)}, 'incident', ${q(app)}, 'x.pdf', 'x/${RUN}', 'application/pdf', 10)`),
    /forge_record_evidence_uploaded_by_check/,
    'only a file from 1.0 may have no uploader'
  )

  // OSHA
  const days = linkOf('industrial_osha_cases', C_DAYS)

  assert.equal(
    one(`select concat_ws('|', case_number, location_id = ${q(mill)}, recordability, case_outcome, case_type, days_away, restricted_days, incident_id = ${q(app)}, personnel_id = ${q(pat)}, time_of_event, employee_sex, treated_in_er, status) from forge_osha_cases where id = ${q(days)}`),
    '2025-003|t|recordable|days_away|injury|180|0|t|t|16:04:00|male|t|open',
    'days capped at 180; the Milling log is on the Main Mill site'
  )
  assert.equal(one(`select case_number from forge_osha_cases where id = ${q(linkOf('industrial_osha_cases', C_DUPLICATE))}`), '2025-010', 'a repeated case number is renumbered after the highest on that log (the voided 2025-009)')
  const shipping = one(`select id from locations where organization_id = ${q(ORG)} and name = 'Shipping'`)

  assert.equal(
    one(`select concat_ws('|', case_number, location_id = ${q(shipping)}, recordability, is_privacy_case) from forge_osha_cases where id = ${q(linkOf('industrial_osha_cases', C_PRIVACY))}`),
    '2025-001|t|pending|f',
    'privacy case missing its outcome is copied as pending to finish'
  )
  assert.equal(one(`select employee_name from forge_osha_cases where id = ${q(linkOf('industrial_osha_cases', C_PRIVACY))}`), 'Privacy Case', "a pending case can't be flagged private in 2.0, so the name is withheld")
  assert.equal(
    one(`select concat_ws('|', location_id = ${q(shipping)}, incident_id = ${q(imported)}, injury_date) from forge_osha_cases where id = ${q(linkOf('industrial_osha_cases', C_IMPORTED))}`),
    't|t|2025-07-21',
    "a case pointing at the incident's Firebase id is linked, and takes the incident's division (Shipping)"
  )
  assert.equal(one(`select concat_ws('|', location_id = ${q(northYard)}, recordability, injury_date) from forge_osha_cases where id = ${q(linkOf('industrial_osha_cases', C_SITE))}`), 't|not_recordable|2025-11-12', 'no division: the case goes on its site')
  assert.equal(one(`select concat_ws('|', status, void_reason is not null) from forge_osha_cases where id = ${q(linkOf('industrial_osha_cases', C_ARCHIVED))}`), 'voided|t', 'archived case kept, voided')
  assert.equal(one(`select next_value from forge_osha_case_sequences where organization_id = ${q(ORG)} and location_id = ${q(mill)} and case_year = 2025`), '11', 'after the highest copied number')

  // Form 300A: Milling certified with 2.0's own totals; Shipping kept as a draft; the site's copy for the same year skipped.
  assert.equal(
    one(`select concat_ws('|', status, certifier_name, certification_date, total_hours_worked, naics_code, certified_days_away_cases, certified_other_cases, certified_days_away, certified_injuries) from forge_osha_establishment_years where organization_id = ${q(ORG)} and location_id = ${q(mill)} and year = 2025`),
    'certified|Dana Reyes|2026-01-15|81000.00|311212|1|1|180|2'
  )
  assert.equal(one(`select status from forge_osha_establishment_years where organization_id = ${q(ORG)} and location_id = ${q(shipping)} and year = 2025`), 'draft')

  const report = JSON.parse(fs.readFileSync(fs.readdirSync(OUT).filter(name => name.includes('-apply-') && name.endsWith('.json')).map(name => path.join(OUT, name))[0], 'utf8'))
  const notes = report.problems.map(item => item.message).join('\n')

  for (const expected of [/never signed in to 1\.0/, /access to this company is suspended/, /already used in 2\.0; copied without it/, /Supervisor "Nobody Known"/, /deleted \(archived\) in 1\.0/, /bad\.pdf.*malware scan flagged it/, /lost\.jpg.*no stored file with that id/, /payroll\.xlsx.*isn't an incident attachment/, /1 attachment\(s\) are listed in 1\.0 without a stored file/, /No date it happened/, /Photo "photo\.jpg" on industrial_corrective_actions .* bytes aren't a image\/jpeg image/, /on industrial_corrective_actions .* link to a file outside 1\.0/, /Status "WAITING" isn't a 2\.0 status/, /Priority "P1" isn't a 2\.0 severity/, /"9999" matches no person in 2\.0/, /Form "Blank" not copied: it has no fields/, /its form \(no-such-form\) isn't one of this company's 1\.0 forms/, /copied as pending/, /renumbered 2025-010/, /already has a summary for the year/, /Form 300A for Shipping 2025 was missing details/]) {
    assert.match(notes, expected)
  }

  checkDocuments(report)
  checkAlerts(report)
  checkMessaging(report)
  checkHelpDesk(report)
  checkTasks(report)
  checkRecords(report)
  checkAttachments(report)
  assert.deepEqual(report.counts.users, { source: 3, copied: 0, toCopy: 1, skipped: 2 })
  assert.deepEqual(report.counts.incidents, { source: 4, copied: 0, toCopy: 4, skipped: 1 })
  assert.deepEqual(report.counts.files, { source: 7, copied: 0, toCopy: 3, skipped: 4 })

  // disciplinary actions: on the person's file, points and end date set by 2.0, rescinded ones kept with their reason
  assert.deepEqual(report.counts.discipline, { source: 4, copied: 0, toCopy: 3, skipped: 1 })
  for (const expected of [/2\.0 has no "DEMOTION" action/, /category "HOUSEKEEPING" isn't one 2\.0 has; recorded as Other/, /Write-up "missing\.pdf" on disciplinary action .* 1\.0 has no stored file/]) assert.match(notes, expected)
  const discipline = sourceId =>
    one(`select concat_ws('|', personnel_id = ${q(linkOf('industrial_personnel', P_PAT))}, action_type, category, action_date, points, counts_until, status, issued_by_name, created_by is not null, rescinded_reason, rescinded_by is not null) from forge_personnel_disciplinary_actions where id = ${q(linkOf('industrial_personnel_disciplinary_actions', sourceId))}`)

  assert.equal(discipline(DA_WRITTEN), 't|written_warning|ppe|2025-03-10|10|2026-03-10|active|Dana Supervisor|t|f')
  assert.equal(discipline(DA_RESCINDED), 't|verbal_warning|attendance|2025-02-01|5|2026-02-01|rescinded|t|Shift change was not posted|t')
  assert.equal(discipline(DA_ODD), 'f|coaching|other|2024-02-29|2|2025-02-28|active|f|f', 'Feb 29 counts until Feb 28')
  assert.equal(
    one(`select concat_ws('|', file_name, storage_bucket, evidence_type, description, source_system) from forge_record_evidence where resource_type = 'disciplinary_action' and resource_id = ${q(linkOf('industrial_personnel_disciplinary_actions', DA_WRITTEN))}`),
    'writeup.pdf|forge-1x-documents|document|Write-up from Forge 1.0|forge_1x',
    'the write-up stays where 1.0 stored it'
  )

  // sanitation: placed by area or site, 1.0's numbers kept, photos as evidence on the record, records closed as in 1.0
  assert.deepEqual(report.counts.sanitation, { source: 26, copied: 0, toCopy: 22, skipped: 4 })
  for (const expected of [
    /Not copied: it has no site or zone that says where it is/,
    /Not copied: "Mystery Foam" isn't one product in 2\.0's chemical inventory/,
    /Not copied: it isn't on a cleaning task/,
    /Not copied: 1\.0 has it approved without the equipment and ignition checks/,
    /Its zone is at another 2\.0 location; it is copied without a zone/,
    /Its frequency "Every 10 days" isn't one 2\.0 has/,
    /2\.0 links corrective actions to findings/
  ])
    assert.match(notes, expected)
  // calendar: categories matched by name, events at their location in the company's time zone, reminders before the
  // event (moving with it), sent and cancelled ones kept, the people to remind as 2.0 users
  assert.deepEqual(report.counts.calendar, { source: 11, copied: 0, toCopy: 9, skipped: 2 })
  for (const expected of [
    /2\.0 already has a category "safety"; the 1\.0 category is matched to it/,
    /Its color "navy" isn't one 2\.0 reads/,
    /Not copied: "Old stuff" was archived in 1\.0/,
    /1 of the people it reminds weren't copied/,
    /Its event was cancelled in 1\.0; the reminder is copied cancelled/,
    /Not copied: nobody it reminds was copied/
  ])
    assert.match(notes, expected)
  const calLink = (table, sourceId) => linkOf(`industrial_${table}`, sourceId)
  const safety = one(`select id from forge_calendar_categories where organization_id = ${q(ORG)} and name = 'Safety'`)

  assert.equal(calLink('calendar_categories', CAL.CAT_SAFETY), safety)
  assert.equal(one(`select concat_ws('|', name, color, sort_order) from forge_calendar_categories where id = ${q(calLink('calendar_categories', CAL.CAT_AUDIT))}`), 'Audits|#696cff|90')
  assert.equal(one(`select count(*) from forge_calendar_categories where organization_id = ${q(ORG)}`), '9', "2.0's eight and Audits")
  const weekly = calLink('calendar_events', CAL.EV_WEEKLY)

  assert.equal(
    one(`select concat_ws('|', e.title, e.description, l.name, e.category_id = ${q(safety)}, e.repeat, e.starts_at at time zone 'UTC', e.all_day, e.archived_at is null, u.email) from forge_calendar_events e join locations l on l.id = e.location_id join auth.users u on u.id = e.created_by where e.id = ${q(weekly)}`),
    'Toolbox talk|Every Monday|Main Mill|t|weekly|2026-01-05 15:00:00|f|t|dana@' + DOMAIN
  )
  assert.equal(
    one(`select concat_ws('|', l.name, starts_at at time zone 'America/Chicago', ends_at at time zone 'America/Chicago', all_day) from forge_calendar_events e join locations l on l.id = e.location_id where e.id = ${q(calLink('calendar_events', CAL.EV_ALLDAY))}`),
    'North Yard|2026-03-03 00:00:00|2026-03-04 00:00:00|t',
    'all day runs midnight to midnight where the company is'
  )
  assert.equal(one(`select concat_ws('|', location_id is null, category_id is null, task_id = ${q(linkOf('industrial_tasks', CAL.TASK))}, archived_at at time zone 'UTC') from forge_calendar_events where id = ${q(calLink('calendar_events', CAL.EV_CANCELLED))}`), 't|t|t|2026-02-01 00:00:00')
  const beforeEvent = one(`select concat_ws('|', kind, offset_minutes, channel, status, title is null, cardinality(recipient_user_ids), next_at > now(), extract(isodow from occurrence_at at time zone 'America/Chicago'), (occurrence_at - next_at)::text) from forge_calendar_reminders where id = ${q(calLink('reminders', CAL.R_BEFORE))}`)

  assert.equal(beforeEvent, 'before|15|both|pending|t|1|t|1|00:15:00', 'the next Monday, 15 minutes before')
  assert.equal(one(`select concat_ws('|', kind, channel, status, sent_count, last_sent_at at time zone 'UTC') from forge_calendar_reminders where id = ${q(calLink('reminders', CAL.R_SENT))}`), 'at|email|sent|1|2026-03-02 15:01:00')
  assert.equal(one(`select concat_ws('|', status, cancelled_at is not null) from forge_calendar_reminders where id = ${q(calLink('reminders', CAL.R_CANCEL))}`), 'cancelled|t')
  assert.equal(
    one(`select concat_ws('|', r.kind, r.title, r.status, r.event_id is null, r.task_id is not null, u.email) from forge_calendar_reminders r join auth.users u on u.id = r.recipient_user_ids[1] where r.id = ${q(calLink('reminders', CAL.R_TASK))}`),
    'at|pending|t|t|dana@' + DOMAIN
  )

  // workers' comp: carriers matched by name, claims with their people, dates and numbers, one work status a day, days
  // and OSHA links that leave the log alone, visits, one note a week, and signed forms with their signature as a file.
  assert.deepEqual(report.counts.workers_comp, { source: 25, copied: 0, toCopy: 17, skipped: 8 }, 'five of them files')
  const wcNotes = report.problems.filter(item => item.module === 'workers_comp').map(item => item.message).join('\n')

  for (const expected of [
    /already a carrier "Acme Mutual" in 2\.0/,
    /1\.0 had 200 day\(s\) away and 10 restricted typed in; 2\.0 counts \d+ and 0 from its work status\.$/m,
    /same person and injury date, and 2\.0 keeps one; this one is copied archived/,
    /It had no number; it is WC-2025-0042/,
    /matched to the one person with that name/,
    /severity "Severe" isn't one 2\.0 has/,
    /2\.0 would put 3 away, 26 restricted and "days_away" on the OSHA log.*aren't linked and the log stays as it was/,
    /Marked OSHA recordable in 1\.0, but 2\.0 needs its incident/,
    /isn't linked to a person in 2\.0; the name is kept/,
    /carrier "New Mutual" wasn't in 1\.0's carrier list/,
    /copied as an off-work period/,
    /status "No Change" isn't a work status in 2\.0/,
    /gives way on those days/,
    /2 notes for the week of 2025-07-31 are one note/,
    /HIPAA Authorization PDF yet/
  ]) {
    assert.match(wcNotes, expected)
  }

  assert.doesNotMatch(JSON.stringify(report), /SECRET/, 'the report never repeats what a visit or form says')
  const wcLink = (table, key, target) => linkOf(`industrial_workers_comp_${table}`, WC[key], target)
  const wcCase = (key, columns) => one(`select concat_ws('|', ${columns}) from forge_wc_cases c where c.id = ${q(wcLink('cases', key))}`)

  assert.equal(wcLink('carriers', 'CAR_ACME'), one(`select id from forge_wc_carriers where organization_id = ${q(ORG)} and name = 'ACME Mutual'`))
  assert.equal(wcLink('carriers', 'CAR_ACME_AGAIN'), wcLink('carriers', 'CAR_ACME'), 'two 1.0 carriers of one name are one in 2.0')
  assert.equal(one(`select count(*) from forge_legacy_links where organization_id = ${q(ORG)} and target_table in ('forge_wc_carriers.merged', 'forge_wc_weekly_updates.merged')`), '2')
  assert.equal(one(`select concat_ws('|', contact_name, email, is_active) from forge_wc_carriers where id = ${q(wcLink('carriers', 'CAR_OLD'))}`), 'Rae Fox|rae@old.test|f')
  assert.equal(
    wcCase('PAT', `case_number, claim_number, employee_name, injury_date, reported_date, status, stage, severity, adjuster_name, body_parts, claim_notes, next_action_label, next_action_due, next_action_priority, osha_recordable, osha_case_type`),
    'CLM-88|CLM-88|Pat Lee|2025-07-21|2025-07-22|active|treatment|lost_time|Rae Fox|Left hand|Hand caught in conveyor|Call clinic|2025-08-01|high|t|injury'
  )
  assert.equal(
    wcCase('PAT', `personnel_id = ${q(pat)}, incident_id = ${q(linkOf('industrial_incidents', I_APP))}, location_id = ${q(mill)}, (select name from divisions d where d.id = c.division_id), carrier_id = ${q(wcLink('carriers', 'CAR_ACME'))}, osha_case_id = ${q(linkOf('industrial_osha_cases', C_DAYS))}, created_at at time zone 'UTC'`),
    't|t|t|Milling|t|t|2025-07-22 12:00:00',
    "linked to its OSHA case: 2.0's 180 days away are what the log has"
  )
  assert.equal(wcCase('PAT_AGAIN', `case_number, status, stage, is_self_pay, personnel_id = ${q(pat)}, location_id = ${q(mill)}`), 'WC-2025-0042|archived|closed|t|t|t')
  assert.equal(wcCase('SAM', `personnel_id = ${q(sam)}, status, severity is null, osha_recordable, osha_case_id is null`), 't|active|t|t|t')
  assert.equal(one(`select concat_ws('|', days_away, restricted_days, case_outcome) from forge_osha_cases where id = ${q(linkOf('industrial_osha_cases', C_DUPLICATE))}`), '0|0|other_recordable', "Sam's OSHA case is as 1.0 had it")
  assert.equal(wcCase('NOBODY', `case_number, claim_number is null, employee_name, personnel_id is null, location_id is null, osha_recordable, (select name from forge_wc_carriers r where r.id = c.carrier_id)`), 'WC-2025-0041|t|Taylor Brook|t|t|f|New Mutual')
  assert.equal(one(`select next_value from forge_wc_case_sequences where organization_id = ${q(ORG)} and case_year = 2025`), '43')

  const wcPeriods = key => rows(`select concat_ws('|', work_status, start_date, coalesce(end_date::text, 'open')) from forge_wc_work_status_periods where case_id = ${q(wcLink('cases', key))} order by start_date`)

  assert.deepEqual(wcPeriods('PAT'), ['off_work|2025-07-22|open'])
  assert.deepEqual(wcPeriods('SAM'), ['restricted|2025-10-03|2025-10-09', 'off_work|2025-10-10|2025-10-12', 'restricted|2025-10-13|2025-10-31'])
  assert.deepEqual(wcPeriods('NOBODY'), ['off_work|2025-09-02|2025-09-05'])
  assert.equal(
    one(`select concat_ws('|', status, stand_walk_hours, sit_hours, lifting_level, array_to_string(upper_extremity, ','), push_pull_limit_lbs, cardinality(lower_extremity), transitional_hours_per_day, replace(description, chr(10), ' / ')) from forge_wc_restrictions where id = ${q(wcLink('restrictions', 'RESTRICTION'))}`),
    'active|4-6|unlimited|light|no-vibratory,limit-push-pull|25|0|4|One-handed work / Injury: left, hand'
  )
  assert.equal(
    one(`select concat_ws('|', encounter_date, provider_name, provider_specialty, diagnosis, treatment, notes, created_by = ${q(dana)}) from forge_wc_medical_encounters where id = ${q(wcLink('medical_encounters', 'VISIT'))}`),
    '2025-07-22|Dr. Yu|Hand surgery|SECRETDIAGNOSIS|Splint|SECRETNOTE|t'
  )
  assert.equal(one(`select count(*) from forge_legacy_links where organization_id = ${q(ORG)} and source_table in ('industrial_workers_comp_medical_encounters', 'industrial_workers_comp_forms') and snapshot::text ~ 'SECRET|base64'`), '0', 'the links of visits and forms keep no medical content')
  assert.equal(wcLink('weekly_updates', 'WEEK'), wcLink('weekly_updates', 'WEEK_AGAIN'))
  assert.equal(one(`select concat_ws('|', week_of, replace(notes, chr(10), ' / ')) from forge_wc_weekly_updates where id = ${q(wcLink('weekly_updates', 'WEEK'))}`), '2025-07-31|On plan / Therapy booked')
  const ack = wcLink('forms', 'F_ACK')

  assert.equal(one(`select concat_ws('|', status, field_data->>'employee_name', signer_name, signed_at at time zone 'UTC', signed_by = ${q(dana)}) from forge_wc_case_forms where id = ${q(ack)}`), 'signed|Pat Lee|Pat Lee|2025-07-22 15:00:00|t')
  assert.deepEqual(rows(`select concat_ws('|', event_type, created_at at time zone 'UTC', detail->'recipients'->0->>'to') from forge_wc_case_form_events where case_form_id = ${q(ack)} order by id`), ['created|2025-07-22 15:00:00', 'signed|2025-07-22 15:00:00', 'emailed|2025-07-22 16:00:00|hr@mill.test'])
  const signatureFile = path.join(EVIDENCE, 'forge-wc-forms', ...one(`select signature_path from forge_wc_case_forms where id = ${q(ack)}`).split('/'))

  assert.equal(fs.readFileSync(signatureFile).toString('base64'), PNG, "the signature is in 2.0's forge-wc-forms storage")
  assert.equal(wcLink('forms', 'F_HIPAA'), '', "waits for the company's PDF")

  // inspections: templates (1.0's own, the shared one used, the company's copy matched by name), then the inspections,
  // numbered after 2.0's, with their checklist, a finding linked to the corrective action 1.0 opened, photos and the
  // signature as evidence, the asset and QR sticker, and nothing of the close-out token anywhere.
  assert.deepEqual(report.counts.inspections, { source: 9, copied: 0, toCopy: 6, skipped: 3 })
  const insNotes = report.problems.filter(item => item.module === 'inspections').map(item => item.message).join('\n')

  for (const expected of [/the template it has no questions/, /2\.0 already has an inspection template "Forklift daily"; the 1\.0 template is matched to it/, /Not copied: deleted in 1\.0/, /fleet vehicle inspection/, /Its inspector isn't in 2\.0/, /1\.0 kept no checklist for it/]) {
    assert.match(insNotes, expected)
  }

  assert.doesNotMatch(insNotes, /Demo walk|Shared unused/)
  const insLink = (key, targetTable = 'forge_inspections') => linkOf(key.startsWith('EHS') ? 'platform_ehs_audit_templates' : 'industrial_inspections', INS[key], targetTable)
  const insRow = (key, columns) => one(`select concat_ws('|', ${columns}) from forge_inspections i where i.id = ${q(insLink(key))}`)
  const weeklyWalk = insLink('TPL', 'forge_inspection_templates')

  assert.deepEqual(rows(`select concat_ws('|', item_key, section_label, prompt, response_type, array_to_string(finding_on, ',')) from forge_inspection_template_items where template_id = ${q(weeklyWalk)} order by sort_order`), ['guards|Equipment|Guards in place|yes_no_na|no', 'exits|General|Exits clear|yes_no_na|no'])
  assert.equal(insLink('EHS_OWN', 'forge_inspection_templates'), one(`select id from forge_inspection_templates where organization_id = ${q(ORG)} and name = 'Forklift Daily'`))
  assert.equal(one(`select name from forge_inspection_templates where id = ${q(insLink('EHS_USED', 'forge_inspection_templates'))}`), `Shared yard audit ${RUN}`)
  assert.equal(linkOf('platform_ehs_audit_templates', INS.EHS_UNUSED), '', "a shared template nobody used isn't copied")
  assert.equal(
    insRow('DONE', `inspection_number, status, result, inspection_date, template_id = ${q(weeklyWalk)}, template_name_snapshot, location_id = ${q(mill)}, (select name from divisions d where d.id = i.division_id), inspector_personnel_id = ${q(pat)}, asset_id = ${q(linkOf('industrial_equipment', EQ_LIFT))}, qr_code_id = ${q(linkOf('qr_links', QR_LOC))}, inspection_frequency, completed_at at time zone 'UTC', closed_at = completed_at, custom_data->>'signed_by_name', custom_data->>'responsible_name'`),
    'INSP-2025-000004|closed|fail|2025-08-04|t|Weekly walk|t|Milling|t|t|t|weekly|2025-08-04 16:00:00|t|Pat Lee|Sam Ortiz'
  )
  const insDone = insLink('DONE')

  assert.deepEqual(rows(`select concat_ws('|', item_key, section_label, response_value, coalesce(notes, '-')) from forge_inspection_items where inspection_id = ${q(insDone)} order by sort_order`), ['guards|Equipment|no|Tail pulley guard off', 'exits|General|yes|-', 'lights|General|na|-'])
  const insFinding = one(`select id from forge_inspection_findings where inspection_id = ${q(insDone)}`)

  assert.equal(one(`select concat_ws('|', f.title, f.description, f.status, i.item_key) from forge_inspection_findings f join forge_inspection_items i on i.id = f.inspection_item_id where f.id = ${q(insFinding)}`), 'Guards in place|Tail pulley guard off|closed|guards', 'closed, as its corrective action is')
  assert.equal(one(`select source_id from forge_corrective_actions where id = ${q(linkOf('industrial_corrective_actions', CA_INSPECTION))}`), insFinding)
  assert.equal(one(`select count(*) from forge_record_links where source_resource_type = 'inspection_finding' and source_resource_id = ${q(insFinding)} and target_resource_type = 'corrective_action' and relationship_type = 'generated_capa'`), '1')
  assert.deepEqual(
    rows(`select concat_ws('|', evidence_type, file_name, content_type, description) from forge_record_evidence where resource_type = 'inspection' and resource_id = ${q(insDone)} order by evidence_type`),
    ['photo|pulley.png|image/png|Photo from Forge 1.0: Guards in place', 'signature|signature|image/jpeg|Signature from Forge 1.0: Pat Lee']
  )
  const insPhoto = one(`select storage_path from forge_record_evidence where resource_type = 'inspection' and resource_id = ${q(insDone)} and evidence_type = 'photo'`)

  assert.equal(fs.readFileSync(path.join(EVIDENCE, 'forge-evidence', ...insPhoto.split('/'))).toString('base64'), PNG, 'the photo is in storage')
  assert.equal(one(`select count(*) from forge_legacy_links where organization_id = ${q(ORG)} and source_table = 'industrial_inspections' and snapshot::text ~ 'SECRETTOKEN|base64'`), '0', "the links keep no close-out token, photo or signature")
  assert.doesNotMatch(JSON.stringify(report), /SECRETTOKEN/)
  assert.equal(
    insRow('OPEN', `inspection_number, status, result is null, completed_at is null, template_id = ${q(insLink('EHS_USED', 'forge_inspection_templates'))}, inspector_personnel_id is null, custom_data->>'signed_by_name', custom_data->>'performed_by_name'`),
    'INSP-2025-000005|in_progress|t|t|t|t|Visiting Auditor|Visiting Auditor'
  )
  assert.equal(insRow('FIREBASE', `inspection_number, status, result, inspection_date, completed_at at time zone 'UTC', (select count(*) from forge_inspection_items t where t.inspection_id = i.id)`), 'INSP-2024-000001|closed|pass|2024-05-01|2024-05-02 03:30:00|0')
  assert.deepEqual(rows(`select concat_ws('|', inspection_year, next_value) from forge_inspection_sequences where organization_id = ${q(ORG)} order by inspection_year`), ['2024|2', '2025|6'])
  assert.equal(one(`select count(*) from forge_inspection_activity where inspection_id = ${q(insDone)} and activity_type = 'copied'`), '1')

  // observations and the risk register: numbered after 2.0's, with their type, category, band and follow-up; an
  // anonymous report names no one; photos and the signature are evidence; the risk register rows are risks.
  assert.deepEqual(report.counts.observations, { source: 9, copied: 0, toCopy: 7, skipped: 2 })
  const obsNotes = report.problems.filter(item => item.module === 'observations').map(item => item.message).join('\n')

  for (const expected of [/Not copied: deleted in 1\.0/, /1\.0's type "Concern" isn't one 2\.0 has; it is copied as unsafe/, /Its owner "Lee Gone" isn't matched to one person in 2\.0/]) assert.match(obsNotes, expected)
  assert.doesNotMatch(obsNotes, /Demo observation|Owner "Pat Lee"/)
  const obsRow = (key, columns, table = 'forge_observations') => one(`select concat_ws('|', ${columns}) from ${table} o where o.id = ${q(linkOf('industrial_observations', OBS[key]))}`)
  const coreMatrix = one(`select id from forge_risk_matrices where organization_id = ${q(ORG)} and is_default and is_active order by version desc limit 1`) || one(`select id from forge_risk_matrices where organization_id is null and is_active limit 1`)

  assert.equal(
    obsRow('CLOSED', `observation_number, status, observation_type, category_key, initial_risk_band_key, risk_matrix_id = ${q(coreMatrix)}, work_area, immediate_action, occurred_at at time zone 'UTC', closed_at at time zone 'UTC', location_id = ${q(mill)}, (select name from divisions d where d.id = o.division_id), reported_by_personnel_id = ${q(pat)}, reported_by_user_id = ${q(dana)}, assigned_to_personnel_id = ${q(sam)}, reporting_mode`),
    `OBS-2025-000004|closed|UNSAFE|ppe|high|t|Bagger 2|Stopped the job|2025-07-01 14:30:00|2025-07-03 14:00:00|t|Milling|t|t|t|named`
  )
  assert.equal(obsRow('CLOSED', 'closure_summary'), 'Root cause: PPE not used\nCorrective action: Gloves at the station\nEmployee coached: Yes\nCompleted by: Sam Ortiz\nCompleted: 2025-07-03')
  assert.deepEqual(JSON.parse(obsRow('CLOSED', 'custom_data::text')).people_observed, [{ name: 'Jo Smith', at_fault: true }, { name: 'Kim Diaz', at_fault: false }])
  assert.deepEqual(
    rows(`select concat_ws('|', evidence_type, file_name, description) from forge_record_evidence where resource_type = 'observation' and resource_id = ${q(linkOf('industrial_observations', OBS.CLOSED))} order by evidence_type, description`),
    ['photo|after.png|After photo from Forge 1.0', 'photo|bagger.png|Photo from Forge 1.0', 'signature|signature|Follow-up signature from Forge 1.0: Sam Ortiz']
  )
  assert.equal(
    obsRow('ANON', `observation_number, status, observation_type, category_key, initial_risk_band_key, reporting_mode, reported_by_user_id is null, reported_by_personnel_id is null, created_by is null, custom_data ? 'reported_by_name', (select r.auth_user_id = ${q(dana)} from forge_observation_reporters r where r.observation_id = o.id)`),
    'OBS-2025-000005|submitted|SAFE|positive_recognition|moderate|anonymous|t|t|t|f|t',
    "an anonymous report names no one; 2.0 keeps who sent it apart, as it does its own"
  )
  assert.equal(obsRow('OPEN', `observation_number, status, observation_type, category_key, initial_risk_band_key, custom_data->>'category_in_1x', assigned_to_personnel_id = ${q(sam)}, occurred_at at time zone 'UTC'`), 'OBS-2025-000006|action_required|UNSAFE|unsafe_condition|moderate|Ergonomics|t|2025-08-02 14:00:00')
  assert.equal(obsRow('FIREBASE', `observation_number, status, observation_type, title, occurred_at at time zone 'UTC'`), 'OBS-2024-000001|submitted|UNSAFE|Ladder left out|2024-11-05 16:00:00')
  assert.equal(obsRow('ARCHIVED', `observation_number, status, observation_type, archived_at at time zone 'UTC'`), 'OBS-2025-000003|closed|NEAR_MISS|2025-03-01 15:00:00')
  assert.equal(linkOf('industrial_observations', OBS.DEMO), '', "1.0's demo data isn't copied")
  assert.deepEqual(rows(`select concat_ws('|', observation_year, next_value) from forge_observation_sequences where organization_id = ${q(ORG)} order by observation_year`), ['2024|2', '2025|7'])
  assert.equal(
    obsRow('RISK_OPEN', `risk_number, status, title, description, owner_personnel_id = ${q(pat)}, location_id = ${q(mill)}, source_type, source_reference`, 'forge_risks'),
    'RISK-2025-000001|active|Silo entry|Silo entry|t|t|forge_1x|Risk register in Forge 1.0'
  )
  assert.equal(obsRow('RISK_CLOSED', `risk_number, status, description, owner_personnel_id is null, custom_data->>'owner_name', closed_at at time zone 'UTC'`, 'forge_risks'), 'RISK-2024-000001|closed|control: Weekly vacuum|t|Lee Gone|2024-05-01 12:00:00')
  assert.equal(one(`select count(*) from forge_legacy_links where organization_id = ${q(ORG)} and source_table = 'industrial_observations' and snapshot::text ~ 'SECRETOBSHASH|base64'`), '0', 'the links keep no follow-up link hash, photo or signature')

  // JSAs: drafts for review whatever 1.0 said, numbered after 2.0's, with steps, unscored hazards under a step to share
  // out, controls, PPE and the crew's sign-offs as a record (the drawn one as evidence), not 2.0 acknowledgments.
  assert.deepEqual(report.counts.jsas, { source: 4, copied: 0, toCopy: 3, skipped: 1 })
  const jsaNotes = report.problems.filter(item => item.module === 'jsas').map(item => item.message).join('\n')

  for (const expected of [/Not copied: deleted in 1\.0/, /didn't say which hazard each of its 2 control/, /Lee Gone signed it in 1\.0 but isn't in 2\.0/, /1\.0 kept no steps or hazards/]) assert.match(jsaNotes, expected)
  assert.doesNotMatch(jsaNotes, /Demo JSA|Pat Lee|Sam Ortiz/)
  const jsaOf = key => linkOf('industrial_jsas', JSA[key])
  const jsaRow = (key, columns) => one(`select concat_ws('|', ${columns}) from forge_jsas j where j.id = ${q(jsaOf(key))}`)
  const jsaList = (key, sql) => rows(sql.replaceAll('$JSA', q(jsaOf(key))))

  assert.equal(
    jsaRow('FULL', `jsa_number, status, version, source_type, title, task_name, work_area, location_id = ${q(mill)}, (select name from divisions d where d.id = j.division_id), risk_matrix_id is not null, archived_at is null, authorized_for_field_use is not true`),
    'JSA-2025-000003|draft|1|custom|Change the auger|Replace the auger flighting|Bin 4|t|Milling|t|t|t'
  )
  assert.deepEqual(jsaList('FULL', `select concat_ws('|', step_number, title, (select count(*) from forge_jsa_hazards h where h.step_id = s.id)) from forge_jsa_steps s where jsa_id = $JSA order by step_number`), [
    '1|Lock out the auger|0',
    '2|Remove the cover|0',
    '3|Hazards and controls from Forge 1.0 (move each to its step)|2'
  ])
  assert.deepEqual(jsaList('FULL', `select concat_ws('|', hazard_description, risk_score is null) from forge_jsa_hazards where jsa_id = $JSA order by sort_order`), ['Pinch points|t', 'Falling parts|t'])
  assert.deepEqual(
    jsaList('FULL', `select concat_ws('|', c.title, c.control_status, h.hazard_description, c.description is not null) from forge_jsa_controls c join forge_jsa_hazards h on h.id = c.hazard_id where c.jsa_id = $JSA order by c.sort_order`),
    ['LOTO|proposed|Pinch points|t', 'Two-person lift|proposed|Pinch points|t']
  )
  assert.deepEqual(jsaList('FULL', `select concat_ws('|', label, required) from forge_jsa_ppe_items where jsa_id = $JSA order by sort_order`), ['Gloves|t', 'Safety glasses|t'])
  assert.deepEqual(JSON.parse(jsaRow('FULL', 'custom_data::text')), {
    source: 'forge_1x',
    status_in_1x: 'ACKNOWLEDGED',
    location_in_1x: 'Bin 4',
    crew_sign_offs_1x: [
      { name: 'Pat Lee', at: '2025-06-02T13:00:00.000Z', signed: 'drawn' },
      { name: 'Sam Ortiz', at: '2025-06-02T13:05:00.000Z', signed: 'typed' },
      { name: 'Lee Gone', at: '2025-06-02T13:06:00.000Z', signed: 'typed' }
    ]
  })
  assert.deepEqual(jsaList('FULL', `select concat_ws('|', evidence_type, description) from forge_record_evidence where resource_type = 'jsa' and resource_id = $JSA`), ['signature|Crew sign-off in Forge 1.0: Pat Lee, 2025-06-02'])
  assert.equal(one(`select count(*) from forge_jsa_acknowledgments where jsa_id = ${q(jsaOf('FULL'))}`), '0', '1.0 sign-offs are a record, not 2.0 acknowledgments of an approved revision')
  assert.equal(one(`select count(*) from forge_jsa_activity where jsa_id = ${q(jsaOf('FULL'))} and activity_type = 'copied'`), '1')
  assert.equal(jsaRow('ONE', `jsa_number, status, archived_at at time zone 'UTC', (select string_agg(title, ',') from forge_jsa_steps s where s.jsa_id = j.id), (select string_agg(coalesce(description, '-'), ',') from forge_jsa_controls c where c.jsa_id = j.id)`), 'JSA-2024-000001|draft|2024-05-01 15:00:00|Hazards and controls from Forge 1.0 (move each to its step)|-')
  assert.equal(jsaRow('BARE', `jsa_number, status, (select string_agg(hazard_description, ',') from forge_jsa_hazards h where h.jsa_id = j.id)`), 'JSA-2025-000004|draft|Hazards not listed in Forge 1.0 (1.0 listed only controls)')
  assert.equal(jsaOf('DEMO'), '', "1.0's demo data isn't copied")
  assert.deepEqual(rows(`select concat_ws('|', jsa_year, next_value) from forge_jsa_sequences where organization_id = ${q(ORG)} order by jsa_year`), ['2024|2', '2025|5'])
  assert.equal(one(`select count(*) from forge_legacy_links where organization_id = ${q(ORG)} and source_table = 'industrial_jsas' and snapshot::text ~ 'base64'`), '0', 'the links keep no drawn signature')

  // fleet: vehicles numbered after 2.0's, the truck with its driver, insurance, meters replayed, status from its scan,
  // maintenance, documents in forge-fleet storage, its 1.0 inspection in its activity and its QR on it; the VIN 2.0 has
  // is that vehicle; a unit number 2.0 uses isn't repeated.
  // DOT: Pat's two 1.0 rows are one open DQF, the newer row's values over the older's.
  assert.deepEqual(report.counts.dot, { source: 11, copied: 0, toCopy: 8, skipped: 3 }, 'DQFs 5/4/1, other records 6/4/2')
  const dqf = linkOf('industrial_dot_compliance_records', DOT.PAT_SHEET, 'forge_dot_driver_files')

  assert.equal(linkOf('industrial_dot_compliance_records', DOT.PAT, 'forge_dot_driver_files.merged'), dqf)
  assert.equal(
    one(`select concat_ws('|', file_number ~ '^DQF-00000[1-3]$', personnel_id = ${q(linkOf('industrial_personnel', P_PAT))}, license_class, license_number, license_state, license_expires_on, driver_restrictions, medical_certificate_expires_on, registry_verified, mvr_completed_on, mvr_expires_on, archived_at is null, created_at at time zone 'UTC') from forge_dot_driver_files where id = ${q(dqf)}`),
    't|t|cdl|DL-SECRET-1|AR|2028-03-01|Diabetic|2027-06-30|t|2025-02-01|2026-02-01|t|2024-01-01 12:00:00'
  )
  assert.match(one(`select replace(notes, E'\\n', ' / ') from forge_dot_driver_files where id = ${q(dqf)}`), /^Night driver.*Forge 1\.0 file DRV-2024-0012\..*Pre-Employment Drug Screen Completed in Forge 1\.0: requested from lab/)
  assert.deepEqual(rows(`select concat_ws('|', document_type, coalesce(placed_on::text, '-'), coalesce(on_file, '-'), text_values) from forge_dot_dqf_documents where driver_file_id = ${q(dqf)} order by document_type`), [
    'application|2019-04-01|-|{}',
    'dqf_review|2025-04-10|-|{"notes": "All good", "evaluator": "Sam Ortiz"}',
    'pre_employment_drug_completed|-|yes|{}',
    'registry_verification|-|yes|{"examiner_registration_number": "MEREG-5"}',
    'road_test|2019-04-03|-|{"driver_signature": "Pat Lee"}'
  ])
  // Its files: 1.0's stored ones read in place (the MVR report is on the roster as well), one from inside the record
  // uploaded; the GIF and the one 1.0 lost are noted.
  const dqfFiles = rows(`select concat_ws('|', slot, storage_bucket, file_name, content_type, storage_path) from forge_dot_files where driver_file_id = ${q(dqf)} order by slot`)

  assert.deepEqual(dqfFiles.map(row => row.split('|').slice(0, 4).join('|')), ['license|forge-1x-documents|license.pdf|application/pdf', 'medical_certificate|forge-1x-documents|mec.pdf|application/pdf', 'mvr|forge-1x-documents|mvr-2025.pdf|application/pdf', 'road_test|forge-dot|road.png|image/png'])
  assert.equal(one(`select count(*) from forge_dot_files where organization_id = ${q(ORG)} and storage_path = ${q(`tenants/${T}/fleet/mvr-report/${P_PAT}/mvr-2025.pdf`)}`), '2', 'one stored MVR on the roster and on the DQF')
  assert.deepEqual(
    rows(`select concat_ws('|', slot, storage_bucket, file_name, content_type, byte_size, storage_path) from forge_dot_files where driver_file_id = ${q(linkOf('industrial_dot_compliance_records', DOT.SAM, 'forge_dot_driver_files'))}`),
    [`medical_certificate|forge-1x-documents|mec.jpg|image/jpeg|2048|${firebaseKey('mec.jpg')}`],
    'a Firebase link opens the file 1.0 imported, once though two links name it'
  )
  assert.ok(fs.existsSync(path.join(EVIDENCE, 'forge-dot', ...dqfFiles[3].split('|')[4].split('/'))), 'the road test is uploaded')
  // Kim's stays archived for 1.0's reason; Sam is found by employee number, with or without EMP-, and is a DOT driver now.
  assert.equal(one(`select concat_ws('|', license_class, archived_reason, archived_at at time zone 'UTC') from forge_dot_driver_files where id = ${q(linkOf('industrial_dot_compliance_records', DOT.KIM, 'forge_dot_driver_files'))}`), 'non_cdl|personnel_inactive|2025-01-10 12:00:00')
  assert.equal(one(`select concat_ws('|', p.id = ${q(linkOf('industrial_personnel', P_SAM))}, p.is_dot_driver, f.archived_at is null) from forge_dot_driver_files f join forge_personnel p on p.id = f.personnel_id where f.id = ${q(linkOf('industrial_dot_compliance_records', DOT.SAM, 'forge_dot_driver_files'))}`), 't|t|t')
  assert.equal(one(`select next_value from forge_dot_sequences where organization_id = ${q(ORG)} and kind = 'dqf'`), '4')
  // The other records, with 1.0's dates; private details typed on one are left out.
  assert.deepEqual(
    rows(`select concat_ws('|', record_number, category, title, coalesce(record_date::text, '-'), coalesce(due_on::text, '-'), status, coalesce(closed_at at time zone 'UTC', 'epoch'), replace(coalesce(description, '-'), E'\\n', ' / ')) from forge_dot_records where organization_id = ${q(ORG)} order by record_number`),
    [
      'DOT-000001|drug_alcohol|Consortium report|2025-02-02|-|closed|2025-02-05 13:00:00|Person in Forge 1.0: Outside Driver / Annual summary / Unit number: T-4',
      'DOT-000002|other|Trailer check|-|-|open|1970-01-01 00:00:00|-',
      'DOT-000003|accident|Backed into dock|2025-03-03|-|open|1970-01-01 00:00:00|Added in Forge 1.0 from the incident "Backed into dock". The details are on the incident.',
      'DOT-000004|roadside_inspection|Roadside inspection|2025-05-01|-|closed|2025-05-01 13:00:00|Not a DVIR'
    ]
  )
  const dotNotes = report.problems.filter(item => item.module === 'dot').map(item => item.message)

  for (const expected of [/2 open records for this person/, /Pre-Employment Drug Screen Completed has text instead of a date/, /"image\/gif" files/, /no longer has the file itself/, /of Lee Gone not copied: it isn't linked to a person/, /due date \(2025-01-01\) is before/, /1 DOT record\(s\) 1\.0 made from its company drivers/, /1 DOT record\(s\) 1\.0 made from its fleet vehicles/, /license, birth date or medical details/]) {
    assert.equal(dotNotes.filter(message => expected.test(message)).length, 1, `${expected} in:\n${dotNotes.join('\n')}`)
  }
  // Neither the notes nor what the links keep say a license number, a birth date, or what a drug screen or medical says.
  assert.doesNotMatch(dotNotes.join('\n'), /DL-SECRET|OLD-NUMBER|requested from lab|Diabetic|1980-02-03/)
  assert.equal(
    one(`select count(*) from forge_legacy_links where organization_id = ${q(ORG)} and target_table ~ '^forge_dot_(driver_files|records|files\\.dqf)' and snapshot::text ~ '(DL-SECRET|OLD-NUMBER|requested from lab|Diabetic|1980-02-03|Broken wrist|base64|2028-03-01)'`),
    '0'
  )
  // The settings 1.0 hard-codes for Producers: over 2.0's defaults (the fleet module already made the row), not over a choice.
  const { producersDotSettingsSql, PRODUCERS_HIDDEN_DOT_DOCUMENTS } = require('./forge1xMap.ts')
  const producersSettings = before =>
    target(`begin; ${before} ${producersDotSettingsSql(ORG)} select concat_ws('|', cardinality(hidden_document_types), dot_drivers_are_company_drivers, insurer_name) from forge_dot_settings where organization_id = ${q(ORG)}; rollback;`)

  assert.equal(producersSettings(''), `${3 + PRODUCERS_HIDDEN_DOT_DOCUMENTS.length}|t|Acme Mutual`)
  assert.equal(producersSettings(`update public.forge_dot_settings set hidden_document_types = array['application'] where organization_id = ${q(ORG)};`), '1|t|Acme Mutual')

  assert.deepEqual(report.counts.fleet, { source: 12, copied: 0, toCopy: 9, skipped: 3 }, 'vehicles 5/4/1, drivers 2/2/0, DVIRs 5/3/2')
  const fleetNotes = report.problems.filter(item => item.module === 'fleet').map(item => item.message).join('\n')

  for (const expected of [/deleted \(archived\) in 1\.0/, /2\.0 already has VEH-000007 with VIN 1FTFW1E50NFA00001/, /2\.0 already has unit number T-9/, /plate state "Texas"/, /maintenance type "WASH"/, /Document "Old policy" not copied: 1\.0 kept only a reference/, /Maintenance "Entered twice" not copied: deleted in 1\.0/, /1 mileage reading\(s\) from 1\.0 not copied/]) {
    assert.match(fleetNotes, expected)
  }
  assert.doesNotMatch(fleetNotes, /DEMO-1/)
  const truck = linkOf('industrial_fleet_vehicles', VEH.TRUCK)
  const vehicleRow = (key, columns) => one(`select concat_ws('|', ${columns}) from forge_fleet_vehicles v where v.id = ${q(linkOf('industrial_fleet_vehicles', VEH[key]))}`)

  assert.equal(
    vehicleRow('TRUCK', `vehicle_number, unit_number, vehicle_type, vin, status, out_of_service_reason, location_id = ${q(mill)}, assigned_driver_personnel_id = ${q(pat)}, mileage, mileage_updated_at at time zone 'UTC', engine_hours, insurance_status, insurance_company, insurance_expires_on, county_assessment_notes, dot_regulated, source_system`),
    'VEH-000009|T-4|dump_truck|1M2AX04C7KM012345|out_of_service|Brakes|t|t|120500|2025-06-01 12:00:00|300.0|insured|Acme Mutual|2026-01-01|Assessed: $12,000|t|forge_1x'
  )
  assert.match(vehicleRow('TRUCK', 'notes'), /From Forge 1\.0:\nLocation: North yard/)
  assert.deepEqual(rows(`select concat_ws('|', meter, value::int, is_correction, source, recorded_at at time zone 'UTC') from forge_fleet_meter_readings where vehicle_id = ${q(truck)} order by meter desc, recorded_at`), [
    'mileage|118000|f|import|2025-01-10 12:00:00',
    'mileage|119000|f|import|2025-03-01 12:00:00',
    'mileage|117500|t|import|2025-04-01 12:00:00',
    'mileage|120500|f|import|2025-06-01 12:00:00',
    'engine_hours|300|f|import|2025-06-01 12:00:00'
  ])
  assert.deepEqual(rows(`select concat_ws('|', action, coalesce((select first_name from forge_personnel p where p.id = h.personnel_id), '-'), effective_at at time zone 'UTC', notes) from forge_fleet_assignment_history h where vehicle_id = ${q(truck)} order by effective_at, action desc`), [
    'assign|Sam|2025-01-01 12:00:00',
    'unassign|Sam|2025-02-01 12:00:00',
    'assign|Pat|2025-02-01 13:00:00|Day shift'
  ])
  assert.deepEqual(rows(`select concat_ws('|', from_status, to_status, replace(reason, E'\n', ' / '), source, actor_name, qr_code_id is not null, changed_at at time zone 'UTC') from forge_fleet_status_history where vehicle_id = ${q(truck)}`), ['active|out_of_service|Brakes / Soft pedal|qr_scan|Sam Ortiz|t|2025-08-07 12:00:00'], "one change, from the scan (the payload's copy of it isn't added)")
  assert.equal(one(`select concat_ws('|', target_type, target_id = ${q(truck)}) from forge_qr_codes where id = ${q(linkOf('qr_links', QR_TRUCK))}`), 'vehicle|t')
  assert.deepEqual(rows(`select concat_ws('|', maintenance_number, maintenance_type, status, coalesce(completed_on::text, '-'), coalesce(due_on::text, '-'), coalesce(cost_cents::text, '-'), (select vehicle_number from forge_fleet_vehicles v where v.id = m.vehicle_id)) from forge_fleet_maintenance m where organization_id = ${q(ORG)} order by maintenance_number`), [
    'FM-2024-000001|tires|completed|2024-06-01|-|60000|VEH-000007',
    'FM-2025-000001|pm|completed|2025-03-01|-|8999|VEH-000009',
    'FM-2025-000002|other|open|-|2025-09-01|-|VEH-000009'
  ])
  const fleetDocs = rows(`select concat_ws('|', document_type, title, file_name, content_type, storage_path) from forge_fleet_documents where vehicle_id = ${q(truck)} order by document_type`)

  assert.deepEqual(fleetDocs.map(row => row.split('|').slice(0, 4).join('|')), ['registration|Registration 2025|reg.png|image/png', 'title|Title|title.pdf|application/pdf'])
  for (const row of fleetDocs) assert.ok(fs.existsSync(path.join(EVIDENCE, 'forge-fleet', ...row.split('|')[4].split('/'))), `uploaded: ${row}`)
  assert.deepEqual(rows(`select concat_ws('|', activity_type, replace(message, E'\n', ' / ')) from forge_fleet_activity where vehicle_id = ${q(truck)} order by created_at`), [
    'copied|Copied from Forge 1.0.',
    'inspection_1x|Inspection in Forge 1.0: Truck 4 pre-trip (open) / Walkaround / Defect reported: Mirror cracked'
  ])
  assert.equal(one(`select concat_ws('|', v.vehicle_number, v.make, v.mileage, l.target_table) from forge_fleet_vehicles v join forge_legacy_links l on l.target_id = v.id and l.source_table = 'industrial_fleet_vehicles' where l.source_id = ${q(VEH.MATCHED)}`), 'VEH-000007|Made in 2.0|51000|forge_fleet_vehicles.merged', "2.0's own vehicle keeps its details and gets 1.0's newer reading")
  assert.equal(vehicleRow('UNIT', `vehicle_number, unit_number is null, status, vehicle_type, notes`), 'VEH-000010|t|inactive|bob_truck|From Forge 1.0:\nDriver: Lee Gone')
  assert.equal(vehicleRow('SOLD', `vehicle_number, status, vehicle_type, license_state is null, disposition_date`), 'VEH-000011|sold|trailer|t|2025-04-15')
  assert.equal(linkOf('industrial_fleet_vehicles', VEH.DEMO), '', "1.0's demo data isn't copied")
  assert.deepEqual(rows(`select concat_ws('|', kind, year, next_value) from forge_fleet_sequences where organization_id = ${q(ORG)} and kind <> 'dvir' order by kind, year`), ['maintenance|2024|2', 'maintenance|2025|3', 'vehicle|0|12'])
  assert.equal(one(`select count(*) from forge_legacy_links where organization_id = ${q(ORG)} and source_table like 'industrial_fleet%' and (snapshot::text ~ 'base64' or ${[TOKEN_DVIR, sha256(TOKEN_DVIR)].map(secret => `position(${q(secret)} in snapshot::text) > 0`).join(' or ')})`), '0', 'the links keep no DVIR sticker token or document file')

  // company drivers: Pat on 2.0's roster with her MVR dates, sample and audit, her MVR report read where 1.0 stored it and
  // her license front uploaded; the license back (only a web address) noted; the removed driver stays removed; the
  // insurer copied; links keep no license number, birth date or file.
  for (const expected of [/License back "back\.jpg" of company driver Pat Lee not copied: 1\.0 kept only a web address/, /status "ACTIVE"|emails when a driver is removed/]) assert.match(fleetNotes, expected)
  assert.doesNotMatch(fleetNotes, /Demo Driver/)
  const roster = linkOf('industrial_fleet_drivers', DRV.PAT)

  assert.equal(
    one(`select concat_ws('|', driver_name, personnel_id = ${q(pat)}, employee_number, license_state, status, last_mvr_on, mvr_consent_on, insurance_effective_on, sample_year, notes, date_of_birth) from forge_dot_company_drivers where id = ${q(roster)}`),
    'Pat Lee|t|E-7|TX|on_insurance|2025-02-01|2025-01-15|2024-02-01|2025|Day shift|1980-02-03'
  )
  assert.deepEqual(rows(`select concat_ws('|', kind, occurred_on, note) from forge_dot_mvr_events where company_driver_id = ${q(roster)}`), ['sample_completed|2024-03-05|MVR sample 2024 completed in Forge 1.0 by Sam Ortiz. Clean'])
  const driverFiles = rows(`select concat_ws('|', slot, storage_bucket, file_name, content_type, storage_path) from forge_dot_files where company_driver_id = ${q(roster)} order by slot`)

  assert.deepEqual(driverFiles.map(row => row.split('|').slice(0, 4).join('|')), ['license|forge-dot|drivers-license-front.png|image/png', 'mvr_report|forge-1x-documents|mvr-2025.pdf|application/pdf'])
  assert.equal(driverFiles[1].split('|')[4], `tenants/${T}/fleet/mvr-report/${P_PAT}/mvr-2025.pdf`)
  assert.ok(fs.existsSync(path.join(EVIDENCE, 'forge-dot', ...driverFiles[0].split('|')[4].split('/'))), 'the license front is uploaded')
  assert.equal(one(`select concat_ws('|', driver_name, personnel_id is null, status) from forge_dot_company_drivers where id = ${q(linkOf('industrial_fleet_drivers', DRV.GONE))}`), 'Lee Gone|t|removed')
  // Links to 1.0's old Firebase storage: the file its import stored, when the mapping file lists it; the others noted.
  assert.deepEqual(
    rows(`select concat_ws('|', slot, storage_bucket, file_name, content_type, byte_size, storage_path) from forge_dot_files where company_driver_id = ${q(linkOf('industrial_fleet_drivers', DRV.GONE))}`),
    [`mvr_consent|forge-1x-documents|consent 1.pdf|application/pdf|2048|${firebaseKey('consent 1.pdf')}`]
  )
  for (const expected of [/unlisted\.pdf" of company driver Lee Gone not copied: 1\.0 kept only a web address/, /deleted\.pdf" of company driver Lee Gone not copied: deleted in 1\.0/, /notes\.gif" of company driver Lee Gone not copied: 2\.0 doesn't keep "image\/gif"/, /License front .* of company driver Lee Gone is the license copy on the driver's qualification file/]) assert.match(fleetNotes, expected)
  assert.equal(one(`select concat_ws('|', insurer_name, insurer_email) from forge_dot_settings where organization_id = ${q(ORG)}`), 'Acme Mutual|mvr@acme.invalid')
  assert.equal(one(`select count(*) from forge_legacy_links where organization_id = ${q(ORG)} and (source_table = 'industrial_fleet_drivers' or source_table = 'inline_driver_files') and snapshot::text ~ 'DL-SECRET|1980-02-03|base64|example\\.invalid'`), '0', 'the links keep no license number, birth date or license image')

  // DVIRs: numbered by year on the truck (found by id or truck number) and the trailer, 1.0's answers and signatures
  // kept, defects with their follow-up; the one from an inspection, the one on a truck 2.0 hasn't and a non-DVIR aren't.
  assert.match(fleetNotes, /Pre-trip DVIR T-77 of 2025-08-01 not copied: its vehicle \(T-77\) isn't copied/)
  assert.equal(linkOf('industrial_dot_compliance_records', DVIR.FROM_INSPECTION), '')
  assert.equal(linkOf('industrial_dot_compliance_records', DVIR.NOT_DVIR, 'forge_fleet_dvirs'), '')
  assert.deepEqual(
    rows(`select concat_ws('|', d.dvir_number, v.vehicle_number, d.trip_type, d.inspection_date, d.status, d.condition_satisfactory, d.driver_name, coalesce(d.driver_signature->>'image' = ${q(SIG_JPG)}, false), coalesce(d.mechanic_action, '-'), coalesce(d.mechanic_name, '-'), d.reviewed_at is not null, d.submitted_via, jsonb_array_length(d.items))
      from forge_fleet_dvirs d join forge_fleet_vehicles v on v.id = d.vehicle_id where d.organization_id = ${q(ORG)} order by d.dvir_number`),
    [
      'DVIR-2024-000001|VEH-000011|pre_trip|2024-12-01|open|f|Sam Ortiz|f|-|-|f|import|1',
      'DVIR-2025-000001|VEH-000009|post_trip|2025-07-01|closed|f|Sam Ortiz|t|corrected|Max Wrench|t|import|3',
      'DVIR-2025-000002|VEH-000009|pre_trip|2025-08-06|open|f|Pat Lee|t|-|-|f|import|3'
    ]
  )
  assert.deepEqual(
    rows(`select concat_ws('|', d.dvir_number, f.item_id, f.section, f.notes, f.status) from forge_fleet_dvir_defects f join forge_fleet_dvirs d on d.id = f.dvir_id where f.organization_id = ${q(ORG)} order by d.dvir_number`),
    ['DVIR-2024-000001|doors|trailer|Latch broken|open', 'DVIR-2025-000001|mirrors|truck|Cracked|corrected', 'DVIR-2025-000002|mirrors|truck|Cracked|open']
  )
  assert.deepEqual(rows(`select concat_ws('|', kind, year, next_value) from forge_fleet_sequences where organization_id = ${q(ORG)} and kind = 'dvir' order by year`), ['dvir|2024|2', 'dvir|2025|3'])
  assert.equal(one(`select count(*) from forge_legacy_links where organization_id = ${q(ORG)} and source_table = 'industrial_dot_compliance_records' and snapshot::text ~ 'base64'`), '0', 'the links keep no drawn signature')
  assert.equal(calLink('reminders', CAL.R_NOBODY), '')

  const sanLink = (table, sourceId) => linkOf(`industrial_sanitation_${table}`, sourceId)
  const legArea = sanLink('locations', SAN.A_LEG)
  const inspection = sanLink('inspections', SAN.IN_DONE)

  assert.equal(one(`select concat_ws('|', l.name, array_to_string(p.facility_types, ','), p.dust_threshold_in, p.dust_unit) from forge_sanitation_profiles p join locations l on l.id = p.location_id where p.organization_id = ${q(ORG)}`), 'Main Mill|Grain Elevator,Pet food|0.1250|in')
  assert.equal(one(`select concat_ws('|', z.code, l.name) from forge_sanitation_zones z join locations l on l.id = z.location_id where z.id = ${q(sanLink('zones', SAN.Z_CO))}`), 'CO|Main Mill', 'a company-wide 1.0 zone goes where its areas are')
  assert.equal(one(`select concat_ws('|', name, area_type, building, floor_area, is_priority, zone_id = ${q(sanLink('zones', SAN.Z_CO))}) from forge_sanitation_areas where id = ${q(legArea)}`), 'Leg 1|bin_silo|Mill|Head house|t|t')
  assert.equal(one(`select zone_id is null from forge_sanitation_areas where id = ${q(sanLink('locations', SAN.A_DOCK))}`), 't')
  assert.equal(one(`select concat_ws('|', category, version, sections->0->'questions'->0->>'riskLevel') from forge_sanitation_templates where id = ${q(sanLink('templates', SAN.TPL))}`), 'preop|3|critical')
  assert.equal(
    one(`select concat_ws('|', inspection_number, status, compliance_status, score_percent, failed_count, is_preop, template_id = ${q(sanLink('templates', SAN.TPL))}, area_id = ${q(legArea)}, signature->>'kind', signature->>'name', jsonb_array_length(sections)) from forge_sanitation_inspections where id = ${q(inspection)}`),
    'SAN-2025-000005|completed|production_hold|0.0|1|t|t|t|drawn|Dana Reyes|2',
    'scored as 2.0 scores (a failed pre-op holds production); the retired question kept in its own section'
  )
  const dustQuestion = one(`select k from forge_sanitation_inspections, jsonb_object_keys(responses) k where id = ${q(inspection)} and responses->k->>'answer' = 'fail'`)

  assert.match(dustQuestion, /^[a-z0-9][a-z0-9_-]*$/)
  assert.equal(one(`select jsonb_array_length(responses->${q(dustQuestion)}->'photos') from forge_sanitation_inspections where id = ${q(inspection)}`), '2')
  assert.deepEqual(
    rows(`select concat_ws('|', e.storage_bucket, e.description, 'x' || substr(p, 1, 3)) from forge_sanitation_inspections i, jsonb_array_elements_text(i.responses->${q(dustQuestion)}->'photos') p join forge_record_evidence e on e.id = substr(p, 4)::uuid where i.id = ${q(inspection)} and e.resource_type = 'sanitation_inspection' and e.resource_id = i.id order by e.storage_bucket`),
    ['forge-1x-documents|Inspection photo from Forge 1.0|x1x:', 'forge-evidence|Inspection photo from Forge 1.0|x1x:'],
    'photos listed as 1x:<evidence id>: the uploaded one and the one 1.0 stored'
  )
  assert.equal(one(`select count(*) from forge_record_evidence where resource_type = 'sanitation_inspection' and resource_id = ${q(inspection)} and storage_bucket = 'forge-1x-documents' and storage_path = ${q(SAN_PHOTO_KEY())}`), '1')
  assert.equal(one(`select concat_ws('|', status, template_id is null, jsonb_array_length(sections), l.name) from forge_sanitation_inspections i join locations l on l.id = i.location_id where i.id = ${q(sanLink('inspections', SAN.IN_OPEN))}`), 'in_progress|t|1|North Yard')

  const dustFinding = sanLink('findings', SAN.F_DUST)

  assert.equal(
    one(`select concat_ws('|', d.measurement_number, d.depth_in, d.exceeds, d.inspection_id = ${q(inspection)}, d.finding_id = ${q(dustFinding)}) from forge_sanitation_dust d where d.id = ${q(sanLink('dust_measurements', SAN.DUST))}`),
    'DUST-2025-000003|0.1575|t|t|t'
  )
  assert.equal(
    one(`select concat_ws('|', finding_number, severity, status, is_recurring, capa_id = ${q(linkOf('industrial_corrective_actions', CA_INSPECTION))}, dust_id is not null, array_to_string(regulation_refs, ',')) from forge_sanitation_findings where id = ${q(dustFinding)}`),
    'FND-2025-000007|critical|open|t|t|t|OSHA 1910.272(j)(2)'
  )
  assert.equal(one(`select concat_ws('|', status, close_note) from forge_sanitation_findings where id = ${q(sanLink('findings', SAN.F_YARD))}`), 'closed|Closed in Forge 1.0.')
  assert.equal(one(`select concat_ws('|', c.purpose, c.food_contact_approved, cardinality(c.restricted_area_ids), k.product_name) from forge_sanitation_chemicals c join forge_chemicals k on k.id = c.chemical_id where c.id = ${q(sanLink('chemicals', SAN.CH_QUAT))}`), 'sanitizer|t|1|Quat Sanitizer')
  assert.equal(
    one(`select concat_ws('|', frequency, verification_method, array_to_string(ppe, ','), cardinality(chemical_ids), assigned_personnel_id = ${q(pat)}, food_contact) from forge_sanitation_schedules where id = ${q(sanLink('master_schedule', SAN.MS))}`),
    'monthly|atp|Gloves,Respirator|1|t|t'
  )
  assert.equal(one(`select concat_ws('|', task_number, status, signature->>'name', schedule_id is not null, completed_by is not null) from forge_sanitation_tasks where id = ${q(sanLink('cleaning_tasks', SAN.T_DONE))}`), 'CLN-2025-000004|verified|Dana Reyes|t|t')
  assert.equal(one(`select concat_ws('|', status, area_id is null) from forge_sanitation_tasks where id = ${q(sanLink('cleaning_tasks', SAN.T_OPEN))}`), 'scheduled|f', "a task without an area takes its schedule's")
  assert.equal(one(`select concat_ws('|', method, result, atp_rlu) from forge_sanitation_verifications where id = ${q(sanLink('verifications', SAN.V_TASK))}`), 'atp|pass|40')
  const spill = sanLink('spills', SAN.SPILL)

  assert.equal(one(`select concat_ws('|', spill_number, status, exact_location, close_note, cardinality(photos), photos[1] like '1x:%') from forge_sanitation_spills where id = ${q(spill)}`), 'SPILL-2025-000001|closed|Mill - Bay 2|Closed in Forge 1.0.|1|t')
  assert.equal(one(`select storage_bucket from forge_record_evidence where resource_type = 'sanitation_spill' and resource_id = ${q(spill)}`), 'forge-evidence', 'a data URL photo is uploaded')
  assert.equal(one(`select concat_ws('|', device_number, device_type, target_pest, placement, service_frequency) from forge_sanitation_pest_devices where id = ${q(sanLink('pest_devices', SAN.PD))}`), 'PD-0001|bait_station|rodent|Warehouse - North wall|weekly')
  assert.equal(one(`select concat_ws('|', activity_level, pest_category, number_observed, droppings, device_id is not null) from forge_sanitation_pest_checks where id = ${q(sanLink('pest_findings', SAN.PC))}`), 'moderate|other|2|t|t')
  assert.equal(one(`select concat_ws('|', sample_number, sample_type, status, result) from forge_sanitation_samples where id = ${q(sanLink('environmental_samples', SAN.EM))}`), 'EM-2025-000002|atp|failed|450 RLU')
  assert.equal(one(`select concat_ws('|', request_number, status, decided_by is not null) from forge_sanitation_air_requests where id = ${q(sanLink('compressed_air_requests', SAN.AIR))}`), 'CAIR-2025-000001|approved|t')
  assert.equal(one(`select concat_ws('|', concern_type, status, finding_id = ${q(sanLink('findings', SAN.F_YARD))}, concern_number like 'CON-%') from forge_sanitation_concerns where id = ${q(sanLink('concern_reports', SAN.CON))}`), 'pest|converted|t|t')
  assert.deepEqual(
    rows(`select kind || ':' || year || ':' || last_value from forge_sanitation_counters where organization_id = ${q(ORG)} and kind in ('SAN', 'FND', 'DUST', 'CLN') order by kind`),
    ['CLN:2025:5', 'DUST:2025:3', 'FND:2025:8', 'SAN:2025:6'],
    "2.0's numbering moves past the copied numbers"
  )
  // printing: media and templates as 1.0 had them, bridges still paired, printers offline until reported, routing,
  // supplies at 1.0's level, and history that 2.0 never prints
  assert.deepEqual(report.counts.printing, { source: 23, copied: 0, toCopy: 19, skipped: 4 })
  for (const expected of [
    /Not copied: its size \(40 × 2 in\)/,
    /2\.0 already has media named "Asset Label 2x1"; that one is kept/,
    /Its code ASSET TAG has characters 2\.0 doesn't take in a code; it is ASSET-TAG\./,
    /Its code LOTO-TAG is already used in 2\.0; it is LOTO-TAG-1X-/,
    /Version 1 was published in 1\.0; 2\.0 keeps one published version and one draft, so it is archived/,
    /1 of its fields aren't kept/,
    /Not copied: it never finished pairing in 1\.0/,
    /Not copied: its bridge isn't in 2\.0/,
    /Its 1\.0 print settings aren't kept \(2\.0 has no place for them\): darkness/,
    /It was round robin in 1\.0/,
    /1 of its printers aren't in 2\.0/,
    /It applied to a 1\.0 department/,
    /Not copied: the printer or group it sends labels to isn't in 2\.0/,
    /1 of the people it alerts aren't 2\.0 users/,
    /1 print job\(s\) were queued in 1\.0, not finished: they are copied as expired/
  ])
    assert.match(notes, expected)
  const mediaA = linkOf('industrial_printer_media_profiles', PR.M_A)

  assert.equal(one(`select concat_ws('|', name, part_number, width_in, height_in, orientation) from forge_label_media_profiles where id = ${q(mediaA)}`), '1.0 Tag 3x1|B-427|3.000|1.000|landscape')
  assert.equal(linkOf('industrial_printer_media_profiles', PR.M_DUP), one(`select id from forge_label_media_profiles where organization_id = ${q(ORG)} and name = 'Asset Label 2x1'`), "2.0's media of that name")
  // Two 1.0 rows for one 2.0 record: the second is linked as merged (a real company's rehearsal failed on two media).
  assert.equal(linkOf('industrial_printer_media_profiles', PR.M_DUP2, 'forge_label_media_profiles.merged'), linkOf('industrial_printer_media_profiles', PR.M_DUP, 'forge_label_media_profiles'))
  assert.equal(linkOf('industrial_printers', PR.P_BT2, 'forge_printers.merged'), linkOf('industrial_printers', PR.P_BT, 'forge_printers'))
  const assetTag = linkOf('industrial_label_templates', PR.TPL_A)

  assert.equal(one(`select concat_ws('|', code, name, category, description, enabled) from forge_label_templates where id = ${q(assetTag)}`), 'ASSET-TAG|Asset tag|Equipment|Tag for equipment|t')
  assert.deepEqual(
    rows(`select concat_ws('|', version, status, published_at is not null, jsonb_array_length(fields), layout->>'kind', width_in, dpi) from forge_label_template_versions where template_id = ${q(assetTag)} order by version`),
    ['1|archived|t|0|ELEMENTS|3.000|300', '2|published|t|1|ELEMENTS|3.000|300', '3|draft|f|0|ELEMENTS|3.000|300'],
    'one published version and one draft, as 2.0 keeps them'
  )
  assert.equal(one(`select layout->'elements'->0->>'fieldKey' || '|' || (fields->0->>'key') from forge_label_template_versions where id = ${q(linkOf('industrial_label_template_versions', PR.V2))}`), 'assetTag|assetTag', 'the layout 1.0 kept as JSON text, and its field rows')
  assert.match(one(`select code from forge_label_templates where id = ${q(linkOf('industrial_label_templates', PR.TPL_B))}`), /^LOTO-TAG-1X-[0-9A-F]{6}$/)
  const bridge = linkOf('industrial_printer_bridges', PR.BR_OK)

  assert.equal(
    one(`select concat_ws('|', name, device_id, status, enabled, access_token_hash = ${q(sha256(BRIDGE_TOKEN))}, location_id = ${q(mill)}, created_by = ${q(dana)}) from forge_printer_bridges where id = ${q(bridge)}`),
    `Mill office PC|DEVICE-MILL-${RUN}|OFFLINE|t|t|t|t`,
    'still paired: the token 1.0 gave the bridge still matches'
  )
  const spool = linkOf('industrial_printers', PR.P_SPOOL)
  const bluetooth = linkOf('industrial_printers', PR.P_BT)

  assert.equal(
    one(`select concat_ws('|', bridge_id = ${q(bridge)}, device_identifier, dpi, media_profile_id = ${q(mediaA)}, fallback_printer_id = ${q(bluetooth)}, is_default, enabled, online, ready, location_id = ${q(mill)}) from forge_printers where id = ${q(spool)}`),
    't|BRADY-I4311|300|t|t|t|t|f|f|t',
    "the profile's DPI, media and fallback printer; offline until its bridge reports it"
  )
  assert.equal(one(`select concat_ws('|', bridge_id is null, transport_type, bluetooth_saved_id, location_id = ${q(northYard)}) from forge_printers where id = ${q(bluetooth)}`), `t|BRADY_WEB_BLUETOOTH|bt-${RUN}|t`)
  assert.equal(linkOf('industrial_printer_profiles', PR.PROFILE), spool, "the printer profile is the printer's")
  const group = linkOf('industrial_printer_groups', PR.G1)

  assert.deepEqual(rows(`select printer_id from forge_printer_group_members where group_id = ${q(group)} order by position`), [spool, bluetooth], 'the primary first')
  assert.equal(one(`select concat_ws('|', location_id = ${q(mill)}, source_module, printer_id = ${q(spool)}, priority, created_by = ${q(dana)}) from forge_print_routing_rules where id = ${q(linkOf('industrial_print_routing_rules', PR.R_SITE))}`), 't|equipment|t|10|t')
  assert.equal(
    one(`select concat_ws('|', d.name, r.group_id = ${q(group)}, r.location_id is null) from forge_print_routing_rules r join divisions d on d.id = r.division_id where r.id = ${q(linkOf('industrial_print_routing_rules', PR.R_DEPT))}`),
    'Milling|t|t',
    "a department's rule applies to its division"
  )
  assert.equal(
    one(`select concat_ws('|', printer_id = ${q(spool)}, all_printers, estimated_remaining, units_consumed, alert_level, alert_user_ids = array[${q(dana)}]::uuid[]) from forge_print_supplies where id = ${q(linkOf('industrial_print_supplies', PR.S_LABELS))}`),
    't|f|40|460|LOW|t'
  )
  assert.equal(one(`select concat_ws('|', printer_id is null, all_printers, supply_type) from forge_print_supplies where id = ${q(linkOf('industrial_print_supplies', PR.S_RIBBON))}`), 't|t|RIBBON', '1.0 counted it against every printer')
  const batch = linkOf('industrial_print_batches', PR.B1)

  assert.equal(
    one(`select concat_ws('|', name, total_jobs, completed_jobs, failed_jobs, status, finished_at = '2025-06-01 12:05+00', printer_id = ${q(spool)}, source_module, stop_on_fail) from forge_print_batches where id = ${q(batch)}`),
    'Press tags|2|1|1|PARTIAL|t|t|equipment|f'
  )
  const printed = linkOf('industrial_print_jobs', PR.J1)

  assert.equal(
    one(
      `select concat_ws('|', status, label_name, batch_id = ${q(batch)}, batch_index, template_version_id = ${q(linkOf('industrial_label_template_versions', PR.V2))}, source_module, source_record_id is not distinct from ${q(linkOf('industrial_equipment', EQ_PRESS, 'forge_assets'))}, legacy_artifact_key, artifact_sha256 = ${q('c'.repeat(64))}, requested_by = ${q(dana)}, location_id = ${q(mill)}, completed_at = '2025-06-01 12:01+00') from forge_print_jobs where id = ${q(printed)}`
    ),
    `COMPLETED|Asset tag|t|1|t|equipment|t|${PRINT_KEY()}|t|t|t|t`,
    "printed in 1.0: its label stays where 1.0 stored it"
  )
  assert.deepEqual(rows(`select concat_ws('|', event, source) from forge_print_job_events where job_id = ${q(printed)} order by created_at`), ['job.created|user', 'job.completed|bridge'])
  assert.equal(one(`select concat_ws('|', status, error_code, batch_index) from forge_print_jobs where id = ${q(linkOf('industrial_print_jobs', PR.J2))}`), 'FAILED|MEDIA_OUT|2')
  assert.equal(
    one(`select concat_ws('|', status, error_code, copies, width_in, height_in, dpi, batch_id is null, expires_at = '2025-06-03 12:00+00') from forge_print_jobs where id = ${q(linkOf('industrial_print_jobs', PR.J3))}`),
    'EXPIRED|NOT_FINISHED_IN_1X|2|2.000|4.000|203|t|t',
    "queued in 1.0: never printed by 2.0; its size is its template version's"
  )
  assert.equal(one(`select concat_ws('|', reprint_of_id = ${q(printed)}, reprint_reason) from forge_print_jobs where id = ${q(linkOf('industrial_print_jobs', PR.J4))}`), 't|Tag was torn')

  assert.deepEqual(report.counts.corrective_actions, { source: 4, copied: 0, toCopy: 4, skipped: 1 })

  // corrective actions: numbered in the order raised, around the number 2.0 already used
  const capa = (sourceId, columns) => one(`select concat_ws('|', ${columns}) from forge_corrective_actions where id = ${q(linkOf('industrial_corrective_actions', sourceId))}`)
  const milling = one(`select id from divisions where organization_id = ${q(ORG)} and name = 'Milling'`)

  assert.equal(
    capa(CA_INSPECTION, `action_number, status, severity, source_type, source_reference, location_id = ${q(mill)}, division_id = ${q(milling)}, assigned_personnel_id = ${q(pat)}, assigned_user_id = ${q(dana)}, due_at = '2025-08-15T23:59:00Z', closed_at = '2025-08-10T15:00:00Z', action_plan`),
    `CA-000001|closed|moderate|inspection_finding|INSP-2025-000004 / Guards in place|t|t|t|t|t|t|Fit a guard`,
    'inspection CAPA: closed as completed in 1.0, owner and their login, place from the site and department, and the finding of the copied inspection it came from'
  )
  assert.match(capa(CA_INSPECTION, 'closure_notes'), /Completed in Forge 1\.0 by Close-out link[\s\S]*Guard fitted/)
  assert.equal(capa(CA_MANUAL, 'action_number, status, severity, source_type, assigned_personnel_id is null'), 'CA-000003|open|high|manual|t', 'ACTIVE is open; CA-000002 was taken')
  assert.match(capa(CA_MANUAL, 'description'), /Owner in 1\.0: Jo Who/)
  assert.equal(capa(CA_QR, `action_number, severity, source_type, assigned_personnel_id is null, location_id = ${q(northYard)}`), 'CA-000004|moderate|other|t|t', "a QR report's person is the reporter, not an owner")
  assert.match(capa(CA_QR, 'description'), /Reported by: Sam Ortiz \(immediate hazard\)/)
  assert.equal(capa(CA_ODD, 'action_number, status, source_type, source_reference'), 'CA-000005|open|other|auditFinding in 1.0')
  assert.equal(linkOf('industrial_corrective_actions', CA_ARCHIVED), '', 'deleted in 1.0: not copied')
  assert.equal(one(`select next_value from forge_corrective_action_sequences where organization_id = ${q(ORG)}`), '6', "2.0's next new CAPA follows the copies")
  assert.equal(one(`select count(*) from forge_corrective_action_activity where organization_id = ${q(ORG)} and message like 'Copied from Forge 1.0%'`), '4')

  // forms: published as version 1, at the site's location; the one imported earlier is linked, not copied again
  assert.deepEqual(report.counts.forms, { source: 8, copied: 1, toCopy: 7, skipped: 2 })
  const form = (sourceId, columns) => one(`select concat_ws('|', ${columns}) from forge_form_templates where id = ${q(linkOf('industrial_form_definitions', sourceId))}`)
  const submission = (sourceId, columns) => one(`select concat_ws('|', ${columns}) from forge_form_submissions where id = ${q(linkOf('industrial_form_submissions', sourceId))}`)

  assert.equal(form(F_CHECK, `title, status, category, current_version, location_id = ${q(mill)}, source_system`), 'Guarding check|active|Safety|1|t|forge_1x')
  assert.equal(
    one(`select string_agg(f->>'id' || ':' || (f->>'type'), ',' order by ord) from forge_form_template_versions v, jsonb_array_elements(v.schema->'fields') with ordinality as x(f, ord) where v.template_id = ${q(linkOf('industrial_form_definitions', F_CHECK))} and v.version = 1`),
    'employee:employee_number,guards:yesno,supervisor-sig:signature,photos:photo',
    "1.0's field types and ids as 2.0 has them"
  )
  assert.equal(form(F_FIREBASE, 'title, current_version'), 'Toolbox talk|1', 'fields read from the Firebase payload')
  assert.equal(linkOf('industrial_form_definitions', F_EMPTY), '', 'a form with no fields is not copied')
  assert.equal(linkOf('industrial_form_definitions', F_IMPORTED), IMPORTED_TEMPLATE, 'the form imported earlier is the copy')
  assert.equal(one(`select count(*) from forge_form_templates where organization_id = ${q(ORG)}`), '3')

  // submissions: numbered by year in the order submitted, around FRM-2025-000002; who it's about; signatures waiting
  assert.equal(
    submission(S_SIGN, `submission_number, status, subject_personnel_id = ${q(sam)}, location_id = ${q(mill)}, answers->>'employee', coalesce(jsonb_array_length(answers->'photos'), 0)`),
    'FRM-2025-000003|pending_signature|t|t|EMP-0007|1',
    'found by employee number (EMP-0007 is Sam, number 7); the inline photo is now evidence, its id the answer'
  )
  assert.match(submission(S_SIGN, 'answers::text'), /Missing on line 2/)
  assert.equal(submission(S_PERSON, `submission_number, status, subject_personnel_id = ${q(pat)}, title`), 'FRM-2025-000001|submitted|t|Guarding check', "1.0's own person link, spelled personnel_id")
  assert.equal(submission(S_FIREBASE, `submission_number, answers->>'q1', template_id = ${q(linkOf('industrial_form_definitions', F_FIREBASE))}`), 'FRM-2025-000004|Ladders|t', 'Firebase submission found by its Firestore form id')
  assert.equal(submission(S_DRAFT, 'submission_number, status, submitted_at is null, subject_personnel_id is null'), 'FRM-2024-000001|draft|t|t')
  assert.equal(submission(S_ON_IMPORTED, `submission_number, template_version_id = ${q(IMPORTED_VERSION)}, answers->>'ack'`), 'FRM-2025-000005|t|true', 'pinned to the version 2.0 already has')
  assert.equal(linkOf('industrial_form_submissions', S_ORPHAN), '', 'no form to file it under')
  assert.equal(one(`select next_value from forge_form_submission_sequences where organization_id = ${q(ORG)} and submission_year = 2025`), '6')

  // safety supplies: catalog, rooms, vendor, stock, lots, units, PPE, the history and the work around it
  assert.deepEqual(report.counts.supplies, { source: 41, copied: 0, toCopy: 37, skipped: 4 })
  for (const expected of [/"Truck 9" has no site in 1\.0/, /maximum was below the minimum/, /tracked both lots and serial numbers/, /Lot lot-a appears twice/, /1 reservation entry in 1\.0's stock history/, /A line on count CNT-000007 is left out: it was counted in another supply room/, /kit KIT-000003 is in no supply room/, /1 audit entry about requests or transfers aren't copied/, /1 audit entry about records that weren't copied/, /1 recall record\(s\) in 1\.0 aren't copied/]) {
    assert.ok(report.problems.some(item => expected.test(item.message)), `expected a supplies note matching ${expected}`)
  }

  const supply = (table, sourceTable, sourceId, columns) => one(`select concat_ws('|', ${columns}) from ${table} where id = ${q(linkOf(sourceTable, sourceId, table))}`)

  assert.equal(
    supply('forge_supply_items', 'industrial_supply_items', IT_GLOVES, `item_number, unit_of_measure, min_quantity, max_quantity is null, standards, (select code from forge_supply_categories c where c.id = category_id), primary_supply_location_id = ${q(linkOf('industrial_supply_locations', R_MAIN))}`),
    'SSI-000003|PR|5.0000|t|ANSI A4|PPE|t',
    'gloves: system category, maximum dropped, main room'
  )
  assert.equal(supply('forge_supply_items', 'industrial_supply_items', IT_EAR, `inventory_type, lot_tracking, expiration_tracking, (select is_system from forge_supply_categories c where c.id = category_id)`), 'lot_controlled|t|t|f', 'custom category added')
  assert.equal(supply('forge_supply_items', 'industrial_supply_items', IT_BOTH, 'inventory_type, serial_tracking, lot_tracking'), 'serialized|t|f', 'serial numbers win over lots')
  assert.equal(supply('forge_supply_items', 'industrial_supply_items', IT_HARNESS, 'inspection_interval_days'), '180')
  assert.equal(supply('forge_supply_locations', 'industrial_supply_locations', R_MAIN, `code, kind, location_id = ${q(linkOf('industrial_sites', SITE_MILL))}`), 'MAIN|supply_room|t')
  assert.equal(linkOf('industrial_supply_locations', R_NOSITE), '', 'no site: not copied')
  assert.equal(supply('forge_supply_vendors', 'industrial_supply_vendors', V_ACME, 'vendor_number, address_line1, address_line2, contact_name, status'), 'VEN-000001|1 Main St|Suite 4, Little Rock AR|Kim|active')
  assert.equal(
    one(`select concat_ws('|', on_hand, reserved, reorder_point, average_cost) from forge_supply_stock where item_id = ${q(linkOf('industrial_supply_items', IT_GLOVES))}`),
    '38.0000|2.0000|10.0000|2.5000',
    "stock as 1.0 holds it, with the 2 held for Pat's open request"
  )
  assert.equal(supply('forge_supply_lots', 'industrial_supply_lots', LOT_A, 'lot_number, quantity, expires_on, status'), 'LOT-A|105.0000|2027-01-01|current', 'the repeated lot is added to the first')
  assert.equal(linkOf('industrial_supply_lots', LOT_A2), linkOf('industrial_supply_lots', LOT_A, 'forge_supply_lots'))
  assert.equal(supply('forge_supply_serials', 'industrial_supply_serials', U_H1, 'asset_number, status, next_inspection_on'), 'FAS-000002|available|2026-03-01')
  assert.equal(supply('forge_supply_serials', 'industrial_supply_serials', U_H2, `status, condition, assigned_personnel_id = ${q(pat)}, location_id = ${q(mill)}`), 'assigned|fair|t|t', "with Pat, at Pat's site")
  assert.equal(supply('forge_supply_assignments', 'industrial_supply_employee_assignments', A_GLOVES, `status, replacement_due_on, location_id = ${q(mill)}, variant_id is not null`), 'assigned|2025-12-01|t|t')
  assert.equal(supply('forge_supply_assignments', 'industrial_supply_employee_assignments', A_LOST, 'status, return_condition, return_disposition, returned_at is not null'), 'returned|lost|lost|t', "1.0's LOST is a return as lost")
  assert.equal(
    supply('forge_supply_movements', 'industrial_supply_transactions', X_ISSUE, `kind, quantity, on_hand_before, on_hand_after, personnel_id = ${q(pat)}, department_id is not null, performed_by is not null, created_at = '2025-05-02 14:00+00'`),
    'issue|-2.0000|40.0000|38.0000|t|t|t|t'
  )
  const issue = linkOf('industrial_supply_transactions', X_ISSUE, 'forge_supply_issues')

  assert.equal(
    supply('forge_supply_issues', 'industrial_supply_transactions', X_ISSUE, `issue_number ~ '^ISS-\\d{6}$', recipient_name, signature_data_url, signed_at = '2025-05-02 14:00+00', personnel_id = ${q(pat)}, issued_at = '2025-05-02 14:00+00'`),
    't|Pat L.|data:image/png;base64,iVBORw0KGgo=|t|t|t',
    'the signed issue, with its signature'
  )
  assert.equal(one(`select issue_id = ${q(issue)} from forge_supply_movements where id = ${q(linkOf('industrial_supply_transactions', X_ISSUE, 'forge_supply_movements'))}`), 't', 'its movement points at it')
  const side = linkOf('industrial_supply_locations', R_SIDE)
  const main = linkOf('industrial_supply_locations', R_MAIN)

  assert.equal(supply('forge_supply_transfers', 'industrial_supply_transfers', TF_1, `transfer_number, from_supply_location_id = ${q(main)}, to_supply_location_id = ${q(side)}, note, transferred_by is not null`), 'TRF-000003|t|t|Stock the cabinet|t')
  assert.equal(
    one(`select string_agg(kind, ',' order by created_at) from forge_supply_movements where transfer_id = ${q(linkOf('industrial_supply_transfers', TF_1))}`),
    'transfer_out,transfer_in',
    'both sides of the transfer point at it'
  )
  const po = linkOf('industrial_supply_purchase_orders', PO_1)

  assert.equal(supply('forge_supply_purchase_orders', 'industrial_supply_purchase_orders', PO_1, `po_number, status, total, supply_location_id = ${q(main)}, order_date`), 'PO-000004|partially_received|140.00|t|2025-04-20')
  assert.equal(one(`select concat_ws('|', line_number, quantity_ordered, quantity_received, unit_cost, line_total) from forge_supply_purchase_order_lines where purchase_order_id = ${q(po)}`), '1|50.0000|40.0000|2.5000|125.00')
  assert.equal(
    supply('forge_supply_receipts', 'industrial_supply_receipts', RC_1, `receipt_number, purchase_order_id = ${q(po)}, received_on, note, (select concat_ws(':', quantity, unit_cost) from forge_supply_receipt_lines l where l.receipt_id = forge_supply_receipts.id)`),
    'RCT-000002|t|2025-05-01|Short 10|40.0000:2.5000',
    'the receipt takes its line from the RECEIVE written with it'
  )
  assert.equal(one(`select receipt_id = ${q(linkOf('industrial_supply_receipts', RC_1))} from forge_supply_movements where id = ${q(linkOf('industrial_supply_transactions', X_RECEIVE))}`), 't')
  const count = linkOf('industrial_supply_counts', CN_1)

  assert.equal(supply('forge_supply_counts', 'industrial_supply_counts', CN_1, `count_number, count_type, blind, status, supply_location_id = ${q(main)}, submitted_at is not null`), 'CNT-000007|cycle|t|submitted|t|t', 'waiting for approval in 1.0: submitted')
  assert.equal(one(`select string_agg(concat_ws(':', line_number, expected, counted, variance, adjusted), ',') from forge_supply_count_lines where count_id = ${q(count)}`), '1:38.0000:37.0000:-1.0000:f', 'the line in the side cabinet is left out')
  assert.equal(one(`select count_id = ${q(count)} from forge_supply_movements where id = ${q(linkOf('industrial_supply_transactions', X_COUNT_ADJ))}`), 't')
  const request = linkOf('industrial_supply_requests', RQ_1)

  assert.equal(
    supply('forge_supply_requests', 'industrial_supply_requests', RQ_1, `request_number, source, requester_kind, requester_name, personnel_id = ${q(pat)}, priority, status, notes, approved_at is not null, approved_by is not null`),
    'SSR-2025-0001|app|employee|Pat Lee|t|soon|approved|Reason: Worn out|t|t'
  )
  assert.equal(
    one(`select string_agg(concat_ws(':', line_number, coalesce(custom_name, '-'), quantity_requested, quantity_approved, quantity_reserved, status), ',' order by line_number) from forge_supply_request_lines where request_id = ${q(request)}`),
    '1:-:3.0000:2.0000:2.0000:approved,2:Rain suit:1.0000:0.0000:0.0000:pending'
  )
  assert.equal(one(`select string_agg(concat_ws(':', kind, coalesce(from_status, '-'), to_status, coalesce(message, '-')), ',' order by created_at) from forge_supply_request_events where request_id = ${q(request)}`), 'submitted:-:submitted:-,approved:submitted:approved:Two for now')
  assert.equal(
    supply('forge_supply_requests', 'industrial_supply_requests', RQ_2, `source, requester_kind, requester_name, requester_company, priority, status, closed_at is not null, supply_location_id = ${q(main)}, status_token_hash = ${q(crypto.createHash('sha256').update(`status-token-${RUN}`).digest('hex'))}, (select quantity_reserved from forge_supply_request_lines l where l.request_id = forge_supply_requests.id)`),
    'qr|contractor|Lee Ray|Ray Electric|urgent|fulfilled|t|t|t|0.0000',
    "a contractor's QR request, placed at its site's supply room; its status link still works; nothing held once fulfilled"
  )
  assert.equal(
    supply('forge_supply_kits', 'industrial_supply_kits', KT_1, `kit_number, name, kit_type, status, (select concat_ws(':', expected_quantity, current_quantity) from forge_supply_kit_contents c where c.kit_id = forge_supply_kits.id)`),
    'KIT-000002|Dock first aid|first_aid|ready|2.0000:2.0000'
  )
  assert.equal(linkOf('industrial_supply_kits', KT_NOSITE), '')
  assert.equal(
    supply('forge_supply_inspections', 'industrial_supply_inspections', IN_1, `inspection_type, inspected_on, result, condition, deficiencies, inspector_name, serial_id = ${q(linkOf('industrial_supply_serials', U_H1))}`),
    'periodic|2025-05-09|fail|fair|Recorded as fail in 1.0.|Sam Ortiz|t'
  )
  const strap = one(`select concat_ws('|', file_name, storage_bucket, content_type, description, source_system, storage_path) from forge_record_evidence where resource_type = 'supply_inspection' and resource_id = ${q(linkOf('industrial_supply_inspections', IN_1))}`)

  assert.match(strap, new RegExp(`^strap\\.png\\|forge-evidence\\|image/png\\|Inspection photo from Forge 1\\.0\\|forge_1x\\|${ORG}/supply_inspection/legacy-1x/${IN_1}/[0-9a-f]{40}\\.png$`), "the inspection's photo is evidence on it")
  const activity = (kind, subject) =>
    one(`select string_agg(concat_ws('|', action, message, actor_user_id is not null, metadata->>'source_system', created_at), ',' order by created_at) from forge_supply_activity where organization_id = ${q(ORG)} and subject_kind = ${q(kind)} and subject_id is not distinct from ${subject ? q(subject) : 'null'} and metadata->>'source_system' = 'forge_1x'`)

  assert.equal(activity('item', linkOf('industrial_supply_items', IT_GLOVES)), 'created|Added in Forge 1.0|t|forge_1x|2025-01-01 12:00:00+00')
  assert.equal(activity('serial', linkOf('industrial_supply_serials', U_H1)), 'inspected|Inspected in Forge 1.0: Frayed strap|t|forge_1x|2025-05-09 12:00:00+00', "an inspection's entry is on its unit")
  assert.equal(activity('settings', null), 'updated|Changed in Forge 1.0|f|forge_1x|2025-01-02 12:00:00+00')
  assert.equal(one(`select metadata->'new'->>'allowNegativeInventory' from forge_supply_activity where organization_id = ${q(ORG)} and subject_kind = 'settings' and metadata->>'source_system' = 'forge_1x'`), 'true', 'the values 1.0 recorded are kept')
  assert.equal(one(`select concat_ws('|', allow_negative_stock, require_count_approval, expiry_warning_days) from forge_supply_settings where organization_id = ${q(ORG)}`), 't|t|90', '1.0 warned at 90 and 30 days; 2.0 warns at the first')
  assert.equal(supply('forge_supply_movements', 'industrial_supply_transactions', X_SCRAP, 'kind, reason, lot_id is not null'), 'adjust|Scrap in 1.0: wet|t')
  assert.equal(linkOf('industrial_supply_transactions', X_RESERVE), '', 'reservations are left out')
  assert.equal(one(`select string_agg(kind || ':' || last_value, ',' order by kind) from forge_supply_counters where organization_id = ${q(ORG)} and kind in ('CNT', 'FAS', 'ISS', 'KIT', 'PO', 'RCT', 'SSI', 'TRF', 'VEN')`), 'CNT:7,FAS:3,ISS:1,KIT:2,PO:4,RCT:2,SSI:6,TRF:3,VEN:1', 'copied numbers are not handed out again')

  // OSHA cases with no site or division: placed by their incident, the employee's record or name, or an establishment
  const placed = (caseId, columns) => one(`select concat_ws('|', ${columns}) from forge_osha_cases where id = ${q(linkOf('industrial_osha_cases', caseId))}`)

  assert.equal(placed(C_BY_INCIDENT, `location_id = ${q(northYard)}, incident_id = ${q(linkOf('industrial_incidents', I_NODATE))}, recordability, left(case_number, 5)`), 't|t|pending|2024-', "linked through awsIncidentId, as AWS-era cases are: the location its incident got in 2.0 (North Yard)")
  assert.equal(placed(C_BY_PERSON, `location_id = ${q(mill)}, personnel_id = ${q(sam)}`), 't|t', "Sam's 1.0 site")
  assert.equal(placed(C_BY_NAME, `location_id = ${q(northYard)}, employee_name`), 't|Kim Diaz', 'Kim Diaz is exactly one person, at North Yard')
  assert.equal(placed(C_BY_ESTABLISHMENT, `location_id = ${q(shipping)}, (select name from divisions where id = division_id)`), 't|Shipping', 'the establishment path names the Shipping division')
  assert.equal(linkOf('industrial_osha_cases', C_UNPLACED), '', 'a room name places nothing: skipped by default')
  assert.equal(linkOf('industrial_osha_cases', C_UNPLACED_RECORDABLE), '')
  for (const expected of [/placed by the location its incident has in 2\.0/, /placed by the employee's 1\.0 site/, /placed by the 1\.0 site of Kim Diaz, matched by name/, /placed by its establishment "PW Legacy Mill \/ Shipping \/ Dock 2"/, /establishment \("5th Floor"\) names one\. It is an undecided \(pending\) draft, left out by design\. It has no copied incident/, /Recordable case NOT copied: .*Needs a decision before switching OSHA: set oshaUnplaced\.recordable/]) {
    assert.match(notes, expected)
  }
  assert.deepEqual(report.problems.filter(item => item.needs_decision && item.module === 'osha').map(item => item.source_id), [C_UNPLACED_RECORDABLE], 'only the recordable one needs a decision')
  assert.match(plan, new RegExp(`NEEDS A DECISION before switching osha: 1 recordable OSHA case\\(s\\)[^]*industrial_osha_cases ${C_UNPLACED_RECORDABLE}`))

  // inline photos: stored as evidence on the CAPA and the submission; uploaded ones are in 2.0's storage
  assert.deepEqual(report.counts.photos, { source: 22, copied: 0, toCopy: 18, skipped: 4 }, 'the close-out repeat of a photo counts once; five files on a forklift record and one on a lockout; an inspection photo and signature; an observation photo, after photo and signature; a crew sign-off')
  const inspectionCapa = linkOf('industrial_corrective_actions', CA_INSPECTION)
  const photoRows = rows(`select concat_ws('|', file_name, storage_bucket, content_type, size_bytes, evidence_type, description, uploaded_by is null, source_system, storage_path) from forge_record_evidence where resource_type = 'corrective_action' and resource_id = ${q(inspectionCapa)} order by file_name`)

  assert.equal(photoRows.length, 2)
  assert.match(photoRows[0], new RegExp(`^guard\\.png\\|forge-evidence\\|image/png\\|70\\|photo\\|Photo from Forge 1\\.0\\|t\\|forge_1x\\|${ORG}/corrective_action/legacy-1x/${CA_INSPECTION}/[0-9a-f]{40}\\.png$`))
  assert.equal(photoRows[1], `shelf.jpg|forge-1x-documents|image/jpeg|5120|photo|Close-out photo from Forge 1.0|t|forge_1x|tenants/${T}/sanitation/insp-1/p3.jpg`, "a photo in 1.0's storage stays where it is")
  const uploadedPath = photoRows[0].split('|').pop()
  const uploadedFile = path.join(EVIDENCE, 'forge-evidence', ...uploadedPath.split('/'))

  assert.equal(fs.readFileSync(uploadedFile).toString('base64'), PNG, 'the decoded photo is in storage')
  const formPhoto = one(`select answers->'photos'->>0 from forge_form_submissions where id = ${q(linkOf('industrial_form_submissions', S_SIGN))}`)

  assert.equal(one(`select concat_ws('|', resource_type, resource_id = ${q(linkOf('industrial_form_submissions', S_SIGN))}, file_name, storage_bucket) from forge_record_evidence where id = ${q(formPhoto)}`), 'form_submission|t|a.png|forge-evidence', 'the answer holds the evidence id, as 2.0 keeps photo answers')

  // training: courses, assignments, completions and certificates
  assert.deepEqual(report.counts.training, { source: 20, copied: 0, toCopy: 16, skipped: 6 })
  assert.deepEqual(report.counts.certificates, { source: 3, copied: 0, toCopy: 2, skipped: 1 })
  assert.deepEqual(report.counts.training_people, { source: 1, copied: 0, toCopy: 1, skipped: 0 }, 'one person for EMP-0500 and 500')
  const loto = linkOf('industrial_training_sources', TS_LOTO)

  // Three 1.0 courses with one title: one 2.0 course; the first is linked plainly and the others under
  // forge_training_courses.merged, which may name one 2.0 row many times (applies on a real company failed on both).
  assert.equal(linkOf('industrial_training_sources', TS_LOTO_OLD), loto, 'every edition is the same 2.0 course')
  assert.equal(linkOf('industrial_training_sources', TS_LOTO_OLDEST), loto, 'every edition is the same 2.0 course')
  assert.equal(
    one(`select string_agg(target_table, ',' order by target_table) from forge_legacy_links where organization_id = ${q(ORG)} and source_table = 'industrial_training_sources' and target_id = ${q(loto)}`),
    'forge_training_courses,forge_training_courses.merged,forge_training_courses.merged',
    'one plain link, and one .merged link for each other edition'
  )

  assert.equal(one(`select concat_ws('|', title, description, is_active, custom_data->>'source_system') from forge_training_courses where id = ${q(loto)}`), 'Lockout basics|LOTO for operators\n\nEdition: 2024|t|forge_1x')
  const forklift = one(`select id from forge_training_courses where organization_id = ${q(ORG)} and title = 'Forklift Operator'`)

  assert.equal(one(`select course_code from forge_training_courses where id = ${q(forklift)}`), 'FL-1', 'a course named by training records, with their code')
  assert.equal(one(`select count(*) from forge_training_courses where organization_id = ${q(ORG)} and is_active`), '3', "Sam's \"Forklift operator\" is the same course")
  assert.equal(
    one(`select concat_ws('|', status, due_date, course_id = ${q(loto)}, personnel_id = ${q(pat)}) from forge_training_assignments where id = ${q(linkOf('industrial_training_assignment_assignees', TAA_PAT))}`),
    'completed|2025-01-31|t|t',
    'due at 23:59 Chicago time on the 31st'
  )
  assert.equal(one(`select concat_ws('|', status, personnel_id = ${q(sam)}) from forge_training_assignments where id = ${q(linkOf('industrial_training_assignment_assignees', TAA_SAM))}`), 'assigned|t')
  assert.equal(one(`select concat_ws('|', status, personnel_id = ${q(pat)}) from forge_training_assignments where id = ${q(linkOf('industrial_training_assignment_assignees', TAA_LOGIN))}`), 'in_progress|t', 'found through their 1.0 login')
  assert.equal(linkOf('industrial_training_assignment_assignees', TAA_GONE), '', 'no 2.0 record for that person')
  assert.equal(
    one(`select concat_ws('|', course_id = ${q(loto)}, personnel_id = ${q(pat)}, assignment_id = ${q(linkOf('industrial_training_assignment_assignees', TAA_PAT))}, score, result, source, approval_status, completed_at at time zone 'UTC', notes) from forge_training_completions where id = ${q(linkOf('industrial_training_completions', TC_PAT))}`),
    't|t|t|90.00|passed|online|approved|2025-01-09 15:00:00|Attempt 2 in 1.0, passing mark 80%'
  )

  // A pass 1.0 kept twice is one completion, linked to both of its rows. Online: the graded one, with the expiry and
  // note only the training record had. Paper: the record, which has the day it was taken, on the person's assignment.
  const online = linkOf('industrial_training_completions', TC_ONLINE)
  const paperRecord = linkOf('industrial_training_records', TR_PAPER)
  const onlineRow = () => one(`select concat_ws('|', source, score, expires_at, archived_at is null, assignment_id = ${q(linkOf('industrial_training_assignment_assignees', TAA_LOGIN))}, notes) from forge_training_completions where id = ${q(online)}`)
  const lotoLive = person => one(`select count(*) from forge_training_completions where course_id = ${q(loto)} and personnel_id = ${q(person)} and archived_at is null`)

  assert.equal(linkOf('industrial_training_records', TR_ONLINE), online)
  assert.equal(onlineRow(), 'online|85.00|2026-06-10|t|t|Attempt 1 in 1.0, passing mark 80%\n\nNight shift')
  assert.equal(linkOf('industrial_training_completions', TC_PAPER), paperRecord)
  assert.equal(
    one(`select concat_ws('|', source, score, completed_at at time zone 'UTC', assignment_id = ${q(linkOf('industrial_training_assignment_assignees', TAA_SAM))}) from forge_training_completions where id = ${q(paperRecord)}`),
    'manual|95.00|2025-02-03 15:00:00|t'
  )
  assert.equal(lotoLive(pat), '2', "Pat's two passes are two completions, not three")
  assert.equal(lotoLive(sam), '1')
  const fork = linkOf('industrial_training_records', TR_FORK)

  assert.equal(
    one(`select concat_ws('|', course_id = ${q(forklift)}, personnel_id = ${q(pat)}, score, result, source, instructor, certificate_number, expires_at, completed_at at time zone 'UTC') from forge_training_completions where id = ${q(fork)}`),
    't|t|88.00|passed|manual|Dana Reyes|FL-2025-0042|2028-03-03|2025-03-04 15:00:00',
    'completion date, score, certificate number and expiry kept (05:00 UTC on the 4th is the 3rd in Chicago)'
  )
  assert.equal(one(`select personnel_id = ${q(sam)} from forge_training_completions where id = ${q(linkOf('industrial_training_records', TR_NUMBER))}`), 't', 'found by employee number')
  assert.equal(linkOf('industrial_training_records', TR_NODATE), '')
  assert.equal(linkOf('industrial_training_records', TR_ARCHIVED), '')

  // A former employee 1.0 knows only from training records: one inactive 2.0 person holds both, and the certificate.
  const former = linkOf('training_employee_number', '500')

  assert.ok(former, 'linked by the employee number key')
  assert.equal(
    one(`select concat_ws('|', first_name, last_name, employee_number, employment_status, archived_at is null, custom_data->>'source_system', custom_data->>'created_from', custom_data->>'note') from forge_personnel where id = ${q(former)}`),
    'Riley|Morgan|EMP-0500|inactive|t|forge_1x|training_records|Added from Forge 1.0 training history only: 1.0 had no personnel record for this employee number.'
  )
  for (const record of [TR_FORMER, TR_FORMER_CERT]) {
    assert.equal(one(`select personnel_id = ${q(former)} from forge_training_completions where id = ${q(linkOf('industrial_training_records', record))}`), 't')
  }
  assert.equal(one(`select file_name from forge_training_completion_files where completion_id = ${q(linkOf('industrial_training_records', TR_FORMER_CERT))}`), 'riley-card.pdf')
  for (const record of [TR_NOBODY, TR_FORMER_NODATE, TR_FORMER_ARCHIVED]) assert.equal(linkOf('industrial_training_records', record), '')
  assert.equal(one(`select count(*) from forge_personnel where organization_id = ${q(ORG)} and employee_number_key in ('600', '700')`), '0', 'no one added for records that are not copied')
  assert.equal(
    one(`select concat_ws('|', storage_bucket, storage_path, file_name, content_type, byte_size, uploaded_by = ${q(dana)}) from forge_training_completion_files where completion_id = ${q(fork)}`),
    `forge-1x-documents|tenants/${T}/training-records/${TR_FORK}/card.pdf|card.pdf|application/pdf|20480|t`,
    'the certificate stays where 1.0 stored it'
  )
  for (const expected of [/Employee number EMP-0500 has no 1\.0 personnel record; added to 2\.0 as an inactive person \(Morgan, Riley\) with their 2 training record\(s\)/, /1 employee number\(s\) on 1\.0 training records have no 1\.0 personnel record/, /"Ladders" not copied: the person has no 2\.0 record/, /Assignment of "Lockout 2025" not copied: the person has no 2\.0 record/, /"Ladders" not copied: it has no completion date/, /Certificate "other\.pdf" .* isn't a training record upload in 1\.0/]) assert.match(notes, expected)

  // training content: the versions learners used, their draft and the ones before; the pinned video first, then sections
  assert.deepEqual(report.counts.training_content, { source: 24, copied: 0, toCopy: 20, skipped: 4 })
  const versionRow = version => one(`select concat_ws('|', version_number, status, passing_percent, requires_acknowledgement, published_at at time zone 'UTC') from forge_training_course_versions where id = ${q(linkOf('industrial_training_course_versions', version))} and course_id = ${q(loto)}`)
  const liveVersion = linkOf('industrial_training_course_versions', TC.V2)
  const draftVersion = linkOf('industrial_training_course_versions', TC.V3)

  assert.equal(versionRow(TC.V1), '1|retired|70|f|2025-01-02 12:00:00')
  assert.equal(versionRow(TC.V2), '2|published|80|t|2025-01-03 12:00:00', "graded by the assignments' passing mark")
  assert.equal(versionRow(TC.V3), '3|draft|80|t')
  assert.deepEqual(
    rows(`select concat_ws('|', title, body, is_required, estimated_minutes, material_id = ${q(linkOf('industrial_training_materials', TC.M_PINNED))}) from forge_training_sections where version_id = ${q(liveVersion)} order by sort_order`),
    ['Lockout video|f|t', "Why lock out|It's the law.\n\nIt saves lives.|f", 'Verify zero energy|Try the start button.|t|5'].join('\n').split('\n')
  )
  const quizOf = version => rows(`select concat_ws('|', stem, array_to_string(choices, '/'), correct_index, is_active) from forge_training_questions where version_id = ${q(version)} order by sort_order`)

  assert.deepEqual(quizOf(liveVersion), ["Who may remove a lock?|Anyone/The person who's lock it is|1|t", 'Still being written?|Yes/No|0|f', 'Deleted after the quiz?|Yes/No|0|f'])
  assert.deepEqual(quizOf(draftVersion), quizOf(liveVersion), 'publishing the draft in 2.0 keeps the quiz')
  assert.equal(one(`select version_id = ${q(liveVersion)} from forge_training_questions where id = ${q(linkOf('industrial_training_questions', TC.Q_USED))}`), 't')
  assert.equal(one(`select concat_ws('|', m.storage_bucket, m.storage_path, m.content_type, m.topic, f.name, m.uploaded_by = ${q(dana)}) from forge_training_materials m left join forge_training_material_folders f on f.id = m.folder_id where m.id = ${q(linkOf('industrial_training_materials', TC.M_SLIDES))}`), `forge-1x-documents|tenants/${T}/training-materials/loto.pptx|application/vnd.openxmlformats-officedocument.presentationml.presentation|loto|Slides|t`)
  assert.equal(one(`select concat_ws('|', content_type, size_bytes, topic) from forge_training_materials where id = ${q(linkOf('industrial_training_materials', TC.M_PINNED))}`), 'video/mp4|200000000|general')
  assert.equal(one(`select concat_ws('|', c.title, c.is_active) from forge_training_materials m join forge_training_courses c on c.id = m.course_id where m.id = ${q(linkOf('industrial_training_materials', TC.M_LOOSE))}`), 'Training library (Forge 1.0)|f')
  assert.equal(one(`select string_agg(concat_ws('|', v.version_number, v.status, v.passing_percent, (select count(*) from forge_training_questions where version_id = v.id), (select count(*) from forge_training_sections where version_id = v.id)), ',') from forge_training_course_versions v where v.course_id = ${q(linkOf('industrial_training_sources', TC.BUILDER))}`), '1|published|70|1|0', 'a course with no version, and an unpublished handout')
  assert.equal(one(`select string_agg(concat_ws('|', g.name, (select count(*) from forge_training_group_members where group_id = g.id), (select count(*) from forge_training_group_requirements where group_id = g.id)), ',' order by g.name) from forge_training_groups g where g.organization_id = ${q(ORG)}`), 'Packing crew|1|0,Yard crew|1|0', 'Pat once, though 1.0 has them twice')
  for (const expected of [/Question in "Lockout basics" not copied: its correct answer/, /Content of "Lockout basics" \(edition 2023\) not copied \(1 part/, /Material "Never uploaded" not copied/, /Material "Handbook" is on no course/, /labels these courses with the group "Packing crew": Lockout basics/, /Matched to the 2\.0 training group "yard CREW"/, /A person in a training group was not copied/]) assert.match(notes, expected)

  // training activity: quizzes on the assignment they were taken for, progress, and kiosk QR codes that still open
  assert.deepEqual(report.counts.training_activity, { source: 12, copied: 0, toCopy: 10, skipped: 2 })
  const question = name => linkOf('industrial_training_questions', TC[name])
  const attemptRow = (attempt, assignee) =>
    one(`select concat_ws('|', assignment_id = ${q(linkOf('industrial_training_assignment_assignees', assignee))}, course_id = ${q(loto)}, attempt_number, channel, status, score_correct, score_total, score_percent, passing_percent, passed, answers, submitted_at at time zone 'UTC', acknowledgement_text) from forge_training_attempts where id = ${q(linkOf('industrial_training_attempts', attempt))}`)

  assert.equal(attemptRow(TX.FAIL, TAA_PAT), 't|t|1|kiosk|submitted|1|2|50|80|f|{0}|2025-01-08 15:10:00|I acknowledge it.', "1.0's score, though 2.0 has one of its two questions")
  assert.equal(attemptRow(TAT_ONLINE, TAA_LOGIN), 't|t|1|online|submitted|2|2|85|80|t|{1,0}|2025-06-10 15:00:00', 'the score of the graded completion')
  assert.equal(attemptRow(TX.OPEN, TAA_SAM), 't|t|1|kiosk|abandoned|80', 'an unfinished quiz is started again')
  assert.equal(one(`select question_ids = array[${q(question('Q1'))}, ${q(question('Q_USED'))}]::uuid[] and version_id = ${q(liveVersion)} and started_by = ${q(dana)} from forge_training_attempts where id = ${q(linkOf('industrial_training_attempts', TAT_ONLINE))}`), 't')
  assert.equal(one(`select version_id = ${q(linkOf('industrial_training_course_versions', TC.V1))} from forge_training_attempts where id = ${q(linkOf('industrial_training_attempts', TX.FAIL))}`), 't')
  assert.equal(one(`select c.attempt_id = a.id and c.version_id = ${q(liveVersion)} from forge_training_completions c join forge_training_attempts a on a.completion_id = c.id where c.id = ${q(online)}`), 't', 'the pass and its quiz point at each other')
  const progressRow = assignee => one(`select concat_ws('|', version_id = ${q(liveVersion)}, sections_completed = array[${q(linkOf('industrial_training_course_sections', TC.S2))}]::uuid[], content_completed_at at time zone 'UTC', acknowledged_at at time zone 'UTC', acknowledgement_text) from forge_training_progress where assignment_id = ${q(linkOf('industrial_training_assignment_assignees', assignee))}`)

  assert.equal(progressRow(TAA_PAT), 't|t|2025-01-08 14:50:00|2025-01-08 14:55:00|I acknowledge it.')
  assert.equal(progressRow(TAA_SAM), 't|f|2025-01-20 14:55:00|I acknowledge it too.', 'an acknowledgement with no progress saved')
  const kioskRow = token => one(`select concat_ws('|', k.title, l.name, k.is_active) from forge_training_portal_links k left join locations l on l.id = k.location_id where k.organization_id = ${q(ORG)} and k.token_hash = ${q(sha256(kioskToken(token)))}`)

  assert.deepEqual(['PORTAL', 'SITE', 'DEPT', 'OFF', 'TA_2'].map(kioskRow), ['Company kiosk|t', 'Yard kiosk|North Yard|t', 'Packing kiosk|f', 'Old kiosk|f', 'Lockout refresher (assignment QR)|t'])
  assert.equal(one(`select count(*) from forge_legacy_links where organization_id = ${q(ORG)} and target_table = 'forge_training_portal_links' and (snapshot ? 'public_token_hash' or snapshot ? 'policy_json')`), '0', 'kiosk tokens stay out of the links')
  for (const expected of [/1 practice quiz/, /Quiz attempt not copied: 2\.0 has no assignment/, /1 quiz attempt\(s\) had questions/, /1 acknowledgement\(s\) not copied/, /"Packing kiosk" is copied turned off: it was for one department/, /"Old kiosk" is copied turned off: it is off in 1\.0/]) assert.match(notes, expected)

  // equipment: 2.0 assets with 1.0's tag as their number where 2.0 doesn't use it yet. The pump was deleted in 1.0.
  assert.deepEqual(report.counts.equipment, { source: 5, copied: 0, toCopy: 3, skipped: 2 })
  const shippingDivision = one(`select id from divisions where organization_id = ${q(ORG)} and name = 'Shipping'`)
  const dock = one(`select id from forge_areas where organization_id = ${q(ORG)} and name = 'Dock'`)
  const lift = linkOf('industrial_equipment', EQ_LIFT)

  assert.equal(
    one(`select concat_ws('|', asset_number, asset_type, name, status, condition, manufacturer, model, serial_number, location_id = ${q(northYard)}, area_id = ${q(dock)}, division_id = ${q(shippingDivision)}, replace(description, chr(10), ' / '), created_at at time zone 'UTC') from forge_assets where id = ${q(lift)}`),
    'FL-7|forklift|Forklift 7|out_of_service|fair|Toyota|8FGU25|T123|t|t|t|Propane / Out of service in 1.0: Brake fault|2025-02-01 12:00:00',
    "Firebase's fields, its type from the mapping file, and its area matched by name at its location"
  )
  assert.equal(one(`select concat_ws('|', assignment_type, location_id = ${q(northYard)}) from forge_asset_assignments where asset_id = ${q(lift)}`), 'location|t')
  assert.equal(one(`select message from forge_asset_activity where asset_id = ${q(lift)}`), 'Copied from Forge 1.0.')
  assert.equal(
    one(`select concat_ws('|', asset_number, asset_type, status, barcode, coalesce(location_id::text, 'none'), division_id = ${q(milling)}, description) from forge_assets where id = ${q(linkOf('industrial_equipment', EQ_PRESS))}`),
    'AST-000002|equipment|active|AST-000001|none|t|Where: Back wall',
    "2.0's AST-000001 is taken: the next number, with the tag kept as its barcode; its division is its department's"
  )
  assert.equal(one(`select concat_ws('|', asset_number, status, retired_at at time zone 'UTC', retirement_reason) from forge_assets where id = ${q(linkOf('industrial_equipment', EQ_OLD))}`), 'C-1|retired|2025-05-01 12:00:00|Retired in Forge 1.0 (status RETIRED).')
  assert.equal(linkOf('industrial_equipment', EQ_PUMP), '')
  assert.equal(one(`select next_value from forge_asset_sequences where organization_id = ${q(ORG)}`), '5', "2.0's numbering carries on after AST-000004 (the assets made for the mixer's and the screw conveyor's LOTO procedures)")
  for (const expected of [
    /"Pump 3" not copied: it was deleted \(archived\) in 1\.0/,
    /"Forklift 7": copied as a forklift\. Add it to 2\.0's Forklifts program/,
    /"Old press": Its 1\.0 status "Spare" isn't one of 2\.0's; copied as active/,
    /"Old press": no site in 1\.0; it has no location in 2\.0/,
    /"Old press": 2\.0 already has asset number AST-000001; this one is AST-000002, with AST-000001 as its barcode/
  ]) {
    assert.match(notes, expected)
  }

  // loto: the press's procedure on the press's asset (found by name), sent back for correction in 1.0; the mixer's on an
  // asset made for it. The pump's waits for its equipment; the deleted one isn't copied.
  assert.deepEqual(report.counts.loto, { source: 9, copied: 0, toCopy: 5, skipped: 4 }, '5 procedures and 4 lockouts')
  assert.equal(
    one(`select concat_ws('|', r.module, r.title, r.status, r.record_date, r.person_name, l.name) from forge_legacy_records r join locations l on l.id = r.location_id where r.id = ${q(linkOf('industrial_loto_records', LK_CLOSED))}`),
    'loto|LOTO-7 lockout|Closed|2025-07-01|Sam Ortiz|North Yard',
    "the company's day it was issued, at the procedure's site"
  )
  assert.deepEqual(rows(`select d->>'label' || ': ' || (d->>'value') from forge_legacy_records r, jsonb_array_elements(r.details) with ordinality as x(d, n) where r.id = ${q(linkOf('industrial_loto_records', LK_CLOSED))} order by n`), [
    'Procedure: LOTO-7 · Pump 3 lockout',
    'Equipment: Pump 3',
    'Authorized employee: Sam Ortiz',
    'Affected employees: Yard crew',
    'Lock or tag number: L-14',
    'Issued: Jul 1, 2025, 10:30 PM by Dana Reyes',
    'Zero energy confirmed: Yes',
    'Try start required: Yes',
    'Closed: Jul 2, 2025, 12:00 AM by Dana Reyes',
    'Energy sources: 1. Electrical, 480V'
  ])
  assert.equal(one(`select concat_ws('|', status, person_name, location_id is null) from forge_legacy_records where id = ${q(linkOf('industrial_loto_records', LK_IMPORTED))}`), 'Open|Lee|t')
  for (const left of [LK_OPEN, LK_DELETED]) assert.equal(linkOf('industrial_loto_records', left), '')
  assert.equal(one(`select concat_ws('|', file_name, description, content_type) from forge_record_evidence where resource_type = 'legacy_record' and resource_id = ${q(linkOf('industrial_loto_records', LK_CLOSED))}`), 'photo.png|Photo|image/png', 'its photo')
  assert.equal(one(`select count(*) from forge_legacy_links where organization_id = ${q(ORG)} and source_table = 'industrial_loto_records' and snapshot::text ~ 'private-lockout|base64|source_payload'`), '0')
  assert.deepEqual(report.problems.filter(item => item.needs_decision && item.module === 'loto').map(item => item.source_id), [LK_OPEN])
  assert.match(plan, new RegExp(`NEEDS A DECISION before switching loto: 1 lockout\\(s\\) are still open[^]*industrial_loto_records ${LK_OPEN}`))
  const pressLoto = linkOf('industrial_loto_procedures', LP_PRESS)

  assert.equal(
    one(`select concat_ws('|', procedure_number, asset_id = ${q(linkOf('industrial_equipment', EQ_PRESS))}, title, status, revision_number, custom_data->>'forge_1x_revision', custom_data->>'source_system') from forge_loto_procedures where id = ${q(pressLoto)}`),
    'LOTO-000001|t|Press LOTO|draft|1|Rev B|forge_1x',
    'needs correction is a draft in 2.0; no 1.0 number, so the next LOTO- number'
  )
  assert.equal(one(`select concat_ws('|', revision_number, notes, returned_by = ${q(dana)}, returned_at at time zone 'UTC') from forge_loto_review_returns where procedure_id = ${q(pressLoto)}`), '1|Add the air valve|t|2025-03-05 12:00:00')
  assert.deepEqual(
    rows(`select concat_ws('|', energy_type, energy_code, source_name, coalesce(magnitude, '-'), isolation_location, coalesce(isolation_device, '-'), coalesce(lockout_device, '-'), verification_method, coalesce(notes, '-')) from forge_loto_energy_sources where procedure_id = ${q(pressLoto)} order by sort_order`),
    [
      'pneumatic|P-1|Pneumatic|90 psi|Back wall valve|Close valve and lock|Valve Lock|Bleed and gauge reads 0|-',
      'other|W-1|Water|-|Not recorded in Forge 1.0|-|-|Not recorded in Forge 1.0|Energy type in 1.0: Water'
    ],
    'built from the payload steps, as 1.0 shows them'
  )
  assert.deepEqual(
    rows(`select concat_ws('|', step_type, title, instructions, verification_required) from forge_loto_steps where procedure_id = ${q(pressLoto)} order by sort_order`),
    [
      'isolate|Isolate energy: P-1|Isolate Pneumatic (90 psi) at Back wall valve by Close valve and lock using Valve Lock|f',
      'verify|Verify isolation: P-1|Verify zero energy: Bleed and gauge reads 0|t',
      'isolate|Isolate energy: W-1|Isolate Water|f'
    ]
  )
  const mixerLoto = linkOf('industrial_loto_procedures', LP_MIXER)
  const mixerAsset = one(`select asset_id from forge_loto_procedures where id = ${q(mixerLoto)}`)

  assert.equal(one(`select concat_ws('|', procedure_number, status) from forge_loto_procedures where id = ${q(mixerLoto)}`), 'MX-2|review')
  assert.equal(one(`select concat_ws('|', asset_number, asset_type, name, status, location_id = ${q(mill)}) from forge_assets where id = ${q(mixerAsset)}`), 'AST-000003|equipment|Mixer 2|active|t', 'an asset made from the equipment it names')
  assert.equal(linkOf('loto_equipment', `${mill}|mixer 2`), mixerAsset)
  assert.equal(linkOf('industrial_loto_procedures', LP_PUMP), '')
  assert.equal(linkOf('industrial_loto_procedures', LP_GONE), '')
  assert.equal(one(`select next_value from forge_loto_sequences where organization_id = ${q(ORG)}`), '8', "2.0's numbering carries on after LOTO-000001, and after its own LOTO-7")
  for (const expected of [
    /"Pump 3 lockout" not copied: its equipment "Pump 3" was deleted \(archived\) in 1\.0\. 2\.0 keeps a LOTO procedure on its equipment/,
    /"Old lockout" not copied: it was deleted \(archived\) in 1\.0/,
    /"Press LOTO": it named its equipment without linking it in 1\.0; put on "Old press", the 1\.0 equipment with that name/,
    /"Press LOTO": its 1\.0 revision "Rev B" isn't a number/,
    /"Press LOTO": 1 of its energy source\(s\) have no record in 1\.0 of where it is isolated/,
    /"Press LOTO": 1 of its energy source\(s\) have no record in 1\.0 of how zero energy is verified/,
    /"Press LOTO": photos not copied: 1 links to files outside 1\.0/,
    /"Mixer 2 LOTO": no equipment record in 1\.0; put on a new 2\.0 asset "Mixer 2" \(AST-000003\)/,
    /"Mixer 2 LOTO": it has no energy sources in 1\.0/,
    /Lockout "Seal swap": not copied: it is still open in 1\.0\. Close it there, then apply again/,
    /Lockout "LOTO-7 lockout": 1 private field\(s\) or file\(s\) aren't copied/,
    /Lockout "Old import": it has no site in 1\.0; only people who see the whole company/,
    /Lockout "Old import": 1\.0 still has it as "Open", which 1\.0 can't close/,
    /Lockout "Mistake": not copied: deleted in 1\.0/,
    /1 revision record\(s\) of 1\.0 LOTO procedures/
  ]) {
    assert.match(notes, expected)
  }

  // scan: the Packing QR with its scan log and Sam's issue report. The pump's QR waits for its equipment, the LOTO
  // procedure's for the procedure, the training board's for a decision; the retired kit QR and the deleted one are noted.
  // And 1.0's other stickers: 2 DVIR stickers and 2 sanitation labels copied; a label whose place isn't, and one 1.0 didn't make.
  assert.deepEqual(report.counts.scan, { source: 28, copied: 0, toCopy: 18, skipped: 10 }, '14 QRs (one on a vehicle), 5 scans, 2 status changes, 1 issue, 6 stickers')
  checkStickers(report)

  // The emergency text sign-up sticker opens 2.0's sign-up page, on the company itself, found by the 1.0 sticker's token.
  assert.equal(
    one(`select concat_ws('|', target_type, target_id = ${q(ORG)}, status, access_mode, scan_count, legacy_token_hash = ${q(sha256(TOKEN_SMS))}) from forge_qr_codes where id = ${q(linkOf('qr_links', QR_SMS))}`),
    'sms_signup|t|active|employee_number|4|t'
  )
  // 2.0 texts the people 1.0 texts: Pat (signed on the sticker) and Sam (authorized before 1.0 kept signed records),
  // not Kim, who opted out after an administrator recorded her consent.
  assert.deepEqual(report.counts.text_consents, { source: 4, copied: 0, toCopy: 4, skipped: 0 }, '2 signed records, Sam\'s and Kim\'s 1.0 state')
  const consents = personnel =>
    rows(`select concat_ws('|', action, method, phone, coalesce(signature_name, '-'), consent_version) from forge_sms_consents where personnel_id = ${q(linkOf('industrial_personnel', personnel))} order by seq`)
  const textable = personnel => one(`select eligible from forge_sms_status(${q(ORG)}, ${q(linkOf('industrial_personnel', personnel))}, 'emergency')`)

  assert.deepEqual(consents(P_PAT), ['authorized|forge_1x|+13185550142|Pat Lee|2026-09-v1'])
  assert.deepEqual(consents(P_SAM), ['authorized|forge_1x|+13185550177|-'])
  assert.deepEqual(consents(P_CLASH), ['authorized|forge_1x|+13185550188|Kim Diaz|2026-09-v1', 'revoked|forge_1x|+13185550188|-'])
  assert.deepEqual([textable(P_PAT), textable(P_SAM), textable(P_CLASH)], ['t', 't', 'f'])
  assert.match(one(`select evidence_note from forge_sms_consents where personnel_id = ${q(linkOf('industrial_personnel', P_SAM))}`), /before 1\.0 kept signed records/)

  const packing = linkOf('qr_links', QR_LOC)
  const leakCapa = linkOf('industrial_corrective_actions', CA_QR)

  assert.equal(
    one(`select concat_ws('|', qr_number, name, description, status, target_type, target_id = ${q(mill)}, default_action, access_mode, scan_count, last_scanned_at at time zone 'UTC', legacy_token_hash = ${q(sha256(TOKEN_LOC))}, created_by = ${q(dana)}) from forge_qr_codes where id = ${q(packing)}`),
    'QR-00A1B2|Packing floor|By the north door|active|location|t|scan_menu|employee_number|3|2025-08-03 12:00:00|t|t',
    "1.0's sticker number, and its token's hash so the sticker still opens it"
  )
  assert.deepEqual(JSON.parse(one(`select action_config from forge_qr_codes where id = ${q(packing)}`)), {
    reportIssue: true,
    inspectionTemplates: {},
    markOutOfService: true,
    returnToService: true,
    employeeReturnToService: false,
    outOfServiceOnFailedInspection: true,
    history: true,
    lotoView: false,
    formTemplateIds: []
  })
  assert.equal(one(`select snapshot->'metadata' ? 'portalTokenSealed' from forge_legacy_links where organization_id = ${q(ORG)} and source_table = 'qr_links' and source_id = ${q(QR_LOC)}`), 'f', "the sealed copy of the token isn't read")
  assert.deepEqual(
    rows(`select concat_ws('|', action, result, coalesce((personnel_id = ${q(sam)})::text, 'none'), coalesce(record_type, 'none'), coalesce((record_id = ${q(leakCapa)})::text, 'none'), metadata->>'forge_1x_action', scanned_at at time zone 'UTC') from forge_qr_scans where qr_code_id = ${q(packing)} order by scanned_at`),
    ['open|ok|none|none|none|CONTEXT|2025-08-01 12:00:00', 'identify|ok|true|none|none|IDENTIFY|2025-08-03 11:59:00', 'report_issue|ok|true|corrective_action|true|REPORT_ISSUE|2025-08-03 12:00:00'],
    'the scan log, with the person and the corrective action the report made'
  )
  assert.equal(
    one(`select concat_ws('|', qr_code_id = ${q(packing)}, target_type, location_id = ${q(mill)}, title, priority, category, immediate_hazard, marked_out_of_service, anonymous, reporter_name, reporter_personnel_id = ${q(sam)}, corrective_action_id = ${q(leakCapa)}, jsonb_array_length(photos), photos->0->>'name') from forge_qr_issue_reports where id = ${q(linkOf('qr_issue_reports', CA_QR))}`),
    't|location|t|Leak at pump 3|medium|Leak|t|f|f|Sam Ortiz|t|t|1|leak.png',
    "listed under its QR, not out of service (1.0's scan log says so), with the photo the CAPA copy uploaded"
  )
  const issuePhoto = one(`select photos->0->>'path' from forge_qr_issue_reports where id = ${q(linkOf('qr_issue_reports', CA_QR))}`)

  assert.equal(issuePhoto, one(`select storage_path from forge_record_evidence where resource_id = ${q(leakCapa)} and file_name = 'leak.png'`))
  assert.ok(fs.existsSync(path.join(EVIDENCE, 'forge-evidence', ...issuePhoto.split('/'))), 'the photo is in storage')
  for (const qr of [QR_PUMP, QR_LOTO, QR_KIT, QR_GONE, QR_TRAIN]) assert.equal(linkOf('qr_links', qr), '')
  assert.deepEqual(report.problems.filter(item => item.needs_decision && item.module === 'scan').map(item => item.source_id).sort(), [QR_PUMP, QR_LOTO, QR_TRAIN, SAN.A_NOSITE].sort(), 'active stickers 2.0 has no place for')
  for (const expected of [
    /QR "Pump 3" not copied: its equipment record was deleted \(archived\) in 1\.0\. Its sticker still scans in 1\.0/,
    /QR "Pump 3 lockout" not copied: its LOTO procedure isn't copied \(see the loto notes\)\. Its sticker still scans in 1\.0/,
    /QR "Training board" not copied: 2\.0 has no QR code for a training assignment/,
    /QR "Dock kit" not copied: 2\.0's supply QR codes are request stations/,
    /QR "Old sticker" not copied: it was deleted/,
    /QR "Packing floor": Its daily inspection checklist in 1\.0 isn't copied/,
    /QR "Packing floor": It linked to a JSA in 1\.0/,
    /2 scan log entries of QR codes that weren't copied aren't copied/,
    /1 equipment status change\(s\) made from a scan in 1\.0 isn't copied/,
    /1\.0's QR audit log stays in 1\.0 \(1 created, 1 token issued\)/,
    /1 QR version record\(s\) from the Firebase import in 1\.0 aren't copied/,
    /1 QR code\(s\) in the Firebase import's older scan tables in 1\.0 aren't copied/
  ]) {
    assert.match(notes, expected)
  }
  assert.match(plan, new RegExp(`NEEDS A DECISION before switching scan: 4 active 1\\.0 QR code\\(s\\)[^]*qr_links ${QR_PUMP}`))

  // The stickers 2.0 once had no place for, each opening in 2.0 what it opens in 1.0.
  // A LOTO procedure deleted in 1.0 (its equipment too) whose sticker still opens it: retired in 2.0, on a retired asset
  // made for it, with its energy source; its sticker opens that one procedure, without a sign-in as in 1.0.
  const deletedLoto = linkOf('industrial_loto_procedures', LP_DELETED)

  assert.equal(
    one(`select concat_ws('|', procedure_number, title, status, retired_at at time zone 'UTC', retirement_reason, (select count(*) from forge_loto_energy_sources e where e.procedure_id = p.id)) from forge_loto_procedures p where id = ${q(deletedLoto)}`),
    'SC-1|Screw conveyor LOTO|retired|2025-05-03 12:00:00|Deleted (archived) in Forge 1.0. Kept because its QR sticker still opens it.|1'
  )
  assert.equal(
    one(`select concat_ws('|', a.asset_number, a.name, a.status, a.retired_at is not null, a.location_id = ${q(mill)}) from forge_assets a join forge_loto_procedures p on p.asset_id = a.id where p.id = ${q(deletedLoto)}`),
    'AST-000004|Screw conveyor|retired|t|t',
    'its equipment was deleted in 1.0 too'
  )
  const deletedLotoQr = linkOf('qr_links', QR_LOTO_DELETED)

  assert.equal(
    one(`select concat_ws('|', qr_number, target_type, target_id = ${q(deletedLoto)}, status, default_action, access_mode, scan_count, legacy_token_hash = ${q(sha256(TOKEN_LOTO_DELETED))}, action_config->>'lotoView', action_config->>'reportIssue') from forge_qr_codes where id = ${q(deletedLotoQr)}`),
    'QR-00D1D2|loto_procedure|t|active|scan_menu|public_report|4|t|true|true'
  )
  // A sticker that points at nothing: its name and "Report an issue", its reports going to its site's location.
  const nothingQr = linkOf('qr_links', QR_NOTHING)

  assert.equal(
    one(`select concat_ws('|', qr_number, name, target_type, target_id = ${q(mill)}, status, access_mode, legacy_token_hash = ${q(sha256(TOKEN_NOTHING))}, action_config->>'reportIssue') from forge_qr_codes where id = ${q(nothingQr)}`),
    'QR-00N1N2|Screw Conveyor LOTO QR|unassigned|t|active|public_report|t|true'
  )
  // A LOTO sticker with no target whose settings name its procedure. The procedure is a draft, which the equipment's
  // menu doesn't offer: the sticker opens the procedure itself, as in 1.0.
  const namedQr = linkOf('qr_links', QR_NAMED)
  const namedPlace = () => one(`select concat_ws('|', target_type, target_id = ${q(pressLoto)}, access_mode) from forge_qr_codes where id = ${q(namedQr)}`)

  assert.equal(namedPlace(), 'loto_procedure|t|public_report')
  assert.ok(report.problems.some(item => item.source_id === QR_NAMED && /its LOTO procedure is draft in 2\.0\. As in 1\.0, the sticker opens it, with a warning/.test(item.message)))
  // A sticker with no target or site whose settings name a form, opened directly: on the copied form.
  assert.equal(
    one(`select concat_ws('|', target_type, target_id = ${q(linkOf('industrial_form_definitions', F_FIREBASE))}, status, access_mode, scan_count, action_config->>'formOnly') from forge_qr_codes where id = ${q(linkOf('qr_links', QR_FORM))}`),
    'form|t|active|employee_number|12|true'
  )
  // One the mapping file puts on a form (scanForms): what it opened in 1.0 has no place in 2.0.
  assert.equal(
    one(`select concat_ws('|', target_type, target_id = ${q(linkOf('industrial_form_definitions', F_CHECK))}, access_mode, action_config->>'formOnly') from forge_qr_codes where id = ${q(linkOf('qr_links', QR_CHOSEN))}`),
    'form|t|employee_number|true'
  )
  assert.match(notes, /QR "Guarding document": it opens the form the mapping file names \(scanForms\)/)
  // A supply request station: 2.0's station at the copied supply room, offering the items 1.0 offered (one isn't in
  // 2.0), notifying Dana, open to anyone as 1.0 allowed; its QR points at the station.
  const station = linkOf('qr_links', QR_STATION, 'forge_supply_stations')

  assert.equal(
    one(
      `select concat_ws('|', name, description, work_area, supply_location_id = ${q(linkOf('industrial_supply_locations', R_MAIN))}, location_id = ${q(mill)}, catalog_mode, item_ids = array[${q(linkOf('industrial_supply_items', IT_GLOVES))}]::uuid[], stock_display, allow_urgent, notify_user_ids = array[${q(dana)}]::uuid[], status) from forge_supply_stations where id = ${q(station)}`
    ),
    'Main crib requests|Gloves and plugs|Packing|t|t|items|t|hidden|f|t|active'
  )
  assert.equal(
    one(`select concat_ws('|', qr_number, target_type, target_id = ${q(station)}, access_mode, legacy_token_hash = ${q(sha256(TOKEN_STATION))}) from forge_qr_codes where id = ${q(linkOf('qr_links', QR_STATION, 'forge_qr_codes'))}`),
    'QR-00S1S2|supply_station|t|public_report|t'
  )
  // Each resolves as 2.0's scan page reads it: the copied QR, found by the 1.0 sticker's token hash.
  assert.deepEqual(
    rows(
      `select concat_ws('|', r.target_type, r.default_action) from forge_qr_codes q, lateral public.forge_resolve_qr_token(q.token) r where q.legacy_token_hash in (${[TOKEN_LOTO_DELETED, TOKEN_NOTHING, TOKEN_STATION].map(token => q(sha256(token))).join(', ')}) order by 1`
    ),
    ['loto_procedure|scan_menu', 'supply_station|scan_menu', 'unassigned|scan_menu']
  )
  for (const expected of [
    /"Screw conveyor LOTO": deleted \(archived\) in 1\.0, but a QR sticker still opens it there: copied as retired/,
    /"Screw conveyor LOTO": its equipment "Screw conveyor" was deleted in 1\.0; put on a new retired 2\.0 asset "Screw conveyor" \(AST-000004\)/,
    /QR "Screw conveyor lockout": its LOTO procedure was deleted in 1\.0, where the sticker still opens it/,
    /QR "Screw Conveyor LOTO QR" points at nothing in 1\.0, where it shows its name and "Report an issue"/,
    /QR "Main crib requests": 1 of its 2 items aren't copied to 2\.0/
  ]) {
    assert.match(notes, expected)
  }

  // The pump is restored in 1.0 (as 1.0's restore-archived-equipment script does). The next apply copies it, then its
  // LOTO procedure, and then its QR, the procedure's QR, their scans and the status change made from the pump's.
  source(`update industrial_equipment set archived_at = null, status = 'OUT_OF_SERVICE', updated_at = now() where id = ${q(EQ_PUMP)}`)
  // Its lockout is closed too, so it is copied, and LOTO can be switched.
  source(`update industrial_loto_records set status = 'CLOSED', updated_at = now() where id = ${q(LK_OPEN)}`)

  // Company drivers found after their people were copied. 2.0 made each a blank roster entry when their person became a
  // company driver: Sam's nobody touched, Kim's has a license someone entered in 2.0. 1.0 has Sam twice, once archived,
  // and one license PDF, uploaded on the DQF, as front and back.
  const [samPerson, kimPerson] = [P_SAM, P_CLASH].map(person => linkOf('industrial_personnel', person))

  target(`update forge_personnel set is_company_driver = true where id in (${q(samPerson)}, ${q(kimPerson)});
    update forge_dot_company_drivers set license_number = 'KEEP-20' where personnel_id = ${q(kimPerson)}`)
  const blankEntry = one(`select id from forge_dot_company_drivers where personnel_id = ${q(samPerson)}`)

  source(`
    insert into forge_documents (id, tenant_id, original_filename, stored_filename, object_key, bucket_name, mime_type, file_size_bytes, malware_scan_status, upload_status, uploaded_at, uploaded_by_user_id, source) values
      (${q(D_LICENSE)}, ${q(T)}, 'license.pdf', 'license.pdf', ${q(`tenants/${T}/dot/dqf/${P_SAM}/license.pdf`)}, 'forge-docs-test', 'application/pdf', 20480, 'CLEAN', 'COMPLETE', '2025-04-01 16:00+00', ${q(U_ADMIN)}, 'INDUSTRIAL_DOT_DQF');
    insert into industrial_fleet_drivers (id, tenant_id, personnel_id, personnel_name, employee_number, license_number, license_state, date_of_birth, status, source_system, source_payload, created_at, updated_at, archived_at) values
      (${q(DRV.SAM_OLD)}, ${q(T)}, ${q(P_SAM)}, 'Sam Ortiz', '7', 'OLD-1', 'TX', null, 'on_insurance', 'FORGE', '{}'::jsonb, '2022-01-05 12:00+00', '2023-01-05 12:00+00', '2023-01-05 12:00+00'),
      (${q(DRV.SAM)}, ${q(T)}, ${q(P_SAM)}, 'Sam Ortiz', null, 'SAM-1', 'AR', '1975-05-06', 'on_insurance', 'FORGE',
       ${json({ status: 'on_insurance', lastMvrDate: '2025-04-01', insuranceEffectiveDate: '2024-03-01', licenseFrontUpload: { documentId: D_LICENSE, fileName: 'license.pdf' }, licenseBackUpload: { documentId: D_LICENSE, fileName: 'license.pdf' },
         mvrAuditHistory: [{ year: 2024, auditedAt: '2024-04-05T00:00:00Z', auditedByName: 'Pat Lee' }] })}, '2024-01-05 12:00+00', '2025-04-01 12:00+00', null),
      (${q(DRV.KIM)}, ${q(T)}, ${q(P_CLASH)}, 'Kim Diaz', '42', 'KIM-10', 'AR', null, 'on_insurance', 'FORGE', '{}'::jsonb, '2024-01-05 12:00+00', '2024-01-05 12:00+00', null);
  `)

  // A document read after the copy is added; the policy goes on the pump once the pump is in 2.0.
  source(`insert into platform_document_acknowledgments (id, tenant_id, document_id, version_id, user_id, accepted_at) values (${q(DC.ACK_LATE)}, ${q(T)}, ${q(DC.SITE)}, ${q(DC.S1)}, ${q(U_ADMIN)}, '2025-09-01 15:00+00')`)

  // The press's sticker as an earlier copy left it: on the press, asking for an employee number.
  target(`update forge_qr_codes set target_type = 'asset', target_id = (select asset_id from forge_loto_procedures where id = ${q(pressLoto)}), access_mode = 'employee_number' where id = ${q(namedQr)}`)

  // apply again: only what's new
  const stickersBefore = stickerQrs()
  const again = cli(['apply', '--operator', 'Test Operator'])

  assert.equal(stickersBefore.length, 4)
  assert.deepEqual(stickerQrs(), stickersBefore, '1.0 stickers and labels are copied once')

  assert.equal(namedPlace(), 'loto_procedure|t|public_report', 'a draft LOTO sticker copied before is put right')

  assert.equal(linkOf('industrial_fleet_drivers', DRV.SAM), blankEntry, "1.0's entry becomes the blank one 2.0 made")
  assert.equal(
    one(`select concat_ws('|', driver_name, employee_number, license_number, license_state, date_of_birth, status, last_mvr_on, insurance_effective_on, insurance_removed_on is null, created_at::date) from forge_dot_company_drivers where personnel_id = ${q(samPerson)}`),
    'Sam Ortiz|7|SAM-1|AR|1975-05-06|on_insurance|2025-04-01|2024-03-01|t|2024-01-05',
    "the blank entry gets the details of 1.0's current entry, and keeps the employee number 1.0's entry hasn't"
  )
  assert.equal(linkOf('industrial_fleet_drivers', DRV.SAM_OLD, 'forge_dot_company_drivers.merged'), blankEntry, "1.0's archived entry for the same person doesn't replace them")
  assert.deepEqual(rows(`select concat_ws('|', kind, occurred_on) from forge_dot_mvr_events where company_driver_id = ${q(blankEntry)}`), ['sample_completed|2024-04-05'])
  assert.deepEqual(rows(`select concat_ws('|', slot, storage_bucket, file_name) from forge_dot_files where company_driver_id = ${q(blankEntry)}`), ['license|forge-1x-documents|license.pdf'], 'a license uploaded on the DQF, once though it is front and back')
  assert.equal(one(`select concat_ws('|', license_number, license_state is null, status) from forge_dot_company_drivers where personnel_id = ${q(kimPerson)}`), 'KEEP-20|t|pending_mvr', 'an entry filled in in 2.0 keeps its own details')
  assert.ok(linkOf('industrial_fleet_drivers', DRV.KIM, 'forge_dot_company_drivers.merged'))

  assert.match(again, /equipment\s+5\s+3\s+1\s+1/, 'the restored pump')
  assert.match(again, /\ndocuments\s+19\s+15\s+2\s+2/, 'the late acknowledgment, and the document on the pump')
  assert.equal(one(`select version_id = ${q(linkOf('platform_document_versions', DC.S1))} from forge_document_acknowledgments where id = ${q(linkOf('platform_document_acknowledgments', DC.ACK_LATE, 'forge_document_acknowledgments'))}`), 't')
  assert.equal(one(`select asset_id = ${q(linkOf('industrial_equipment', EQ_PUMP))} from forge_asset_documents where id = ${q(linkOf('industrial_equipment_document_links', DC.L_PUMP))}`), 't')
  assert.match(again, /loto\s+9\s+5\s+2\s+2/, "the pump's procedure and its lockout")
  assert.doesNotMatch(again, /before switching loto/)
  assert.equal(one(`select title || '|' || status from forge_legacy_records where id = ${q(linkOf('industrial_loto_records', LK_OPEN))}`), 'Seal swap|Closed')
  assert.match(again, /scan\s+28\s+18\s+5\s+5/, "the pump's QR and its procedure's, their scans and the status change")
  assert.match(again, /text_consents\s+2\s+2\s+0\s+0/, 'text consents are copied once')
  const pump = linkOf('industrial_equipment', EQ_PUMP)

  assert.equal(one(`select concat_ws('|', asset_number, status, location_id = ${q(northYard)}, description) from forge_assets where id = ${q(pump)}`), 'P-3|out_of_service|t|Out of service in 1.0: Leaking seal')
  const pumpQr = linkOf('qr_links', QR_PUMP)

  assert.equal(one(`select concat_ws('|', qr_number, target_type, target_id = ${q(pump)}, access_mode, legacy_token_hash = ${q(sha256(TOKEN_PUMP))}) from forge_qr_codes where id = ${q(pumpQr)}`), 'QR-000006|asset|t|public_report|t', 'QR-000001 is taken in 2.0, and four are on the stickers copied before')
  assert.equal(one(`select action from forge_qr_scans where qr_code_id = ${q(pumpQr)}`), 'out_of_service')
  assert.equal(
    one(`select concat_ws('|', from_status, to_status, reason, source, actor_personnel_id = ${q(sam)}, actor_name, changed_at at time zone 'UTC') from forge_asset_status_history where asset_id = ${q(pump)} and qr_code_id = ${q(pumpQr)}`),
    'active|out_of_service|Leaking seal|qr_scan|t|Sam Ortiz|2025-08-05 12:00:00'
  )
  assert.equal(one(`select next_value from forge_qr_sequences where organization_id = ${q(ORG)}`), '7', "2.0's numbering carries on after QR-000006")

  // The pump's LOTO procedure, from 1.0's child rows: on the pump's asset, approved, with its precautions, print text,
  // sequences, restoration check, steps and photos. 2.0 already has LOTO-7.
  const pumpLoto = linkOf('industrial_loto_procedures', LP_PUMP)

  assert.equal(
    one(`select concat_ws('|', procedure_number, asset_id = ${q(pump)}, status, revision_number, scope_text, description, effective_date, next_review_date, approved_at at time zone 'UTC', approved_by = ${q(dana)}, print_purpose, custom_data->>'forge_1x_approved_by', custom_data->>'forge_1x_attachments') from forge_loto_procedures where id = ${q(pumpLoto)}`),
    'LOTO-000008|t|approved|3|Seal replacement and PMs|Keep the spare seal kit at the pump.|2025-06-10|2026-06-09|2025-06-09 15:00:00|t|Protect the yard crew.|Dana Reyes|["pump-manual.pdf"]'
  )
  assert.deepEqual(JSON.parse(one(`select jsonb_build_array(precautions, shutdown_sequence, restoration_checks) from forge_loto_procedures where id = ${q(pumpLoto)}`)), [
    [
      { key: 'machine-general', category: 'General', text: 'Ensure machine has come to a complete stop before proceeding.' },
      { key: 'pump-hot', category: 'Thermal', text: 'The casing can be hot.' }
    ],
    [
      { step: 'Notify', description: 'Tell the yard crew.' },
      { step: 'Step 2', description: 'Stop the pump at the HMI.' }
    ],
    [{ key: 'clearance', label: 'Guards replaced / personnel clear' }]
  ])
  const pumpPoint = linkOf('industrial_loto_isolation_points', LI_PUMP)

  assert.equal(linkOf('industrial_loto_energy_sources', LE_PUMP), pumpPoint, "1.0's energy source and isolation point are one 2.0 energy source")
  assert.equal(
    one(`select concat_ws('|', energy_type, energy_code, source_name, magnitude, isolation_location, isolation_device, lockout_device, verification_method, replace(notes, chr(10), ' / ')) from forge_loto_energy_sources where id = ${q(pumpPoint)}`),
    'electrical|E-1|Electrical|480V|MCC-2 bucket 4|Open breaker and lock|Lock and Hasp|Try start at the local station|Location: MCC-2 bucket 4 — Device: Lock and Hasp / Motor feed'
  )
  assert.deepEqual(
    rows(`select concat_ws('|', step_type, title, verification_required, coalesce(verification_instructions, '-')) from forge_loto_steps where procedure_id = ${q(pumpLoto)} order by sort_order`),
    ['shutdown|Shut down equipment|f|-', 'isolate|Isolate energy: Lock and Hasp|f|-', 'verify|Verify isolation: Lock and Hasp|t|Verify zero energy: Try start at the local station']
  )
  assert.equal(linkOf('industrial_loto_steps', LS_VERIFY), one(`select id from forge_loto_steps where procedure_id = ${q(pumpLoto)} and step_type = 'verify'`))
  const lotoPhotos = rows(`select concat_ws('|', coalesce((energy_source_id = ${q(pumpPoint)})::text, 'equipment'), file_name, content_type, byte_size, coalesce(caption, '-'), jsonb_array_length(annotations), storage_path) from forge_loto_photos where procedure_id = ${q(pumpLoto)} order by energy_source_id nulls first`)

  assert.equal(lotoPhotos.length, 2, 'the equipment photo and the PNG on the point; the GIF stays behind')
  assert.match(lotoPhotos[0], new RegExp(`^equipment\\|pump\\.png\\|image/png\\|70\\|Pump 3 from the east\\|1\\|${ORG}/legacy-1x/${LP_PUMP}/equipment-[0-9a-f]{40}\\.png$`))
  assert.match(lotoPhotos[1], /^true\|mcc\.png\|image\/png\|70\|-\|0\|/)
  const lotoPhotoFile = path.join(EVIDENCE, 'forge-loto', ...lotoPhotos[0].split('|').pop().split('/'))

  assert.equal(fs.readFileSync(lotoPhotoFile).toString('base64'), PNG, "the photo is in 2.0's forge-loto storage")
  const pumpSnapshot = one(`select snapshot::text from forge_legacy_links where organization_id = ${q(ORG)} and source_table = 'industrial_loto_procedures' and source_id = ${q(LP_PUMP)}`)

  assert.ok(!pumpSnapshot.includes(PNG), "the procedure's link keeps its 1.0 row without the inline photos")
  assert.match(pumpSnapshot, /data:image\/png;base64,\(photo left out of this snapshot\)/)
  assert.match(pumpSnapshot, /Pump 3 from the east/, 'and with the rest of its payload')
  assert.equal(one(`select next_value from forge_loto_sequences where organization_id = ${q(ORG)}`), '9')
  const againReport = JSON.parse(fs.readFileSync(fs.readdirSync(OUT).filter(name => name.includes('-apply-') && name.endsWith('.json')).map(name => path.join(OUT, name)).sort().pop(), 'utf8'))
  const againNotes = againReport.problems.map(item => item.message).join('\n')

  for (const expected of [
    /"Pump 3 lockout": 2\.0 already has procedure number LOTO-7; this one is LOTO-000008/,
    /"Pump 3 lockout": photos not copied: 1 image\/gif, where 2\.0 keeps JPG, PNG and WebP/,
    /"Pump 3 lockout": 1 attachment\(s\) in 1\.0 \(pump-manual\.pdf\) aren't copied/,
    /1 QR code\(s\) on LOTO procedures are copied onto the procedure's equipment/,
    /1 QR code\(s\) copied before, on LOTO procedures that aren't approved, now open their procedure with a warning/,
    /1 QR code\(s\) copied before, on LOTO procedures, now let anyone who scans them report a problem/
  ]) {
    assert.match(againNotes, expected)
  }

  // The procedure's sticker opens the pump's scan menu, where View LOTO shows its approved procedure.
  const lotoQr = linkOf('qr_links', QR_LOTO)

  assert.equal(
    one(`select concat_ws('|', qr_number, target_type, target_id = ${q(pump)}, default_action, action_config->>'lotoView', legacy_token_hash = ${q(sha256('loto-token-' + RUN))}) from forge_qr_codes where id = ${q(lotoQr)}`),
    'QR-00C3D4|asset|t|scan_menu|true|t'
  )
  assert.equal(one(`select action from forge_qr_scans where qr_code_id = ${q(lotoQr)}`), 'view_loto')
  assert.doesNotMatch(againNotes, /QR "Pump 3 lockout": It linked to a LOTO procedure/)

  assert.match(again, /supplies\s+41\s+37\s+0\s+4/)
  assert.match(again, /training\s+20\s+16\s+0\s+6/, 'the merged course is not copied again')
  assert.match(again, /training_content\s+24\s+20\s+0\s+4/, 'course content is copied once')
  assert.match(again, /training_activity\s+12\s+10\s+0\s+2/, 'so are quizzes, progress and kiosks')
  assert.match(again, /training_people\s+1\s+1\s+0\s+0/, 'the person added for training records is not added twice')
  // An inspection, observation or JSA copied before is passed over whole, so its photos and signatures aren't counted again.
  assert.match(again, /photos\s+16\s+12\s+0\s+4/)
  assert.match(again, /certificates\s+3\s+2\s+0\s+1/)
  assert.equal(one(`select jsonb_array_length(answers->'photos') from forge_form_submissions where id = ${q(linkOf('industrial_form_submissions', S_SIGN))}`), '1', 'the photo answer is not added twice')

  assert.match(again, /incidents\s+4\s+4\s+0\s+1/)
  assert.match(again, /files\s+7\s+3\s+0\s+4/)
  assert.match(again, /discipline\s+4\s+3\s+0\s+1/)
  assert.match(again, /sanitation\s+26\s+22\s+0\s+4/)
  assert.match(again, /printing\s+23\s+19\s+0\s+4/)
  assert.equal(one(`select count(*) || '|' || (select count(*) from forge_print_job_events where organization_id = ${q(ORG)}) from forge_print_jobs where organization_id = ${q(ORG)}`), '4|3', 'print history is copied once')
  assert.match(again, /workers_comp\s+25\s+17\s+0\s+8/)
  assert.match(again, /inspections\s+9\s+6\s+0\s+3/)
  assert.match(again, /observations\s+9\s+7\s+0\s+2/)
  assert.match(again, /jsas\s+4\s+3\s+0\s+1/)
  assert.match(again, /\ndot\s+11\s+8\s+0\s+3/, '5 DQF rows and 6 other records')
  assert.match(again, /fleet\s+15\s+9\s+3\s+3/, '5 vehicles, 2 drivers and 3 new ones (and a demo one), 5 DVIRs')
  assert.match(again, /corrective_actions\s+4\s+4\s+0\s+1/)
  assert.equal(one(`select count(*) from forge_corrective_actions where organization_id = ${q(ORG)}`), '5')
  assert.match(again, /forms\s+8\s+8\s+0\s+2/)
  assert.equal(one(`select count(*) from forge_form_submissions where organization_id = ${q(ORG)}`), '6')
  assert.equal(one(`select count(*) from forge_incidents where organization_id = ${q(ORG)}`), '4')

  // Pairs an earlier copy brought over as two completions each: the next apply keeps one, moves the other's attachment
  // and what only it has across, and archives it. One somebody already archived in 2.0 is left alone.
  const extraOnline = id()
  const extraPaper = id()
  const extraFile = id()

  target(`
    update forge_training_completions set expires_at = null, notes = 'Attempt 1 in 1.0, passing mark 80%' where id = ${q(online)};
    insert into forge_training_completions (id, organization_id, course_id, personnel_id, completed_at, expires_at, score, result, source, approval_status, notes) values
      (${q(extraOnline)}, ${q(ORG)}, ${q(loto)}, ${q(pat)}, '2025-06-10 15:00+00', '2026-06-10', 85, 'passed', 'manual', 'approved', E'Night shift\\n\\nAttempt 1 in 1.0.');
    insert into forge_training_completions (id, organization_id, course_id, personnel_id, completed_at, score, result, source, approval_status, notes) values
      (${q(extraPaper)}, ${q(ORG)}, ${q(loto)}, ${q(sam)}, '2025-02-10 15:00+00', 95, 'passed', 'online', 'approved', 'Attempt 1 in 1.0, passing mark 80%');
    insert into forge_training_completion_files (id, organization_id, completion_id, storage_bucket, storage_path, file_name, content_type, byte_size) values
      (${q(extraFile)}, ${q(ORG)}, ${q(extraOnline)}, 'forge-1x-documents', ${q(`tenants/${T}/training-records/${TR_ONLINE}/night.pdf`)}, 'night.pdf', 'application/pdf', 100);
    update forge_legacy_links set target_id = ${q(extraOnline)} where organization_id = ${q(ORG)} and source_table = 'industrial_training_records' and source_id = ${q(TR_ONLINE)};
    update forge_legacy_links set target_id = ${q(extraPaper)} where organization_id = ${q(ORG)} and source_table = 'industrial_training_completions' and source_id = ${q(TC_PAPER)};
  `)
  assert.equal(lotoLive(pat), '3')
  assert.match(cli(['apply', '--operator', 'Test Operator']), /training\s+20\s+14\s+2\s+6/, 'both pairs are merged')
  assert.equal(lotoLive(pat), '2')
  assert.equal(lotoLive(sam), '1')
  assert.equal(onlineRow(), 'online|85.00|2026-06-10|t|t|Attempt 1 in 1.0, passing mark 80%\n\nNight shift')
  assert.equal(linkOf('industrial_training_records', TR_ONLINE), online)
  assert.equal(linkOf('industrial_training_completions', TC_PAPER), paperRecord)
  assert.equal(one(`select completion_id from forge_training_completion_files where id = ${q(extraFile)}`), online, 'the attachment is on the completion that stays')
  assert.deepEqual(rows(`select archive_reason from forge_training_completions where id in (${q(extraOnline)}, ${q(extraPaper)}) and archived_at is not null`), Array(2).fill('Duplicate: Forge 1.0 kept this course completion twice.'))

  target(`update forge_legacy_links set target_id = ${q(extraPaper)} where organization_id = ${q(ORG)} and source_table = 'industrial_training_completions' and source_id = ${q(TC_PAPER)};`)
  assert.match(cli(['apply', '--operator', 'Test Operator']), /training\s+20\s+16\s+0\s+6/, 'one already archived: nothing to merge')
  assert.equal(lotoLive(sam), '1')

  // A medical refusal an earlier copy made Other, before 2.0 had the type: the next apply gives it its type and form,
  // once, and leaves alone one somebody has since changed in 2.0.
  const refusal = linkOf('industrial_incidents', I_REFUSAL)

  target(`update forge_incidents set incident_type = 'other', medical_refusal = null where id = ${q(refusal)};`)
  assert.match(cli(['verify', '--operator', 'Test Operator'], { fail: true }), /\[incidents\] 1 record\(s\) still to copy/)
  assert.match(cli(['apply', '--operator', 'Test Operator']), /incidents\s+4\s+3\s+1\s+1/)
  assert.equal(one(`select incident_type from forge_incidents where id = ${q(refusal)}`), 'medical_refusal')
  assert.deepEqual(JSON.parse(one(`select medical_refusal from forge_incidents where id = ${q(refusal)}`)), refusalForm)
  assert.match(cli(['apply', '--operator', 'Test Operator']), /incidents\s+4\s+4\s+0\s+1/)
  target(`update forge_incidents set incident_type = 'injury' where id = ${q(refusal)};`)
  assert.match(cli(['apply', '--operator', 'Test Operator']), /incidents\s+4\s+4\s+0\s+1/, 'changed in 2.0 since: left as it is')
  assert.equal(one(`select incident_type from forge_incidents where id = ${q(refusal)}`), 'injury')
  target(`update forge_incidents set incident_type = 'medical_refusal' where id = ${q(refusal)};`)
  assert.equal(one(`select count(*) from forge_personnel where organization_id = ${q(ORG)}`), '5', 'the 4 copied, and the former employee from training records')

  // A module can't be switched before verify.
  assert.match(cli(['switch', '--module', 'incidents', '--operator', 'Test Operator'], { fail: true }), /must be a successful verify/)

  checkCatchUp()

  // verify, then switch
  assert.match(cli(['verify', '--operator', 'Test Operator']), /Verified/)
  assert.match(cli(['switch', '--module', 'incidents', '--operator', 'Test Operator']), /moved to 2\.0/)
  assert.equal(one(`select switched_by from forge_legacy_module_cutover where organization_id = ${q(ORG)} and module = 'incidents'`), 'Test Operator')
  assert.match(cli(['switch', '--module', 'corrective_actions', '--operator', 'Test Operator']), /moved to 2\.0/)
  assert.match(cli(['switch', '--module', 'forms', '--operator', 'Test Operator']), /moved to 2\.0/)
  assert.match(cli(['switch', '--module', 'training', '--operator', 'Test Operator']), /moved to 2\.0/)
  assert.match(cli(['switch', '--module', 'documents', '--operator', 'Test Operator']), /moved to 2\.0/)
  assert.match(cli(['switch', '--module', 'loto', '--operator', 'Test Operator']), /moved to 2\.0/)
  assert.match(cli(['switch', '--module', 'calendar', '--operator', 'Test Operator']), /moved to 2\.0/)
  assert.match(cli(['switch', '--module', 'inspections', '--operator', 'Test Operator']), /moved to 2\.0/)
  assert.match(cli(['switch', '--module', 'observations', '--operator', 'Test Operator']), /moved to 2\.0/)
  assert.match(cli(['switch', '--module', 'jsas', '--operator', 'Test Operator']), /moved to 2\.0/)
  assert.match(cli(['switch', '--module', 'fleet', '--operator', 'Test Operator']), /moved to 2\.0/)
  assert.match(cli(['switch', '--module', 'dot', '--operator', 'Test Operator']), /moved to 2\.0/)
  // A signed form with no company PDF in 2.0 blocks switching workers' comp. Once the PDF is there, the next apply copies
  // the form, voided as it was, onto its case, which is archived.
  assert.match(cli(['switch', '--module', 'workers_comp', '--operator', 'Test Operator'], { fail: true }), /workers_comp can't be switched: 2 thing\(s\) to settle: signed workers' comp forms/)
  source(`update industrial_attachments set size_bytes = 77 where id = ${q(ATT.NO_SIZE)}`)
  target(wcTemplate('hipaa_authorization'))
  assert.match(cli(['apply', '--operator', 'Test Operator']), /workers_comp\s+25\s+17\s+2\s+6/)
  const hipaa = wcLink('forms', 'F_HIPAA')

  assert.equal(
    one(`select concat_ws('|', f.status, c.status, f.void_reason, f.voided_at at time zone 'UTC', f.field_data->>'provider_name', f.field_data->>'initial_release_records', f.signature_path like '%.jpg') from forge_wc_case_forms f join forge_wc_cases c on c.id = f.case_id where f.id = ${q(hipaa)}`),
    'voided|archived|Wrong clinic|2025-07-24 15:00:00|SECRETPROVIDER|PL|t'
  )
  assert.match(cli(['verify', '--operator', 'Test Operator']), /Verified/)
  assert.match(cli(['switch', '--module', 'workers_comp', '--operator', 'Test Operator']), /moved to 2\.0/)
  const signatureCopy = fs.readFileSync(signatureFile)

  fs.rmSync(signatureFile)
  assert.match(cli(['verify', '--operator', 'Test Operator'], { fail: true }), new RegExp(`\\[workers_comp\\] Photo ${WC.F_ACK} is recorded in 2\\.0, but .* isn't in .*forge-wc-forms`))
  fs.writeFileSync(signatureFile, signatureCopy)
  assert.match(cli(['verify', '--operator', 'Test Operator']), /Verified/)
  // An alert still active in 1.0, and signs that read 1.0's address, hold the switch. Once the all-clear is given (and the
  // draft has been sent and cleared too), the next apply brings both across, finished.
  assert.match(cli(['switch', '--module', 'emergency_alerts', '--operator', 'Test Operator'], { fail: true }), /emergency_alerts can't be switched: 2 thing\(s\) to settle/)
  // And a group made in 1.0 since, on an apply that copies no text consents (which would let Messaging be written to).
  source(`
    insert into industrial_emergency_alert_groups (id, tenant_id, name, group_type, location_id, dynamic, enabled) values (${q(EA.G_LATE)}, ${q(T)}, 'Whole mill', 'DYNAMIC', ${q(SITE_MILL)}, true, true);
    insert into industrial_emergency_alert_versions (id, tenant_id, alert_id, version_number, change_type, headline, short_message, instructions, severity, created_by_user_id, created_at) values (${q(EA.V_CLEAR)}, ${q(T)}, ${q(EA.OPEN)}, 2, 'ALL_CLEAR', 'ALL CLEAR: Water is off', 'Water is back.', 'Water is back.', 'MINOR', ${q(U_ADMIN)}, now());
    update industrial_emergency_alerts set status = 'CLEARED', issued_at = coalesce(issued_at, created_at), cleared_at = now(), closed_at = now(), updated_at = now() where id in (${q(EA.OPEN)}, ${q(EA.DRAFT)});
  `)
  fs.writeFileSync(mapPath, JSON.stringify({ ...JSON.parse(fs.readFileSync(mapPath, 'utf8')), alertSignFeeds: 'leave' }, null, 2))
  assert.match(cli(['apply', '--operator', 'Test Operator']), /emergency_alerts\s+11\s+6\s+3\s+2/)
  assert.equal(one(`select concat_ws('|', status, audience->>'scope', recipient_count) from forge_emergency_alerts where id = ${q(linkOf('industrial_emergency_alerts', EA.OPEN, 'forge_emergency_alerts'))}`), 'cleared|company|0')
  assert.equal(one(`select concat_ws('|', name, location_ids = array[${q(mill)}]::uuid[]) from forge_msg_groups where id = ${q(linkOf('industrial_emergency_alert_groups', EA.G_LATE))}`), 'Whole mill|t')
  assert.deepEqual(rows(`select concat_ws('|', kind, message) from forge_emergency_alert_updates where alert_id = ${q(linkOf('industrial_emergency_alerts', EA.DRAFT, 'forge_emergency_alerts'))}`), ['issued|Lock the gates.'], 'an alert 1.0 kept no steps for')
  assert.match(cli(['verify', '--operator', 'Test Operator']), /Verified/)
  assert.match(cli(['switch', '--module', 'emergency_alerts', '--operator', 'Test Operator']), /moved to 2\.0/)
  // A recordable case with no location blocks switching OSHA until the mapping file says where it goes.
  assert.match(cli(['switch', '--module', 'osha', '--operator', 'Test Operator'], { fail: true }), /osha can't be switched: 1 recordable OSHA case/)

  // An uploaded photo missing from storage fails verify; with no store set, verify says it didn't check.
  const photoCopy = fs.readFileSync(uploadedFile)

  fs.rmSync(uploadedFile)
  assert.match(cli(['verify', '--operator', 'Test Operator'], { fail: true }), /\[photos\] Photo industrial_corrective_actions:.* isn't in /)
  fs.writeFileSync(uploadedFile, photoCopy)
  // And a LOTO photo missing from forge-loto.
  const lotoPhotoCopy = fs.readFileSync(lotoPhotoFile)

  fs.rmSync(lotoPhotoFile)
  assert.match(cli(['verify', '--operator', 'Test Operator'], { fail: true }), new RegExp(`\\[loto\\] Photo ${LP_PUMP} is recorded in 2\\.0, but ${ORG}/legacy-1x/.* isn't in .*forge-loto`))
  fs.writeFileSync(lotoPhotoFile, lotoPhotoCopy)
  assert.match(cli(['verify', '--operator', 'Test Operator'], { env: { FORGE_2X_EVIDENCE_STORE: '' } }), /Verified/)

  // An active 1.0 sticker 2.0 has no place for blocks switching scan until the company decides. Here: onto its site's
  // location (the training board is at North Yard). The retired kit QR goes on its site too, disabled.
  assert.match(cli(['switch', '--module', 'scan', '--operator', 'Test Operator'], { fail: true }), /scan can't be switched: 2 active 1\.0 QR code/)
  fs.writeFileSync(mapPath, JSON.stringify({ ...JSON.parse(fs.readFileSync(mapPath, 'utf8')), scanUnplaced: 'location' }, null, 2))
  assert.match(cli(['apply', '--operator', 'Test Operator']), /scan\s+28\s+23\s+2\s+3/)
  assert.equal(one(`select concat_ws('|', target_type, target_id = ${q(northYard)}, status, default_action) from forge_qr_codes where id = ${q(linkOf('qr_links', QR_TRAIN))}`), 'location|t|active|scan_menu')
  assert.equal(one(`select concat_ws('|', target_id = ${q(mill)}, status) from forge_qr_codes where id = ${q(linkOf('qr_links', QR_KIT))}`), 't|disabled')
  assert.doesNotMatch(cli(['verify', '--operator', 'Test Operator']), /before switching scan/)
  assert.match(cli(['switch', '--module', 'scan', '--operator', 'Test Operator']), /moved to 2\.0/)

  // Once scan is in 2.0, a sticker's settings are 2.0's: a later copy leaves them alone.
  target(`update forge_qr_codes set access_mode = 'signed_in' where id = ${q(linkOf('qr_links', QR_LOTO))}`)

  // The user decides where unplaced drafts go: once the mapping says so, the next apply copies them there.
  fs.writeFileSync(mapPath, JSON.stringify({ ...JSON.parse(fs.readFileSync(mapPath, 'utf8')), oshaUnplaced: { pending: `site:${SITE_MILL}`, recordable: 'skip' } }, null, 2))
  assert.match(cli(['apply', '--operator', 'Test Operator']), /Copied/)
  assert.equal(one(`select access_mode from forge_qr_codes where id = ${q(linkOf('qr_links', QR_LOTO))}`), 'signed_in')
  assert.equal(placed(C_UNPLACED, `location_id = ${q(mill)}, recordability`), 't|pending', "oshaUnplaced.pending put it on the Main Mill's log")
  assert.equal(linkOf('industrial_osha_cases', C_UNPLACED_RECORDABLE), '', 'recordable ones still skipped')
  assert.match(cli(['verify', '--operator', 'Test Operator']), /NEEDS A DECISION before switching osha/)
  assert.match(cli(['switch', '--module', 'osha', '--operator', 'Test Operator'], { fail: true }), /osha can't be switched/)
  fs.writeFileSync(mapPath, JSON.stringify({ ...JSON.parse(fs.readFileSync(mapPath, 'utf8')), oshaUnplaced: { pending: `site:${SITE_MILL}`, recordable: `site:${SITE_MILL}` } }, null, 2))
  assert.match(cli(['apply', '--operator', 'Test Operator']), /Copied/)
  assert.equal(placed(C_UNPLACED_RECORDABLE, `location_id = ${q(mill)}, recordability`), 't|recordable', 'once decided, the recordable case is on the Main Mill log')
  assert.doesNotMatch(cli(['verify', '--operator', 'Test Operator']), /NEEDS A DECISION/)
  assert.match(cli(['switch', '--module', 'osha', '--operator', 'Test Operator']), /moved to 2\.0/)

  // A sticker scanned in 1.0 after the copy is no change to its QR: verify wants the new scan copied, and apply copies
  // it and catches the QR's counters up.
  source(`insert into industrial_qr_link_scan_events (id, tenant_id, qr_link_id, scanned_at, action, result, anonymous, metadata, source_system) values (${q(EV_LATER)}, ${q(T)}, ${q(QR_LOC)}, '2025-09-01 12:00+00', 'CONTEXT', 'OK', true, '{}'::jsonb, 'FORGE');
    update qr_links set scan_count = scan_count + 1, last_scanned_at = '2025-09-01 12:00+00', updated_at = now() + interval '1 minute' where id = ${q(QR_LOC)};`)
  const scanned = cli(['verify', '--operator', 'Test Operator'], { fail: true })

  assert.match(scanned, /\[scan\] 1 record\(s\) still to copy/)
  assert.doesNotMatch(scanned, /changed in 1\.0/, 'a scan is not a change to the QR')
  assert.match(cli(['apply', '--operator', 'Test Operator']), /scan\s+29\s+25\s+1\s+3/)
  assert.equal(one(`select scan_count || '|' || (last_scanned_at at time zone 'UTC') from forge_qr_codes where id = ${q(packing)}`), '4|2025-09-01 12:00:00')
  assert.match(cli(['verify', '--operator', 'Test Operator']), /Verified/)

  // A change in 1.0 after the copy fails verify, and then switching is refused, until it's accepted.
  source(`update industrial_personnel set phone = '555-0199', updated_at = now() + interval '1 minute' where id = ${q(P_SAM)}`)
  // A QR's settings changed in 1.0 are a change too.
  source(`update qr_links set label = 'Packing floor east' where id = ${q(QR_LOC)}`)
  const changed = cli(['verify', '--operator', 'Test Operator'], { fail: true })

  assert.match(changed, new RegExp(`qr_links ${QR_LOC} changed in 1\\.0 after it was copied`))
  assert.match(changed, /\[personnel\] 1 copied record\(s\) changed in 1\.0 since: apply again/)
  assert.match(cli(['verify', '--operator', 'Test Operator', '--accept-changed', 'yes'], { fail: true }), /apply again/, "a change apply can bring across isn't one to accept")
  assert.match(cli(['apply', '--operator', 'Test Operator']), /Copied/)
  assert.equal(one(`select phone from forge_personnel where id = ${q(linkOf('industrial_personnel', P_SAM))}`), '555-0199')
  assert.match(cli(['switch', '--module', 'personnel', '--operator', 'Test Operator'], { fail: true }), /must be a successful verify/)
  assert.match(cli(['verify', '--operator', 'Test Operator', '--accept-changed', 'yes']), /Verified/)

  // Changes that leave no timestamp are found too: a role revoked in 1.0, and a 300A detail changed in a setting.
  source(`update membership_role_assignments set status = 'REVOKED', revoked_at = now() where tenant_id = ${q(T)}`)
  assert.match(cli(['verify', '--operator', 'Test Operator'], { fail: true }), new RegExp(`users ${U_ADMIN} changed in 1\\.0`))
  source(`update tenant_settings set value_json = jsonb_set(value_json, '{milling,2025,totalHoursWorked}', '82000') where tenant_id = ${q(T)} and setting_key = 'osha.form300A.divisions'`)
  assert.match(cli(['verify', '--operator', 'Test Operator'], { fail: true }), /osha_form300a division:milling:2025 changed in 1\.0/)
  assert.match(cli(['verify', '--operator', 'Test Operator', '--accept-changed', 'yes']), /Verified/)

  // A file attached in 1.0 after the copy: verify fails until it's copied; apply adds just that file.
  source(`update industrial_incidents set source_payload = jsonb_set(source_payload, '{attachments}', source_payload->'attachments' || ${json([{ documentId: D_LATER, fileName: 'later.docx' }])}), updated_at = now() + interval '1 minute' where id = ${q(I_APP)}`)
  assert.match(cli(['verify', '--operator', 'Test Operator', '--accept-changed', 'yes'], { fail: true }), /\[files\] 1 record\(s\) still to copy/)
  assert.match(cli(['apply', '--operator', 'Test Operator']), /files\s+8\s+3\s+1\s+4/)
  assert.equal(one(`select evidence_type || '|' || size_bytes from forge_record_evidence where id = ${q(linkOf('forge_documents', D_LATER))}`), 'document|30000')
  assert.match(cli(['verify', '--operator', 'Test Operator', '--accept-changed', 'yes']), /Verified/)

  checkStickersLater()
  checkMessagingLater()
  checkHelpDeskLater()
  checkTasksLater()
  checkRecordsLater()

  // A deleted 2.0 record fails verify.
  target(`update forge_osha_cases set incident_id = null where incident_id = ${q(linkOf('industrial_incidents', I_NODATE))}; delete from forge_incident_people where incident_id = ${q(linkOf('industrial_incidents', I_NODATE))}; delete from forge_incidents where id = ${q(linkOf('industrial_incidents', I_NODATE))};`)
  assert.match(cli(['verify', '--operator', 'Test Operator'], { fail: true }), /its 2\.0 record is gone/)

  // The 2.0 company is paired with this 1.0 company only.
  assert.throws(
    () => execFileSync(process.execPath, ['--experimental-strip-types', '--no-warnings', CLI, 'plan', '--tenant', OTHER_T, '--org', ORG, ...SOURCE_ARGS, '--out', OUT], { stdio: ['pipe', 'pipe', 'pipe'] }),
    error => /already copied from 1\.0 company/.test(String(error.stderr))
  )
  assert.throws(() => target(`insert into forge_legacy_migration_runs (organization_id, source_tenant_id, modules, mode, operator) values (${q(ORG)}, ${q(OTHER_T)}, array['users'], 'apply', 'x')`), /already paired/)

  console.log('legacy-migration-db: all checks passed')
}

try {
  main()
} finally {
  cleanup()
}
