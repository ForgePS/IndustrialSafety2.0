/**
 * JSA sprint additions, end to end on one active JSA taken through the real signed workflow:
 * - the builder's 5 x 5 matrix counts the hazard in its initial, residual and validated cells;
 * - the field view shows the facility, effective date and approval status;
 * - the PDF export answers with a document;
 * - the daily job (/api/jsa/cron) tells people about the coming review once, and refuses a caller without the secret;
 * - a corrective action assigned from the JSA tells the person it is assigned to.
 *
 * Needs FORGE_CRON_SECRET (same value as the web app) and API_URL / SERVICE_ROLE_KEY or .env.local.
 * Run from apps/web: SMOKE_BASE_URL=http://localhost:3000 npx playwright test tests/jsa-review-reminders.spec.cjs --workers=1
 */
const { test, expect: baseExpect } = require('@playwright/test')
const { createJsaFlow } = require('./nx02-jsa-flow.cjs')
const { baseURL, login, serviceRestEnv } = require('./nx02h-playwright-helpers.cjs')

// The dev server compiles each page on its first visit.
const expect = baseExpect.configure({ timeout: 90000 })

const ORG = '20000000-0000-4000-8000-000000000100'
const ADMIN = '20000000-0000-4000-8000-000000000001'
const USER = '20000000-0000-4000-8000-000000000002'
const LOCATION = '20000000-0000-4000-8000-000000000300'
const RUN = Date.now().toString().slice(-6)
const TITLE = 'PW review reminder ' + RUN

test.describe.configure({ mode: 'serial' })
test.setTimeout(300000)

let flow
let jsa

const noticesOf = kind => flow.call('GET', '/rest/v1/forge_notification_events?source_module=eq.jsa_jha&resource_id=eq.' + jsa.id + '&event_type=eq.' + kind + '&select=id,organization_id,payload,title')

test.beforeAll(async () => {
  flow = createJsaFlow({ ...serviceRestEnv(), organizationId: ORG, actorUserId: ADMIN, source: 'jsa_review_reminders_spec' })
  jsa = await flow.createActiveJsa({ title: TITLE, locationId: LOCATION, extra: { review_due_at: new Date(Date.now() + 5 * 86400000).toISOString() } })
})

test('the builder shows the 5 x 5 matrix with the hazard in its cells', async ({ page }) => {
  await login(page, 'admin@forge2.local')
  await page.goto(baseURL + '/jsas/' + jsa.id + '/manage', { waitUntil: 'networkidle' })
  const matrix = page.getByTestId('jsa-risk-matrix')

  // A click before the page is interactive does nothing, so it is repeated until the section opens.
  await expect(async () => {
    await page.getByRole('button', { name: '2. Steps & hazards' }).click()
    await expect(matrix).toBeVisible({ timeout: 2000 })
  }).toPass({ timeout: 90000 })

  await expect(matrix.locator('[data-cell]')).toHaveCount(25)
  await expect(matrix.locator('[data-cell="2x2"]')).toHaveAttribute('aria-label', 'Score 4, low: 1 hazard(s)')
  await matrix.getByRole('button', { name: 'Initial' }).click()
  await expect(matrix.locator('[data-cell="4x4"]')).toHaveAttribute('aria-label', 'Score 16, high: 1 hazard(s)')
  await expect(matrix.locator('[data-cell="2x2"]')).toHaveAttribute('aria-label', 'Score 4, low: 0 hazard(s)')

  await page.goto(baseURL + '/jsas/' + jsa.id + '/field', { waitUntil: 'networkidle' })
  const facts = page.locator('dl').first()

  await expect(facts).toContainText('Cypress Bend Main Plant')
  await expect(facts).toContainText(/Effective\s*\d{4}-\d{2}-\d{2}/)
  await expect(facts).toContainText('Active')

  const pdf = await page.request.get(baseURL + '/api/jsas/' + jsa.id + '/export')

  expect(pdf.status()).toBe(200)
  expect((await pdf.body()).subarray(0, 5).toString()).toBe('%PDF-')
})

test('the daily job reminds people of the review once, and only with the secret', async ({ request }) => {
  const secret = process.env.FORGE_CRON_SECRET

  test.skip(!secret, 'FORGE_CRON_SECRET is not set')
  expect((await request.post(baseURL + '/api/jsa/cron')).status()).toBe(401)
  expect(await noticesOf('jsa_review_due')).toHaveLength(0)

  const run = async () => {
    const response = await request.post(baseURL + '/api/jsa/cron', { headers: { Authorization: 'Bearer ' + secret }, timeout: 120000 })

    expect(response.status()).toBe(200)

    return (await response.json()).results.find(result => result.organizationId === ORG)
  }

  const first = await run()

  expect(first.error).toBeUndefined()
  expect(first.failures).toBeUndefined()
  const sent = await noticesOf('jsa_review_due')
  const people = sent.map(event => event.payload.recipient_user_id)

  expect(people).toContain(ADMIN)
  expect(new Set(people).size).toBe(people.length)
  expect(sent.every(event => event.organization_id === ORG)).toBe(true)

  expect((await run()).queued).toBe(0)
  expect(await noticesOf('jsa_review_due')).toHaveLength(sent.length)
})

test('a corrective action assigned from a JSA tells the assignee', async ({ page }) => {
  const [person] = await flow.call('GET', '/rest/v1/forge_personnel?organization_id=eq.' + ORG + '&auth_user_id=eq.' + USER + '&archived_at=is.null&select=id&limit=1')

  await login(page, 'admin@forge2.local')
  const response = await page.request.post(baseURL + '/api/jsa/corrective-actions', {
    headers: { Origin: baseURL },
    data: { jsaId: jsa.id, title: 'Fix guard ' + RUN, assignedPersonnelId: person.id, severity: 'moderate' }
  })
  const created = await response.json()

  expect(response.ok(), JSON.stringify(created)).toBe(true)
  const events = await flow.call('GET', '/rest/v1/forge_notification_events?source_module=eq.corrective_actions&resource_id=eq.' + created.correctiveActionId + '&select=payload')

  expect(events.map(event => event.payload.recipient_user_id)).toEqual([USER])
})
