/**
 * Port slice 7 browser checks: the home dashboard blocks, attention counts and links, Tasks Due,
 * the Safety Index period switch, and Customize (hide, size, move, pin modules, save, reset), saved
 * per user.
 *
 * Run: pnpm exec playwright test apps/web/tests/port-s7-dashboard.spec.cjs --reporter=line --workers=1
 */
const fs = require('fs')
const path = require('path')
const { test, expect } = require('@playwright/test')

const envPath = path.join(__dirname, '../.env.local')
if (fs.existsSync(envPath)) {
  for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const match = line.match(/^([A-Z0-9_]+)=(.*)$/)
    if (match && !process.env[match[1]]) process.env[match[1]] = match[2]
  }
}

const baseURL = process.env.SMOKE_BASE_URL || 'http://127.0.0.1:3000'
const API_URL = process.env.API_URL || process.env.NEXT_PUBLIC_SUPABASE_URL
const SERVICE_ROLE_KEY = process.env.SERVICE_ROLE_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY
const ORG = '20000000-0000-4000-8000-000000000100'
const ADMIN = '20000000-0000-4000-8000-000000000001'
const RUN = Date.now().toString().slice(-6)

test.describe.configure({ mode: 'serial' })
test.setTimeout(300000)

const rest = async (pathname, { method = 'GET', body, prefer } = {}) => {
  const response = await fetch(API_URL + pathname, {
    method,
    headers: { apikey: SERVICE_ROLE_KEY, Authorization: 'Bearer ' + SERVICE_ROLE_KEY, 'Content-Type': 'application/json', Prefer: prefer || 'return=representation' },
    body: body ? JSON.stringify(body) : undefined
  })
  const text = await response.text()
  if (!response.ok) throw new Error(`${method} ${pathname} failed: ${text}`)
  return text ? JSON.parse(text) : null
}

async function login(page, email) {
  await page.goto(baseURL + '/auth/login')
  await page.locator('input[name="email"]').fill(email)
  await page.locator('input[name="password"]').fill('ForgeDev2!')
  await page.getByRole('button', { name: /Sign in to Forge Industrial Safety 2\.0/i }).click()
  await page.waitForURL(url => !url.pathname.startsWith('/auth/login'), { timeout: 60000 })
}

// Wait for hydration, so client controls react to the first click.
const open = async (page, url) => {
  await page.goto(baseURL + url)
  await page.waitForLoadState('networkidle')
}

const layoutFilter = `organization_id=eq.${ORG}&user_id=eq.${ADMIN}`
const fixture = { savedLayout: null, taskId: null, incidentId: null }

test.beforeAll(async () => {
  fixture.savedLayout = (await rest(`/rest/v1/forge_dashboard_layouts?${layoutFilter}&select=layout`))[0] || null
  await rest(`/rest/v1/forge_dashboard_layouts?${layoutFilter}`, { method: 'DELETE' })

  const dueAt = new Date(Date.now() - 3 * 86_400_000).toISOString()

  const [task] = await rest('/rest/v1/forge_tasks', {
    method: 'POST',
    body: { organization_id: ORG, task_number: `TSK-S7-${RUN}`, title: `S7 overdue task ${RUN}`, status: 'open', priority: 'high', assigned_user_id: ADMIN, due_at: dueAt, created_by: ADMIN }
  })

  fixture.taskId = task.id

  // One injury this month, so the Injury History graph always has a current-year line with data.
  const [location] = await rest(`/rest/v1/locations?organization_id=eq.${ORG}&is_active=eq.true&select=id&order=name&limit=1`)
  const [incident] = await rest('/rest/v1/forge_incidents', {
    method: 'POST',
    body: {
      organization_id: ORG,
      incident_number: `INC-S7-${RUN}`,
      status: 'submitted',
      incident_type: 'injury',
      involves_injury: true,
      severity: 'minor',
      location_id: location.id,
      occurred_at: new Date(Date.now() - 3_600_000).toISOString(),
      reported_by_user_id: ADMIN,
      summary: `S7 injury history ${RUN}`,
      created_by: ADMIN
    }
  })

  fixture.incidentId = incident.id
})

test.afterAll(async () => {
  if (fixture.taskId) await rest(`/rest/v1/forge_tasks?id=eq.${fixture.taskId}`, { method: 'DELETE' }).catch(() => {})
  if (fixture.incidentId) await rest(`/rest/v1/forge_incidents?id=eq.${fixture.incidentId}`, { method: 'DELETE' }).catch(() => {})
  await rest(`/rest/v1/forge_dashboard_layouts?${layoutFilter}`, { method: 'DELETE' }).catch(() => {})

  if (fixture.savedLayout) {
    await rest('/rest/v1/forge_dashboard_layouts', { method: 'POST', body: { organization_id: ORG, user_id: ADMIN, layout: fixture.savedLayout.layout } }).catch(() => {})
  }
})

test('the dashboard shows every block, attention counts, my overdue task and the safety index', async ({ page }) => {
  await login(page, 'admin@forge2.local')
  await open(page, '/dashboard')

  const blocks = page.locator('[data-dashboard-block]')

  await expect(blocks.first()).toBeVisible({ timeout: 60000 })
  expect(await blocks.evaluateAll(nodes => nodes.map(node => node.getAttribute('data-dashboard-block')))).toEqual([
    'attention',
    'tasks-due',
    'calendar',
    'reminders',
    'safety-index',
    'task-scheduler',
    'incident-trend',
    'injury-history',
    'inspections-by-site',
    'body-map',
    'workspace'
  ])

  // My open tasks counts the seeded overdue task, and Tasks Due lists it as overdue.
  const mine = page.locator('[data-attention="tasks-mine"]')

  await expect(mine).toBeVisible()
  await expect(mine).toContainText(/overdue/)
  await expect(page.getByTestId('dashboard-tasks-due').getByRole('link', { name: new RegExp(`S7 overdue task ${RUN}.*Overdue`) })).toBeVisible()

  await expect(page.getByTestId('dashboard-quick-actions').getByRole('link', { name: 'Report Incident' })).toHaveAttribute('href', '/incidents/create')

  // The safety index switches period.
  const safety = page.getByTestId('dashboard-safety-index')

  await expect(safety).toContainText('Last 12 months')
  await safety.getByRole('button', { name: '6 months' }).click()
  await expect(safety).toContainText('Last 6 months')
  await expect(page.getByTestId('safety-grade')).toHaveText(/^[ABCDF]$/)

  // Incident Trend compares this year with the last 3 and 5 years, Jan–Dec, with a legend table.
  const trend = page.getByTestId('dashboard-incident-trend')

  await trend.getByRole('button', { name: '5 years' }).click()
  await expect(trend.locator('[data-trend-year]')).toHaveCount(5)
  await expect(trend.locator('[data-trend-year-row]')).toHaveCount(5)
  await expect(trend.locator('[data-trend-year-row]').first()).toContainText(String(new Date().getFullYear()))
  await trend.getByRole('button', { name: '3 years' }).click()
  await expect(trend.locator('[data-trend-year]')).toHaveCount(3)
  await trend.getByRole('button', { name: '12 months' }).click()
  await expect(trend.locator('[data-trend-area]')).toHaveCount(1)

  // An attention card opens its module.
  await page.locator('[data-attention="tasks-mine"]').click()
  await page.waitForURL(/\/tasks$/)
})

test('injury history graph: one line per year, legend totals, series and range toggles', async ({ page }) => {
  await login(page, 'admin@forge2.local')
  await open(page, '/dashboard')

  const card = page.getByTestId('dashboard-injury-history')
  const chart = card.getByTestId('injury-history-chart')
  const legend = chart.getByTestId('injury-history-legend')
  const year = new Date().getFullYear()

  await expect(chart).toBeVisible({ timeout: 60000 })
  await expect(chart.getByText('Injuries by month, one line per year')).toBeVisible()
  await expect(chart.getByRole('link', { name: 'View OSHA log →' })).toHaveAttribute('href', '/osha/log')

  // The by-year table stays under the graph.
  await expect(card.getByTestId('injury-history-by-year')).toBeVisible()
  await expect(card.locator('[data-history-year]').first()).toBeVisible()

  // 3 years by default: this year (YTD, navy, ends in a dot), last year and the one before.
  await expect(chart).toHaveAttribute('data-range', '3')
  await expect(chart.locator('[data-history-line]')).toHaveCount(3)
  await expect(chart.locator('[data-history-line][data-history-tier="current"]')).toHaveAttribute('data-history-line', String(year))
  await expect(chart.locator('[data-history-last]')).toHaveCount(1)
  await expect(legend.locator('li')).toHaveCount(3)
  await expect(legend.locator('li').first()).toHaveText(new RegExp(`^${year} YTD\\s*\\(\\d+\\)$`))

  // Legend totals are real data: they match the by-year table's injury counts, and include the seeded injury.
  for (const shown of [year, year - 1, year - 2]) {
    const injuries = (await card.locator(`[data-history-year="${shown}"] td`).nth(1).innerText()).trim()

    await expect(legend.locator(`[data-history-legend="${shown}"]`)).toContainText(`(${injuries})`)
  }

  const injuriesYtd = Number((await legend.locator(`[data-history-legend="${year}"]`).innerText()).match(/\((\d+)\)/)[1])

  expect(injuriesYtd).toBeGreaterThanOrEqual(1)

  // Range toggle.
  await chart.getByRole('button', { name: '5 yrs' }).click()
  await expect(chart).toHaveAttribute('data-range', '5')
  await expect(chart.locator('[data-history-line]')).toHaveCount(5)
  await expect(legend.locator('li')).toHaveCount(5)
  await chart.getByRole('button', { name: '10 yrs' }).click()
  await expect(chart.locator('[data-history-line]')).toHaveCount(10)
  await expect(legend.locator('li').last()).toHaveAttribute('data-history-legend', String(year - 9))
  await chart.getByRole('button', { name: '3 yrs' }).click()
  await expect(chart.locator('[data-history-line]')).toHaveCount(3)

  // Series toggle: lost-time cases come from OSHA days-away cases.
  await chart.getByRole('button', { name: 'Lost-time cases' }).click()
  await expect(chart).toHaveAttribute('data-series', 'lostTimeCases')
  await expect(chart.getByText('Lost-time cases by month, one line per year')).toBeVisible()
  await expect(chart.getByRole('button', { name: 'Lost-time cases' })).toHaveAttribute('aria-pressed', 'true')
  await expect(legend.locator('li')).toHaveCount(3)
  await chart.getByRole('button', { name: 'Injuries', exact: true }).click()
  await expect(legend.locator(`[data-history-legend="${year}"]`)).toContainText(`(${injuriesYtd})`)

  // Hovering a month shows every year's value.
  const svg = chart.locator('svg[role="img"]')
  const box = await svg.boundingBox()

  await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.5)
  await expect(chart.getByTestId('injury-history-tooltip')).toBeVisible()
  await expect(chart.getByTestId('injury-history-tooltip')).toContainText(String(year - 1))
})

test('injury history OSHA numbers follow the viewer’s location access; company-wide admins see every location', async ({ page, browser }) => {
  const DEMO_USER = '20000000-0000-4000-8000-000000000002'
  const year = new Date().getFullYear()
  const injuryDate = `${year}-${String(new Date().getMonth() + 1).padStart(2, '0')}-01`
  const created = { locations: [], cases: [], role: null }

  // This year's row of the by-year table, and the lost-time legend total for this year.
  const readHistory = async target => {
    await open(target, '/dashboard')

    const card = target.getByTestId('dashboard-injury-history')
    const chart = card.getByTestId('injury-history-chart')

    await expect(chart).toBeVisible({ timeout: 60000 })

    const cells = await card.locator(`[data-history-year="${year}"] td`).allInnerTexts()

    // With nothing recorded in 10 years the chart shows its empty message instead of the toggles.
    if (await chart.getByText('No injuries or OSHA cases recorded yet.').isVisible()) {
      return { recordable: Number(cells[2]), dart: Number(cells[3]), daysAway: Number(cells[4]), lostTime: 0 }
    }

    await chart.getByRole('button', { name: 'Lost-time cases' }).click()
    await expect(chart).toHaveAttribute('data-series', 'lostTimeCases')

    const legend = await chart.locator(`[data-history-legend="${year}"]`).innerText()

    return { recordable: Number(cells[2]), dart: Number(cells[3]), daysAway: Number(cells[4]), lostTime: Number(legend.match(/\((\d+)\)/)[1]) }
  }

  const lostTimeCase = async (location, name, days) => {
    const caseNumber = await rest('/rest/v1/rpc/next_forge_osha_case_number', { method: 'POST', body: { p_organization_id: ORG, p_location_id: location.id, p_year: year } })
    const [row] = await rest('/rest/v1/forge_osha_cases', {
      method: 'POST',
      body: {
        organization_id: ORG,
        case_number: caseNumber,
        location_id: location.id,
        employee_name: name,
        injury_date: injuryDate,
        recordability: 'recordable',
        case_outcome: 'days_away',
        case_type: 'injury',
        days_away: days,
        created_by: ADMIN,
        updated_by: ADMIN
      }
    })

    created.cases.push(row.id)
  }

  try {
    const [inside] = await rest('/rest/v1/locations', { method: 'POST', body: { organization_id: ORG, name: `S7 Scoped Plant ${RUN}`, code: `S7I${RUN}` } })
    const [outside] = await rest('/rest/v1/locations', { method: 'POST', body: { organization_id: ORG, name: `S7 Other Plant ${RUN}`, code: `S7O${RUN}` } })

    created.locations.push(inside.id, outside.id)

    // The demo employee views OSHA for their locations only, and gets the new Inside plant.
    const [role] = await rest('/rest/v1/forge_tenant_roles', {
      method: 'POST',
      body: { organization_id: ORG, role_key: `s7-osha-location-${RUN}`, name: `S7 OSHA by Location ${RUN}`, is_system_role: false, is_active: true, sort_order: 908 }
    })

    created.role = role.id

    const [permission] = await rest('/rest/v1/forge_permission_registry?select=id&permission_key=eq.osha.view')

    await rest('/rest/v1/forge_tenant_role_permissions', { method: 'POST', body: { role_id: role.id, permission_id: permission.id, allowed: true, scope: 'location' } })
    await rest('/rest/v1/forge_tenant_user_roles', { method: 'POST', body: { organization_id: ORG, user_id: DEMO_USER, role_id: role.id } })
    await rest('/rest/v1/forge_tenant_user_location_access', { method: 'POST', body: { organization_id: ORG, user_id: DEMO_USER, location_id: inside.id } })

    const member = await browser.newContext()
    const memberPage = await member.newPage()

    await login(page, 'admin@forge2.local')
    await login(memberPage, 'user@forge2.local')

    const adminBefore = await readHistory(page)
    const memberBefore = await readHistory(memberPage)

    // One lost-time case in each plant, this month.
    await lostTimeCase(inside, `S7 Inside ${RUN}`, 5)
    await lostTimeCase(outside, `S7 Outside ${RUN}`, 7)

    const adminAfter = await readHistory(page)
    const memberAfter = await readHistory(memberPage)

    // Company-wide access: both plants count.
    expect(adminAfter).toEqual({ recordable: adminBefore.recordable + 2, dart: adminBefore.dart + 2, daysAway: adminBefore.daysAway + 12, lostTime: adminBefore.lostTime + 2 })

    // Location access: only the Inside plant counts, in the table and the chart.
    expect(memberAfter).toEqual({ recordable: memberBefore.recordable + 1, dart: memberBefore.dart + 1, daysAway: memberBefore.daysAway + 5, lostTime: memberBefore.lostTime + 1 })

    await member.close()
  } finally {
    if (created.cases.length) await rest(`/rest/v1/forge_osha_cases?id=in.(${created.cases.join(',')})`, { method: 'DELETE' }).catch(() => {})
    if (created.locations.length) {
      await rest(`/rest/v1/forge_tenant_user_location_access?organization_id=eq.${ORG}&user_id=eq.${DEMO_USER}&location_id=in.(${created.locations.join(',')})`, { method: 'DELETE' }).catch(() => {})
    }

    if (created.role) await rest(`/rest/v1/forge_tenant_roles?id=eq.${created.role}`, { method: 'DELETE' }).catch(() => {})
    if (created.locations.length) await rest(`/rest/v1/locations?id=in.(${created.locations.join(',')})`, { method: 'DELETE' }).catch(() => {})
  }
})

test('customize: hide, resize, move and unpin, saved per user, then reset', async ({ page }) => {
  await login(page, 'admin@forge2.local')
  await open(page, '/dashboard')

  await page.getByRole('button', { name: 'Customize' }).click()
  const panel = page.getByTestId('dashboard-customize')

  await expect(panel).toBeVisible()
  await panel.getByLabel('Show Incident Trend').uncheck()
  await panel.getByLabel('My Workspace size').selectOption('wide')
  // Past My Reminders and Upcoming Events (slice 31b) to above Tasks Due.
  for (let step = 0; step < 3; step += 1) await panel.getByRole('button', { name: 'Move Safety Index up' }).click()

  const firstModule = panel.locator('label:has(input[type="checkbox"])').filter({ hasNot: page.locator('[aria-label^="Show "]') }).first()
  const moduleName = (await firstModule.innerText()).trim()

  await firstModule.locator('input').uncheck()
  await panel.getByRole('button', { name: 'Save Layout' }).click()
  await expect(page.getByText('Dashboard layout saved.')).toBeVisible({ timeout: 30000 })
  await expect(panel).toBeHidden()

  await open(page, '/dashboard')
  await expect(page.locator('[data-dashboard-block="incident-trend"]')).toHaveCount(0)
  await expect(page.locator('[data-dashboard-block="workspace"]')).toHaveAttribute('data-dashboard-size', 'wide')

  const order = await page.locator('[data-dashboard-block]').evaluateAll(nodes => nodes.map(node => node.getAttribute('data-dashboard-block')))

  expect(order.indexOf('safety-index')).toBeLessThan(order.indexOf('tasks-due'))
  await expect(page.getByTestId('dashboard-workspace').getByText(moduleName, { exact: true })).toHaveCount(0)

  const [row] = await rest(`/rest/v1/forge_dashboard_layouts?${layoutFilter}&select=layout`)

  expect(row.layout.items.find(item => item.id === 'incident-trend').visible).toBe(false)
  expect(Array.isArray(row.layout.pinnedModules)).toBe(true)

  // Another user's dashboard is not affected.
  const member = await page.context().browser().newContext()
  const memberPage = await member.newPage()

  await login(memberPage, 'user@forge2.local')
  await open(memberPage, '/dashboard')
  await expect(memberPage.locator('[data-dashboard-block="workspace"]')).toHaveAttribute('data-dashboard-size', 'full', { timeout: 60000 })
  await member.close()

  // Reset brings the default back.
  await page.getByRole('button', { name: 'Customize' }).click()
  await panel.getByRole('button', { name: 'Reset to Default' }).click()
  await expect(page.getByText('Dashboard reset to the default layout.')).toBeVisible({ timeout: 30000 })
  await open(page, '/dashboard')
  await expect(page.locator('[data-dashboard-block="incident-trend"]')).toHaveCount(1)
  await expect(page.locator('[data-dashboard-block="workspace"]')).toHaveAttribute('data-dashboard-size', 'full')
  expect(await rest(`/rest/v1/forge_dashboard_layouts?${layoutFilter}&select=layout`)).toEqual([])
})
