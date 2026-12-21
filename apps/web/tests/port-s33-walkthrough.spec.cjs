/**
 * Port slice 33 browser check: Executive Walkthrough.
 *
 * - An admin changes the OSHA scene's narration, leaves Fleet out and sets closing text in the studio; the start page
 *   and the player follow.
 * - The player shows the opening card, then each module's real page in a frame with its caption; the chapter list jumps
 *   to a scene; Exit returns to the start page.
 * - A share link is made (its address shown once) and plays to a signed-out visitor: slides only, no app pages.
 * - A link with a PIN shows nothing of the company until the right PIN; a wrong one is refused.
 * - A revoked link and a made-up one don't open.
 * - Someone without presentation.view is sent away.
 *
 * Links are named "PW-S33-<run>"; clean-up removes only this run's links and puts the company's settings back.
 *
 * Run from apps/web: SMOKE_BASE_URL=http://localhost:3000 npx playwright test tests/port-s33-walkthrough.spec.cjs --reporter=line --workers=1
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
const LABEL = `PW-S33-${RUN}`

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

const savedSettings = psql(`select coalesce((select row_to_json(s)::text from public.forge_walkthrough_settings s where organization_id = '${ORG}'), '');`).trim()
const links = {}

test.afterAll(() => {
  psql(`alter table public.forge_walkthrough_share_links disable trigger forge_walkthrough_share_rules;
        delete from public.forge_walkthrough_share_links where organization_id = '${ORG}' and label like '${LABEL}%';
        alter table public.forge_walkthrough_share_links enable trigger forge_walkthrough_share_rules;
        delete from public.forge_walkthrough_settings where organization_id = '${ORG}';`)
  if (savedSettings)
    psql(`insert into public.forge_walkthrough_settings select * from json_populate_record(null::public.forge_walkthrough_settings, $json$${savedSettings}$json$::json);`)
})

test('the studio changes a scene, leaves one out and sets closing text', async ({ page }) => {
  psql(`delete from public.forge_walkthrough_settings where organization_id = '${ORG}';`)
  await login(page)
  await open(page, '/presentation')
  await expect(page.locator('[data-walkthrough-scene="osha"]')).toBeVisible()
  await expect(page.locator('[data-walkthrough-scene="fleet"]')).toBeVisible()
  await page.locator('[data-walkthrough-studio-link]').click()
  await page.waitForURL(/\/presentation\/studio$/)

  const form = page.locator('[data-walkthrough-settings]')

  await form.locator('[data-scene-narration="osha"]').fill(`OSHA for ${LABEL}: recordkeeping in one place.`)
  await form.locator('[data-scene-seconds="osha"]').fill('12')
  await form.locator('[data-scene-hidden="fleet"]').check()
  await form.locator('textarea[name="closingText"]').fill(`Thank you from ${LABEL}.`)
  await form.locator('select[name="voiceProfile"]').selectOption('forge-female-executive')
  await form.locator('[data-walkthrough-save]').click()
  await expect
    .poll(() => psql(`select voice_profile || '|' || (scene_overrides->'osha'->>'durationMs') || '|' || (scene_overrides->'fleet'->>'hidden') from public.forge_walkthrough_settings where organization_id = '${ORG}';`).trim(), {
      timeout: 60000
    })
    .toBe('forge-female-executive|12000|true')
  expect(psql(`select scene_overrides ? 'personnel' from public.forge_walkthrough_settings where organization_id = '${ORG}';`).trim()).toBe('f')

  await page.reload()
  await expect(page.locator('[data-walkthrough-scene-editor="osha"]')).toContainText('Changed')
  await open(page, '/presentation')
  await expect(page.locator('[data-walkthrough-scene="osha"]')).toContainText(LABEL)
  await expect(page.locator('[data-walkthrough-scene="fleet"]')).toHaveCount(0)
})

test('the player shows each page with its caption, jumps by chapter and exits', async ({ page }) => {
  await login(page)
  await open(page, '/presentation/play')
  const player = page.locator('[data-walkthrough-player="app"]')

  await expect(player).toHaveAttribute('data-state', 'ready')
  await player.locator('[data-walkthrough-voice]').uncheck()
  await player.locator('[data-walkthrough-start]').click()
  await expect(player).toHaveAttribute('data-state', 'playing')
  await expect(player).toHaveAttribute('data-scene-id', 'introduction')
  await expect(player.locator('[data-walkthrough-card="opening"]')).toContainText('Complete Platform Overview')
  await expect(player.locator('[data-walkthrough-caption]')).toContainText('Welcome to Forge Industrial Safety')

  await player.locator('[data-walkthrough-next]').click()
  await expect(player).toHaveAttribute('data-scene-id', 'analytics')
  await expect(player.locator('[data-walkthrough-frame="/analytics"]')).toBeVisible()
  await expect(player.locator('[data-walkthrough-caption]')).toContainText('Safety Intelligence Center')
  await expect(page.frameLocator('[data-walkthrough-frame="/analytics"]').locator('body')).not.toBeEmpty({ timeout: 120000 })

  await player.locator('[data-walkthrough-chapters-toggle]').click()
  await expect(player.locator('[data-walkthrough-chapter="fleet"]')).toHaveCount(0)
  await player.locator('[data-walkthrough-chapter="osha"]').click()
  await expect(player).toHaveAttribute('data-scene-id', 'osha')
  await expect(player.locator('[data-walkthrough-caption]')).toContainText(`OSHA for ${LABEL}`)

  await player.locator('[data-walkthrough-chapters-toggle]').click()
  await player.locator('[data-walkthrough-chapter="closing"]').click()
  await expect(player.locator('[data-walkthrough-card="closing"]')).toContainText(`Thank you from ${LABEL}.`)

  await page.keyboard.press('c')
  await expect(player.locator('[data-walkthrough-caption]')).toHaveCount(0)
  await player.locator('[data-walkthrough-exit]').click()
  await page.waitForURL(/\/presentation$/)
  expect(Number(psql(`select count(*) from public.forge_walkthrough_events where organization_id = '${ORG}' and kind = 'started' and created_at > now() - interval '10 minutes';`))).toBeGreaterThan(0)
})

const makeLink = async (page, name, pin = '') => {
  await open(page, '/presentation/studio')
  const form = page.locator('[data-walkthrough-share-form]')

  await form.locator('input[name="label"]').fill(name)
  await form.locator('select[name="days"]').selectOption('7')
  await form.locator('input[name="pin"]').fill(pin)
  await form.locator('[data-walkthrough-share-create]').click()
  const url = page.locator('[data-walkthrough-share-url]')

  await expect(url).toHaveValue(/\/walkthrough\/[A-Za-z0-9_-]{43}$/, { timeout: 60000 })
  await expect(page.locator(`[data-walkthrough-share-row="${name}"]`)).toHaveAttribute('data-status', 'open')

  return new URL(await url.inputValue()).pathname.replace(/^\/v2/, '')
}

test('share links are made, shown once and kept as a hash', async ({ page }) => {
  await login(page)
  links.plain = await makeLink(page, `${LABEL} board`)
  links.pin = await makeLink(page, `${LABEL} pin`, '2468')
  const token = links.plain.split('/').pop()

  expect(psql(`select count(*) from public.forge_walkthrough_share_links where token_hash = encode(sha256('${token}'::bytea), 'hex');`).trim()).toBe('1')
  expect(psql(`select count(*) from public.forge_walkthrough_share_links where token_hash = '${token}';`).trim()).toBe('0')
  await page.reload()
  await expect(page.locator('[data-walkthrough-share-url]')).toHaveCount(0)
})

test('a signed-out visitor plays a share link: slides, no app pages', async ({ browser }) => {
  const context = await browser.newContext()
  const page = await context.newPage()

  await open(page, links.plain)
  const player = page.locator('[data-walkthrough-player="public"]')

  await expect(player).toBeVisible()
  await player.locator('[data-walkthrough-voice]').uncheck()
  await player.locator('[data-walkthrough-start]').click()
  await expect(player.locator('[data-walkthrough-card="opening"]')).toBeVisible()
  await player.locator('[data-walkthrough-next]').click()
  await expect(player.locator('[data-walkthrough-slide="analytics"]')).toContainText('Analytics')
  await expect(player.locator('[data-walkthrough-frame]')).toHaveCount(0)
  await player.locator('[data-walkthrough-chapters-toggle]').click()
  await player.locator('[data-walkthrough-chapter="osha"]').click()
  await expect(player.locator('[data-walkthrough-slide="osha"]')).toContainText(`OSHA for ${LABEL}`)
  await expect(player.locator('[data-walkthrough-exit]')).toHaveCount(0)
  expect(Number(psql(`select view_count from public.forge_walkthrough_share_links where label = '${LABEL} board';`))).toBe(1)
  await context.close()
})

test('a PIN link shows nothing until the right PIN', async ({ browser }) => {
  const context = await browser.newContext()
  const page = await context.newPage()

  await open(page, links.pin)
  await expect(page.locator('[data-walkthrough-pin]')).toBeVisible()
  await expect(page.locator('[data-walkthrough-player]')).toHaveCount(0)
  const company = psql(`select name from public.organizations where id = '${ORG}';`).trim()

  await expect(page.locator('body')).not.toContainText(company)
  await expect(page.locator('[data-walkthrough-logo]')).toHaveCount(0)
  await page.locator('input[name="pin"]').fill('1111')
  await page.getByRole('button', { name: 'Open walkthrough' }).click()
  await expect(page.locator('[data-walkthrough-pin-error]')).toContainText('not right')
  await page.locator('input[name="pin"]').fill('2468')
  await page.getByRole('button', { name: 'Open walkthrough' }).click()
  await expect(page.locator('[data-walkthrough-player="public"]')).toBeVisible({ timeout: 60000 })
  await page.reload()
  await expect(page.locator('[data-walkthrough-player="public"]')).toBeVisible()
  await context.close()
})

test('revoked and made-up links do not open', async ({ page, browser }) => {
  await login(page)
  await open(page, '/presentation/studio')
  page.on('dialog', dialog => dialog.accept())
  await page.locator(`[data-walkthrough-share-revoke="${LABEL} board"]`).click()
  await expect(page.locator(`[data-walkthrough-share-row="${LABEL} board"]`)).toHaveAttribute('data-status', 'revoked', { timeout: 60000 })

  const context = await browser.newContext()
  const visitor = await context.newPage()

  await open(visitor, links.plain)
  await expect(visitor.locator('[data-walkthrough-unavailable="revoked"]')).toBeVisible()
  await expect(visitor.locator('[data-walkthrough-player]')).toHaveCount(0)
  await open(visitor, '/walkthrough/' + 'A'.repeat(43))
  await expect(visitor.locator('[data-walkthrough-unavailable="not_found"]')).toBeVisible()
  await open(visitor, '/walkthrough/not-a-token')
  await expect(visitor.locator('[data-walkthrough-unavailable="not_found"]')).toBeVisible()
  await context.close()
})

test('people without presentation.view are sent away', async ({ page }) => {
  await login(page, 'user@forge2.local')
  await page.goto(baseURL + '/presentation', { timeout: 240000 })
  await page.waitForURL(/\/dashboard/, { timeout: 120000 })
  await page.goto(baseURL + '/presentation/studio', { timeout: 240000 })
  await page.waitForURL(/\/dashboard/, { timeout: 120000 })
})
