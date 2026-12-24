/**
 * Every place a QR code sticker (/q/<token>) sends people is inside the app: under the base path (/v2) when there is
 * one, and on the public address, never the server's own (http://0.0.0.0:3000 in the container). Also the two other
 * routes that redirect to an app page: the emailed sign-in links and old support attachment links.
 *
 * Run it on both kinds of build, with NEXT_PUBLIC_APP_URL on the same host and port as SMOKE_BASE_URL (`next start`
 * needs BASEPATH too, and HOSTNAME=0.0.0.0 with the standalone server is what production runs):
 *   SMOKE_BASE_URL=http://localhost:3000 npx playwright test tests/qr-redirects.spec.cjs --reporter=line
 *   SMOKE_BASE_URL=http://localhost:3000/v2 npx playwright test tests/qr-redirects.spec.cjs --reporter=line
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

const ROOT = (process.env.SMOKE_BASE_URL || 'http://127.0.0.1:3000').replace(/\/+$/, '')
const API_URL = process.env.API_URL || process.env.NEXT_PUBLIC_SUPABASE_URL
const SERVICE_ROLE_KEY = process.env.SERVICE_ROLE_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY
const ORG = '20000000-0000-4000-8000-000000000100'
const RUN = Date.now().toString().slice(-7) + crypto.randomBytes(2).toString('hex')

const rest = async (pathname, { method = 'GET', body } = {}) => {
  const response = await fetch(`${API_URL}/rest/v1/${pathname}`, {
    method,
    headers: { apikey: SERVICE_ROLE_KEY, Authorization: 'Bearer ' + SERVICE_ROLE_KEY, 'Content-Type': 'application/json', Prefer: 'return=representation' },
    body: body ? JSON.stringify(body) : undefined
  })
  const text = await response.text()
  if (!response.ok) throw new Error(`${method} ${pathname} failed: ${text}`)
  return text ? JSON.parse(text) : null
}

const insert = async (table, body) => (await rest(table, { method: 'POST', body }))[0]

const redirectOf = async (page, url) => {
  const response = await page.request.get(ROOT + url, { maxRedirects: 0 })

  return { status: response.status(), location: response.headers().location }
}

const fx = { qrs: {} }

test.beforeAll(async () => {
  fx.asset = await insert('forge_assets', { organization_id: ORG, asset_number: 'QRR-' + RUN, name: `Redirect forklift ${RUN}`, status: 'active' })

  for (const action of ['scan_menu', 'asset_record', 'maintenance', 'meter_reading', 'loto_view']) {
    fx.qrs[action] = await insert('forge_qr_codes', {
      organization_id: ORG,
      qr_number: `QR-RED-${action}-${RUN}`,
      token: crypto.randomBytes(24).toString('hex'),
      name: `Redirect ${action} ${RUN}`,
      target_type: 'asset',
      target_id: fx.asset.id,
      default_action: action
    })
  }
})

test.afterAll(async () => {
  const remove = (table, id) => (id ? rest(`${table}?id=eq.${id}`, { method: 'DELETE' }).catch(error => console.warn('cleanup failed:', error.message)) : null)

  for (const qr of Object.values(fx.qrs)) await remove('forge_qr_codes', qr.id)
  await remove('forge_assets', fx.asset?.id)
})

test('each QR code opens its page inside the app', async ({ page }) => {
  await page.goto(ROOT + '/auth/login')
  await page.waitForLoadState('networkidle')
  await page.locator('input[name="email"]').fill('admin@forge2.local')
  await page.locator('input[name="password"]').fill('ForgeDev2!')
  await page.getByRole('button', { name: /Sign in to Forge Industrial Safety 2\.0/i }).click()
  await page.waitForURL(ROOT + '/dashboard')

  const { scan_menu, asset_record, maintenance, meter_reading, loto_view } = fx.qrs
  const name = fx.asset.name
  const cases = [
    [scan_menu, `/scan/${scan_menu.token}`, name],
    [asset_record, `/assets/${fx.asset.id}`, name],
    [maintenance, `/assets/${fx.asset.id}/maintenance/create`, name],
    [meter_reading, `/assets/${fx.asset.id}/meter-readings/create`, name],
    [loto_view, `/q/${loto_view.token}/loto`, name]
  ]

  for (const [qr, target] of cases) {
    expect.soft(await redirectOf(page, '/q/' + qr.token), qr.default_action).toEqual({ status: 307, location: ROOT + target })
  }

  for (const [qr, target, text] of cases) {
    await page.goto(ROOT + '/q/' + qr.token)
    await expect(page, qr.default_action).toHaveURL(ROOT + target)
    await expect(page.getByText(text).first(), qr.default_action).toBeVisible()
  }
})

test('an unknown QR code opens the "unavailable" page inside the app', async ({ page }) => {
  for (const token of ['not-a-token', 'f'.repeat(48)]) {
    expect.soft(await redirectOf(page, '/q/' + token), token).toEqual({ status: 307, location: ROOT + '/q/unavailable' })
  }

  for (const token of ['not-a-token', 'f'.repeat(48)]) {
    await page.goto(ROOT + '/q/' + token)
    await expect(page).toHaveURL(ROOT + '/q/unavailable')
    await expect(page.getByRole('heading', { name: 'QR Code Unavailable' })).toBeVisible()
  }
})

test('old support attachment links and failed sign-in links stay inside the app', async ({ page }) => {
  const id = crypto.randomUUID()
  // redirect() in a route handler answers with the path alone, which the browser resolves on the public address.
  const absolute = async url => {
    const { location } = await redirectOf(page, url)

    return new URL(location, ROOT).href
  }

  expect.soft(await absolute('/api/support/attachments/' + id)).toBe(`${ROOT}/api/helpdesk/attachments/${id}`)
  expect.soft(await absolute('/auth/callback')).toBe(ROOT + '/auth/error')
  expect.soft(await absolute('/auth/confirm')).toBe(ROOT + '/auth/error')
  expect.soft(await absolute('/auth/callback?code=bad')).toContain(ROOT + '/auth/error?message=')
  expect.soft(await absolute('/auth/confirm?type=recovery&token_hash=bad')).toContain(ROOT + '/auth/error?message=')
})
