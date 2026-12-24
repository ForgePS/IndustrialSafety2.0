/**
 * Changing company when the answer is cut partway: the company has changed, but the page can't know it. The header and
 * the Field app's Me page ask the server which company is open before they say anything. A small proxy in front of the
 * app sends the headers of the answer (the company cookie is one) and then drops the connection.
 *
 * Run from apps/web, after tests/setup-support-smoke.mjs (it puts the test employee in a second company):
 *   SMOKE_BASE_URL=http://localhost:3000 npx playwright test tests/company-switch-confirm.spec.cjs --reporter=line
 * The app must be on http at a local address.
 */
const http = require('node:http')

const { test, expect } = require('@playwright/test')

const ROOT = new URL(process.env.SMOKE_BASE_URL || 'http://localhost:3000')
const HOME_ORG = '20000000-0000-4000-8000-000000000100'
const OUTSIDE_ORG = '30000000-0000-4000-8000-000000000100'
const DID_NOT_CHANGE = /company didn’t change/
const NOT_CONFIRMED = /couldn’t confirm whether the company changed/
const TYPED = 'Typed before the connection dropped'

test.setTimeout(180000)
test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, serviceWorkers: 'block' })

let proxy
let address

// `cutNext`: drop the answer to the next company change after its headers. `stayDown`: and everything after it.
let line

test.beforeEach(async ({ page }) => {
  line = { cutNext: false, stayDown: false, down: false, saves: 0 }
  proxy = http.createServer((request, response) => {
    if (line.down) return request.socket.destroy()

    const change = request.method === 'POST' && request.url.endsWith('/api/active-company')

    if (request.method === 'POST' && request.headers['next-action']) line.saves++

    const onward = http.request({ host: ROOT.hostname, port: ROOT.port || 80, path: request.url, method: request.method, headers: request.headers }, answer => {
      if (!change || !line.cutNext) {
        response.writeHead(answer.statusCode, answer.headers)

        return answer.pipe(response)
      }

      line.cutNext = false
      answer.resume()
      answer.on('end', () => {
        const headers = { ...answer.headers }

        delete headers['transfer-encoding']
        response.writeHead(answer.statusCode, { ...headers, 'content-length': 100000 })
        response.flushHeaders()
        setTimeout(() => {
          line.down = line.stayDown
          request.socket.destroy()
        }, 300)
      })
    })

    onward.on('error', () => request.socket.destroy())
    request.pipe(onward)
  })
  await new Promise(resolve => proxy.listen(0, resolve))
  address = `http://localhost:${proxy.address().port}${ROOT.pathname.replace(/\/+$/, '')}`

  await page.goto(address + '/auth/login')
  await page.locator('input[name="email"]').fill('user@forge2.local')
  await page.locator('input[name="password"]').fill('ForgeDev2!')
  await page.getByRole('button', { name: /Sign in to Forge Industrial Safety 2\.0/i }).click()
  await page.waitForURL(url => !url.pathname.includes('/auth/login'), { timeout: 60000 })
})

test.afterEach(async () => {
  proxy.closeAllConnections()
  await new Promise(resolve => proxy.close(resolve))
})

const openNow = async page => (await page.context().cookies()).find(cookie => cookie.name === 'forge-active-organization')?.value

const openForm = async page => {
  await page.goto(address + '/corrective-actions/create', { waitUntil: 'load' })

  const company = page.locator('select[aria-label="Active company"]')
  const title = page.locator('input[name="title"]')

  await expect(company).toBeEnabled({ timeout: 45000 })
  await title.fill(TYPED)

  return { company, title, dialog: page.getByRole('alertdialog') }
}

/** Something was typed, so there is a warning first. */
const carryOn = page => page.getByRole('alertdialog').getByRole('button', { name: /^Change to / }).click()

test('the header: an answer cut partway is checked when the connection is back, and nothing can be saved until then', async ({ page }) => {
  const { company, title, dialog } = await openForm(page)

  Object.assign(line, { cutNext: true, stayDown: true })
  await company.selectOption(OUTSIDE_ORG)
  await carryOn(page)
  await expect(dialog).toContainText(NOT_CONFIRMED)
  await expect(page.getByText(DID_NOT_CHANGE)).toHaveCount(0)
  expect(await openNow(page), 'the company did change').toBe(OUTSIDE_ORG)
  await expect(title).toHaveValue(TYPED)

  // The page behind can't be used, by pointer or by keyboard.
  const saves = line.saves

  await expect(page.locator('form button[type="submit"]').last().click({ timeout: 2000 })).rejects.toThrow()
  await page.keyboard.press('Escape')
  await expect(dialog).toBeVisible()
  await title.evaluate(input => input.focus())
  await expect(title).not.toBeFocused()
  expect(line.saves).toBe(saves)

  line.down = false
  await expect(dialog).toContainText('is open now', { timeout: 20000 })
  await expect(dialog).toContainText('what you typed here may be lost')
  await expect(title).toHaveValue(TYPED)

  await dialog.getByRole('button', { name: /^Go to / }).click()
  // It stays up until the new page is there.
  await expect(dialog).toHaveCount(0, { timeout: 45000 })
  await expect(company).toHaveValue(OUTSIDE_ORG, { timeout: 45000 })
})

test('the header: with the connection back at once, it can go back to the company the page shows', async ({ page }) => {
  const { company, title, dialog } = await openForm(page)

  line.cutNext = true
  await company.selectOption(OUTSIDE_ORG)
  await carryOn(page)
  await expect(dialog).toContainText('is open now', { timeout: 20000 })
  await expect(page.getByText(DID_NOT_CHANGE)).toHaveCount(0)
  await dialog.getByRole('button', { name: /^Go back to / }).click()
  await expect.poll(() => openNow(page), { timeout: 45000 }).toBe(HOME_ORG)
  await expect(dialog).toHaveCount(0)
  await expect(company).toBeEnabled({ timeout: 45000 })
  await expect(company).toHaveValue(HOME_ORG)
  await expect(title).toHaveValue(TYPED)
})

test('Me: an answer cut partway is checked when the connection is back, then it goes to the open company', async ({ page }) => {
  await page.goto(address + '/field/me', { waitUntil: 'load' })

  const company = page.getByRole('combobox', { name: /^Company/ })
  const dialog = page.getByRole('alertdialog')

  await expect(company).toBeEnabled({ timeout: 45000 })
  Object.assign(line, { cutNext: true, stayDown: true })
  await company.selectOption(OUTSIDE_ORG)
  await expect(page.getByRole('alert').filter({ hasText: NOT_CONFIRMED })).toBeVisible({ timeout: 20000 })
  await expect(page.getByText(DID_NOT_CHANGE)).toHaveCount(0)
  expect(await openNow(page), 'the company did change').toBe(OUTSIDE_ORG)

  line.down = false
  await expect(dialog).toContainText('is open now', { timeout: 20000 })
  await dialog.getByRole('button', { name: /^Go to / }).click()

  // The second company gives this person no Field app, so it goes to the full site.
  await expect(page.locator('select[aria-label="Active company"]')).toHaveValue(OUTSIDE_ORG, { timeout: 45000 })
})

test('which company is open: never cached, and signed out says so', async ({ page, playwright }) => {
  const signedIn = await page.request.get(address + '/api/active-company')

  expect(signedIn.status()).toBe(200)
  expect(signedIn.headers()['cache-control']).toContain('no-store')
  expect((await signedIn.json()).id).toBe(HOME_ORG)

  const visitor = await playwright.request.newContext()

  expect((await visitor.get(address + '/api/active-company')).status()).toBe(401)
  await visitor.dispose()
})
