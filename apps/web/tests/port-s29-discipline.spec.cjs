/**
 * Port slice 29 browser check: disciplinary actions on the personnel file.
 *
 * - An admin records a written warning on a person's file: it shows on the action page and the file with its points.
 * - A signed write-up is attached to it, the reason is edited, then it is rescinded with a reason: it stays on the file,
 *   marked rescinded, no longer counting, and can't be edited.
 * - A user without the discipline permissions doesn't see the card.
 *
 * Every action is tagged "PW-S29 <run>"; clean-up removes only this run's actions and uploaded files (the audit log is append-only and keeps its entries).
 *
 * Run from apps/web: SMOKE_BASE_URL=http://localhost:3000 npx playwright test tests/port-s29-discipline.spec.cjs --reporter=line --workers=1
 */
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
const API_URL = process.env.API_URL || process.env.NEXT_PUBLIC_SUPABASE_URL
const SERVICE_ROLE_KEY = process.env.SERVICE_ROLE_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY
const DB_CONTAINER = process.env.SUPABASE_DB_CONTAINER || 'supabase_db_forge-industrial-safety-2-0'
const ORG = '20000000-0000-4000-8000-000000000100'
const PERSON = '60000000-0000-4000-8000-000000003002'
const RUN = Date.now().toString().slice(-6)
const REASON = `PW-S29 ${RUN} No hearing protection`
const WRITEUP = `writeup-${RUN}.pdf`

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

const thisRun = () =>
  psql(
    `select concat_ws('|', status, action_type, points, reason, rescinded_reason) from public.forge_personnel_disciplinary_actions where organization_id = '${ORG}' and reason like 'PW-S29 ${RUN}%';`
  ).trim()

test.afterAll(async () => {
  const paths = psql(
    `select storage_path from public.forge_record_evidence where resource_type = 'disciplinary_action' and resource_id in (select id from public.forge_personnel_disciplinary_actions where organization_id = '${ORG}' and reason like 'PW-S29 ${RUN}%');`
  )
    .split('\n')
    .filter(Boolean)

  for (const storagePath of paths) {
    await fetch(`${API_URL}/storage/v1/object/forge-evidence/${storagePath}`, {
      method: 'DELETE',
      headers: { apikey: SERVICE_ROLE_KEY, Authorization: 'Bearer ' + SERVICE_ROLE_KEY }
    }).catch(() => null)
  }

  psql(`delete from public.forge_record_evidence where resource_type = 'disciplinary_action' and resource_id in (select id from public.forge_personnel_disciplinary_actions where organization_id = '${ORG}' and reason like 'PW-S29 ${RUN}%');
    delete from public.forge_personnel_disciplinary_actions where organization_id = '${ORG}' and reason like 'PW-S29 ${RUN}%';`)
})

test('a written warning is recorded, documented, edited and rescinded', async ({ page }) => {
  await login(page)
  await open(page, `/personnel/${PERSON}`)
  const card = page.getByTestId('personnel-discipline')

  await expect(card).toBeVisible()
  await card.getByRole('link', { name: 'Record action' }).click()
  await page.waitForURL(/\/discipline\/new$/)

  const form = page.locator('[data-discipline-form]')

  await form.locator('[data-field="action_type"]').selectOption('written_warning')
  await form.locator('[data-field="category"]').selectOption('ppe')
  await expect(form.locator('[data-points-note]')).toContainText('10 points')
  await form.locator('[data-field="reason"]').fill(REASON)
  await form.locator('[data-field="issued_by_name"]').fill('Dana Supervisor')
  await form.getByRole('button', { name: 'Record action' }).click()
  await page.waitForURL(/\/discipline\/[0-9a-f-]{36}$/, { timeout: 120000 })

  await expect(page.locator('[data-discipline-status]')).toContainText('−10 pts until')
  await expect(page.locator('[data-discipline-details]')).toContainText('Dana Supervisor')
  expect(thisRun()).toBe(`active|written_warning|10|${REASON}`)

  // A signed write-up
  const evidence = page.getByTestId('record-evidence')

  await evidence
    .locator('input[name="file"]')
    .setInputFiles({ name: WRITEUP, mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4\n%%EOF\n') })
  await evidence.getByRole('button', { name: 'Upload' }).click()
  await expect
    .poll(
      () =>
        psql(
          `select file_name from public.forge_record_evidence where resource_type = 'disciplinary_action' and file_name = '${WRITEUP}';`
        ).trim(),
      { timeout: 60000 }
    )
    .toBe(WRITEUP)

  // Edit the reason
  await page.locator('[data-discipline-form] [data-field="reason"]').fill(`${REASON} (second time)`)
  await page.locator('[data-discipline-form]').getByRole('button', { name: 'Save changes' }).click()
  await expect.poll(thisRun, { timeout: 60000 }).toBe(`active|written_warning|10|${REASON} (second time)`)

  // On the file, counting
  await open(page, `/personnel/${PERSON}`)
  await expect(card.locator('[data-discipline-list]')).toContainText(`${REASON} (second time)`)
  await expect(card.locator('[data-discipline-impact]')).toContainText('points')

  // Rescind
  await card.getByRole('link', { name: 'Written warning' }).first().click()
  await page.waitForURL(/\/discipline\/[0-9a-f-]{36}$/)
  await page.locator('[data-rescind-open]').click()
  await page.locator('[data-rescind-form] [data-field="rescind_reason"]').fill('Issued to the wrong person')
  await page.locator('[data-rescind-form]').getByRole('button', { name: 'Rescind action' }).click()
  await expect(page.locator('[data-discipline-status]')).toContainText('Rescinded', { timeout: 60000 })
  await expect(page.locator('[data-rescinded]')).toContainText('Issued to the wrong person')
  await expect(page.locator('[data-discipline-form]')).toHaveCount(0)
  await expect(page.getByTestId('record-evidence')).toContainText(WRITEUP)
  expect(thisRun()).toBe(`rescinded|written_warning|10|${REASON} (second time)|Issued to the wrong person`)
})

test('people without the discipline permissions do not see it', async ({ page }) => {
  await login(page, 'user@forge2.local')
  const response = await page.goto(baseURL + `/personnel/${PERSON}`, { timeout: 240000 })

  await page.waitForLoadState('networkidle')
  if (!page.url().includes('/personnel/')) return // no personnel access at all
  expect(response?.status()).toBeLessThan(500)
  await expect(page.getByTestId('personnel-discipline')).toHaveCount(0)
})
