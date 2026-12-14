/**
 * Slice 16 browser checks: Food Safety.
 *
 * As admin@forge2.local:
 * - adds a product, drafts a plan for the Main Plant with a step, a hazard needing control and a pass/fail CCP,
 *   submits it, and is refused approving their own submission (the sales-demo owner approves it)
 * As user@forge2.local (employee: view + record at the Main Plant):
 * - records a failed CCP check naming a lot: lands on the new deviation, the lot is on hold, a CAPA is opened
 * - can't open plan writing, settings or the corrective-action form
 * As admin: records the corrective action, can't close their own correction, runs and completes a mock recall.
 * Cross-tenant: a record id from another company is a 404 for the admin.
 *
 * Needs the local stack with seeds (pnpm web:supabase:reset) and the app running.
 * Run from apps/web: SMOKE_BASE_URL=http://localhost:3001 npx playwright test tests/s16-food-safety.spec.cjs --reporter=line --workers=1
 */
const crypto = require('crypto')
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
const OTHER_ORG = '40000000-0000-4000-8000-000000000100'
const MAIN_PLANT = '20000000-0000-4000-8000-000000000300'
const ADMIN = '20000000-0000-4000-8000-000000000001'
const SECOND_APPROVER = '61000000-0000-4000-8000-000000000001'
const RUN = Date.now().toString().slice(-7) + crypto.randomBytes(2).toString('hex')
const PRODUCT = `S16 Brown Rice ${RUN}`
const PLAN = `S16 plan ${RUN}`
const LOT = `S16-WIP-${RUN}`.toUpperCase()
const fixture = {}

test.describe.configure({ mode: 'serial' })
test.setTimeout(300000)

const rest = async (pathname, { method = 'GET', body } = {}) => {
  const response = await fetch(API_URL + pathname, {
    method,
    headers: {
      apikey: SERVICE_ROLE_KEY,
      Authorization: 'Bearer ' + SERVICE_ROLE_KEY,
      'Content-Type': 'application/json',
      Prefer: 'return=representation'
    },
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

// Success toasts sit over the header actions (and stay while hovered); reload to clear them before clicking one.
const clearToasts = async page => {
  await page.reload()
  await page.waitForLoadState('networkidle')
}

const form = (page, name) => page.locator(`form[data-food-form="${name}"]`)

test('admin writes a plan, submits it and cannot approve their own submission', async ({ page }) => {
  page.on('dialog', dialog => dialog.accept())
  await login(page, 'admin@forge2.local')

  await open(page, '/food-safety/suppliers')
  await page.getByText('Add a product').click()
  const product = form(page, 'product')
  await product.locator('input[name="name"]').fill(PRODUCT)
  await product.getByRole('button', { name: 'Add product' }).click()
  await expect(page.locator(`[data-product="${PRODUCT}"]`)).toBeVisible()

  await open(page, '/food-safety/plans/new')
  const plan = form(page, 'plan')
  await plan.locator('input[name="title"]').fill(PLAN)
  await plan.locator('select[name="locationId"]').selectOption(MAIN_PLANT)
  await plan.getByLabel(PRODUCT).check()
  await plan.getByRole('button', { name: 'Create draft' }).click()
  await page.waitForURL(/\/food-safety\/plans\/[0-9a-f-]{36}$/)
  fixture.planId = page.url().split('/').pop()
  await expect(page.locator('[data-readiness]')).toContainText('process flow steps')

  const step = form(page, 'step')
  await step.locator('input[name="name"]').fill('Metal detection')
  await step.locator('select[name="stepType"]').selectOption('inspection')
  await step.getByRole('button', { name: 'Add step' }).click()
  await expect(page.locator('[data-step="Metal detection"]')).toBeVisible()

  const hazard = form(page, 'hazard')
  await hazard.locator('select[name="stepId"]').selectOption({ index: 1 })
  await hazard.locator('select[name="hazardType"]').selectOption('physical')
  await hazard.locator('input[name="description"]').fill('Metal fragments')
  await hazard.locator('select[name="severity"]').selectOption('high')
  await hazard.locator('select[name="likelihood"]').selectOption('medium')
  await hazard.locator('input[name="requiresControl"]').check()
  await hazard.locator('textarea[name="justification"]').fill('Mill wear parts shed metal')
  await hazard.getByRole('button', { name: 'Add hazard' }).click()
  await expect(page.locator('[data-readiness]')).toContainText('needs a preventive control')

  const control = form(page, 'control')
  await control.locator('input[name="code"]').fill('ccp-1')
  await control.locator('input[name="name"]').fill('Metal detector')
  await control.locator('select[name="controlType"]').selectOption('ccp')
  await control.locator('select[name="stepId"]').selectOption({ index: 1 })
  await control.locator('select[name="hazardId"]').selectOption({ index: 1 })
  await control.locator('select[name="measureType"]').selectOption('pass_fail')
  await control.locator('textarea[name="monitoringProcedure"]').fill('Test wands every hour')
  await control.getByRole('button', { name: 'Add control' }).click()
  await expect(control.locator('[data-form-error]')).toContainText('corrective action procedure')
  await control.locator('textarea[name="correctiveActionProcedure"]').fill('Hold product since the last good check')
  await control.locator('textarea[name="verificationProcedure"]').fill('Daily records review')
  await control.getByRole('button', { name: 'Add control' }).click()
  await expect(page.locator('[data-control="CCP-1"]')).toBeVisible()
  await expect(page.locator('[data-readiness]')).toHaveCount(0)

  await page.getByRole('button', { name: 'Submit for approval' }).click()
  await expect(page.locator('[data-status="in_review"]').first()).toBeVisible()
  await clearToasts(page)
  await page.getByRole('button', { name: 'Approve plan' }).click()
  await expect(page.getByText(/Someone other than the person who submitted it/)).toBeVisible()

  // Approval by the other company owner, through the same database function the action uses.
  await rest('/rest/v1/rpc/forge_food_approve_plan', {
    method: 'POST',
    body: { p_organization_id: ORG, p_plan_id: fixture.planId, p_actor: SECOND_APPROVER, p_reanalysis_months: 36 }
  })
  await open(page, '/food-safety/plans/' + fixture.planId)
  await expect(page.locator('[data-status="approved"]').first()).toBeVisible()
  await expect(page.locator('form[data-food-form="step"]')).toHaveCount(0)

  const [{ id: productId }] = await rest(
    `/rest/v1/forge_food_products?organization_id=eq.${ORG}&name=eq.${encodeURIComponent(PRODUCT)}&select=id`
  )
  const [lot] = await rest('/rest/v1/forge_food_lots', {
    method: 'POST',
    body: {
      organization_id: ORG,
      location_id: MAIN_PLANT,
      lot_number: LOT,
      lot_type: 'wip',
      product_id: productId,
      quantity: 1000,
      unit: 'lb',
      produced_on: new Date().toISOString().slice(0, 10),
      created_by: ADMIN
    }
  })
  fixture.lotId = lot.id
})

// The overview's "Record a reading" shortcut is offered only when Monitoring will show the record form.
test('the record shortcut appears only when there is a control to record against', async ({ page }) => {
  const shortcut = page.locator('a[href="/food-safety/monitoring#record"]')

  await login(page, 'user@forge2.local')
  await open(page, '/food-safety')
  await shortcut.click()
  await expect(form(page, 'reading')).toBeVisible()

  // Northstar has no approved plan with an active control, so its admin is not offered the shortcut.
  const plans = await rest(
    `/rest/v1/forge_food_plans?organization_id=eq.${OTHER_ORG}&status=eq.approved&select=id,forge_food_controls!inner(id)&forge_food_controls.active=eq.true`
  )
  expect(plans).toHaveLength(0)
  await page.context().clearCookies()
  await login(page, 'northstar.admin@forge2.local')
  await open(page, '/food-safety')
  await expect(page.locator('[data-food-kpis]')).toBeVisible()
  await expect(shortcut).toHaveCount(0)
  await open(page, '/food-safety/monitoring')
  await expect(form(page, 'reading')).toHaveCount(0)
})

test('employee records a failed CCP check: deviation opened, lot held, CAPA opened', async ({ page }) => {
  await login(page, 'user@forge2.local')
  await open(page, '/food-safety/monitoring')
  const reading = form(page, 'reading')
  const [control] = await rest(`/rest/v1/forge_food_controls?plan_id=eq.${fixture.planId}&code=eq.CCP-1&select=id`)
  await reading.locator('select[name="controlId"]').selectOption(control.id)
  await reading.locator('select[name="passed"]').selectOption('fail')
  await reading.locator('select[name="lotId"]').selectOption(fixture.lotId)
  await reading.locator('textarea[name="notes"]').fill('SS wand not rejected')
  await reading.getByRole('button', { name: 'Record reading' }).click()
  await page.waitForURL(/\/food-safety\/deviations\/[0-9a-f-]{36}$/)
  fixture.deviationId = page.url().split('/').pop()

  await expect(page.locator('[data-status="open"]').first()).toBeVisible()
  await expect(page.locator(`[data-deviation-lot="${LOT}"] [data-status="on_hold"]`)).toBeVisible()
  // An employee can't record the corrective action.
  await expect(page.locator('form[data-food-form="correct"]')).toHaveCount(0)

  const [deviation] = await rest(
    `/rest/v1/forge_food_deviations?id=eq.${fixture.deviationId}&select=capa_id,disposition`
  )
  expect(deviation.capa_id).toBeTruthy()
  expect(deviation.disposition).toBe('hold')

  for (const url of ['/food-safety/plans/new', '/food-safety/settings', '/food-safety/changes/new']) {
    await open(page, url)
    await expect(page).toHaveURL(/\/dashboard/)
  }
})

test('admin records the corrective action but cannot close their own correction', async ({ page }) => {
  await login(page, 'admin@forge2.local')
  await open(page, '/food-safety/deviations/' + fixture.deviationId)
  const correct = form(page, 'correct')
  await correct.locator('textarea[name="rootCause"]').fill('Reject arm air pressure low')
  await correct.locator('textarea[name="correctiveAction"]').fill('Restored air, re-tested, re-ran the held product')
  await correct.locator('textarea[name="preventRecurrence"]').fill('Air pressure added to the pre-op check')
  await correct.locator('select[name="disposition"]').selectOption('reworked')
  await correct.getByRole('button', { name: 'Record corrective action' }).click()
  await expect(page.locator('[data-status="corrected"]').first()).toBeVisible()
  await expect(page.getByRole('button', { name: 'Review and close' })).toHaveCount(0)
  await expect(page.getByText('Someone else with verify permission must review and close it.')).toBeVisible()
})

test('admin runs and completes a mock recall from the lot', async ({ page }) => {
  page.on('dialog', dialog => dialog.accept())
  await login(page, 'admin@forge2.local')
  await open(page, '/food-safety/lots')
  const trace = form(page, 'trace')
  await trace.locator('select[name="lotId"]').selectOption(fixture.lotId)
  await trace.getByRole('button', { name: 'Start trace' }).click()
  await page.waitForURL(/\/food-safety\/lots\/traces\/[0-9a-f-]{36}$/)
  await expect(page.locator(`[data-trace-lot="${LOT}"]`)).toBeVisible()
  await form(page, 'complete-trace').getByRole('button', { name: 'Complete trace' }).click()
  await expect(page.locator('[data-status="ok"]').first()).toContainText('Completed within target')
})

test('another company’s records are not found', async ({ page }) => {
  const [otherLocation] = await rest(`/rest/v1/locations?organization_id=eq.${OTHER_ORG}&select=id&limit=1`)
  const [plan] = await rest('/rest/v1/forge_food_plans', {
    method: 'POST',
    body: {
      organization_id: OTHER_ORG,
      location_id: otherLocation.id,
      plan_family_id: crypto.randomUUID(),
      plan_number: `S16-X-${RUN}`,
      title: 'Other company plan'
    }
  })
  await login(page, 'admin@forge2.local')
  const response = await open(page, '/food-safety/plans/' + plan.id)
  expect(response.status()).toBe(404)
  await rest(`/rest/v1/forge_food_plans?id=eq.${plan.id}`, { method: 'DELETE' })
})
