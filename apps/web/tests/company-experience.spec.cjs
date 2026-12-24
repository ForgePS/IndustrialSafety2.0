/**
 * Company Settings, the customization list: one save for every change, moving items, reset, search, and phones.
 *
 * Run: pnpm exec playwright test apps/web/tests/company-experience.spec.cjs --reporter=line --workers=1
 * SHOTS_DIR=<folder> also keeps screenshots.
 */
const path = require('path')
const { test, expect } = require('@playwright/test')

const baseURL = process.env.SMOKE_BASE_URL || 'http://127.0.0.1:3000'
const API_URL = process.env.API_URL || process.env.NEXT_PUBLIC_SUPABASE_URL
const SERVICE_ROLE_KEY = process.env.SERVICE_ROLE_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY
const ORG = '20000000-0000-4000-8000-000000000100'
const GROUP = 'Compliance Programs'

let elements = []
let kept = []
let cookies = null

test.describe.configure({ mode: 'serial' })
test.setTimeout(180000)

const rest = async (pathname, { method = 'GET', body } = {}) => {
  const response = await fetch(API_URL + '/rest/v1/' + pathname, {
    method,
    headers: { apikey: SERVICE_ROLE_KEY, Authorization: 'Bearer ' + SERVICE_ROLE_KEY, 'Content-Type': 'application/json', Prefer: 'return=representation' },
    body: body ? JSON.stringify(body) : undefined
  })
  const text = await response.text()

  if (!response.ok) throw new Error(`${method} ${pathname} failed: ${text}`)

  return text ? JSON.parse(text) : null
}

const clear = () => rest(`forge_tenant_experience_overrides?organization_id=eq.${ORG}`, { method: 'DELETE' })
const overrideOf = async element => (await rest(`forge_tenant_experience_overrides?organization_id=eq.${ORG}&element_id=eq.${element.id}`))[0]

const openSettings = async page => {
  // One sign-in serves the whole run.
  if (cookies) await page.context().addCookies(cookies)
  else {
    await page.goto(baseURL + '/auth/login', { timeout: 120000 })
    await page.locator('input[name="email"]').fill('admin@forge2.local')
    await page.locator('input[name="password"]').fill('ForgeDev2!')
    await page.getByRole('button', { name: /Sign in to Forge Industrial Safety 2\.0/i }).click()
    await page.waitForURL(url => !url.pathname.startsWith('/auth/login'), { timeout: 60000 })
    cookies = await page.context().cookies()
  }

  await page.goto(baseURL + '/company/settings', { timeout: 120000 })
  await page.waitForLoadState('networkidle')
}

const row = (page, element) => page.getByTestId(`experience-${element.element_key}`)
const label = (page, element) => page.getByLabel(`Label for ${element.name}`, { exact: true })
const order = (page, element) => page.getByLabel(`Display order for ${element.name}`, { exact: true })
const saveButton = page => page.getByRole('button', { name: 'Save changes' })
const namesIn = page => page.locator('li[data-testid^="experience-"]').evaluateAll(list => list.map(entry => entry.dataset.testid.replace('experience-', '')))

const shot = async (page, name) => {
  if (process.env.SHOTS_DIR) await page.screenshot({ path: path.join(process.env.SHOTS_DIR, `${name}.png`) })
}

test.beforeAll(async () => {
  elements = await rest(`forge_experience_elements?category=eq.${encodeURIComponent(GROUP)}&platform_enabled=eq.true&tenant_edit_mode=neq.none&can_rename=eq.true&can_reorder=eq.true&can_hide=eq.true&order=sort_order&select=*`)
  kept = await rest(`forge_tenant_experience_overrides?organization_id=eq.${ORG}`)
  expect(elements.length).toBeGreaterThan(2)
  await clear()
})

test.afterAll(async () => {
  await clear()
  if (kept.length) await rest('forge_tenant_experience_overrides', { method: 'POST', body: kept })
})

test('several changes are saved together, and each has its own audit entry', async ({ page }) => {
  const [first, second] = elements
  const since = new Date().toISOString()

  await openSettings(page)
  await expect(saveButton(page)).toHaveCount(0)
  await shot(page, 'top')
  await label(page, first).fill('PW renamed')
  await page.getByRole('switch', { name: `Show ${second.name}`, exact: true }).click()
  await expect(row(page, first)).toContainText('Unsaved')
  await expect(row(page, second)).toContainText('Hidden')
  await expect(page.getByText('2 unsaved changes')).toBeVisible()
  await row(page, first).scrollIntoViewIfNeeded()
  await shot(page, 'unsaved')
  await saveButton(page).click()
  await expect(page.getByText('2 changes saved.')).toBeVisible({ timeout: 60000 })
  await expect(saveButton(page)).toHaveCount(0)
  await expect(row(page, first)).toContainText('Changed')
  await expect(label(page, first)).toHaveValue('PW renamed')

  // Only what was changed is the company's own.
  expect(await overrideOf(first)).toMatchObject({ label: 'PW renamed', description: null, hidden: null, sort_order: null })
  expect(await overrideOf(second)).toMatchObject({ label: null, hidden: true, sort_order: null })
  const log = await rest(`forge_creator_audit_log?organization_id=eq.${ORG}&action=eq.tenant.experience_customized&created_at=gte.${since}&select=entity_id`)

  expect(log.map(entry => entry.entity_id).sort()).toEqual([first.id, second.id].sort())

  await page.reload()
  await expect(label(page, first)).toHaveValue('PW renamed')
})

test('reset returns an item to its default', async ({ page }) => {
  const [first] = elements

  await openSettings(page)
  await row(page, first).getByRole('button', { name: first.name }).first().click()
  await expect(row(page, first)).toContainText(first.element_key)
  await row(page, first).scrollIntoViewIfNeeded()
  await shot(page, 'details')
  await page.getByRole('button', { name: 'Reset to default' }).click()
  await expect(page.getByText('Reset to Forge default.')).toBeVisible({ timeout: 60000 })
  await expect(label(page, first)).toHaveValue(first.default_label || first.name)
  await expect(page.getByRole('button', { name: 'Reset to default' })).toBeDisabled()
  expect(await overrideOf(first)).toBeUndefined()
})

test('items move with the arrows by keyboard, and by typing a number', async ({ page }) => {
  await clear()
  await openSettings(page)
  await page.getByLabel('Category', { exact: true }).selectOption(GROUP)
  const before = await namesIn(page)
  const third = elements.find(entry => entry.element_key === before[2])
  const up = page.getByRole('button', { name: `Move ${third.name} up`, exact: true })

  await up.focus()
  await page.keyboard.press('Enter')
  await expect.poll(() => namesIn(page)).toEqual([before[0], before[2], before[1], ...before.slice(3)])
  await expect(up).toBeFocused()
  await page.keyboard.press('Enter')
  await expect.poll(async () => (await namesIn(page))[0]).toBe(before[2])
  // It is first now, so its up arrow is off and down takes the focus.
  await expect(page.getByRole('button', { name: `Move ${third.name} down`, exact: true })).toBeFocused()
  await page.getByRole('button', { name: 'Discard' }).click()
  await expect.poll(() => namesIn(page)).toEqual(before)

  // The row stays put while a number is typed, then moves.
  await order(page, third).fill('-5')
  expect(await namesIn(page)).toEqual(before)
  await page.keyboard.press('Tab')
  await expect.poll(async () => (await namesIn(page))[0]).toBe(before[2])
  await saveButton(page).click()
  await expect(page.getByText('1 change saved.')).toBeVisible({ timeout: 60000 })
  expect((await overrideOf(third)).sort_order).toBe(-5)

  await order(page, third).fill('1.5')
  await expect(page.getByText('Display order must be a whole number.')).toBeVisible()
  await saveButton(page).click()
  await expect(page.getByText(`Display order for ${third.name} must be a whole number.`)).toBeVisible()
  expect((await overrideOf(third)).sort_order).toBe(-5)
})

test('search finds an item by the company’s own label, and keeps unsaved changes', async ({ page }) => {
  const [first, second] = elements

  await openSettings(page)
  await label(page, first).fill('Zebra crossing')
  await page.getByLabel('Search company customization').fill('zebra')
  await expect.poll(() => namesIn(page)).toEqual([first.element_key])
  await page.getByLabel('Search company customization').fill(second.element_key)
  await expect(row(page, second)).toBeVisible()
  await expect(row(page, first)).toHaveCount(0)
  await expect(page.getByText('1 unsaved change', { exact: true })).toBeVisible()
  await page.getByLabel('Search company customization').fill('no such thing')
  await expect(page.getByText('No items match.')).toBeVisible()
})

test('an open description can be edited, and locked fields can not', async ({ page }) => {
  const [first, second] = elements
  const set = (element, body) => rest(`forge_experience_elements?id=eq.${element.id}`, { method: 'PATCH', body })

  await clear()

  try {
    await set(first, { tenant_edit_mode: 'full' })
    await set(second, { can_rename: false, can_reorder: false, can_hide: false })
    await openSettings(page)
    await row(page, first).getByRole('button', { name: first.name }).first().click()
    await row(page, second).getByRole('button', { name: second.name }).first().click()
    await row(page, first).getByLabel('Description / Help Text').fill('PW help text')
    await expect(row(page, second).getByLabel('Description / Help Text')).toBeDisabled()
    await expect(row(page, second)).toContainText('Forge has locked this text for your company.')
    await expect(label(page, second)).toBeDisabled()
    await expect(order(page, second)).toBeDisabled()
    await expect(page.getByRole('switch', { name: `Show ${second.name}`, exact: true })).toBeDisabled()
    await row(page, first).scrollIntoViewIfNeeded()
    await shot(page, 'locked')
    await saveButton(page).click()
    await expect(page.getByText('1 change saved.')).toBeVisible({ timeout: 60000 })
    await expect(row(page, first).getByLabel('Description / Help Text')).toHaveValue('PW help text')
    expect(await overrideOf(first)).toMatchObject({ label: null, description: 'PW help text' })
  } finally {
    for (const element of [first, second]) {
      const { tenant_edit_mode, can_rename, can_reorder, can_hide } = element

      await set(element, { tenant_edit_mode, can_rename, can_reorder, can_hide })
    }
  }
})

const locks = { tenant_edit_mode_override: null, can_hide_override: null, can_rename_override: null, can_reorder_override: null }
const creatorSets = (element, body) => rest('forge_tenant_experience_overrides', { method: 'POST', body: { organization_id: ORG, element_id: element.id, ...locks, ...body } })
const setElement = (element, body) => rest(`forge_experience_elements?id=eq.${element.id}`, { method: 'PATCH', body })

const putBack = element => {
  const { tenant_edit_mode, can_rename, can_reorder, can_hide } = element

  return setElement(element, { tenant_edit_mode, can_rename, can_reorder, can_hide })
}

test('fields Creator locked for this company are not saved, even from a page opened before the lock', async ({ page }) => {
  const [first, second, third] = elements

  await clear()

  try {
    // Forge's own rule leaves everything open; only this company is locked.
    await setElement(first, { tenant_edit_mode: 'full' })
    await openSettings(page)
    await row(page, first).getByRole('button', { name: first.name }).first().click()
    await label(page, first).fill('PW locked label')
    await order(page, first).fill('-7')
    await row(page, first).getByLabel('Description / Help Text').fill('PW locked text')
    await page.getByRole('switch', { name: `Show ${first.name}`, exact: true }).click()
    await label(page, second).fill('PW locked item')
    await label(page, third).fill('PW open item')

    const creators = { tenant_edit_mode_override: 'presentation', can_hide_override: false, can_rename_override: false, can_reorder_override: false }

    await creatorSets(first, { ...creators, label: 'Set by Creator' })
    await creatorSets(second, { tenant_edit_mode_override: 'none' })
    await saveButton(page).click()
    await expect.poll(async () => (await overrideOf(third))?.label, { timeout: 60000 }).toBe('PW open item')

    expect(await overrideOf(first)).toMatchObject({ ...creators, label: 'Set by Creator', description: null, hidden: null, sort_order: null })
    expect(await overrideOf(second)).toMatchObject({ tenant_edit_mode_override: 'none', label: null })
    await expect(page.getByText(`${second.name}: Forge Creator has locked this element.`)).toBeVisible()
  } finally {
    await putBack(first)
  }
})

test('fields Creator opened for this company are saved', async ({ page }) => {
  const [first] = elements

  await clear()

  try {
    // Forge's own rule locks everything; only this company is open.
    await setElement(first, { tenant_edit_mode: 'presentation', can_rename: false, can_reorder: false, can_hide: false })
    const creators = { tenant_edit_mode_override: 'full', can_hide_override: true, can_rename_override: true, can_reorder_override: true }

    await creatorSets(first, creators)
    await openSettings(page)
    await row(page, first).getByRole('button', { name: first.name }).first().click()
    await label(page, first).fill('PW opened label')
    await order(page, first).fill('-7')
    await row(page, first).getByLabel('Description / Help Text').fill('PW opened text')
    await page.getByRole('switch', { name: `Show ${first.name}`, exact: true }).click()
    await saveButton(page).click()
    await expect(page.getByText('1 change saved.')).toBeVisible({ timeout: 60000 })
    expect(await overrideOf(first)).toMatchObject({ ...creators, label: 'PW opened label', description: 'PW opened text', hidden: true, sort_order: -7 })
  } finally {
    await putBack(first)
  }
})

test('an item Creator opened for this company is listed and can be saved', async ({ page }) => {
  const [first, second] = elements

  await clear()

  try {
    // Forge's own rule keeps both off the page; only the first is open to this company.
    await setElement(first, { tenant_edit_mode: 'none' })
    await setElement(second, { tenant_edit_mode: 'none' })
    await creatorSets(first, { tenant_edit_mode_override: 'full' })
    await openSettings(page)
    await expect(row(page, first)).toBeVisible()
    await expect(row(page, second)).toHaveCount(0)
    await label(page, first).fill('PW opened item')
    await saveButton(page).click()
    await expect(page.getByText('1 change saved.')).toBeVisible({ timeout: 60000 })
    expect(await overrideOf(first)).toMatchObject({ tenant_edit_mode_override: 'full', label: 'PW opened item' })

    // Switched off in Forge, it is not listed, whatever Creator set for the company.
    await setElement(first, { platform_enabled: false })
    await openSettings(page)
    await expect(row(page, elements[2])).toBeVisible()
    await expect(row(page, first)).toHaveCount(0)
  } finally {
    await setElement(first, { platform_enabled: true })
    await putBack(first)
    await putBack(second)
  }
})

test('an item Creator closed for this company is not listed', async ({ page }) => {
  const [first, second] = elements

  await clear()
  await creatorSets(first, { tenant_edit_mode_override: 'none', label: 'PW closed item' })
  await openSettings(page)
  await expect(row(page, second)).toBeVisible()
  await expect(row(page, first)).toHaveCount(0)
})

test('a company reset clears its own values and keeps what Creator set', async ({ page }) => {
  const [first] = elements
  const creators = { can_hide_override: false, user_edit_mode_override: 'none' }
  const since = new Date().toISOString()

  await clear()
  await creatorSets(first, { ...creators, label: 'PW mine', description: 'PW text', hidden: true, sort_order: -7 })
  await openSettings(page)
  await expect(label(page, first)).toHaveValue('PW mine')
  await row(page, first).getByRole('button', { name: first.name }).first().click()
  await page.getByRole('button', { name: 'Reset to default' }).click()
  await expect(page.getByText('Reset to Forge default.')).toBeVisible({ timeout: 60000 })
  await expect(label(page, first)).toHaveValue(first.default_label || first.name)

  const cleared = { ...creators, label: null, description: null, hidden: null, sort_order: null }

  expect(await overrideOf(first)).toMatchObject(cleared)
  await expect(page.getByRole('switch', { name: `Show ${first.name}`, exact: true })).toBeDisabled()
  const log = await rest(`forge_creator_audit_log?organization_id=eq.${ORG}&action=eq.tenant.experience_reset&entity_id=eq.${first.id}&created_at=gte.${since}&select=before_value,after_value`)

  expect(log).toHaveLength(1)
  expect(log[0].before_value).toMatchObject({ ...creators, label: 'PW mine' })
  expect(log[0].after_value).toMatchObject(cleared)
})

test('it fits a phone', async ({ page }) => {
  const [first] = elements

  await page.setViewportSize({ width: 375, height: 812 })
  await openSettings(page)
  await label(page, first).fill('On a phone')
  await row(page, first).getByRole('button', { name: first.name }).first().click()
  await row(page, first).scrollIntoViewIfNeeded()
  await shot(page, 'phone')
  await expect(saveButton(page)).toBeInViewport()
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0)
  const closed = await row(page, elements[1]).boundingBox()

  expect(closed.height).toBeLessThan(110)
})
