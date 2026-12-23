/**
 * Field slice F8b, the validation pass: every page of every module at a phone and a tablet size, in a desktop browser.
 *
 * The pages come from the app's own folders, so a new one is covered without being added here. For each module, as the
 * seeded admin: every page without an id in its address, then one record's page for each kind it links to, and up to
 * four of a kind named in words (/permits/hot-work, /reporting/incidents.log). A page fails
 * when it errors, scrolls sideways, or has a button, link or field that can't be reached because it is off the side.
 *
 * What was found is also written to VALIDATION_REPORT (a folder), with a picture of each page when VALIDATION_SHOTS=1.
 *
 * Run from apps/web, against a production build (a development server compiles each page first):
 *   SMOKE_BASE_URL=http://localhost:3000 npx playwright test tests/field-f8b-layout.spec.cjs --reporter=line --workers=4
 */
const fs = require('fs')
const path = require('path')
const { test, expect } = require('@playwright/test')

const ROOT = (process.env.SMOKE_BASE_URL || 'http://localhost:3000').replace(/\/+$/, '')
const BASE = new URL(ROOT).pathname.replace(/\/+$/, '')
const APP = path.join(__dirname, '../src/app')
const REPORT = process.env.VALIDATION_REPORT
const SIZES = { phone: { width: 390, height: 844 }, tablet: { width: 820, height: 1180 } }

/** Not a module: Forge's own console, full-screen presenting (made for a wall screen) and print layouts. */
const LEFT_OUT = [/^\/admin\//, /^\/help-desk\/console/, /^\/presentation\/play/, /\/print$/]

/** Opened from a record that is named in the address; without it, not found is the right answer. */
const NEEDS_RECORD = ['/contractors/workers/new']

const pagesUnder = (folder, address = '') =>
  fs.readdirSync(folder, { withFileTypes: true }).flatMap(entry => {
    if (entry.name === 'page.tsx') return [address || '/']
    if (!entry.isDirectory() || entry.name.startsWith('[') || entry.name.startsWith('_') || entry.name === 'api') return []

    return pagesUnder(path.join(folder, entry.name), entry.name.startsWith('(') ? address : `${address}/${entry.name}`)
  })

const modules = new Map()

for (const address of [...pagesUnder(path.join(APP, '(back)')), ...pagesUnder(path.join(APP, 'field'), '/field')].sort()) {
  if (LEFT_OUT.some(pattern => pattern.test(address)) || NEEDS_RECORD.includes(address)) continue
  const name = address.split('/')[1]

  modules.set(name, [...(modules.get(name) || []), address])
}

test.describe.configure({ mode: 'parallel' })
test.setTimeout(600000)

const signIn = async page => {
  await page.goto(ROOT + '/auth/login')
  await page.locator('input[name="email"]').fill('admin@forge2.local')
  await page.locator('input[name="password"]').fill('ForgeDev2!')
  await page.getByRole('button', { name: /Sign in to Forge Industrial Safety 2\.0/i }).click()
  await page.waitForURL(url => !url.pathname.startsWith(BASE + '/auth/login'), { timeout: 60000 })
}

/** Runs in the page: how far it scrolls sideways, and the controls that are off the side with no way to scroll to them. */
const measure = width => {
  const reachable = element => {
    for (let parent = element.parentElement; parent && parent !== document.body; parent = parent.parentElement) {
      if (/auto|scroll/.test(getComputedStyle(parent).overflowX) && parent.scrollWidth > parent.clientWidth) return true
      if (parent.closest('[aria-hidden="true"], [data-state="closed"], [inert], details:not([open])')) return true
    }

    return false
  }

  const lost = [...document.querySelectorAll('main a[href], main button, main input:not([type="hidden"]), main select, main textarea')]
    .filter(element => {
      const box = element.getBoundingClientRect()
      const style = getComputedStyle(element)

      return box.width > 1 && box.height > 1 && style.visibility !== 'hidden' && style.opacity !== '0' && (box.right > width + 2 || box.left < -2) && !reachable(element)
    })
    .map(element => `${element.tagName.toLowerCase()} "${(element.innerText || element.getAttribute('aria-label') || element.name || '').trim().slice(0, 40)}"`)

  return { overflow: document.documentElement.scrollWidth - width, lost: lost.slice(0, 5) }
}

const look = async (page, address, size) => {
  const response = await page.goto(ROOT + address, { waitUntil: 'load' })

  await page.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => {})
  const problems = []

  if (!response || response.status() >= 400) problems.push(`answered ${response?.status()}`)
  if (await page.getByText(/something went wrong|application error/i).first().isVisible().catch(() => false)) problems.push('shows an error')
  const { overflow, lost } = await page.evaluate(measure, SIZES[size].width)

  if (overflow > 1) problems.push(`scrolls ${overflow}px sideways`)
  if (lost.length) problems.push('out of reach: ' + lost.join(', '))

  if (REPORT && process.env.VALIDATION_SHOTS) {
    fs.mkdirSync(path.join(REPORT, size), { recursive: true })
    await page.screenshot({ path: path.join(REPORT, size, address.slice(1).replace(/[^\w-]+/g, '_') + '.png') })
  }

  return problems
}

/** One record's page for each kind the page links to: /cranes/<id>, /cranes/rigging/<id>, /cranes/<id>/edit. */
const recordLinks = page =>
  page.evaluate(base => [...document.querySelectorAll('main a[href]')].map(link => new URL(link.href)).filter(url => url.origin === location.origin && !/\/(api|print|export|file|download)(\/|$)/.test(url.pathname)).map(url => url.pathname.slice(base.length)), BASE)

const ID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g

for (const size of Object.keys(SIZES)) {
  for (const [name, addresses] of modules) {
    test(`${name} on a ${size}`, async ({ browser }) => {
      const context = await browser.newContext({ viewport: SIZES[size], hasTouch: true })
      const page = await context.newPage()
      const found = {}
      const named = {}
      const seen = new Set(addresses.map(address => address.replace(ID, '*')))
      const queue = [...addresses]

      await signIn(page)

      while (queue.length) {
        const address = queue.shift()

        const problems = await look(page, address, size).catch(error => ['did not open: ' + error.message.split('\n')[0]])

        // A link that saves a file has no page to check.
        if (problems.some(problem => problem.includes('Download is starting'))) continue
        found[address] = problems

        for (const link of await recordLinks(page).catch(() => [])) {
          const kind = link.replace(ID, '*')

          if (!link.startsWith(`/${name}/`) || seen.has(kind) || NEEDS_RECORD.includes(link) || LEFT_OUT.some(pattern => pattern.test(link))) continue
          seen.add(kind)

          if (!kind.includes('*')) {
            const folder = path.posix.dirname(link)

            named[folder] = (named[folder] || 0) + 1
            if (named[folder] > 4) continue
          }

          queue.push(link)
        }
      }

      await context.close()

      if (REPORT) {
        fs.mkdirSync(REPORT, { recursive: true })
        fs.writeFileSync(path.join(REPORT, `${name}.${size}.json`), JSON.stringify(found, null, 2))
      }

      expect(Object.entries(found).filter(([, problems]) => problems.length).map(([address, problems]) => `${address}: ${problems.join('; ')}`)).toEqual([])
    })
  }
}
