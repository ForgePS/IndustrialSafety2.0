/**
 * Port slice 41 browser checks: saved groups in an emergency alert, and an alert copied from Forge 1.0.
 *
 * As admin@forge2.local: a drill to a saved group reaches the one person in it with a login and names the one without;
 * a group archived after the page opened stops the send. A copied alert lists who 1.0 had it for in place of the roll
 * call. As user@forge2.local (no alert permissions): a copied alert sent to them opens, without that list.
 *
 * Run: pnpm exec playwright test apps/web/tests/port-s41-emergency.spec.cjs --reporter=line --workers=1
 */
const crypto = require('crypto')
const { execFileSync } = require('child_process')
const fs = require('fs')
const path = require('path')
const { test, expect: baseExpect } = require('@playwright/test')

const expect = baseExpect.configure({ timeout: 30000 })

for (const name of ['.env.local', '.env']) {
  const envPath = path.join(__dirname, '..', name)

  if (!fs.existsSync(envPath)) continue
  for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const match = line.match(/^([A-Z0-9_]+)=(.*)$/)
    if (match && !process.env[match[1]]) process.env[match[1]] = match[2].replace(/^"|"$/g, '')
  }
}

const baseURL = process.env.SMOKE_BASE_URL || 'http://127.0.0.1:3000'
const API_URL = process.env.API_URL || process.env.NEXT_PUBLIC_SUPABASE_URL
const SERVICE_ROLE_KEY = process.env.SERVICE_ROLE_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY
const ORG = '20000000-0000-4000-8000-000000000100'
const ADMIN = '20000000-0000-4000-8000-000000000001'
const USER = '20000000-0000-4000-8000-000000000002'
const RUN = Date.now().toString().slice(-7) + crypto.randomBytes(2).toString('hex')
const HEADLINE = `S41 group drill ${RUN}`
const COPIED = `S41 copied drill ${RUN}`
const fx = {}

test.describe.configure({ mode: 'serial' })
test.setTimeout(300000)

const rest = async (pathname, { method = 'GET', body } = {}) => {
  const response = await fetch(API_URL + pathname, {
    method,
    headers: { apikey: SERVICE_ROLE_KEY, Authorization: 'Bearer ' + SERVICE_ROLE_KEY, 'Content-Type': 'application/json', Prefer: 'return=representation' },
    body: body ? JSON.stringify(body) : undefined
  })
  const text = await response.text()
  if (!response.ok) throw new Error(`${method} ${pathname} failed: ${text}`)
  return text ? JSON.parse(text) : null
}

async function login(page, email) {
  await page.goto(baseURL + '/auth/login')
  await page.locator('input[name="email"]').fill(email)
  await page.locator('input[name="password"]').fill('ForgeDev2!')
  await page.getByRole('button', { name: /Sign in to Forge Industrial Safety 2\.0/i }).click()
  await page.waitForURL(url => !url.pathname.startsWith('/auth/login'), { timeout: 60000 })
}

const open = async (page, url) => {
  const response = await page.goto(baseURL + url)
  await page.waitForLoadState('networkidle')
  return response
}

/**
 * The audit log is append-only, so the run's audit entries are removed as supabase_admin with the guard off, matched by
 * the ids of the alerts this run created; its groups go too, as Messaging has no way to delete one. Only against a local database.
 */
const cleanUp = (ids, groups) => {
  const local = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?\/?$/.test(API_URL || '')

  if (!ids.length || !local || ![...ids, ...groups].every(id => /^[0-9a-f-]{36}$/.test(id))) return
  const list = ids.map(id => `'${id}'`).join(', ')
  const removeGroups = groups.map(id => `delete from public.forge_msg_groups where id = '${id}';`).join(' ')
  const sql = `begin; set local session_replication_role = replica; delete from public.forge_creator_audit_log where organization_id = '${ORG}' and entity_type = 'emergency_alert' and entity_id::text in (${list}); ${removeGroups} commit;`

  try {
    execFileSync('docker', ['exec', '-i', process.env.SUPABASE_DB_CONTAINER || 'supabase_db_forge-industrial-safety-2-0', 'psql', '-U', 'supabase_admin', '-d', 'postgres', '-qAt', '-v', 'ON_ERROR_STOP=1'], { input: sql, stdio: ['pipe', 'pipe', 'pipe'] })
  } catch (error) {
    console.warn('Audit entries from this run were left behind:', error.message)
  }
}

const saveGroup = (id, data) => rest('/rest/v1/rpc/forge_msg_group_save', { method: 'POST', body: { p_organization_id: ORG, p_actor_user_id: ADMIN, p_group_id: id, p_data: data } })
const add = async (table, body) => (await rest(`/rest/v1/${table}`, { method: 'POST', body }))[0]

test.beforeAll(async () => {
  // Whoever this company's login is linked to, or a person of this run's.
  const [linked] = await rest(`/rest/v1/forge_personnel?organization_id=eq.${ORG}&auth_user_id=eq.${ADMIN}&archived_at=is.null&employment_status=eq.active&select=id`)

  fx.people = []
  if (!linked) fx.people.push((await add('forge_personnel', { organization_id: ORG, first_name: 'S41', last_name: `Login ${RUN}`, auth_user_id: ADMIN })).id)
  fx.noLogin = (await add('forge_personnel', { organization_id: ORG, first_name: 'S41', last_name: `Nologin ${RUN}` })).id
  fx.people.push(fx.noLogin)
  fx.group = await saveGroup(null, { name: `S41 wardens ${RUN}`, personnel_ids: [linked ? linked.id : fx.people[0], fx.noLogin] })
  fx.gone = await saveGroup(null, { name: `S41 old ${RUN}`, personnel_ids: [fx.noLogin] })

  const number = 'EA-20250610-' + crypto.randomBytes(4).toString('hex').toUpperCase()
  const at = '2025-06-10T15:00:00Z'

  fx.copied = (await add('forge_emergency_alerts', { organization_id: ORG, alert_number: number, alert_type: 'evacuation', severity: 'severe', headline: COPIED, message: 'Use the north doors.', is_drill: true, audience: { scope: 'company' }, recipient_count: 2, status: 'cleared', sent_at: at, cleared_at: '2025-06-10T15:30:00Z' })).id
  await add('forge_emergency_alert_updates', { alert_id: fx.copied, organization_id: ORG, kind: 'issued', headline: COPIED, message: 'Use the north doors.', created_at: at })
  await add('forge_emergency_alert_recipients', { alert_id: fx.copied, organization_id: ORG, user_id: USER, name: 'Demo User' })
  await rest('/rest/v1/forge_emergency_alert_legacy_people', {
    method: 'POST',
    body: [
      { organization_id: ORG, alert_id: fx.copied, user_id: USER, name: 'Demo User', in_app: true, text_status: 'sent', text_note: null, acknowledged_at: '2025-06-10T15:04:00Z', acknowledgment_note: 'At the gate' },
      { organization_id: ORG, alert_id: fx.copied, user_id: null, name: 'Sam Nologin', in_app: false, text_status: 'not_sent', text_note: "Hadn't agreed to texts", acknowledged_at: null, acknowledgment_note: null }
    ]
  })
})

test.afterAll(async () => {
  const sent = await rest(`/rest/v1/forge_emergency_alerts?organization_id=eq.${ORG}&headline=eq.${encodeURIComponent(HEADLINE)}&select=id`).catch(() => [])
  const ids = [fx.copied, ...sent.map(row => row.id)].filter(Boolean)

  for (const id of ids) {
    await rest(`/rest/v1/forge_notification_events?resource_id=eq.${id}`, { method: 'DELETE' }).catch(() => {})
    await rest(`/rest/v1/forge_emergency_alerts?id=eq.${id}`, { method: 'DELETE' }).catch(() => {})
  }
  for (const id of fx.people || []) await rest(`/rest/v1/forge_personnel?id=eq.${id}`, { method: 'DELETE' }).catch(() => {})
  cleanUp(ids, [fx.group, fx.gone].filter(Boolean))
})

test('admin sends a drill to a saved group', async ({ page }) => {
  await login(page, 'admin@forge2.local')
  await open(page, '/emergency/alerts/new')
  const compose = page.locator('[data-emergency-compose]')

  await compose.locator('[name="headline"]').fill(HEADLINE)
  await compose.locator('[name="message"]').fill('This is a drill.')
  await compose.locator('[name="isDrill"]').check()
  await compose.getByLabel('Chosen locations, departments, people or saved groups').check()
  const groups = page.locator('[data-emergency-groups]')

  // One archived since the page opened: nothing goes out until they choose again.
  await groups.getByLabel(`S41 old ${RUN}`).check()
  await saveGroup(fx.gone, { archive: true })
  await page.locator('[data-emergency-preview-button]').click()
  await expect(page.getByText(/A saved group you picked no longer exists/).first()).toBeVisible()
  await expect(page.locator('[data-emergency-send]')).toBeDisabled()
  await groups.getByLabel(`S41 old ${RUN}`).uncheck()

  await groups.getByLabel(`S41 wardens ${RUN}`).check()
  await page.locator('[data-emergency-preview-button]').click()
  await expect(page.locator('[data-emergency-preview-count]')).toHaveText('1')
  await expect(page.locator('[data-emergency-excluded="no_account"]')).toContainText(`S41 Nologin ${RUN}`)
  await page.locator('[data-emergency-send]').click()
  await page.locator('[data-emergency-confirm]').click()
  await page.waitForURL(/\/emergency\/alerts\/[0-9a-f-]{36}$/, { timeout: 60000 })
  await expect(page.locator('[data-emergency-roll-call] tbody tr')).toHaveCount(1)
  await expect(page.locator('[data-emergency-legacy-people]')).toHaveCount(0)

  const [row] = await rest(`/rest/v1/forge_emergency_alerts?headline=eq.${encodeURIComponent(HEADLINE)}&select=audience,recipient_count`)

  expect(row.recipient_count).toBe(1)
  expect(row.audience.groupIds).toEqual([fx.group])
  expect(row.audience.personnelIds).toContain(fx.noLogin)
})

test('an alert copied from 1.0 lists who it was for, not a roll call', async ({ page }) => {
  await login(page, 'admin@forge2.local')
  await open(page, '/emergency/alerts/' + fx.copied)
  await expect(page.getByRole('heading', { name: COPIED })).toBeVisible()
  const card = page.locator('[data-emergency-legacy-people]')

  await expect(card.locator('[data-emergency-legacy-counts]')).toContainText('1 of 2 acknowledged it.')
  await expect(card.locator('[data-legacy-person="Demo User"]')).toContainText('In the app · Text sent')
  await expect(card.locator('[data-legacy-person="Demo User"]')).toContainText('At the gate')
  await expect(card.locator('[data-legacy-person="Sam Nologin"]')).toContainText("No text (hadn't agreed to texts)")
  await expect(page.locator('[data-emergency-roll-call]')).toHaveCount(0)
  if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT, fullPage: true })
})

test('someone it was sent to opens it without the list', async ({ page }) => {
  await login(page, 'user@forge2.local')
  await open(page, '/emergency/alerts/' + fx.copied)
  await expect(page.getByRole('heading', { name: COPIED })).toBeVisible()
  await expect(page.locator('[data-emergency-legacy-people]')).toHaveCount(0)
  await expect(page.getByText('Sam Nologin')).toHaveCount(0)
})
