/**
 * The company write guard (docs/COMPANY_WRITE_GUARD.md) when people sign in through 1.0's Cognito session. The
 * middleware then finds the person another way, and may renew 2.0's access cookie in the very request it refuses.
 * company-write-guard.spec.cjs has the rest.
 *
 *   node scripts/portability/aurora-stack.cjs test apps/web/tests/company-write-guard-cognito.spec.cjs
 */
const { createHash } = require('node:crypto')

const { test, expect } = require('@playwright/test')

const ROOT = (process.env.SMOKE_BASE_URL || 'http://localhost:3020').replace(/\/+$/, '')
const PLATFORM = process.env.DEV_PLATFORM_URL || 'http://localhost:4010'
const HOME_ORG = '20000000-0000-4000-8000-000000000100'
const OUTSIDE_ORG = '30000000-0000-4000-8000-000000000100'
const ACCESS = 'forge2-access'
const RUN = Date.now().toString(36)

test.skip(!process.env.COGNITO_SMOKE, 'set COGNITO_SMOKE=1 with 2.0 running in cognito mode')
test.setTimeout(180000)

/** The companies in which a ticket with this subject was written. */
const ticketsIn = async subject => {
  const response = await fetch(`${process.env.API_URL}/rest/v1/forge_support_tickets?select=organization_id&subject=eq.${encodeURIComponent(subject)}`, {
    headers: { apikey: process.env.SERVICE_ROLE_KEY, Authorization: 'Bearer ' + process.env.SERVICE_ROLE_KEY }
  })

  expect(response.ok).toBe(true)

  return (await response.json()).map(row => row.organization_id)
}

const signIn = async (page, email) => {
  await page.goto(ROOT + '/dashboard')
  await page.waitForURL(url => url.origin === new URL(PLATFORM).origin)
  await page.locator('input[name="email"]').fill(email)
  await page.getByRole('button', { name: /^Sign in/ }).click()
  await page.waitForURL(url => url.origin === new URL(ROOT).origin, { timeout: 60000 })
}

const fillTicket = async (page, subject) => {
  await page.goto(ROOT + '/help-desk/tickets/new', { waitUntil: 'networkidle' })
  await page.getByRole('radio', { name: /Technical Issue/ }).click()
  await page.getByRole('button', { name: 'Next' }).click()

  // With a location the other company happens to reject the ticket; without one it would really be saved there.
  await page.locator('select').filter({ hasText: 'Not location-specific' }).selectOption('')
  await page.getByRole('button', { name: 'Next' }).click()
  await page.getByLabel('Subject').fill(subject)
  await page.getByLabel('What happened? What did you expect?').fill('Checking which company a save goes to.')
  await page.getByRole('button', { name: 'Next' }).click()
}

const cookie = async (page, name) => (await page.context().cookies(ROOT)).find(item => item.name === name)

/** Changes the company in another tab, with the company box, and closes the tab. */
const changeInAnotherTab = async page => {
  const other = await page.context().newPage()
  const company = other.locator('select[aria-label="Active company"]')

  await other.goto(ROOT + '/dashboard', { waitUntil: 'load' })
  await expect(company).toBeEnabled({ timeout: 45000 })
  await company.selectOption(OUTSIDE_ORG)
  await expect.poll(async () => (await cookie(page, 'forge-active-organization'))?.value, { timeout: 45000 }).toBe(OUTSIDE_ORG)
  await other.close()
}

/** An access cookie for this sign-in that expired a minute ago. */
const expiredAccess = async page => {
  const session = (await cookie(page, 'forge-session')).value
  const response = await fetch(`${PLATFORM}/api/v1/auth/session/refresh?ttl=-60`, { method: 'POST', headers: { cookie: `forge-session=${session}`, origin: ROOT } })

  return `${createHash('sha256').update(session).digest('base64url')}.${(await response.json()).data.accessToken}`
}

for (const access of ['valid', 'missing', 'expired']) {
  test(`changed in another tab, with a ${access} access cookie: refused, then saved after going back`, async ({ page }) => {
    const subject = `PW-GUARD cognito ${access} ${RUN}`
    const dialog = page.getByRole('alertdialog')
    let stale

    // Without the notice between tabs, so the save itself reaches the server.
    await page.addInitScript(() => delete window.BroadcastChannel)
    await signIn(page, 'user@forge2.local')
    await fillTicket(page, subject)
    await changeInAnotherTab(page)

    if (access !== 'valid') {
      const { name, domain, path, httpOnly, sameSite } = await cookie(page, ACCESS)

      stale = access === 'expired' ? await expiredAccess(page) : undefined
      await page.context().clearCookies({ name: ACCESS })
      if (stale) await page.context().addCookies([{ name, domain, path, httpOnly, sameSite, value: stale }])
      expect((await cookie(page, ACCESS))?.value).toBe(stale)
    }

    const [refusal] = await Promise.all([
      page.waitForResponse(response => response.request().method() === 'POST' && response.status() === 409, { timeout: 45000 }),
      page.getByRole('button', { name: 'Submit ticket' }).click()
    ])

    const renewed = (await refusal.headerValues('set-cookie')).some(value => value.startsWith(ACCESS + '='))

    expect(renewed, 'the refusal carries a new access cookie only when there was no good one').toBe(access !== 'valid')

    if (renewed) {
      const now = (await cookie(page, ACCESS))?.value

      expect(now, 'and the browser has it').toBeTruthy()
      expect(now).not.toBe(stale)
    }

    await expect(dialog).toContainText('not been saved')
    expect(await ticketsIn(subject), 'nothing written in either company').toEqual([])

    await dialog.getByRole('button', { name: /^Go back to .* and save$/ }).click()
    await page.waitForURL(/\/help-desk\/tickets\/[0-9a-f-]{36}/, { timeout: 60000 })
    expect(await ticketsIn(subject), 'saved once, where it was typed').toEqual([HOME_ORG])
  })
}

test('a person in one company saves without the header', async ({ page }) => {
  const subject = `PW-GUARD cognito one ${RUN}`
  let sent = 0

  await signIn(page, 'admin@forge2.local')
  await fillTicket(page, subject)

  // As from a page that was open before the guard was deployed.
  await page.route('**/help-desk/tickets/new', async route => {
    const headers = route.request().headers()

    if (headers['x-forge-company']) sent++
    delete headers['x-forge-company']
    await route.continue({ headers })
  })
  await page.getByRole('button', { name: 'Submit ticket' }).click()
  await page.waitForURL(/\/help-desk\/tickets\/[0-9a-f-]{36}/, { timeout: 60000 })
  expect(sent, 'the header was there to take off').toBeGreaterThan(0)
  expect(await ticketsIn(subject)).toEqual([HOME_ORG])
})
