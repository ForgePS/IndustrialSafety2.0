/**
 * Every JSA management page renders, and the scoped list and export endpoints answer. These pages crashed for
 * everyone when the record-scope helper returned a Supabase query from an async function (see jsaScopeFilter in
 * src/lib/forgeJsaAccess.ts): awaiting it ran the query, and the next .order() or .limit() failed.
 */
const { test, expect } = require('@playwright/test')
const { login } = require('./nx02h-playwright-helpers.cjs')

const PAGES = [
  '/jsas',
  '/jsas/dashboard',
  '/jsas/assigned',
  '/jsas/approvals',
  '/jsas/acknowledgments',
  '/jsas/briefings',
  '/jsas/corrective-actions',
  '/jsas/stop-work',
  '/jsas/reports',
  '/jsas/templates',
  '/jsas/admin',
  '/jsas/create',
  '/jsas/generate'
]

const ENDPOINTS = ['/api/jsas', '/api/jsa/approvals', '/api/jsa/analytics', '/api/jsa/briefings', '/api/jsa/corrective-actions', '/api/jsa/export?type=register', '/api/jsa/export?type=manual']

test('JSA pages and scoped endpoints answer', async ({ page }) => {
  test.setTimeout(180000)
  await login(page, 'admin@forge2.local')

  for (const path of PAGES) {
    const response = await page.goto(path, { waitUntil: 'domcontentloaded' })

    expect.soft(response.status(), path).toBe(200)
    // A page the user may not open redirects to the dashboard, which would hide a crash.
    expect.soft(new URL(page.url()).pathname, path).toBe(path)
    await expect.soft(page.getByText('Application error'), path).toHaveCount(0)
  }

  for (const path of ENDPOINTS) {
    const response = await page.request.get(path)

    expect.soft(response.status(), path).toBe(200)
  }
})
