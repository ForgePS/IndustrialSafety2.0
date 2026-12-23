/**
 * Port slice 39b browser smoke: a kiosk QR code printed by Forge 1.0 (a base64url token, of which the copy keeps the
 * sha256) opens 2.0's training kiosk, and an employee signs in with their number. A link turned off stays closed.
 *
 * Run: pnpm exec playwright test apps/web/tests/port-s39-training-kiosk.spec.cjs --reporter=line --workers=1
 */
const crypto = require('crypto')
const fs = require('fs')
const path = require('path')
const { test, expect } = require('@playwright/test')

const envPath = path.join(__dirname, '../.env.local')
if (fs.existsSync(envPath)) {
  for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const match = line.match(/^([A-Z0-9_]+)=(.*)$/)
    if (match && !process.env[match[1]]) process.env[match[1]] = match[2]
  }
}

const baseURL = process.env.SMOKE_BASE_URL || 'http://127.0.0.1:3000'
const API_URL = process.env.API_URL || process.env.NEXT_PUBLIC_SUPABASE_URL
const SERVICE_ROLE_KEY = process.env.SERVICE_ROLE_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY
const ORG = '20000000-0000-4000-8000-000000000100'
const RUN = Date.now().toString().slice(-7)
// As 1.0 makes them: 32 random bytes in base64url. The prefix makes sure it isn't hex.
const TOKEN = `Zz_-${crypto.randomBytes(29).toString('base64url')}`
const OFF_TOKEN = `Zz_-${crypto.randomBytes(29).toString('base64url')}`
const hash = token => crypto.createHash('sha256').update(token).digest('hex')

test.setTimeout(180000)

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

let fx = null

test.beforeAll(async () => {
  const [person] = await rest('/rest/v1/forge_personnel', { method: 'POST', body: { organization_id: ORG, first_name: 'Sticker', last_name: `Learner ${RUN}`, employee_number: `QR-${RUN}`, employment_status: 'active' } })
  const links = await rest('/rest/v1/forge_training_portal_links', {
    method: 'POST',
    body: [
      { organization_id: ORG, title: `Copied kiosk ${RUN}`, token_hash: hash(TOKEN), is_active: true },
      { organization_id: ORG, title: `Copied kiosk off ${RUN}`, token_hash: hash(OFF_TOKEN), is_active: false }
    ]
  })

  fx = { person, links }
})

test.afterAll(async () => {
  if (!fx) return
  for (const link of fx.links) await rest(`/rest/v1/forge_training_portal_links?id=eq.${link.id}`, { method: 'DELETE' })
  await rest(`/rest/v1/forge_personnel?id=eq.${fx.person.id}`, { method: 'DELETE' })
})

test("a 1.0 kiosk QR code opens 2.0's kiosk", async ({ page }) => {
  await page.goto(`${baseURL}/training-portal/${TOKEN}`)
  await expect(page.getByText(`Copied kiosk ${RUN}`)).toBeVisible({ timeout: 60000 })
  await page.waitForLoadState('networkidle')
  await page.locator('#portal-employee-number').fill(`QR-${RUN}`)
  await page.getByRole('button', { name: 'Continue' }).click()
  await expect(page.getByTestId('portal-welcome')).toContainText(`Sticker Learner ${RUN}`, { timeout: 30000 })

  // The session holds on the next request, and a link that is off, or a token nobody issued, stays closed.
  await page.reload()
  await expect(page.getByTestId('portal-welcome')).toBeVisible({ timeout: 30000 })

  for (const token of [OFF_TOKEN, TOKEN.toLowerCase()]) {
    await page.goto(`${baseURL}/training-portal/${token}`)
    await expect(page.getByText('This training kiosk link is not active.')).toBeVisible({ timeout: 30000 })
  }
})
