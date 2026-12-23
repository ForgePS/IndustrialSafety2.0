/**
 * Port slice 23c browser checks: Import Center follow-ups.
 *
 * - The import types without a browser test until now, each with a small file through preview, run and rollback:
 *   locations, training records, fleet vehicles and chemical containers.
 * - An Excel workbook (.xlsx, built in the test) with two sheets: the "People" sheet is picked on upload, its date
 *   cell lands as the hire date, and the job page says which sheet was read.
 * - A file carrying the EICAR anti-virus test string is quarantined: no file kept, no mapping or run, the scan result
 *   and an audit entry. (The string is assembled at run time and posted from memory; it is never written to disk.)
 * - "Run in the background": the toggle hands the run to the scheduled worker and back; /api/imports/cron finishes it.
 * - Slice 23e: choosing a workbook lists its sheets (POST /imports/sheets) in a select; the sheet chosen there is the
 *   one read. A run whose starter lost the rights shows "Take over the run"; taking it over records the admin as the
 *   person it runs as, with a journal entry, and the admin can then finish it.
 *
 * Clean-up removes only this run's tagged records, as supabase_admin in replica mode, children first.
 *
 * Run from apps/web: SMOKE_BASE_URL=http://localhost:3000 npx playwright test tests/port-s23c-imports.spec.cjs --reporter=line --workers=1
 */
const fs = require('fs')
const path = require('path')
const zlib = require('zlib')
const crypto = require('crypto')
const { execSync } = require('child_process')
const { test, expect } = require('@playwright/test')

for (const file of ['../.env.local', '../.env']) {
  const envPath = path.join(__dirname, file)

  if (!fs.existsSync(envPath)) continue
  for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const match = line.match(/^([A-Z0-9_]+)=(.*)$/)

    if (match && !process.env[match[1]]) process.env[match[1]] = match[2].replace(/^"(.*)"$/, '$1')
  }
}

const baseURL = process.env.SMOKE_BASE_URL || 'http://127.0.0.1:3000'
const API_URL = process.env.API_URL || process.env.NEXT_PUBLIC_SUPABASE_URL
const SERVICE_ROLE_KEY = process.env.SERVICE_ROLE_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY
const CRON_SECRET = process.env.FORGE_CRON_SECRET
const DB_CONTAINER = process.env.SUPABASE_DB_CONTAINER || 'supabase_db_forge-industrial-safety-2-0'
const ORG = '20000000-0000-4000-8000-000000000100'
const LOCATION = '20000000-0000-4000-8000-000000000300'
const ADMIN = '20000000-0000-4000-8000-000000000001'
const USER = '20000000-0000-4000-8000-000000000002'
const TAG = 'PW-S23c'
const RUN = Date.now().toString().slice(-6)
const NAME = `${TAG} ${RUN}`
const LAST = `Imp23c ${RUN}`
const fixture = { vins: [] }

test.describe.configure({ mode: 'serial' })
test.setTimeout(900000)

const rest = async (pathname, { method = 'GET', body } = {}) => {
  const response = await fetch(API_URL + '/rest/v1/' + pathname, {
    method,
    headers: { apikey: SERVICE_ROLE_KEY, Authorization: 'Bearer ' + SERVICE_ROLE_KEY, 'Content-Type': 'application/json', Prefer: 'return=representation' },
    body: body ? JSON.stringify(body) : undefined
  })
  const text = await response.text()

  if (!response.ok) throw new Error(`${method} ${pathname} failed: ${text}`)

  return text ? JSON.parse(text) : null
}

const rpc = (name, args) => rest('rpc/' + name, { method: 'POST', body: args })

const psql = sql => execSync(`docker exec -i ${DB_CONTAINER} psql -U supabase_admin -d postgres -v ON_ERROR_STOP=1 -q -t -A`, { input: sql, stdio: ['pipe', 'pipe', 'pipe'] }).toString()

// The content type stored with an uploaded import file: Supabase Storage's object metadata, or the S3
// object's Content-Type off Supabase (FORGE_STORAGE_PROVIDER=s3, keys <prefix><bucket>/<path>).
const storedContentType = async storagePath => {
  if (process.env.FORGE_STORAGE_PROVIDER !== 's3') {
    return psql(`select metadata->>'mimetype' from storage.objects where bucket_id = 'forge-imports' and name = '${storagePath}';`).trim()
  }

  const { S3Client, HeadObjectCommand } = require('@aws-sdk/client-s3')
  const client = new S3Client({ region: process.env.AWS_REGION || 'us-east-1', endpoint: process.env.FORGE_S3_ENDPOINT || undefined, forcePathStyle: Boolean(process.env.FORGE_S3_ENDPOINT) })
  const head = await client.send(new HeadObjectCommand({ Bucket: process.env.FORGE_S3_BUCKET, Key: `${process.env.FORGE_S3_KEY_PREFIX || ''}forge-imports/${storagePath}` }))

  return head.ContentType
}

const open = async (page, url) => {
  await page.goto(baseURL + url, { timeout: 240000 })
  await page.waitForLoadState('networkidle')
}

async function login(page, email = 'admin@forge2.local') {
  await page.goto(baseURL + '/auth/login', { timeout: 240000 })
  await page.locator('input[name="email"]').fill(email)
  await page.locator('input[name="password"]').fill('ForgeDev2!')
  await page.getByRole('button', { name: /Sign in to Forge Industrial Safety 2\.0/i }).click()
  await page.waitForURL(url => !url.pathname.startsWith('/auth/login'), { timeout: 240000 })
}

const csv = rows => rows.map(cells => cells.map(cell => `"${String(cell).replace(/"/g, '""')}"`).join(',')).join('\r\n')

const fileName = (label, ext = 'csv') => `${TAG}-${label}-${RUN}.${ext}`

/** Upload a file on /imports/new and land on the import's page. */
const upload = async (page, type, name, buffer, { mimeType = 'text/csv', sheet } = {}) => {
  await open(page, '/imports/new')
  const form = page.locator('[data-import-upload]')

  await form.locator('select[name="type"]').selectOption(type)
  await form.locator('input[name="file"]').setInputFiles({ name, mimeType, buffer })
  // A workbook's sheets are listed in a select once /imports/sheets has read them.
  if (sheet) await form.locator('[data-import-sheet-select]').selectOption(sheet, { timeout: 120000 })
  await form.locator('[data-import-upload-submit]').click()
  await page.waitForURL(url => /^\/imports\/[0-9a-f-]{36}$/.test(url.pathname), { timeout: 240000 })
  await page.waitForLoadState('networkidle')

  return new URL(page.url()).pathname.split('/').pop()
}

const uploadCsv = (page, type, label, rows) => upload(page, type, fileName(label), Buffer.from(csv(rows)))

const checkFile = async page => {
  await page.locator('[data-import-validate]').click()
  await expect(page.locator('[data-import-step="preview"]')).toBeVisible({ timeout: 240000 })
}

const runIt = async page => {
  await page.locator('[data-import-run]').click()
  await expect(page.locator('[data-import-status="completed"]')).toBeVisible({ timeout: 300000 })
}

const rollBack = async (page, { reason = 'Test import', status = 'rolled_back' } = {}) => {
  const rollback = page.locator('[data-import-rollback]')

  await rollback.locator('textarea[name="rollback_reason"]').fill(reason)
  await rollback.locator('[data-import-rollback-start]').click()
  await expect(page.locator(`[data-import-status="${status}"]`)).toBeVisible({ timeout: 300000 })
}

const jobRow = async id => (await rest(`forge_import_jobs?id=eq.${id}&select=*`))[0]

// A tiny zip writer (deflate) for building .xlsx workbooks in memory.
const crc32 = buffer => {
  let crc = ~0

  for (const byte of buffer) {
    crc ^= byte
    for (let k = 0; k < 8; k += 1) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1))
  }

  return ~crc >>> 0
}

const zip = files => {
  const locals = []
  const centrals = []
  let offset = 0

  for (const [name, content] of Object.entries(files)) {
    const data = Buffer.from(content, 'utf8')
    const packed = zlib.deflateRawSync(data)
    const nameBytes = Buffer.from(name, 'utf8')
    const local = Buffer.alloc(30)

    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(8, 8)
    local.writeUInt32LE(crc32(data), 14)
    local.writeUInt32LE(packed.length, 18)
    local.writeUInt32LE(data.length, 22)
    local.writeUInt16LE(nameBytes.length, 26)
    const central = Buffer.alloc(46)

    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(20, 4)
    central.writeUInt16LE(20, 6)
    central.writeUInt16LE(8, 10)
    central.writeUInt32LE(crc32(data), 16)
    central.writeUInt32LE(packed.length, 20)
    central.writeUInt32LE(data.length, 24)
    central.writeUInt16LE(nameBytes.length, 28)
    central.writeUInt32LE(offset, 42)
    locals.push(local, nameBytes, packed)
    centrals.push(central, nameBytes)
    offset += local.length + nameBytes.length + packed.length
  }
  const dir = Buffer.concat(centrals)
  const end = Buffer.alloc(22)

  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(Object.keys(files).length, 8)
  end.writeUInt16LE(Object.keys(files).length, 10)
  end.writeUInt32LE(dir.length, 12)
  end.writeUInt32LE(offset, 16)

  return Buffer.concat([...locals, dir, end])
}

const xml = value => String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
const cellRef = (column, row) => String.fromCharCode(65 + column) + row

/** A sheet: strings as inline strings, { date: serial } as a date-formatted number. */
const sheetXml = rows =>
  '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>' +
  rows
    .map(
      (cells, index) =>
        `<row r="${index + 1}">` +
        cells
          .map((cell, column) =>
            cell && typeof cell === 'object' ? `<c r="${cellRef(column, index + 1)}" s="1"><v>${cell.date}</v></c>` : `<c r="${cellRef(column, index + 1)}" t="inlineStr"><is><t>${xml(cell)}</t></is></c>`
          )
          .join('') +
        '</row>'
    )
    .join('') +
  '</sheetData></worksheet>'

const workbook = sheets =>
  zip({
    '[Content_Types].xml':
      '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/></Types>',
    'xl/workbook.xml':
      '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>' +
      sheets.map((sheet, index) => `<sheet name="${xml(sheet.name)}" sheetId="${index + 1}" r:id="rId${index + 1}"/>`).join('') +
      '</sheets></workbook>',
    'xl/_rels/workbook.xml.rels':
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      sheets.map((_, index) => `<Relationship Id="rId${index + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${index + 1}.xml"/>`).join('') +
      '</Relationships>',
    'xl/styles.xml': '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><cellXfs count="2"><xf numFmtId="0"/><xf numFmtId="14" applyNumberFormat="1"/></cellXfs></styleSheet>',
    ...Object.fromEntries(sheets.map((sheet, index) => [`xl/worksheets/sheet${index + 1}.xml`, sheetXml(sheet.rows)]))
  })

const VIN_CHARS = 'ABCDEFGHJKLMNPRSTUVWXYZ0123456789'
const randomVin = () => Array.from(crypto.randomBytes(17), byte => VIN_CHARS[byte % VIN_CHARS.length]).join('')

test.beforeAll(async () => {
  fixture.savedSettings = psql(`select row_to_json(s) from public.forge_import_settings s where organization_id = '${ORG}';`).trim()
  psql(`delete from public.forge_import_settings where organization_id = '${ORG}';`)
  fixture.location = (await rest(`locations?id=eq.${LOCATION}&select=name,code`))[0]

  // A person and a course for the training records.
  const [person] = await rest('forge_personnel', {
    method: 'POST',
    body: { organization_id: ORG, first_name: `${TAG} Trainee`, last_name: LAST, employee_number: `S23C-${RUN}-T`, location_id: LOCATION, employment_status: 'active' }
  })

  fixture.personId = person.id
  fixture.courseCode = `S23C${RUN}`
  fixture.courseId = psql(`insert into public.forge_training_courses (organization_id, title, course_code, is_active) values ('${ORG}', '${NAME} Forklift', '${fixture.courseCode}', true) returning id;`)
    .trim()
    .split(/\s+/)[0]

  // An approved chemical for the containers.
  fixture.chemicalName = `${NAME} Degreaser`
  fixture.chemicalId = await rpc('forge_chemical_save', { p_organization_id: ORG, p_actor_user_id: ADMIN, p_chemical_id: null, p_data: { product_name: fixture.chemicalName, manufacturer: `${TAG} Supply` }, p_components: [] })
  await rpc('forge_chemical_add_sds', { p_organization_id: ORG, p_actor_user_id: ADMIN, p_chemical_id: fixture.chemicalId, p_data: { revision_date: '2026-01-15', url: 'https://example.com/sds/degreaser.pdf' } })
  await rpc('forge_chemical_review', { p_organization_id: ORG, p_actor_user_id: ADMIN, p_chemical_id: fixture.chemicalId, p_decision: 'approve', p_note: null, p_conditions: null, p_allowed_location_ids: [] })
})

test.afterAll(async () => {
  const vins = fixture.vins.length ? fixture.vins.map(vin => `'${vin}'`).join(',') : `'none'`

  psql(`begin; set local session_replication_role = replica;
    create temp table s23c_jobs on commit drop as select id, storage_path from public.forge_import_jobs where organization_id = '${ORG}' and file_name like '${TAG}-%-${RUN}.%';
    delete from public.forge_import_journal where job_id in (select id from s23c_jobs);
    delete from public.forge_import_rows where job_id in (select id from s23c_jobs);
    delete from public.forge_import_jobs where id in (select id from s23c_jobs);
    delete from storage.objects where bucket_id = 'forge-imports' and name in (select storage_path from s23c_jobs where storage_path is not null);
    create temp table s23c_vehicles on commit drop as select id from public.forge_fleet_vehicles where organization_id = '${ORG}' and vin in (${vins});
    delete from public.forge_fleet_activity where vehicle_id in (select id from s23c_vehicles);
    delete from public.forge_fleet_meter_readings where vehicle_id in (select id from s23c_vehicles);
    delete from public.forge_fleet_status_history where vehicle_id in (select id from s23c_vehicles);
    delete from public.forge_fleet_assignment_history where vehicle_id in (select id from s23c_vehicles);
    delete from public.forge_fleet_vehicles where id in (select id from s23c_vehicles);
    create temp table s23c_containers on commit drop as select id from public.forge_chemical_containers where organization_id = '${ORG}' and chemical_id = '${fixture.chemicalId}';
    delete from public.forge_chemical_inventory_log where container_id in (select id from s23c_containers);
    delete from public.forge_chemical_containers where id in (select id from s23c_containers);
    delete from public.forge_chemical_activity where chemical_id = '${fixture.chemicalId}';
    delete from public.forge_chemical_sds where chemical_id = '${fixture.chemicalId}';
    delete from public.forge_chemical_components where chemical_id = '${fixture.chemicalId}';
    delete from public.forge_chemicals where id = '${fixture.chemicalId}';
    delete from public.forge_training_completions where organization_id = '${ORG}' and course_id = '${fixture.courseId}';
    delete from public.forge_training_assignments where organization_id = '${ORG}' and course_id = '${fixture.courseId}';
    delete from public.forge_training_courses where id = '${fixture.courseId}';
    delete from public.forge_departments where organization_id = '${ORG}' and name like '${NAME}%';
    delete from public.locations where organization_id = '${ORG}' and name like '${NAME}%';
    delete from public.divisions where organization_id = '${ORG}' and name like '${NAME}%';
    delete from public.forge_personnel_employment_events where personnel_id in (select id from public.forge_personnel where organization_id = '${ORG}' and last_name = '${LAST}');
    delete from public.forge_personnel where organization_id = '${ORG}' and last_name = '${LAST}';
    delete from public.forge_import_settings where organization_id = '${ORG}';
    ${fixture.savedSettings ? `insert into public.forge_import_settings select * from json_populate_record(null::public.forge_import_settings, '${fixture.savedSettings.replace(/'/g, "''")}'::json);` : ''}
    commit;`)
})

test('locations: preview, run and roll back', async ({ page }) => {
  await login(page)
  const site = `${NAME} Depot`
  const jobId = await uploadCsv(page, 'locations', 'locations', [
    ['Site Name', 'Site Code', 'Street', 'City', 'State', 'Zip'],
    [site, `S23C${RUN}`, '1 Dock Rd', 'Tulsa', 'OK', '74101'],
    ['', 'NONAME', '', '', '', '']
  ])

  await expect(page.locator('select[name="map:Site Name"]')).toHaveValue('name')
  await expect(page.locator('select[name="map:Site Code"]')).toHaveValue('code')
  await checkFile(page)
  await expect(page.locator('[data-import-count="to_create"]')).toContainText('1')
  await expect(page.locator('[data-import-count="invalid"]')).toContainText('1')
  await runIt(page)
  const [location] = await rest(`locations?organization_id=eq.${ORG}&name=eq.${encodeURIComponent(site)}&select=id,code,address_line_1,city,state_region,postal_code,country_code`)

  expect([location.code, location.address_line_1, location.city, location.state_region, location.postal_code, location.country_code]).toEqual([`S23C${RUN}`, '1 Dock Rd', 'Tulsa', 'OK', '74101', 'US'])
  await rollBack(page)
  expect(await rest(`locations?id=eq.${location.id}&select=id`)).toEqual([])
  expect((await jobRow(jobId)).rolled_back_count).toBe(1)
})

test('locations: rolling back keeps one that is in use', async ({ page }) => {
  await login(page)
  const [free, used] = [`${NAME} Free`, `${NAME} Used`]
  const locations = () => rest(`locations?organization_id=eq.${ORG}&name=in.(${encodeURIComponent(`"${free}","${used}"`)})&select=id,name&order=name`)

  await uploadCsv(page, 'locations', 'locations-used', [['Site Name', 'Site Code', 'City', 'State'], [free, `F${RUN}`, 'Tulsa', 'OK'], [used, `U${RUN}`, 'Tulsa', 'OK']])
  await checkFile(page)
  await runIt(page)
  const created = await locations()

  expect(created.map(item => item.name)).toEqual([free, used])
  psql(`insert into public.forge_departments (organization_id, location_id, name) values ('${ORG}', '${created[1].id}', '${NAME} Used Dept');`)
  await rollBack(page, { status: 'partially_rolled_back' })
  expect((await locations()).map(item => item.name)).toEqual([used])
  await expect(page.locator('main')).toContainText('Kept: other records depend on it (1 departments).')
})

test('divisions: preview, run, update and roll back; one that is in use is kept', async ({ page }) => {
  await login(page)
  const [mill, bran] = [`${NAME} Mill`, `${NAME} Bran`]
  const divisions = () => rest(`divisions?organization_id=eq.${ORG}&name=like.${encodeURIComponent(NAME + '*')}&select=id,name,code,is_active&order=name`)

  await uploadCsv(page, 'divisions', 'divisions', [['Division', 'Division Code'], [mill, `M${RUN}`], [bran, ''], [mill.toUpperCase(), '']])
  await expect(page.locator('select[name="map:Division"]')).toHaveValue('name')
  await expect(page.locator('select[name="map:Division Code"]')).toHaveValue('code')
  await checkFile(page)
  await expect(page.locator('[data-import-count="to_create"]')).toContainText('2')
  await expect(page.locator('[data-import-count="invalid"]')).toContainText('1')
  await runIt(page)
  const created = await divisions()

  expect(created.map(item => [item.name, item.code, item.is_active])).toEqual([[bran, null, true], [mill, `M${RUN}`, true]])

  // Something uses one of them: rolling back keeps it and removes the other.
  psql(`insert into public.forge_departments (organization_id, division_id, name) values ('${ORG}', '${created[1].id}', '${NAME} Dept');`)
  await rollBack(page, { status: 'partially_rolled_back' })
  expect((await divisions()).map(item => item.name)).toEqual([mill])
  await expect(page.locator('main')).toContainText('Kept: other records depend on it (1 departments).')

  // Updating changes the code of the one that is left, and rolling that back restores it.
  await uploadCsv(page, 'divisions', 'divisions-update', [['Name', 'Code'], [mill, `N${RUN}`]])
  await page.locator('input[name="duplicate_mode"][value="update"]').check()
  await checkFile(page)
  await expect(page.locator('[data-import-count="to_update"]')).toContainText('1')
  await runIt(page)
  expect((await divisions()).map(item => item.code)).toEqual([`N${RUN}`])
  await rollBack(page)
  expect((await divisions()).map(item => item.code)).toEqual([`M${RUN}`])
})

test('training records: preview, run and roll back', async ({ page }) => {
  await login(page)
  const jobId = await uploadCsv(page, 'training_completions', 'training', [
    ['Employee ID', 'Course', 'Completed On', 'Score', 'Result', 'Instructor'],
    [`S23C-${RUN}-T`, fixture.courseCode, '3/15/2026', '92', 'Passed', 'Lee'],
    [`S23C-${RUN}-NOBODY`, fixture.courseCode, '3/15/2026', '80', 'Passed', 'Lee']
  ])

  await checkFile(page)
  await expect(page.locator('[data-import-count="to_create"]')).toContainText('1')
  await expect(page.locator('[data-import-line="3"] [data-row-problem]')).toContainText('is in Personnel')
  await runIt(page)
  const completions = await rest(`forge_training_completions?personnel_id=eq.${fixture.personId}&course_id=eq.${fixture.courseId}&select=id,completed_at,score,result,instructor,approval_status`)

  expect(completions).toHaveLength(1)
  expect(completions[0].completed_at.slice(0, 10)).toBe('2026-03-15')
  expect([Number(completions[0].score), completions[0].result, completions[0].instructor, completions[0].approval_status]).toEqual([92, 'passed', 'Lee', 'pending'])
  await rollBack(page)
  expect(await rest(`forge_training_completions?id=eq.${completions[0].id}&select=id`)).toEqual([])
  expect((await jobRow(jobId)).status).toBe('rolled_back')
})

test('fleet vehicles: preview, run and roll back', async ({ page }) => {
  await login(page)
  const vins = [randomVin(), randomVin()]

  fixture.vins.push(...vins)
  await uploadCsv(page, 'vehicles', 'vehicles', [
    ['Year', 'Make', 'Model', 'Color', 'VIN Number', 'Location', 'Unit Number'],
    ['2021', 'Ford', 'F-250', 'White', vins[0], fixture.location.name, `S23C-${RUN}-1`],
    ['2019', 'Isuzu', 'NPR', 'Blue', vins[1], fixture.location.name, `S23C-${RUN}-2`]
  ])

  // The fleet import's own column recognition, read-only.
  await expect(page.locator('[data-mapping-row="VIN Number"]')).toBeVisible()
  await checkFile(page)
  await expect(page.locator('[data-import-count="to_create"]')).toContainText('2')
  await runIt(page)
  const vehicles = await rest(`forge_fleet_vehicles?vin=in.(${vins.join(',')})&select=id,make,model,year,unit_number,location_id&order=unit_number`)

  expect(vehicles.map(vehicle => [vehicle.make, vehicle.model, Number(vehicle.year), vehicle.unit_number, vehicle.location_id])).toEqual([
    ['Ford', 'F-250', 2021, `S23C-${RUN}-1`, LOCATION],
    ['Isuzu', 'NPR', 2019, `S23C-${RUN}-2`, LOCATION]
  ])
  await rollBack(page)
  expect(await rest(`forge_fleet_vehicles?vin=in.(${vins.join(',')})&select=id`)).toEqual([])
})

test('chemical containers: preview, run and roll back', async ({ page }) => {
  await login(page)
  const area = `${NAME} Paint store`

  await uploadCsv(page, 'chemical_containers', 'containers', [
    ['Product', 'Manufacturer', 'Location', 'Area', 'Count', 'Size', 'Unit', 'Lot', 'Expires'],
    [fixture.chemicalName, `${TAG} Supply`, fixture.location.code, area, '2', '1', 'Gallons', `L${RUN}`, '2027-06-30'],
    [`${NAME} Not in catalog`, '', fixture.location.code, area, '1', '1', 'gal', '', '']
  ])

  await checkFile(page)
  await expect(page.locator('[data-import-count="to_create"]')).toContainText('1')
  await expect(page.locator('[data-import-line="3"] [data-row-problem]')).toContainText("isn't in the chemical catalog")
  await runIt(page)
  const containers = await rest(`forge_chemical_containers?chemical_id=eq.${fixture.chemicalId}&select=id,location_id,area,container_count,size,unit,lot_number,expires_on,status`)

  expect(containers.map(item => [item.location_id, item.area, Number(item.container_count), Number(item.size), item.unit, item.lot_number, item.expires_on, item.status])).toEqual([
    [LOCATION, area, 2, 1, 'gal', `L${RUN}`, '2027-06-30', 'in_use']
  ])
  await rollBack(page)
  expect(await rest(`forge_chemical_containers?id=eq.${containers[0].id}&select=id`)).toEqual([])
})

test('an Excel workbook: the chosen sheet is read, its date cell lands as the hire date', async ({ page }) => {
  await login(page)
  // 46000 days after 1899-12-30, in a date-formatted cell.
  const serial = 46000
  const hired = new Date(Date.UTC(1899, 11, 30) + serial * 86400000).toISOString().slice(0, 10)
  const book = workbook([
    { name: 'Readme', rows: [['This sheet is not the data']] },
    {
      name: 'People',
      rows: [
        ['First Name', 'Last Name', 'Employee ID', 'Hire Date'],
        [`${TAG} Xena`, LAST, `S23C-${RUN}-X`, { date: serial }]
      ]
    }
  ])
  const jobId = await upload(page, 'personnel', fileName('people', 'xlsx'), book, { mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', sheet: 'People' })

  await expect(page.locator('[data-import-file-format="xlsx"]')).toBeVisible()
  await expect(page.locator('[data-import-sheet]')).toHaveText('People')
  await expect(page.locator('[data-import-scan-verdict]')).toHaveText('Clean')
  await expect(page.locator('select[name="map:Hire Date"]')).toHaveValue('hire_date')
  const job = await jobRow(jobId)

  expect([job.file_format, job.sheet_name, job.storage_path.endsWith('.xlsx'), job.scan_verdict]).toEqual(['xlsx', 'People', true, 'clean'])
  const stored = await storedContentType(job.storage_path)

  expect(stored).toBe('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
  await page.locator('select[name="default_location_id"]').selectOption(LOCATION)
  await checkFile(page)
  await expect(page.locator('[data-import-count="to_create"]')).toContainText('1')
  await runIt(page)
  const [person] = await rest(`forge_personnel?organization_id=eq.${ORG}&employee_number=eq.S23C-${RUN}-X&select=first_name,hire_date`)

  expect([person.first_name, person.hire_date]).toEqual([`${TAG} Xena`, hired])

  // A sheet that isn't there is refused with the sheets it has.
  const response = await page.request.post(baseURL + '/imports/upload', {
    headers: { Origin: baseURL },
    multipart: { type: 'personnel', sheet: 'Nope', file: { name: fileName('nosheet', 'xlsx'), mimeType: 'application/octet-stream', buffer: book } }
  })

  expect(response.status()).toBe(400)
  expect((await response.json()).error).toMatch(/no sheet named "Nope".*Readme, People/)
})

test('a file carrying the EICAR test string is quarantined', async ({ page }) => {
  await login(page)
  // Assembled here, posted from memory; never written to disk.
  const eicar = ['X5O!P%@AP[4\\PZX54(P^)7CC)7}', '$EICAR-STANDARD-ANTIVIRUS', '-TEST-FILE!$H+H*'].join('')
  const name = fileName('eicar')
  const response = await page.request.post(baseURL + '/imports/upload', {
    headers: { Origin: baseURL },
    multipart: { type: 'locations', file: { name, mimeType: 'text/csv', buffer: Buffer.from(`Name,Code\r\n${NAME} Bad,${eicar}\r\n`) } }
  })

  expect(response.status()).toBe(200)
  const body = await response.json()

  expect(body.quarantined).toBe(true)
  const job = await jobRow(body.id)

  expect([job.status, job.scan_verdict, job.scan_engine, job.storage_path, job.scan_detail]).toEqual(['quarantined', 'infected', 'forge-builtin-1', null, 'EICAR test signature'])
  // No file is kept: the job has no storage path (checked above).
  const audit = await rest(`forge_creator_audit_log?entity_type=eq.import_job&entity_id=eq.${body.id}&select=action,reason`)

  expect(audit.map(item => item.action)).toEqual(['import.quarantined'])
  expect(audit[0].reason).toContain('EICAR')

  await open(page, '/imports/' + body.id)
  await expect(page.locator('[data-import-status="quarantined"]')).toBeVisible()
  await expect(page.locator('[data-import-quarantined]')).toContainText('Quarantined: this file failed its malware scan.')
  await expect(page.locator('[data-import-scan-verdict]')).toHaveText('Infected')
  await expect(page.locator('[data-import-scan-engine]')).toContainText('forge-builtin-1')
  await expect(page.locator('[data-import-mapping]')).toHaveCount(0)
  await expect(page.locator('[data-import-validate]')).toHaveCount(0)
  await expect(page.locator('[data-import-run]')).toHaveCount(0)
  await expect(page.locator('[data-journal-action="scanned"]')).toContainText('Quarantined')
  expect(await rest(`locations?organization_id=eq.${ORG}&name=eq.${encodeURIComponent(`${NAME} Bad`)}&select=id`)).toEqual([])
})

test('run in the background: the toggle hands the run to the worker and back; the cron finishes it', async ({ page }) => {
  test.skip(!CRON_SECRET, 'FORGE_CRON_SECRET is needed in apps/web/.env.local')
  await login(page)
  const names = [`${NAME} BG Dept A`, `${NAME} BG Dept B`]
  const jobId = await uploadCsv(page, 'departments', 'background', [['Name', 'Location'], ...names.map(name => [name, fixture.location.code])])

  await checkFile(page)
  await page.locator('[data-import-run-background]').click()
  await expect(page.locator('[data-import-status="running"]')).toBeVisible({ timeout: 120000 })
  await expect(page.locator('[data-import-background="on"]')).toBeVisible()
  await expect(page.locator('[data-import-run]')).toHaveCount(0)
  expect((await jobRow(jobId)).run_by).toBe(ADMIN)

  // Take it back, then leave it to the worker again.
  await page.locator('[data-import-background-toggle]').uncheck()
  await expect(page.locator('[data-import-background="off"]')).toBeVisible({ timeout: 120000 })
  await expect(page.locator('[data-import-run]')).toBeVisible()
  await page.locator('[data-import-background-toggle]').check()
  await expect(page.locator('[data-import-background="on"]')).toBeVisible({ timeout: 120000 })
  expect((await jobRow(jobId)).run_in_background).toBe(true)

  const cron = await fetch(baseURL + '/api/imports/cron', { headers: { Authorization: 'Bearer ' + CRON_SECRET } })

  expect(cron.status).toBe(200)
  await expect.poll(async () => (await jobRow(jobId)).status, { timeout: 120000 }).toBe('completed')
  await open(page, '/imports/' + jobId)
  await expect(page.locator('[data-import-status="completed"]')).toBeVisible()
  await expect(page.locator('[data-journal-action="background"]').first()).toBeVisible()
  const departments = await rest(`forge_departments?organization_id=eq.${ORG}&name=like.${encodeURIComponent(`${NAME} BG Dept*`)}&select=name,location_id&order=name`)

  expect(departments).toEqual(names.map(name => ({ name, location_id: LOCATION })))
  expect((await jobRow(jobId)).run_in_background).toBe(false)
})

test('a workbook: the form lists its sheets and the one chosen is read', async ({ page }) => {
  await login(page)
  const names = [`${NAME} Sheet Dept A`]
  const book = workbook([
    { name: 'Summary', rows: [['Totals', 'Count'], ['All', '3']] },
    { name: 'Departments', rows: [['Name', 'Location'], ...names.map(name => [name, fixture.location.code || fixture.location.name])] }
  ])

  await open(page, '/imports/new')
  const form = page.locator('[data-import-upload]')

  await form.locator('select[name="type"]').selectOption('departments')
  const [listed] = await Promise.all([
    page.waitForResponse(response => response.request().method() === 'POST' && new URL(response.url()).pathname === '/imports/sheets', { timeout: 120000 }),
    form.locator('input[name="file"]').setInputFiles({ name: fileName('sheets', 'xlsx'), mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: book })
  ])

  expect(listed.status()).toBe(200)
  expect((await listed.json()).sheets.map(item => item.name)).toEqual(['Summary', 'Departments'])
  const select = form.locator('[data-import-sheet-select]')

  await expect(select.locator('option')).toHaveText(['Summary', 'Departments'])
  // The first visible sheet is chosen until another is picked.
  await expect(select).toHaveValue('Summary')
  await expect(form.locator('[data-import-sheet-note]')).toContainText('2 sheets')
  await select.selectOption('Departments')
  await form.locator('[data-import-upload-submit]').click()
  await page.waitForURL(url => /^\/imports\/[0-9a-f-]{36}$/.test(url.pathname), { timeout: 240000 })
  await page.waitForLoadState('networkidle')
  const jobId = new URL(page.url()).pathname.split('/').pop()

  await expect(page.locator('[data-import-sheet]')).toHaveText('Departments')
  await expect(page.locator('select[name="map:Name"]')).toHaveValue('name')
  await expect(page.locator('select[name="map:Totals"]')).toHaveCount(0)
  const job = await jobRow(jobId)

  expect([job.file_format, job.sheet_name, job.headers]).toEqual(['xlsx', 'Departments', ['Name', 'Location']])
  await checkFile(page)
  await expect(page.locator('[data-import-count="to_create"]')).toContainText('1')
  await runIt(page)
  const departments = await rest(`forge_departments?organization_id=eq.${ORG}&name=eq.${encodeURIComponent(names[0])}&select=name,location_id`)

  expect(departments).toEqual([{ name: names[0], location_id: LOCATION }])
})

test('take over the run: a run whose starter lost the rights is taken over by the admin', async ({ page }) => {
  const names = [`${NAME} TO Dept A`, `${NAME} TO Dept B`]
  // Started by the demo user, who can't import departments, as a job left behind by someone who lost the rights.
  const jobId = await rpc('forge_import_create_job', {
    p_organization_id: ORG,
    p_actor_user_id: USER,
    p_data: { import_type: 'departments', file_name: fileName('takeover'), headers: ['Name', 'Location'], scan_verdict: 'clean', scan_engine: 'forge-builtin-1' }
  })

  await rpc('forge_import_stage', {
    p_organization_id: ORG,
    p_actor_user_id: USER,
    p_job_id: jobId,
    p_mapping: { Name: 'name', Location: 'location' },
    p_options: { duplicate_mode: 'skip' },
    p_rows: names.map((name, index) => ({
      row_number: index + 2,
      raw: { Name: name, Location: LOCATION },
      mapped: { name, location: LOCATION, location_id: LOCATION },
      problems: [],
      warnings: [],
      operation: 'create'
    }))
  })
  expect(await rpc('forge_import_transition', { p_organization_id: ORG, p_actor_user_id: USER, p_job_id: jobId, p_action: 'start', p_note: null })).toBe('running')
  expect((await jobRow(jobId)).run_by).toBe(USER)

  await login(page)
  await open(page, '/imports/' + jobId)
  const card = page.locator('[data-import-step="take-over"]')

  await expect(card).toBeVisible()
  await expect(card.locator('[data-import-take-over-reason]')).toContainText("can't continue it as them")
  const submit = card.locator('[data-import-take-over-submit]')

  // A note is needed.
  await expect(submit).toBeDisabled()
  await card.locator('[data-import-take-over-note]').fill(`${TAG} the starter lost access`)
  await submit.click()
  await expect.poll(async () => (await jobRow(jobId)).run_by, { timeout: 120000 }).toBe(ADMIN)
  await expect(page.locator('[data-import-step="take-over"]')).toHaveCount(0, { timeout: 120000 })
  const journal = await rest(`forge_import_journal?job_id=eq.${jobId}&action=eq.taken_over&select=actor_user_id,message`)

  expect(journal).toHaveLength(1)
  expect(journal[0].actor_user_id).toBe(ADMIN)
  expect(journal[0].message).toContain(`${TAG} the starter lost access`)
  await expect(page.locator('[data-journal-action="taken_over"]')).toBeVisible()
  const audit = await rest(`forge_creator_audit_log?entity_type=eq.import_job&entity_id=eq.${jobId}&action=eq.import.taken_over&select=actor_user_id`)

  expect(audit.map(item => item.actor_user_id)).toEqual([ADMIN])

  // The admin finishes it here.
  await page.reload()
  await page.waitForLoadState('networkidle')
  await runIt(page)
  const job = await jobRow(jobId)

  expect([job.status, job.created_count, job.run_by]).toEqual(['completed', 2, ADMIN])
  const departments = await rest(`forge_departments?organization_id=eq.${ORG}&name=like.${encodeURIComponent(`${NAME} TO Dept*`)}&select=name&order=name`)

  expect(departments.map(item => item.name)).toEqual(names)
})
