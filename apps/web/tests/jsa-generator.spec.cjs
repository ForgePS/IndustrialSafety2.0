/**
 * JSA Generator: browser flow. Pick a library task, save a draft, print it; blank-sheet validation;
 * the AI suggestion pipeline (server started with FORGE_AI_TEST_PROVIDER=1 FORGE_AI_PROVIDER_OVERRIDE=test);
 * phone width; and an employee with own scope generating a draft.
 * Run: SMOKE_BASE_URL=http://127.0.0.1:3020 pnpm exec playwright test apps/web/tests/jsa-generator.spec.cjs --workers=1
 */
const { test, expect } = require('@playwright/test')
const { login } = require('./nx02h-playwright-helpers.cjs')

const baseURL = process.env.SMOKE_BASE_URL || 'http://127.0.0.1:3000'
const RUN = Date.now().toString().slice(-6)

test.describe.configure({ mode: 'serial' })
test.setTimeout(300000)

test.describe('JSA Generator', () => {
  /** @type {import('@playwright/test').BrowserContext} */
  let context
  /** @type {import('@playwright/test').Page} */
  let page
  let jsaUrl

  test.beforeAll({ timeout: 180000 }, async ({ browser }) => {
    context = await browser.newContext()
    page = await context.newPage()
    page.setDefaultTimeout(60000)
    await login(page, 'admin@forge2.local')
  })

  test.afterAll(async () => {
    await context?.close()
  })

  test('generate a confined space entry JSA from the task library', async () => {
    await page.goto(baseURL + '/jsas', { waitUntil: 'networkidle' })
    await page.getByTestId('jsa-generate').click()
    await page.waitForURL(/\/jsas\/generate$/)
    await expect(page.getByTestId('jsa-generator')).toBeVisible()

    await page.getByTestId('jsa-gen-task-confined-space-entry').click()
    await expect(page.getByTestId('jsa-gen-source')).toContainText('Confined space entry')
    await expect(page.getByTestId('jsa-gen-step-3').locator('input').first()).toHaveValue(/atmosphere/i)
    await expect(page.getByTestId('jsa-gen-s3h1-initial-band')).toBeVisible()
    await expect(page.getByTestId('jsa-gen-ppe')).toContainText('Full-body harness')

    const title = 'Generated confined space JSA ' + RUN
    await page.locator('#jsa-gen-title').fill(title)
    // Edit a hazard rating and add a step so the saved draft reflects the crew's changes.
    await page.getByTestId('jsa-gen-s1h1-initial-likelihood').selectOption('likely')
    await page.getByTestId('jsa-gen-add-step').click()
    const newStep = page.getByTestId('jsa-gen-step-7')
    await newStep.locator('input').first().fill('Debrief the crew')
    await newStep.locator('textarea').first().fill('Lessons not captured for the next entry')
    await newStep.getByTestId('jsa-gen-s7h1-initial-likelihood').selectOption('possible')
    await newStep.getByTestId('jsa-gen-s7h1-initial-severity').selectOption('minor')
    await newStep.getByLabel('Control', { exact: true }).fill('Record findings on the permit before closing it')

    await page.getByTestId('jsa-gen-save').click()
    await page.waitForURL(/\/jsas\/[0-9a-f-]{36}$/, { timeout: 90000 })
    jsaUrl = page.url()
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(title)
    await expect(page.getByTestId('jsa-status')).toContainText(/draft/i)
    await expect(page.getByText('Debrief the crew').first()).toBeVisible()
  })

  test('print view shows the sheet, PPE, draft banner and sign-off table', async () => {
    await page.goto(jsaUrl, { waitUntil: 'networkidle' })
    await page.getByTestId('jsa-print').click()
    await page.waitForURL(/\/print$/)
    await expect(page.getByTestId('jsa-print-title')).toContainText('Generated confined space JSA ' + RUN)
    await expect(page.getByTestId('jsa-print-draft')).toBeVisible()
    const table = page.getByTestId('jsa-print-table')
    await expect(table).toContainText('Ventilate and test the atmosphere')
    await expect(table).toContainText('Engineering:')
    await expect(page.getByTestId('jsa-print-ppe')).toContainText('Full-body harness')
    await expect(page.getByTestId('jsa-print-signoff').locator('tbody tr')).toHaveCount(10)
    await expect(page.getByRole('button', { name: /print/i })).toBeVisible()
  })

  test('a blank JSA explains what is missing before saving', async () => {
    await page.goto(baseURL + '/jsas/generate', { waitUntil: 'networkidle' })
    page.once('dialog', dialog => dialog.accept())
    await page.getByTestId('jsa-gen-task-blank').click()
    await page.getByTestId('jsa-gen-save').click()
    await expect(page.getByTestId('jsa-gen-errors')).toContainText('Give the JSA a title.')

    await page.locator('#jsa-gen-title').fill('Blank JSA ' + RUN)
    await page.getByTestId('jsa-gen-step-1').locator('input').first().fill('Open the hatch')
    await page.getByTestId('jsa-gen-step-1').locator('textarea').first().fill('Fall through the opening')
    await page.getByTestId('jsa-gen-save').click()
    await expect(page.getByTestId('jsa-gen-errors')).toContainText('rate the initial likelihood and severity')
    await expect(page).toHaveURL(/\/jsas\/generate$/)
  })

  test('AI suggestions run through the Forge AI pipeline and add nothing on their own', async () => {
    await page.goto(baseURL + '/jsas/generate', { waitUntil: 'networkidle' })
    const button = page.getByTestId('jsa-gen-ai')
    test.skip(!(await button.count()), 'Forge AI is not enabled for this tenant on this stack')
    await page.getByTestId('jsa-gen-task-hot-work').click()
    const before = await page.locator('textarea[id^="hazard-"]').count()
    await button.click()
    // The test provider returns an empty, schema-valid answer.
    await expect(page.getByText('Forge AI had nothing to add to this JSA.')).toBeVisible({ timeout: 60000 })
    await expect(page.locator('textarea[id^="hazard-"]')).toHaveCount(before)
  })

  test('the generator fits a phone screen', async () => {
    await page.setViewportSize({ width: 375, height: 812 })
    await page.goto(baseURL + '/jsas/generate', { waitUntil: 'networkidle' })
    await page.getByTestId('jsa-gen-task-forklift-operation').click()
    const overflow = await page.evaluate(() => {
      const main = document.querySelector('[data-testid="jsa-generator"]')
      return main ? main.scrollWidth - main.clientWidth : 0
    })
    expect(overflow).toBeLessThanOrEqual(1)
    await page.setViewportSize({ width: 1280, height: 900 })
  })
})

test('an employee (own scope) can generate a lockout draft', async ({ browser }) => {
  const context = await browser.newContext()
  const page = await context.newPage()
  page.setDefaultTimeout(60000)
  try {
    await login(page, 'user@forge2.local')
    await page.goto(baseURL + '/jsas/generate', { waitUntil: 'networkidle' })
    await page.getByTestId('jsa-gen-task-lockout-tagout').click()
    await page.locator('#jsa-gen-title').fill('Employee lockout JSA ' + RUN)
    await page.getByTestId('jsa-gen-save').click()
    await page.waitForURL(/\/jsas\/[0-9a-f-]{36}$/, { timeout: 90000 })
    await expect(page.getByTestId('jsa-status')).toContainText(/draft/i)
  } finally {
    await context.close()
  }
})
