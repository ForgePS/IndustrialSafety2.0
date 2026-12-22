/**
 * Port slice 32d browser check: routing, fallbacks, supplies, analytics, Bluetooth pairing and HTML templates.
 *
 * - An admin makes a printer group (an offline printer first, then an online one) and two rules on the routing page.
 *   "Check where a label goes" sends equipment labels to the group's online printer and LOTO labels to the offline
 *   printer, offering its fallback.
 * - On a template's print page, the offline printer offers its fallback; ticking it prints there.
 * - The admin adds a supply for the online printer; finished jobs count it down to low, the admin is told in-app, and
 *   "Replaced" starts a new roll.
 * - Print analytics show the online printer's labels; the printers page offers Bluetooth pairing; an HTML template's
 *   designer has its HTML box.
 * - Someone without printing.manage can't change routing.
 *
 * Rows are tagged "PW-S32D-<run>"; clean-up removes only this run's rows.
 *
 * Run from apps/web: SMOKE_BASE_URL=http://localhost:3000 npx playwright test tests/port-s32-routing.spec.cjs --reporter=line --workers=1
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
const TAG = `PW-S32D-${RUN}`
const ADMIN = `(select user_id from public.users where email = 'admin@forge2.local' limit 1)`

test.describe.configure({ mode: 'serial' })
test.setTimeout(900000)

const psql = sql =>
  execSync(`docker exec -i ${DB_CONTAINER} psql -U supabase_admin -d postgres -v ON_ERROR_STOP=1 -q -t -A`, {
    input: sql,
    stdio: ['pipe', 'pipe', 'pipe']
  })
    .toString()
    .trim()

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

const ids = {}

test.beforeAll(() => {
  // An online bridge and an offline one, each with a published printer; the offline one falls back to the online one.
  ids.online = psql(`insert into public.forge_printer_bridges (organization_id, name, device_id, status, last_seen_at) values ('${ORG}', '${TAG} on', '${TAG}-on', 'ONLINE', now()) returning id;`)
  ids.offline = psql(`insert into public.forge_printer_bridges (organization_id, name, device_id, status) values ('${ORG}', '${TAG} off', '${TAG}-off', 'OFFLINE') returning id;`)
  ids.on = psql(`insert into public.forge_printers (organization_id, bridge_id, device_identifier, name, enabled, ready) values ('${ORG}', '${ids.online}', 'P-on', '${TAG} On', true, true) returning id;`)
  ids.off = psql(
    `insert into public.forge_printers (organization_id, bridge_id, device_identifier, name, enabled, ready, fallback_printer_id) values ('${ORG}', '${ids.offline}', 'P-off', '${TAG} Off', true, true, '${ids.on}') returning id;`
  )
  ids.adminName = psql(`select name from public.users where email = 'admin@forge2.local';`)

  ids.template = psql(`insert into public.forge_label_templates (organization_id, code, name, created_by, updated_by) select '${ORG}', '${TAG}', 'Routing test ${RUN}', ${ADMIN}, ${ADMIN} returning id;`)
  psql(`
    insert into public.forge_label_template_versions (template_id, organization_id, version, status, width_in, height_in, dpi, layout, fields, created_by)
    select '${ids.template}', '${ORG}', 1, 'draft', 2, 1, 300,
      '{"kind":"ELEMENTS","elements":[{"id":"t1","type":"text","x":0.1,"y":0.1,"width":1.8,"height":0.4,"content":"Tag {{asset_tag}}","fontSizePt":14,"fontWeight":"bold","align":"left"}]}'::jsonb,
      '[{"key":"asset_tag","type":"text","label":"Asset tag","required":true}]'::jsonb, ${ADMIN};
    select public.forge_label_publish('${ids.template}', ${ADMIN});`)

  ids.html = psql(`insert into public.forge_label_templates (organization_id, code, name, created_by, updated_by) select '${ORG}', '${TAG}-H', 'HTML test ${RUN}', ${ADMIN}, ${ADMIN} returning id;`)
  psql(`
    insert into public.forge_label_template_versions (template_id, organization_id, version, status, width_in, height_in, dpi, layout, fields, created_by)
    select '${ids.html}', '${ORG}', 1, 'draft', 2, 1, 300, '{"kind":"HTML","html":"<h1>Valve {{asset_tag}}</h1><p>Keep closed</p>"}'::jsonb,
      '[{"key":"asset_tag","type":"text","label":"Asset tag","required":false}]'::jsonb, ${ADMIN};`)
})

test.afterAll(() => {
  psql(`
    delete from public.forge_notification_events where organization_id = '${ORG}' and resource_type = 'print_supply'
      and resource_id in (select id from public.forge_print_supplies where name like '${TAG}%');
    delete from public.forge_print_supplies where organization_id = '${ORG}' and name like '${TAG}%';
    delete from public.forge_print_routing_rules where organization_id = '${ORG}' and name like '${TAG}%';
    delete from public.forge_printer_groups where organization_id = '${ORG}' and name like '${TAG}%';
    delete from public.forge_print_jobs where organization_id = '${ORG}' and printer_id in (select id from public.forge_printers where name like '${TAG}%');
    delete from public.forge_print_jobs where organization_id = '${ORG}' and template_id in (select id from public.forge_label_templates where code like '${TAG}%');
    delete from public.forge_printers where organization_id = '${ORG}' and name like '${TAG}%';
    delete from public.forge_printer_bridges where organization_id = '${ORG}' and name like '${TAG}%';
    delete from public.forge_label_templates where organization_id = '${ORG}' and code like '${TAG}%';`)
})

test('groups and rules route labels, and a printer that can’t print offers its fallback', async ({ page }) => {
  await login(page)
  await open(page, '/printing/routing')

  // A group: the offline printer first, then the online one.
  await page.locator('[data-add-group]').click()
  const group = page.locator('[data-group-form]')

  await group.locator('input[name="name"]').fill(`${TAG} group`)
  await group.locator('select[name="addPrinter"]').selectOption(ids.off)
  await group.locator('select[name="addPrinter"]').selectOption(ids.on)
  await expect(group.locator('[data-group-member="2"]')).toContainText(`${TAG} On`)
  await group.locator('[data-save-group]').click()
  await expect(page.locator(`[data-group="${TAG} group"]`)).toContainText(`${TAG} Off, then ${TAG} On`)

  // Equipment labels go to the group; LOTO labels to the offline printer, ahead of it.
  const addRule = async (name, priority, module, target) => {
    await page.locator('[data-add-rule]').click()
    const form = page.locator('[data-rule-form]')

    await form.locator('input[name="name"]').fill(name)
    await form.locator('input[name="priority"]').fill(String(priority))
    await form.locator('select[name="module"]').selectOption(module)
    await form.locator('select[name="target"]').selectOption({ label: target })
    await form.locator('[data-save-rule]').click()
    await expect(page.locator(`[data-rule="${name}"]`)).toBeVisible()
  }

  await addRule(`${TAG} equipment`, 1000, 'equipment', `${TAG} group`)
  await addRule(`${TAG} loto`, 1000, 'loto', `${TAG} Off`)
  expect(psql(`select count(*) from public.forge_print_routing_rules where name like '${TAG}%' and organization_id = '${ORG}';`)).toBe('2')

  const check = async module => {
    await page.locator('select[name="checkModule"]').selectOption(module)
    await page.locator('[data-check-route]').click()

    return page.locator('[data-check-result]')
  }

  await expect(await check('equipment')).toContainText(`${TAG} On.`)
  const loto = await check('loto')

  await expect(loto).toContainText(`${TAG} Off.`)
  await expect(loto).toContainText(`People are offered ${TAG} On instead.`)

  // On the print page the rules come first; choosing the offline printer offers the fallback, which is used when ticked.
  await open(page, `/printing/templates/${ids.template}/print`)
  const target = page.locator('[data-print-target]')

  await expect(target).toHaveValue('auto')
  await target.selectOption(ids.off)
  await expect(page.locator('[data-accept-fallback]')).toBeVisible()
  await page.locator('[data-accept-fallback]').check()
  await page.locator('[data-print-field="asset_tag"]').fill('EQ-32')
  await page.locator('input[name="copies"]').fill('12')
  await page.locator('[data-print-now]').click()
  await page.waitForURL(/\/printing\/jobs\/[0-9a-f-]{36}$/, { timeout: 120000 })
  ids.job = page.url().split('/').pop()
  expect(psql(`select printer_id from public.forge_print_jobs where id = '${ids.job}';`)).toBe(ids.on)
})

test('supplies count down as labels print, tell people, and start again when replaced', async ({ page }) => {
  await login(page)
  await open(page, '/printing/supplies')
  await page.locator('[data-add-supply]').click()
  const form = page.locator('[data-supply-form]')

  await form.locator('input[name="name"]').fill(`${TAG} labels`)
  await form.locator('select[name="printer"]').selectOption(ids.on)
  await form.locator('input[name="quantity"]').fill('20')
  await form.locator('input[name="warningThreshold"]').fill('10')
  await form.locator('input[name="criticalThreshold"]').fill('3')
  await form.getByLabel(ids.adminName, { exact: true }).check()
  await form.locator('[data-save-supply]').click()
  const card = page.locator(`[data-supply="${TAG} labels"]`)

  await expect(card.locator('[data-supply-level="NONE"]')).toBeVisible()

  // The bridge prints the 12 labels: 8 left, which is low.
  psql(`update public.forge_print_jobs set status = 'PRINTING' where id = '${ids.job}';
        update public.forge_print_jobs set status = 'COMPLETED' where id = '${ids.job}';`)
  await open(page, '/printing/supplies')
  await expect(card.locator('[data-supply-level="LOW"]')).toBeVisible()
  await expect(card.locator('[data-supply-left]')).toContainText('About 8 of 20 labels left (40%)')
  expect(
    psql(`select count(*) from public.forge_notification_deliveries d join public.forge_notification_events e on e.id = d.event_id
          join public.forge_print_supplies s on s.id = e.resource_id where s.name = '${TAG} labels' and d.recipient_user_id = ${ADMIN} and d.link_path = '/printing/supplies';`)
  ).toBe('1')

  page.once('dialog', dialog => dialog.accept('500'))
  await card.locator('[data-replace-supply]').click()
  await expect(card.locator('[data-supply-level="NONE"]')).toBeVisible()
  await expect(card.locator('[data-supply-left]')).toContainText('About 500 of 500 labels left')
})

test('analytics, Bluetooth pairing and the HTML designer', async ({ page }) => {
  await login(page)
  await open(page, `/printing/analytics?printer=${ids.on}`)
  await expect(page.locator('[data-kpi="labels"]')).toContainText('12')
  await expect(page.locator(`[data-analytics-printer="${TAG} On"]`)).toContainText('12')

  await open(page, '/printing/printers')
  await expect(page.locator('[data-bluetooth-pair]')).toBeVisible()
  await expect(page.getByText(`Fallback: ${TAG} On.`)).toBeVisible()

  await open(page, `/printing/templates/${ids.html}/design`)
  const html = page.locator('[data-html-editor] textarea[name="html"]')

  await expect(html).toHaveValue('<h1>Valve {{asset_tag}}</h1><p>Keep closed</p>')
  await html.fill('<h1>Valve {{asset_tag}}</h1><p>Lock out first</p>')
  await expect(page.locator('[data-label-preview]')).toContainText('Lock out first')
})

test('people without printing.manage can’t change routing', async ({ page }) => {
  await login(page, 'user@forge2.local')
  await page.goto(baseURL + '/printing/routing', { timeout: 240000 })
  await expect(page.locator('[data-add-rule]')).toHaveCount(0)
  await expect(page.locator('[data-add-group]')).toHaveCount(0)
})
