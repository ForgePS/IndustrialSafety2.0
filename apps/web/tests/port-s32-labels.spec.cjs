/**
 * Port slice 32a browser check: label templates.
 *
 * - An admin makes a template, moves an element in the designer, adds a text element, saves and publishes it; the
 *   template shows version 1 published, and ZPL downloads with the field values asked for.
 * - The label prints from the browser at its real size, with the values typed in (the print call is caught, so no print
 *   dialog opens), and a required field stops it.
 * - A new draft copies the published version; publishing it archives version 1.
 * - The media page lists the Brady defaults.
 * - Someone without printing.view is sent away.
 *
 * Templates are coded "PW-S32-<run>"; clean-up removes only this run's templates.
 *
 * Run from apps/web: SMOKE_BASE_URL=http://localhost:3000 npx playwright test tests/port-s32-labels.spec.cjs --reporter=line --workers=1
 */
const fs = require('fs')
const path = require('path')
const { execSync } = require('child_process')
const { test, expect } = require('@playwright/test')

for (const file of ['../.env.local', '../.env']) {
  const envPath = path.join(__dirname, file)

  if (!fs.existsSync(envPath)) continue
  for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const match = line.match(/^([A-Z0-9_]+)=(.*)$/)

    if (match && !process.env[match[1]]) process.env[match[1]] = match[2]
  }
}

const baseURL = process.env.SMOKE_BASE_URL || 'http://127.0.0.1:3000'
const DB_CONTAINER = process.env.SUPABASE_DB_CONTAINER || 'supabase_db_forge-industrial-safety-2-0'
const ORG = '20000000-0000-4000-8000-000000000100'
const RUN = Date.now().toString().slice(-6)
const CODE = `PW-S32-${RUN}`

test.describe.configure({ mode: 'serial' })
test.setTimeout(900000)

const psql = sql =>
  execSync(`docker exec -i ${DB_CONTAINER} psql -U supabase_admin -d postgres -v ON_ERROR_STOP=1 -q -t -A`, {
    input: sql,
    stdio: ['pipe', 'pipe', 'pipe']
  }).toString()

const open = async (page, url) => {
  await page.goto(baseURL + url, { timeout: 240000 })
  await page.waitForLoadState('networkidle')
}

async function login(page, email = 'admin@forge2.local') {
  await page.context().clearCookies()
  await page.goto(baseURL + '/auth/login', { timeout: 240000 })
  await page.locator('input[name="email"]').fill(email)
  await page.locator('input[name="password"]').fill('ForgeDev2!')
  await page.getByRole('button', { name: /Sign in to Forge Industrial Safety 2\.0/i }).click()
  await page.waitForURL(url => !url.pathname.startsWith('/auth/login'), { timeout: 240000 })
}

const versions = () =>
  psql(
    `select string_agg(v.version || ':' || v.status, ',' order by v.version) from public.forge_label_template_versions v join public.forge_label_templates t on t.id = v.template_id where t.organization_id = '${ORG}' and t.code = '${CODE}';`
  ).trim()

const element = (id, key) =>
  psql(
    `select e->>'${key}' from public.forge_label_template_versions v join public.forge_label_templates t on t.id = v.template_id, jsonb_array_elements(v.layout->'elements') e where t.code = '${CODE}' and v.status in ('draft', 'published') and e->>'id' = '${id}' order by v.version desc limit 1;`
  ).trim()

test.afterAll(() => {
  psql(`delete from public.forge_label_templates where organization_id = '${ORG}' and code like 'PW-S32-${RUN}%';`)
})

test('a template is designed, published, exported and printed', async ({ page }) => {
  page.on('dialog', dialog => dialog.accept())
  await login(page)
  await open(page, '/printing')
  await page.locator('[data-new-label-template]').click()
  await page.waitForURL(/\/printing\/templates\/new$/)

  const form = page.locator('[data-label-template-form="new"]')

  await form.locator('input[name="name"]').fill(`PW S32 ${RUN} Asset tag`)
  await form.locator('input[name="code"]').fill(CODE)
  await form.locator('[data-save-label-template]').click()
  await page.waitForURL(/\/design$/, { timeout: 120000 })
  expect(versions()).toBe('1:draft')

  // Move the body text with the keyboard, add a text element
  const designer = page.locator('[data-label-designer]')

  await designer.locator('[data-element-box="body"]').focus()
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('Shift+ArrowDown')
  await designer.locator('[data-add-element="text"]').click()
  const selected = designer.locator('[data-selected-element="text-5"]')

  await selected.locator('textarea[name="content"]').fill('Property of {{site}}')
  await expect(designer.locator('[data-designer-problems]')).toContainText('{{site}}')
  await designer.locator('[data-designer-problems]').getByRole('button', { name: 'Add the field' }).click()
  await designer.locator('[data-save-draft]').click()
  await expect.poll(() => element('text-5', 'content'), { timeout: 60000 }).toBe('Property of {{site}}')
  expect(element('body', 'x')).toBe('0.15')
  expect(element('body', 'y')).toBe('0.75')

  await designer.locator('[data-save-publish]').click()
  await page.waitForURL(/\/printing\/templates\/[0-9a-f-]{36}$/, { timeout: 120000 })
  await expect(page.locator('[data-version-preview="published"]')).toContainText('Version 1')
  expect(versions()).toBe('1:published')

  // ZPL with values
  const zplHref = await page.locator('[data-download-zpl="1"]').getAttribute('href')
  const zpl = await page.request.get(baseURL.replace(/\/$/, '') + zplHref.replace(/^\/v2/, '') + '&v.title=Forklift%2012&v.site=Dock')

  expect(zpl.status()).toBe(200)
  const body = await zpl.text()

  expect(body).toMatch(/^\^XA\n\^PW1200\n\^LL600/)
  expect(body).toContain('^FDForklift 12^FS')
  expect(body).toContain('^FDProperty of Dock^FS')

  // Print from the browser. The publish toasts sit over the Print link and don't close while hovered, so wait them out.
  await page.mouse.move(0, 0)
  await expect(page.locator('[data-sonner-toast]')).toHaveCount(0, { timeout: 30000 })
  await page.locator('[data-print-label]').click()
  await page.waitForURL(/\/print$/)
  await page.evaluate(() => {
    window.__printed = null
    new MutationObserver(list => {
      for (const change of list)
        for (const node of change.addedNodes)
          if (node.tagName === 'IFRAME')
            setTimeout(() => {
              node.contentWindow.print = () => (window.__printed = node.contentDocument.documentElement.outerHTML)
            }, 0)
    }).observe(document.body, { childList: true })
  })
  const print = page.locator('[data-label-print]')

  await expect(print.locator('[data-print-now]')).toBeDisabled()
  await print.locator('[data-print-field="title"]').fill('Forklift 12')
  await print.locator('[data-print-field="asset"]').fill('EQ-0012')
  await print.locator('input[name="copies"]').fill('2')
  await expect(print.locator('[data-label-preview]')).toContainText('Forklift 12')
  await print.locator('[data-print-now]').click()
  await expect.poll(() => page.evaluate(() => window.__printed), { timeout: 10000 }).toBeTruthy()
  const printed = await page.evaluate(() => window.__printed)

  expect(printed).toContain('@page{size:4in 2in;margin:0}')
  expect(printed.match(/class="label"/g)).toHaveLength(2)
  expect(printed).toContain('width="4in" height="2in"')
  expect(printed).toContain('>EQ-0012</text>')
})

test('a new draft copies the published version and publishing archives it', async ({ page }) => {
  page.on('dialog', dialog => dialog.accept())
  await login(page)
  const id = psql(`select id from public.forge_label_templates where organization_id = '${ORG}' and code = '${CODE}';`).trim()

  await open(page, `/printing/templates/${id}`)
  await page.locator('[data-label-action="newDraft"]').click()
  await page.waitForURL(/\/design$/, { timeout: 120000 })
  expect(versions()).toBe('1:published,2:draft')
  await expect(page.locator('[data-select-element="text-5"]')).toBeVisible()
  await page.locator('[data-save-publish]').click()
  await page.waitForURL(/\/printing\/templates\/[0-9a-f-]{36}$/, { timeout: 120000 })
  expect(versions()).toBe('1:archived,2:published')
  await expect(page.locator('[data-label-version="1"]')).toContainText('Archived')
  await open(page, '/printing')
  await expect(page.locator(`[data-label-template-row="${CODE}"]`)).toContainText('v2')
})

test('media profiles start with the Brady defaults', async ({ page }) => {
  await login(page)
  await open(page, '/printing/media')
  for (const name of ['Asset Label 4x4', 'Asset Label 4x2', 'Asset Label 2x1', 'Supply Label 3x2'])
    await expect(page.locator(`[data-media-row="${name}"]`)).toContainText('Brady i4311')
})

test('people without printing.view are sent away', async ({ page }) => {
  await login(page, 'user@forge2.local')
  await page.goto(baseURL + '/printing', { timeout: 240000 })
  await page.waitForLoadState('networkidle')
  expect(new URL(page.url()).pathname).not.toMatch(/^\/printing/)
})
