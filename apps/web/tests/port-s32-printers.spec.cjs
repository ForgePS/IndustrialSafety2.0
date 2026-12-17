/**
 * Port slice 32b browser check: printer bridges, printers and print jobs, with a stand-in for the Windows Forge Printer
 * Bridge that speaks 1.0's protocol over HTTP.
 *
 * - An admin makes a pairing code on the Bridges page; the bridge pairs with it (a second use is refused), checks in,
 *   and reports two printers, which arrive unpublished.
 * - The admin publishes one; it is the default on the print page. A label sent to it waits for the bridge, which
 *   claims it, downloads the PNG (checked against its SHA-256, no headers, link refused for another job), and reports
 *   it printed. The job page shows the label and what happened; a repeat "completed" is acknowledged, "failed" refused.
 * - A reprint needs a reason; a waiting job can be cancelled and is then not handed out.
 * - Another bridge's token, or a wrong one, gets nothing; an unpublished printer's test print waits.
 * - Someone without printing.manage can't open the bridges.
 *
 * Rows are tagged "PW-S32B-<run>" (bridge names, template code); clean-up removes only this run's rows.
 *
 * Run from apps/web: SMOKE_BASE_URL=http://localhost:3000 npx playwright test tests/port-s32-printers.spec.cjs --reporter=line --workers=1
 */
const crypto = require('crypto')
const fs = require('fs')
const path = require('path')
const { execSync } = require('child_process')
const { test, expect } = require('@playwright/test')

for (const file of ['../.env.local', '../.env']) {
  const envPath = path.join(__dirname, file)

  if (!fs.existsSync(envPath)) continue
  for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const match = line.match(/^([A-Z0-9_]+)=(.*)$/)

    if (match && !process.env[match[1]]) process.env[match[1]] = match[2]
  }
}

const baseURL = process.env.SMOKE_BASE_URL || 'http://127.0.0.1:3000'
const DB_CONTAINER = process.env.SUPABASE_DB_CONTAINER || 'supabase_db_forge-industrial-safety-2-0'
const ORG = '20000000-0000-4000-8000-000000000100'
const RUN = Date.now().toString().slice(-6)
const TAG = `PW-S32B-${RUN}`
const DEVICE = `DEVICE-${TAG}-${crypto.randomUUID()}`
const API = baseURL + '/api/v1/printer-bridge/v1'

test.describe.configure({ mode: 'serial' })
test.setTimeout(900000)

const psql = sql =>
  execSync(`docker exec -i ${DB_CONTAINER} psql -U supabase_admin -d postgres -v ON_ERROR_STOP=1 -q -t -A`, {
    input: sql,
    stdio: ['pipe', 'pipe', 'pipe']
  }).toString()

const open = async (page, url) => {
  await page.goto(baseURL + url, { timeout: 240000 })
  await page.waitForLoadState('networkidle')
}

async function login(page, email = 'admin@forge2.local') {
  await page.context().clearCookies()
  await page.goto(baseURL + '/auth/login', { timeout: 240000 })
  await page.locator('input[name="email"]').fill(email)
  await page.locator('input[name="password"]').fill('ForgeDev2!')
  await page.getByRole('button', { name: /Sign in to Forge Industrial Safety 2\.0/i }).click()
  await page.waitForURL(url => !url.pathname.startsWith('/auth/login'), { timeout: 240000 })
}

const bridge = { token: null }

/** A call as the bridge makes it: JSON, its device id and token, and 1.0's { data } envelope back. */
const call = async (method, url, body, headers = { 'X-Bridge-Device-Id': DEVICE, 'X-Bridge-Access-Token': bridge.token }) => {
  const response = await fetch(API + url, {
    method,
    headers: { 'Content-Type': 'application/json', ...Object.fromEntries(Object.entries(headers).filter(([, value]) => value)) },
    body: body === undefined ? undefined : JSON.stringify(body)
  })
  const json = await response.json().catch(() => null)

  return { status: response.status, json, data: json?.data }
}

const jobStatus = id => psql(`select status from public.forge_print_jobs where id = '${id}';`).trim()

let templateId = null
let jobId = null

test.beforeAll(() => {
  // A published template with one field.
  templateId = psql(`
    with u as (select user_id from public.users where email = 'admin@forge2.local' limit 1),
    t as (
      insert into public.forge_label_templates (organization_id, code, name, created_by, updated_by)
      select '${ORG}', '${TAG}', 'Bridge test ${RUN}', u.user_id, u.user_id from u returning id
    )
    select id from t;`).trim()
  psql(`
    insert into public.forge_label_template_versions (template_id, organization_id, version, status, width_in, height_in, dpi, layout, fields, created_by)
    select '${templateId}', '${ORG}', 1, 'draft', 2, 1, 300,
      '{"kind":"ELEMENTS","elements":[{"id":"t1","type":"text","x":0.1,"y":0.1,"width":1.8,"height":0.4,"content":"Tag {{asset_tag}}","fontSizePt":14,"fontWeight":"bold","align":"left"},{"id":"q1","type":"qr","x":1.2,"y":0.4,"width":0.55,"height":0.55,"content":"{{asset_tag}}"}]}'::jsonb,
      '[{"key":"asset_tag","type":"text","label":"Asset tag","required":true}]'::jsonb,
      (select user_id from public.users where email = 'admin@forge2.local' limit 1);
    select public.forge_label_publish('${templateId}', (select user_id from public.users where email = 'admin@forge2.local' limit 1));`)
})

test.afterAll(() => {
  psql(`
    delete from public.forge_print_jobs where organization_id = '${ORG}' and bridge_id in (select id from public.forge_printer_bridges where name like '${TAG}%');
    delete from public.forge_print_jobs where organization_id = '${ORG}' and template_id = '${templateId}';
    delete from public.forge_printer_bridges where organization_id = '${ORG}' and name like '${TAG}%';
    delete from public.forge_label_templates where organization_id = '${ORG}' and code = '${TAG}';`)
})

test('a bridge pairs, reports printers, and prints a label sent to it', async ({ page }) => {
  await login(page)
  await open(page, '/printing/bridges')
  await page.locator('[data-bridge-name]').fill(`${TAG} shop`)
  await page.locator('[data-pair-bridge]').click()
  const box = page.locator('[data-pairing-code]')

  await expect(box).toBeVisible({ timeout: 60000 })
  const code = await box.getAttribute('data-pairing-code')

  expect(code).toMatch(/^FPB-\d{3}-\d{3}$/)

  // Pairing, as the Windows bridge does it (lower case typed is fine); the code works once.
  const paired = await call('POST', '/pair', { pairingCode: code.toLowerCase(), deviceId: DEVICE, computerName: 'SHOP-PC', osVersion: 'Windows 11', bridgeVersion: '1.4.0', name: '' }, {})

  expect(paired.status).toBe(200)
  expect(paired.json.meta.requestId).toBeTruthy()
  expect(paired.data.tenantId).toBe(ORG)
  expect(paired.data.deviceId).toBe(DEVICE)
  expect(paired.data.accessToken.length).toBeGreaterThan(30)
  bridge.token = paired.data.accessToken
  expect(psql(`select access_token_hash from public.forge_printer_bridges where device_id = '${DEVICE}';`).trim()).toBe(crypto.createHash('sha256').update(bridge.token).digest('hex'))
  const again = await call('POST', '/pair', { pairingCode: code, deviceId: DEVICE + '-2' }, {})

  expect(again.status).toBe(404)
  expect(again.json.error.code).toBe('NOT_FOUND')

  // Without the token, or with the wrong one, or another device's path: nothing.
  expect((await call('POST', `/bridges/${encodeURIComponent(DEVICE)}/heartbeat`, { status: 'ONLINE' }, {})).status).toBe(401)
  expect((await call('POST', `/bridges/${encodeURIComponent(DEVICE)}/heartbeat`, { status: 'ONLINE' }, { 'X-Bridge-Device-Id': DEVICE, 'X-Bridge-Access-Token': 'wrong' })).status).toBe(401)
  expect((await call('GET', `/bridges/other-device/jobs`)).status).toBe(403)

  const beat = await call('POST', `/bridges/${encodeURIComponent(DEVICE)}/heartbeat`, { status: 'ONLINE', version: '1.4.1', printers: { total: 2, ready: 1, offline: 1 } })

  expect(beat.status).toBe(200)
  expect(beat.data.status).toBe('ONLINE')
  const info = await call('GET', `/bridges/${encodeURIComponent(DEVICE)}/connect-info`)

  expect(info.data.pollJobsPath).toContain('/jobs')

  const reported = await call('POST', `/bridges/${encodeURIComponent(DEVICE)}/printers`, [
    { deviceIdentifier: 'Brady i4311', name: 'Brady i4311', manufacturer: 'Brady', model: 'i4311', connectionType: 'USB', windowsQueueName: 'Brady i4311', dpi: 300, online: true, connected: true, ready: true },
    { deviceIdentifier: 'Brady M611', name: 'Brady M611', connectionType: 'BLUETOOTH_BLE', dpi: 300, online: false, batteryPercent: 64 }
  ])

  expect(reported.status).toBe(200)
  expect(reported.data.items.map(item => item.enabled)).toEqual([false, false])
  const printerId = reported.data.items[0].id
  const otherPrinterId = reported.data.items[1].id

  // Reporting again updates, doesn't duplicate.
  await call('POST', `/bridges/${encodeURIComponent(DEVICE)}/printers`, { printers: [{ deviceIdentifier: 'Brady i4311', name: 'Brady i4311', dpi: 300, online: true, ready: true }] })
  expect(psql(`select count(*) from public.forge_printers p join public.forge_printer_bridges b on b.id = p.bridge_id where b.device_id = '${DEVICE}';`).trim()).toBe('2')

  // The bridges page shows it online; the printers page shows both unpublished.
  await open(page, '/printing/bridges')
  await expect(page.locator(`[data-bridge="${TAG} shop"] [data-online="yes"]`)).toBeVisible()
  await open(page, '/printing/printers')
  await expect(page.locator('[data-unpublished-count]')).toBeVisible()
  const row = page.locator('[data-printer="Brady i4311"]')

  await row.locator('[data-edit-printer]').click()
  await row.locator('[data-printer-display-name]').fill(`${TAG} Brady`)
  await row.locator('[data-printer-enabled]').check()
  await row.locator('[data-printer-default]').check()
  await row.locator('[data-save-printer]').click()
  await expect.poll(() => psql(`select enabled || ',' || is_default from public.forge_printers where id = '${printerId}';`).trim()).toBe('true,true')

  // The print page picks the default printer and sends the label; it waits for the bridge.
  await open(page, `/printing/templates/${templateId}/print`)
  await expect(page.locator('[data-print-target]')).toHaveValue(printerId)
  await page.locator('[data-print-field="asset_tag"]').fill('EQ-77')
  await page.locator('input[name="copies"]').fill('2')
  await page.locator('[data-print-now]').click()
  await page.waitForURL(/\/printing\/jobs\/[0-9a-f-]{36}$/, { timeout: 120000 })
  jobId = page.url().split('/').pop()
  expect(jobStatus(jobId)).toBe('QUEUED')
  await expect(page.locator('[data-job-status="QUEUED"]')).toBeVisible()
  const preview = await page.request.get(baseURL + `/printing/jobs/${jobId}/label`)

  expect(preview.status()).toBe(200)
  expect(preview.headers()['content-type']).toBe('image/png')

  // The bridge claims it: once, with the PNG's link and hash.
  const claimed = await call('GET', `/bridges/${encodeURIComponent(DEVICE)}/jobs?limit=10`)

  expect(claimed.status).toBe(200)
  expect(claimed.data.items).toHaveLength(1)
  const job = claimed.data.items[0]

  expect(job.jobId).toBe(jobId)
  expect(job.windowsQueueName).toBe('Brady i4311')
  expect(job.printerName).toBe(`${TAG} Brady`)
  expect(job.media).toEqual({ widthInches: 2, heightInches: 1 })
  expect(job.settings.copies).toBe(2)
  expect(job.render.artifactType).toBe('PNG')
  expect(job.render.artifactUrl).toContain(`/api/v1/printer-bridge/v1/artifacts/${jobId}.png?token=`)
  expect(jobStatus(jobId)).toBe('DELIVERING')

  // The download needs no headers; the bytes are a 600 × 300 PNG with the hash given.
  const png = Buffer.from(await (await fetch(job.render.artifactUrl)).arrayBuffer())

  expect(png.subarray(1, 4).toString()).toBe('PNG')
  expect(png.readUInt32BE(16)).toBe(600)
  expect(png.readUInt32BE(20)).toBe(300)
  expect(crypto.createHash('sha256').update(png).digest('hex')).toBe(job.render.sha256)
  const token = new URL(job.render.artifactUrl).searchParams.get('token')

  expect((await fetch(`${API}/artifacts/${crypto.randomUUID()}.png?token=${token}`)).status).toBe(404)
  expect((await fetch(`${API}/artifacts/${jobId}.png?token=wrong`)).status).toBe(404)

  // Asking again before it reports hands the same job back with the same link (1.0 re-sent DELIVERING jobs).
  const second = await call('GET', `/bridges/${encodeURIComponent(DEVICE)}/jobs`)

  expect(second.data.items.map(item => item.render.artifactUrl)).toEqual([job.render.artifactUrl])

  for (const status of ['RECEIVED', 'PRINTING', 'COMPLETED']) {
    const reportedStatus = await call('POST', `/jobs/${jobId}/status`, { status, message: status === 'COMPLETED' ? 'Printed 2 labels' : null })

    expect(reportedStatus.status).toBe(200)
  }

  expect(jobStatus(jobId)).toBe('COMPLETED')
  expect((await call('POST', `/jobs/${jobId}/status`, { status: 'COMPLETED' })).status).toBe(200)
  expect((await call('POST', `/jobs/${jobId}/status`, { status: 'FAILED' })).status).toBe(409)
  expect((await call('GET', `/bridges/${encodeURIComponent(DEVICE)}/jobs`)).data.items).toHaveLength(0)

  await open(page, `/printing/jobs/${jobId}`)
  await expect(page.locator('[data-job-status="COMPLETED"]').first()).toBeVisible()
  await expect(page.locator('[data-job-event="job.status.completed"]')).toContainText('Printed 2 labels')
  await expect(page.locator('[data-job-event="job.delivering"]')).toBeVisible()
  const label = await page.locator('[data-job-label]').evaluate(img => img.naturalWidth)

  expect(label).toBe(600)

  // The other printer is still unpublished: its test print waits.
  const otherRow = psql(`select count(*) from public.forge_print_jobs where printer_id = '${otherPrinterId}';`).trim()

  expect(otherRow).toBe('0')
})

test('a printed label is reprinted with a reason, and a waiting job is cancelled', async ({ page }) => {
  test.skip(!jobId, 'needs the job from the first test')
  await login(page)
  await open(page, `/printing/jobs/${jobId}`)
  await page.locator('[data-reprint-open]').click()
  await expect(page.locator('[data-reprint-reason]')).toHaveAttribute('required', '')
  await page.locator('[data-reprint-reason]').fill('Label torn')
  await page.locator('[data-reprint]').click()
  await page.waitForURL(url => /\/printing\/jobs\/[0-9a-f-]{36}$/.test(url.pathname) && !url.pathname.endsWith(jobId), { timeout: 120000 })
  const reprintId = page.url().split('/').pop()

  expect(psql(`select reprint_of_id || ',' || reprint_reason || ',' || status from public.forge_print_jobs where id = '${reprintId}';`).trim()).toBe(`${jobId},Label torn,QUEUED`)
  expect(psql(`select a.bytes = b.bytes from public.forge_print_job_artifacts a, public.forge_print_job_artifacts b where a.job_id = '${jobId}' and b.job_id = '${reprintId}';`).trim()).toBe('t')

  // Cancelled before the bridge asks: it isn't handed out.
  page.once('dialog', dialog => dialog.accept('Wrong printer'))
  await page.locator('[data-cancel-job]').click()
  await expect.poll(() => jobStatus(reprintId)).toBe('CANCELLED')
  expect((await call('GET', `/bridges/${encodeURIComponent(DEVICE)}/jobs`)).data.items).toHaveLength(0)
  expect((await call('POST', `/jobs/${reprintId}/status`, { status: 'COMPLETED' })).status).toBe(409)

  // The queue lists both; "failed" lists neither.
  await open(page, '/printing/jobs')
  await expect(page.locator(`[data-print-job="${jobId}"]`)).toBeVisible()
  await expect(page.locator(`[data-print-job="${reprintId}"] [data-job-status="CANCELLED"]`)).toBeVisible()
  await open(page, '/printing/jobs?show=failed')
  await expect(page.locator(`[data-print-job="${jobId}"]`)).toHaveCount(0)
})

test('removing a bridge stops its token', async ({ page }) => {
  test.skip(!bridge.token, 'needs the bridge from the first test')
  await login(page)
  await open(page, '/printing/bridges')
  page.once('dialog', dialog => dialog.accept())
  await page.locator(`[data-bridge="${TAG} shop"] [data-remove-bridge]`).click()
  await expect(page.locator(`[data-bridge="${TAG} shop"]`)).toHaveCount(0)
  expect((await call('POST', `/bridges/${encodeURIComponent(DEVICE)}/heartbeat`, { status: 'ONLINE' })).status).toBe(401)
})

test('people without printing.manage can’t pair bridges', async ({ page }) => {
  await login(page, 'user@forge2.local')
  await page.goto(baseURL + '/printing/bridges', { timeout: 240000 })
  await expect(page).not.toHaveURL(/\/printing\/bridges$/)
})
