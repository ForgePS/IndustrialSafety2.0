/**
 * Port slice 27 browser checks: Analytics (Safety Intelligence Center and Performance Report).
 *
 * - The menu links to Analytics; the page shows the safety score, insights, KPIs and score tables, and each tab,
 *   period and the location filter work from the URL.
 * - The Excel and CSV exports download with the page's numbers (the XLSX is a real zip workbook).
 * - The Performance Report runs from its form, shows the chosen sections by location, refuses a backwards custom
 *   range, and exports to Excel and CSV.
 * - The "Monthly safety statistics" report runs in Reporting.
 * - An employee without analytics.view gets neither the page nor the exports, and no menu link.
 * - At phone width the page doesn't scroll sideways.
 *
 * Nothing is written: the checks read the demo data only.
 *
 * Run from apps/web: SMOKE_BASE_URL=http://localhost:3000 npx playwright test tests/port-s27-analytics.spec.cjs --reporter=line --workers=1
 */
const { test, expect } = require('@playwright/test')

const baseURL = process.env.SMOKE_BASE_URL || 'http://127.0.0.1:3000'
const LOCATION = '20000000-0000-4000-8000-000000000300'

test.describe.configure({ mode: 'serial' })
test.setTimeout(900000)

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

test('the Safety Intelligence Center shows the score, KPIs, tabs and filters', async ({ page }) => {
  await login(page)
  await open(page, '/dashboard')
  await expect(page.locator('a[href="/analytics"]').first()).toBeAttached()

  await open(page, '/analytics')
  await expect(page.getByTestId('analytics-page')).toBeVisible()
  await expect(page.getByTestId('analytics-score')).toHaveText(/^\d{1,3}$/)
  await expect(page.getByTestId('analytics-grade')).toHaveText(/[A-F]/)
  await expect(page.getByTestId('analytics-insights')).toBeVisible()

  const kpis = page.getByTestId('analytics-kpis')

  for (const key of ['incidents', 'injuries', 'recordables', 'observations', 'training']) await expect(kpis.locator(`[data-kpi="${key}"]`)).toBeVisible()
  await expect(page.getByTestId('trend-incidents')).toBeVisible()
  await expect(page.getByTestId('department-scores').or(page.getByTestId('location-scores')).first()).toBeVisible()

  for (const tab of ['safety', 'operations', 'dot', 'hotspots']) {
    await page.locator(`[data-tab="${tab}"]`).click()
    await page.waitForURL(url => url.searchParams.get('tab') === tab, { timeout: 240000 })
    await expect(page.getByTestId(`analytics-${tab}`)).toBeVisible({ timeout: 240000 })
  }

  await open(page, '/analytics?period=1y')
  await expect(page.getByTestId('analytics-overview')).toBeVisible()
  await expect(page.locator('a[aria-current="true"][href*="period=1y"]').first()).toBeVisible()

  await open(page, `/analytics?location=${LOCATION}`)
  await expect(page.getByTestId('analytics-overview')).toBeVisible()
  await expect(page.getByTestId('analytics-filters').locator('select[name="location"]')).toHaveValue(LOCATION)

  // An unknown location or period falls back instead of failing.
  await open(page, '/analytics?location=not-a-uuid&period=forever&tab=nope')
  await expect(page.getByTestId('analytics-overview')).toBeVisible()
})

test('the Analytics exports carry the page numbers', async ({ page }) => {
  await login(page)
  await open(page, '/analytics')
  const score = (await page.getByTestId('analytics-score').textContent()).trim()

  const csv = await page.request.get(baseURL + '/analytics/export?format=csv&period=6m')

  expect(csv.status()).toBe(200)
  expect(csv.headers()['content-type']).toContain('text/csv')
  expect(csv.headers()['content-disposition']).toMatch(/attachment; filename="safety-analytics-\d{4}-\d{2}-\d{2}-to-\d{4}-\d{2}-\d{2}\.csv"/)
  const text = await csv.text()

  expect(text.charCodeAt(0)).toBe(0xfeff)
  expect(text).toContain(`Safety score,${score}`)
  for (const sheet of ['Summary', 'Periods', 'KPIs', 'Insights', 'Activity', 'Trends']) expect(text.slice(1)).toMatch(new RegExp(`^${sheet}\\r?$`, 'm'))

  const xlsx = await page.request.get(baseURL + '/analytics/export?format=xlsx&period=6m')

  expect(xlsx.status()).toBe(200)
  expect(xlsx.headers()['content-type']).toBe('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
  const body = await xlsx.body()

  expect(body.subarray(0, 2).toString()).toBe('PK')
  expect(body.includes(Buffer.from('xl/workbook.xml'))).toBe(true)
})

test('the Performance Report runs, validates and exports', async ({ page }) => {
  await login(page)
  await open(page, '/analytics')
  await page.getByRole('link', { name: /Performance Report/ }).click()
  await page.waitForURL(url => url.pathname === '/analytics/performance', { timeout: 240000 })
  await page.waitForLoadState('networkidle')

  const form = page.getByTestId('performance-form')

  await form.locator('select[name="preset"]').selectOption('last_12_months')
  await form.locator('select[name="groupBy"]').selectOption('location')
  for (const box of await form.locator('input[name="section"]').all()) await box.uncheck()
  for (const key of ['incidents', 'osha', 'observations', 'employees']) await form.locator(`input[name="section"][value="${key}"]`).check()
  await form.locator('input[name="hours"]').fill('200000')
  await form.getByRole('button', { name: 'Run report' }).click()
  await page.waitForURL(url => url.searchParams.get('preset') === 'last_12_months' && url.searchParams.getAll('section').includes('osha'), { timeout: 240000 })
  await page.waitForLoadState('networkidle')

  const report = page.getByTestId('performance-report')

  await expect(report.locator('[data-section="incidents"]')).toBeVisible()
  await expect(report.locator('[data-section="osha"] [data-metric="osha.trir"] td[data-group="all"]')).toHaveText(/^\d+\.\d{2}$|^—$/)
  await expect(report.locator('[data-section="observations"]')).toBeVisible()
  await expect(report.locator('[data-section="training"]')).toHaveCount(0)
  await expect(report.locator('[data-section="employees"]')).toBeVisible()
  await expect(page.getByTestId('performance-notes')).toContainText('entered for this report')

  const query = new URL(page.url()).search.slice(1)
  const xlsx = await page.request.get(`${baseURL}/analytics/performance/export?format=xlsx&${query}`)

  expect(xlsx.status()).toBe(200)
  expect((await xlsx.body()).subarray(0, 2).toString()).toBe('PK')
  const csv = await (await page.request.get(`${baseURL}/analytics/performance/export?format=csv&${query}`)).text()

  expect(csv.slice(1)).toMatch(/^Report\r?$/m)
  expect(csv).toContain('OSHA')
  expect(csv).toMatch(/^Employees\r?$/m)

  await open(page, '/analytics/performance?preset=custom&from=2026-06-01&to=2026-01-01')
  await expect(page.getByTestId('performance-error')).toBeVisible()
  await expect(page.getByTestId('performance-report')).toHaveCount(0)
  expect((await page.request.get(`${baseURL}/analytics/performance/export?format=csv&preset=custom&from=2026-06-01&to=2026-01-01`)).status()).toBe(400)
})

test('the monthly safety statistics report runs in Reporting', async ({ page }) => {
  await login(page)
  await open(page, '/reporting/analytics.monthly_stats?preset=12m&groupBy=location')
  await expect(page.getByRole('heading', { name: 'Monthly safety statistics' })).toBeVisible()
  await expect(page.getByRole('columnheader', { name: 'Total incidents', exact: true })).toBeVisible()
  await expect(page.getByRole('columnheader', { name: 'Total jsas used', exact: true })).toBeVisible()
  await expect(page.getByRole('row').filter({ hasText: 'Cypress Bend Main Plant' }).first()).toBeVisible()
})

test('an employee without analytics.view gets no page, export or menu link', async ({ page }) => {
  await login(page, 'user@forge2.local')
  await open(page, '/dashboard')
  await expect(page.locator('a[href="/analytics"]')).toHaveCount(0)

  await page.goto(baseURL + '/analytics', { timeout: 240000 })
  await page.waitForLoadState('networkidle')
  await expect(page.getByTestId('analytics-page')).toHaveCount(0)
  await page.goto(baseURL + '/analytics/performance', { timeout: 240000 })
  await expect(page.getByTestId('performance-page')).toHaveCount(0)

  expect((await page.request.get(baseURL + '/analytics/export?format=csv')).status()).toBe(404)
  expect((await page.request.get(baseURL + '/analytics/performance/export?format=xlsx')).status()).toBe(404)
})

test('at phone width the page does not scroll sideways', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 })
  await login(page)

  for (const url of ['/analytics', '/analytics?tab=safety', '/analytics/performance']) {
    await open(page, url)
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)

    expect(overflow, url).toBeLessThanOrEqual(1)
  }
})
