/**
 * The two sign-ins for people without an account hold on the next page: the employee number on a QR code
 * (/scan/<token>) and on a training portal link (/training-portal/<token>). Each keeps its own cookie, limited to that
 * one QR code or link. The path must include the base path: under /v2 a cookie for /scan/<token> is never sent back, and
 * the page asks for the number again and again.
 *
 * Run it on both kinds of build, with the base path in the address (`next start` needs BASEPATH too):
 *   SMOKE_BASE_URL=http://localhost:3000 npx playwright test tests/public-sign-in-cookies.spec.cjs --reporter=line
 *   SMOKE_BASE_URL=http://localhost:3000/v2 npx playwright test tests/public-sign-in-cookies.spec.cjs --reporter=line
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
const BASE = new URL(ROOT).pathname.replace(/\/$/, '')
const API_URL = process.env.API_URL || process.env.NEXT_PUBLIC_SUPABASE_URL
const SERVICE_ROLE_KEY = process.env.SERVICE_ROLE_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY
const ORG = '20000000-0000-4000-8000-000000000100'
const ADMIN = '20000000-0000-4000-8000-000000000001'
const RUN = Date.now().toString().slice(-7) + crypto.randomBytes(2).toString('hex')
const NUMBER = `COOKIE-${RUN}`
const NAME = `Cookie Tester${RUN}`
const NEXT_NUMBER = `COOKIE-NEXT-${RUN}`
const NEXT_NAME = `Next Person${RUN}`

const newToken = () => crypto.randomBytes(24).toString('hex')
const hash = value => crypto.createHash('sha256').update(value).digest('hex')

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

const open = async (page, url) => {
  await page.goto(ROOT + url)
  await page.waitForLoadState('networkidle')
}

const cookiesNamed = async (page, name) => (await page.context().cookies()).filter(cookie => cookie.name === name)

const fx = { qrs: [], links: [] }

test.beforeAll(async () => {
  fx.person = await insert('forge_personnel', { organization_id: ORG, first_name: 'Cookie', last_name: `Tester${RUN}`, employee_number: NUMBER, employment_status: 'active' })
  fx.nextPerson = await insert('forge_personnel', { organization_id: ORG, first_name: 'Next', last_name: `Person${RUN}`, employee_number: NEXT_NUMBER, employment_status: 'active' })
  fx.asset = await insert('forge_assets', { organization_id: ORG, asset_number: NUMBER, name: `Cookie forklift ${RUN}`, status: 'active' })

  for (const n of [1, 2]) {
    fx.qrs.push(
      await insert('forge_qr_codes', {
        organization_id: ORG,
        qr_number: `QR-COOKIE${n}-${RUN}`,
        token: newToken(),
        name: `Cookie ${n} ${RUN}`,
        target_type: 'asset',
        target_id: fx.asset.id,
        default_action: 'scan_menu',
        access_mode: 'employee_number',
        action_config: { reportIssue: true, history: true }
      })
    )

    const token = newToken()
    const link = await insert('forge_training_portal_links', { organization_id: ORG, title: `Cookie portal ${n} ${RUN}`, token_hash: hash(token), is_active: true })

    fx.links.push({ id: link.id, token })
  }

  fx.course = await insert('forge_training_courses', { organization_id: ORG, title: `Cookie course ${RUN}`, validity_months: 12, created_by: ADMIN, updated_by: ADMIN })
  const version = await insert('forge_training_course_versions', { organization_id: ORG, course_id: fx.course.id, version_number: 1, created_by: ADMIN, updated_by: ADMIN })

  await insert('forge_training_sections', { organization_id: ORG, version_id: version.id, title: `Cookie section ${RUN}`, body: 'Keep three points of contact.', sort_order: 1 })
  await rest(`forge_training_course_versions?id=eq.${version.id}`, { method: 'PATCH', body: { status: 'published', published_at: new Date().toISOString(), published_by: ADMIN } })
  fx.assignment = await insert('forge_training_assignments', { organization_id: ORG, course_id: fx.course.id, personnel_id: fx.person.id, status: 'assigned', assigned_by: ADMIN })
})

test.afterAll(async () => {
  const remove = (table, id) => (id ? rest(`${table}?id=eq.${id}`, { method: 'DELETE' }).catch(error => console.warn('cleanup failed:', error.message)) : null)

  for (const link of fx.links) await remove('forge_training_portal_links', link.id)
  for (const qr of fx.qrs) await remove('forge_qr_codes', qr.id)
  await remove('forge_training_assignments', fx.assignment?.id)
  await remove('forge_training_courses', fx.course?.id)
  await remove('forge_assets', fx.asset?.id)
  await remove('forge_personnel', fx.person?.id)
  await remove('forge_personnel', fx.nextPerson?.id)
})

test('an employee number given on a QR code holds on the next page, on that QR code only, until sign-out', async ({ page }) => {
  const [qr, otherQr] = fx.qrs
  const viewer = page.getByTestId('scan-viewer')

  await open(page, `/scan/${qr.token}`)
  await expect(viewer).toHaveAttribute('data-viewer', 'anonymous')
  await page.getByLabel('Enter your employee number').fill(NUMBER)
  await page.getByTestId('scan-identify').getByRole('button', { name: 'Continue' }).click()
  await expect(viewer).toHaveAttribute('data-viewer', 'employee')

  await open(page, `/scan/${qr.token}`)
  await expect(viewer).toHaveAttribute('data-viewer', 'employee')
  await expect(page.getByTestId('scan-employee')).toContainText(NAME)
  await open(page, `/scan/${qr.token}/history`)
  await expect(page).toHaveURL(`${ROOT}/scan/${qr.token}/history`)

  expect((await cookiesNamed(page, 'forge_scan_session')).map(cookie => cookie.path)).toEqual([`${BASE}/scan/${qr.token}`])

  await open(page, `/scan/${otherQr.token}`)
  await expect(viewer).toHaveAttribute('data-viewer', 'anonymous')

  await open(page, `/scan/${qr.token}`)
  await page.getByTestId('scan-employee').getByRole('button', { name: 'Sign out' }).click()
  await expect(viewer).toHaveAttribute('data-viewer', 'anonymous')
  expect(await cookiesNamed(page, 'forge_scan_session')).toEqual([])

  const sessions = await rest(`forge_qr_scan_sessions?qr_code_id=eq.${qr.id}&select=revoked_at`)

  expect(sessions).toHaveLength(1)
  expect(sessions[0].revoked_at).toBeTruthy()

  await open(page, `/scan/${qr.token}`)
  await expect(viewer).toHaveAttribute('data-viewer', 'anonymous')

  // The next person on the same phone: their own session, with nothing left of the first one.
  await page.getByLabel('Enter your employee number').fill(NEXT_NUMBER)
  await page.getByTestId('scan-identify').getByRole('button', { name: 'Continue' }).click()
  await expect(page.getByTestId('scan-employee')).toContainText(NEXT_NAME)
  await open(page, `/scan/${qr.token}`)
  await expect(page.getByTestId('scan-employee')).toContainText(NEXT_NAME)
  await expect(page.getByText(NAME)).toHaveCount(0)
  expect((await cookiesNamed(page, 'forge_scan_session')).map(cookie => cookie.path)).toEqual([`${BASE}/scan/${qr.token}`])
})

test('a training portal sign-in holds on the next page, on that link only, until sign-out', async ({ page }) => {
  const [link, otherLink] = fx.links
  const welcome = page.getByTestId('portal-welcome')
  const signIn = page.getByTestId('portal-sign-in')

  await open(page, `/training-portal/${link.token}`)
  await page.locator('#portal-employee-number').fill(NUMBER)
  await page.getByRole('button', { name: 'Continue' }).click()
  await expect(welcome).toContainText(NAME)

  await open(page, `/training-portal/${link.token}`)
  await expect(welcome).toContainText(NAME)
  await open(page, `/training-portal/${link.token}/course/${fx.assignment.id}`)
  await expect(page.getByTestId('course-player')).toContainText(`Cookie section ${RUN}`)

  expect((await cookiesNamed(page, 'forge-training-portal')).map(cookie => cookie.path)).toEqual([`${BASE}/training-portal/${link.token}`])

  await open(page, `/training-portal/${otherLink.token}`)
  await expect(signIn).toBeVisible()

  await open(page, `/training-portal/${link.token}`)
  await page.getByRole('button', { name: 'Sign Out' }).click()
  await expect(signIn).toBeVisible()
  expect(await cookiesNamed(page, 'forge-training-portal')).toEqual([])

  const sessions = await rest(`forge_training_portal_sessions?link_id=eq.${link.id}&select=revoked_at`)

  expect(sessions).toHaveLength(1)
  expect(sessions[0].revoked_at).toBeTruthy()

  // Signed out means the course page is closed too.
  await open(page, `/training-portal/${link.token}/course/${fx.assignment.id}`)
  await expect(page).toHaveURL(`${ROOT}/training-portal/${link.token}`)
  await expect(signIn).toBeVisible()

  // The next person at the same kiosk: their own session, and not the first person's course.
  await page.locator('#portal-employee-number').fill(NEXT_NUMBER)
  await page.getByRole('button', { name: 'Continue' }).click()
  await expect(welcome).toContainText(NEXT_NAME)
  await open(page, `/training-portal/${link.token}`)
  await expect(welcome).toContainText(NEXT_NAME)
  expect((await cookiesNamed(page, 'forge-training-portal')).map(cookie => cookie.path)).toEqual([`${BASE}/training-portal/${link.token}`])
  await open(page, `/training-portal/${link.token}/course/${fx.assignment.id}`)
  await expect(page.getByTestId('course-player')).toHaveCount(0)
})
