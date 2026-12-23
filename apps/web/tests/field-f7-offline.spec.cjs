/**
 * Field slice F7a browser check: working without a connection, on a phone. A small proxy in front of the server cuts
 * the connection, or lets a request reach the server and drops its answer; the browser is put offline too.
 *
 * - Airplane mode: a form with a photo and an inspection with a finding are filled and completed on the saved pages,
 *   survive a reload, and after reconnecting (with the first answers dropped) each is on the server exactly once.
 * - A form sent while connected whose answer is lost says so, is sent again, and is stored once.
 * - Repeats: the same item posted at once ten times is done once.
 * - The server refuses a queued form: it stays, with the reason; opened, fixed and sent, it is stored once.
 * - Someone else answers the same inspection question meanwhile: the person chooses, and theirs replaces it.
 * - A shared phone: signing out with unsent work warns first; the next person sees and sends none of it, and the saved
 *   copies are gone; the first person's report goes out, as theirs, when they are back.
 * - Online-only actions say they need a connection and are off; nothing of them is queued.
 * - Module checks (F8a) keep their answers when the connection drops and are never queued.
 * - A new version waits for Update and keeps the unsent work. The worker keeps no page or data of anyone's.
 *
 * Needs a production build: service workers are off in development. Rows are tagged "PW-F7 <run>" and removed.
 *
 * Run from apps/web:
 *   SMOKE_BASE_URL=http://localhost:3000 npx playwright test tests/field-f7-offline.spec.cjs --reporter=line --workers=4
 * Under a base path, include it: SMOKE_BASE_URL=http://localhost:3000/v2 (built with BASEPATH=/v2).
 */
const { execSync } = require('child_process')
const http = require('http')
const { test, expect } = require('@playwright/test')

const upstream = new URL(process.env.SMOKE_BASE_URL || 'http://127.0.0.1:3000')
const BASE = upstream.pathname.replace(/\/+$/, '')
const DB_CONTAINER = process.env.SUPABASE_DB_CONTAINER || 'supabase_db_forge-industrial-safety-2-0'
const ORG = '20000000-0000-4000-8000-000000000100'
const ADMIN = '20000000-0000-4000-8000-000000000001'
const EMPLOYEE = '20000000-0000-4000-8000-000000000002'
const LOCATION = '20000000-0000-4000-8000-000000000300'
const RUN = Date.now().toString().slice(-6) + (process.env.TEST_WORKER_INDEX || '')
const TAG = `PW-F7 ${RUN}`
const ANDROID = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36'
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')
const SYNC = '/field/offline/sync'

// Each worker has its own proxy, records and browser, so the tests can run side by side.
test.describe.configure({ mode: 'parallel' })
test.setTimeout(200000)
test.use({ userAgent: ANDROID, viewport: { width: 390, height: 844 }, hasTouch: true })

const psql = sql =>
  execSync(`docker exec -i ${DB_CONTAINER} psql -U supabase_admin -d postgres -v ON_ERROR_STOP=1 -q -t -A`, { input: sql, stdio: ['pipe', 'pipe', 'pipe'] })
    .toString()
    .trim()

const first = output => output.split(/\s+/)[0]

// ---------------------------------------------------------------------------------------------------------------------
// The connection
// ---------------------------------------------------------------------------------------------------------------------

const line = { down: false, dropAnswers: 0, dropped: 0, blocked: null, build: '' }
let proxy
let origin = ''

const startProxy = () =>
  new Promise(resolve => {
    proxy = http.createServer((request, response) => {
      if (line.down) return request.socket.destroy()

      if (line.blocked && request.url.startsWith(BASE + line.blocked)) {
        response.writeHead(503)

        return response.end()
      }

      const drop = request.url.startsWith(BASE + '/field/offline/') && request.method === 'POST' && line.dropAnswers > 0

      if (drop) line.dropAnswers--

      const forward = http.request({ host: upstream.hostname, port: upstream.port, path: request.url, method: request.method, headers: request.headers }, answer => {
        // Cut off part-way: the browser must see that too, rather than wait for the rest.
        answer.on('aborted', () => request.socket.destroy())

        if (drop) {
          // The server has done the work; the phone never hears.
          answer.resume()
          answer.on('end', () => {
            line.dropped++

            // The start of an answer first: on a connection closed without any, the browser itself sends once more.
            response.writeHead(200, { 'content-type': 'application/json', 'content-length': '1000' })
            response.write('{', () => request.socket.destroy())
          })

          return
        }

        const headers = { ...answer.headers }

        if (headers.location) headers.location = headers.location.replace(/^https?:\/\/[^/]+(?=\/)/, match => (match.endsWith(':' + upstream.port) ? origin : match))

        if (line.build && request.url === BASE + '/field-sw.js') {
          const parts = []

          delete headers['content-length']
          delete headers['content-encoding']
          answer.on('data', part => parts.push(part))
          answer.on('end', () => {
            response.writeHead(answer.statusCode, headers)
            response.end(Buffer.concat(parts).toString().replace(/const BUILD = .*/, `const BUILD = ${JSON.stringify(line.build)}`))
          })

          return
        }

        response.writeHead(answer.statusCode, headers)
        answer.pipe(response)
      })

      forward.on('error', () => request.socket.destroy())
      if (request.url === BASE + '/field-sw.js') forward.removeHeader('accept-encoding')
      request.pipe(forward)
    })
    proxy.listen(0, '127.0.0.1', () => {
      origin = `http://localhost:${proxy.address().port}`
      resolve()
    })
  })

const goOffline = async context => {
  line.down = true
  await context.setOffline(true)
}

const goOnline = async context => {
  line.down = false
  await context.setOffline(false)
}

// ---------------------------------------------------------------------------------------------------------------------
// Steps
// ---------------------------------------------------------------------------------------------------------------------

const open = page => async url => {
  await page.goto(origin + BASE + url, { timeout: 60000 })
}

const login = async (page, email) => {
  await open(page)('/auth/login')
  await page.locator('input[name="email"]').fill(email)
  await page.locator('input[name="password"]').fill('ForgeDev2!')
  await page.getByRole('button', { name: /Sign in to Forge Industrial Safety 2\.0/i }).click()
  await page.waitForURL(url => !url.pathname.startsWith(BASE + '/auth/login'), { timeout: 60000 })
}

/** Signed in, with the worker running and the copies saved. */
const prepare = async (page, email = 'admin@forge2.local') => {
  await login(page, email)
  await open(page)('/field/unsent')
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => true))
  await expect(page.locator('[data-saved="reports"]')).toBeVisible({ timeout: 60000 })
}

const refreshCopies = async page => {
  await open(page)('/field/unsent')
  await page.getByTestId('field-saved-update').click()
  await expect(page.getByTestId('field-saved-update')).toHaveText('Update now', { timeout: 60000 })
}

const waiting = (page, count) => expect(page.getByTestId('field-sync')).toHaveAttribute('data-waiting', String(count), { timeout: 60000 })
const refused = (page, count) => expect(page.getByTestId('field-sync')).toHaveAttribute('data-rejected', String(count), { timeout: 60000 })
const formReady = page => expect(page.locator('[data-field-form-filler="ready"]')).toBeVisible({ timeout: 30000 })
const area = page => page.locator('[data-form-field="area"] input')

/** What the phone's store holds, whoever it belongs to. */
const stored = (page, table) =>
  page.evaluate(
    name =>
      new Promise((resolve, reject) => {
        const request = indexedDB.open('forge-field-offline')

        request.onerror = () => reject(request.error)
        request.onsuccess = () => {
          const read = request.result.transaction(name).objectStore(name).getAll()

          read.onsuccess = () => {
            request.result.close()
            resolve(JSON.parse(JSON.stringify(read.result)))
          }
        }
      }),
    table
  )

const sign = async page => {
  const pad = page.getByTestId('field-inspection-signature').locator('canvas')

  await pad.scrollIntoViewIfNeeded()

  const box = await pad.boundingBox()

  await page.mouse.move(box.x + 20, box.y + box.height / 2)
  await page.mouse.down()
  await page.mouse.move(box.x + 80, box.y + 20, { steps: 5 })
  await page.mouse.move(box.x + 160, box.y + box.height - 20, { steps: 5 })
  await page.mouse.up()
}

const question = (page, text) => page.locator('[data-item]').filter({ hasText: text })
const submissions = templateId => psql(`select count(*) from public.forge_form_submissions where template_id = '${templateId}' and status = 'submitted';`)

const fx = {}

const makeForm = (title, fields) => {
  const schema = JSON.stringify({ fields }).replace(/'/g, "''")

  const id = first(psql(`insert into public.forge_form_templates (organization_id, title, status, schema, current_version, created_by) values ('${ORG}', '${title}', 'active', '${schema}', 1, '${ADMIN}') returning id;`))

  psql(`insert into public.forge_form_template_versions (organization_id, template_id, version, title, schema, published_by) values ('${ORG}', '${id}', 1, '${title}', '${schema}', '${ADMIN}');`)

  return id
}

const makeInspection = (number, title) => {
  const id = first(
    psql(`insert into public.forge_inspections (organization_id, inspection_number, template_id, template_name_snapshot, inspection_date, location_id, status, inspector_user_id, created_by)
          values ('${ORG}', '${number}', '${fx.inspectionTemplate}', '${title}', current_date, '${LOCATION}', 'in_progress', '${ADMIN}', '${ADMIN}') returning id;`)
  )

  psql(`insert into public.forge_inspection_items (organization_id, inspection_id, item_key, section_key, section_label, prompt, response_type, sort_order, is_required, finding_on) values
        ('${ORG}', '${id}', 'guards', 'general', 'General', 'Guards in place', 'pass_fail_na', 1, true, array['fail']),
        ('${ORG}', '${id}', 'horn', 'general', 'General', 'Horn works', 'yes_no_na', 2, true, array['no']);`)

  return id
}

test.beforeAll(async () => {
  await startProxy()
  fx.form = makeForm(`${TAG} walkaround`, [
    { id: 'area', label: 'Area', type: 'text', required: true },
    { id: 'ok', label: 'All clear', type: 'yesno', required: true },
    { id: 'pics', label: 'Photos', type: 'photo' }
  ])
  fx.refusedForm = makeForm(`${TAG} refused`, [{ id: 'area', label: 'Area', type: 'text', required: true }])
  fx.inspectionTemplate = first(psql(`insert into public.forge_inspection_templates (organization_id, name, inspection_type) values ('${ORG}', '${TAG} checklist', 'general') returning id;`))
  fx.inspection = makeInspection(`PWF7-${RUN}-1`, `${TAG} line 1`)
  fx.shared = makeInspection(`PWF7-${RUN}-2`, `${TAG} line 2`)
  fx.crane = first(
    psql(`with a as (insert into public.forge_assets (organization_id, asset_number, asset_type, name, status, location_id) values ('${ORG}', 'PWF7-${RUN}-C', 'equipment', '${TAG} crane', 'active', '${LOCATION}') returning id)
          insert into public.forge_cranes (organization_id, asset_id, crane_type, rated_capacity_lb, created_by) select '${ORG}', id, 'overhead_bridge', 10000, '${ADMIN}' from a returning id;`)
  )
  fx.asset = first(psql(`insert into public.forge_assets (organization_id, asset_number, name, status, location_id) values ('${ORG}', 'PWF7-${RUN}', '${TAG} press', 'active', '${LOCATION}') returning id;`))
})

test.beforeEach(() => Object.assign(line, { down: false, dropAnswers: 0, dropped: 0, blocked: null, build: '' }))

test.afterAll(() => {
  proxy?.closeAllConnections()
  proxy?.close()
  psql(`
    create temp table c_insp as select id from public.forge_inspections where template_id = '${fx.inspectionTemplate}';
    create temp table c_obs as select id from public.forge_observations where organization_id = '${ORG}' and title like '${TAG}%';
    create temp table c_sub as select id from public.forge_form_submissions where template_id in ('${fx.form}', '${fx.refusedForm}');
    create temp table c_capas as select id from public.forge_corrective_actions where source_id in (select id::text from public.forge_inspection_findings where inspection_id in (select id from c_insp));
    delete from public.forge_record_evidence where resource_id in (select id from c_insp union select id from c_obs union select id from c_sub union select id from c_capas);
    delete from public.forge_corrective_action_activity where corrective_action_id in (select id from c_capas);
    delete from public.forge_corrective_actions where id in (select id from c_capas);
    delete from public.forge_inspections where id in (select id from c_insp);
    delete from public.forge_inspection_templates where id = '${fx.inspectionTemplate}';
    delete from public.forge_form_submissions where id in (select id from c_sub);
    delete from public.forge_observations where id in (select id from c_obs);
    delete from public.forge_form_templates where id in ('${fx.form}', '${fx.refusedForm}');
    delete from public.forge_assets where id = '${fx.asset}';
    set session_replication_role = replica;
    delete from public.forge_crane_activity where crane_id = '${fx.crane}';
    delete from public.forge_crane_inspections where crane_id = '${fx.crane}';
    delete from public.forge_cranes where id = '${fx.crane}';
    delete from public.forge_asset_status_history where asset_id in (select id from public.forge_assets where asset_number = 'PWF7-${RUN}-C');
    delete from public.forge_assets where asset_number = 'PWF7-${RUN}-C';
  `)
})

// ---------------------------------------------------------------------------------------------------------------------

test('airplane mode: a form with a photo and an inspection arrive once, though the first answers are lost', async ({ page, context }) => {
  await prepare(page)
  await goOffline(context)

  // The saved pages, at the usual addresses.
  await open(page)('/field')
  await expect(page.getByTestId('field-offline-home')).toBeVisible({ timeout: 30000 })
  await page.locator('[data-offline-action="forms"]').click()
  await page.locator(`[data-offline-form="${TAG} walkaround"]`).click()
  await formReady(page)
  await area(page).fill('Dock 4')

  // What was typed survives closing the page.
  await expect(page.getByTestId('field-form-kept')).toContainText('Kept on this phone at')
  await page.reload()
  await expect(page.getByTestId('field-form-restored')).toBeVisible({ timeout: 30000 })
  await expect(area(page)).toHaveValue('Dock 4')

  await page.locator('[data-form-field="ok"]').getByText('Yes', { exact: true }).click()
  await page.locator('[data-form-field="pics"] input[type="file"]').setInputFiles({ name: 'dock.png', mimeType: 'image/png', buffer: PNG })
  await expect(page.locator('[data-form-photo] img')).toBeVisible()
  await expect(page.locator('[data-form-photo] img')).toHaveAttribute('src', /^blob:/)
  await page.getByRole('button', { name: 'Submit' }).click()
  await expect(page.getByTestId('field-queued')).toHaveAttribute('data-state', 'waiting')
  await waiting(page, 2)

  await open(page)('/field/inspections')
  await page.locator(`[data-offline-inspection="PWF7-${RUN}-1"]`).click()
  await question(page, 'Guards in place').getByRole('radio', { name: 'Fail' }).click()
  await question(page, 'Guards in place').getByTestId('field-inspection-note').fill('Guard is bent')
  await question(page, 'Horn works').getByRole('radio', { name: 'Yes' }).click()
  await expect(question(page, 'Horn works')).toContainText('Kept on this phone')
  await waiting(page, 3)

  // Answers survive it too, before the inspection is completed.
  await expect.poll(async () => JSON.stringify(await stored(page, 'queue'))).toContain('Guard is bent')
  await page.reload()
  await expect(question(page, 'Guards in place').getByTestId('field-inspection-note')).toHaveValue('Guard is bent', { timeout: 30000 })
  await sign(page)
  await page.getByTestId('field-inspection-complete').click()
  await expect(page.getByTestId('field-inspection-queued')).toContainText('Kept on this phone')
  await waiting(page, 4)

  expect(submissions(fx.form)).toBe('0')
  expect(psql(`select status from public.forge_inspections where id = '${fx.inspection}';`)).toBe('in_progress')

  // Back online: the server gets the first three sends and their answers are lost.
  line.dropAnswers = 3
  await goOnline(context)
  await expect(page.getByTestId('field-queued')).toHaveAttribute('data-state', 'sent', { timeout: 120000 })
  await waiting(page, 0)
  expect(line.dropped).toBe(3)

  expect(psql(`select count(*) || '|' || min(answers->>'area') || '|' || min(created_by::text) from public.forge_form_submissions where template_id = '${fx.form}' and status = 'submitted';`)).toBe(`1|Dock 4|${ADMIN}`)
  expect(psql(`select count(*) from public.forge_record_evidence e join public.forge_form_submissions s on s.id = e.resource_id where s.template_id = '${fx.form}';`)).toBe('1')
  expect(
    psql(`select i.status || '|' || (select count(*) from public.forge_inspection_findings f where f.inspection_id = i.id) || '|' ||
            (select count(*) from public.forge_corrective_actions c where c.source_id in (select f.id::text from public.forge_inspection_findings f where f.inspection_id = i.id)) || '|' ||
            (select count(*) from public.forge_record_evidence e where e.resource_id = i.id and e.evidence_type = 'signature') || '|' ||
            (select notes from public.forge_inspection_items n where n.inspection_id = i.id and n.prompt = 'Guards in place')
          from public.forge_inspections i where i.id = '${fx.inspection}';`)
  ).toBe('submitted|1|1|1|Guard is bent')

  await page.getByRole('button', { name: 'See the result' }).click()
  await expect(page.getByTestId('field-inspection-result')).toContainText('Failed', { timeout: 60000 })
})

test('sent while connected, the answer lost: kept, sent again, stored once', async ({ page }) => {
  await prepare(page)
  await open(page)(`/field/forms/${fx.form}`)
  await formReady(page)
  await area(page).fill('Lost answer')
  await page.locator('[data-form-field="ok"]').getByText('Yes', { exact: true }).click()

  const before = Number(submissions(fx.form))

  line.dropAnswers = 1
  await page.getByRole('button', { name: 'Submit' }).click()
  await expect(page.getByTestId('field-queued')).toHaveAttribute('data-state', 'sent', { timeout: 60000 })
  expect(line.dropped).toBe(1)
  expect(Number(submissions(fx.form)) - before).toBe(1)
})

test('one item posted ten times at once is done once, and only for its own person', async ({ page }) => {
  await prepare(page)

  const post = (userId, count) =>
    page.evaluate(
      async ([url, organizationId, sender, templateId, times]) => {
        const id = crypto.randomUUID()
        const payload = { templateId, newSubmissionId: crypto.randomUUID(), assignmentId: null, answers: { area: 'Ten times', ok: 'Yes' }, locationId: null, divisionId: null, mode: 'submit' }
        const body = JSON.stringify({ v: 1, id, organizationId, userId: sender, kind: 'form.submit', payload, createdAt: Date.now() })
        const send = () => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body }).then(async answer => ({ http: answer.status, ...(await answer.json()) }))
        const answers = await Promise.all(Array.from({ length: times }, send))

        return [...answers, await send()]
      },
      [BASE + SYNC, ORG, userId, fx.form, count]
    )

  const before = Number(submissions(fx.form))
  const answers = await post(ADMIN, 10)

  expect(answers.every(answer => ['done', 'busy'].includes(answer.status))).toBe(true)
  expect(answers.pop().status).toBe('done')
  expect(Number(submissions(fx.form)) - before).toBe(1)

  for (const answer of await post(EMPLOYEE, 1)) expect([answer.http, answer.code]).toEqual([409, 'other_person'])
  expect(Number(submissions(fx.form)) - before).toBe(1)
})

test('a form the server refuses stays with its reason, and is stored once when fixed', async ({ page, context }) => {
  await prepare(page)
  await goOffline(context)
  await open(page)(`/field/forms/${fx.refusedForm}`)
  await formReady(page)
  await area(page).fill('Bay 9')
  await page.getByRole('button', { name: 'Submit' }).click()
  await waiting(page, 1)

  psql(`update public.forge_form_templates set status = 'archived' where id = '${fx.refusedForm}';`)
  await goOnline(context)
  await refused(page, 1)
  await page.getByTestId('field-rejected').click()

  const item = page.locator('[data-unsent="form.submit"]')

  await expect(item).toContainText('Not accepted')
  await expect(item).toContainText(`${TAG} refused`)
  expect(submissions(fx.refusedForm)).toBe('0')

  // Still there after a reload, and never sent again by itself.
  await page.reload()
  await expect(item).toHaveAttribute('data-state', 'rejected')

  psql(`update public.forge_form_templates set status = 'active' where id = '${fx.refusedForm}';`)
  await page.getByTestId('field-unsent-fix').click()
  await formReady(page)
  await expect(area(page)).toHaveValue('Bay 9')
  await area(page).fill('Bay 10')
  await page.getByRole('button', { name: 'Submit' }).click()
  await page.waitForURL(/\/field\/forms\/submissions\//, { timeout: 60000 })
  await refused(page, 0)
  await waiting(page, 0)
  expect(psql(`select count(*) || '|' || min(answers->>'area') from public.forge_form_submissions where template_id = '${fx.refusedForm}';`)).toBe('1|Bay 10')
})

test('someone else answered the question meanwhile: the person chooses', async ({ page, context }) => {
  await prepare(page)
  await refreshCopies(page)
  await goOffline(context)
  await open(page)(`/field/inspections/${fx.shared}`)
  await question(page, 'Horn works').getByRole('radio', { name: 'Yes' }).click()
  await waiting(page, 1)

  psql(`update public.forge_inspection_items set response_value = 'no', notes = 'Silent' where inspection_id = '${fx.shared}' and prompt = 'Horn works';`)
  await goOnline(context)
  await refused(page, 1)
  expect(psql(`select response_value from public.forge_inspection_items where inspection_id = '${fx.shared}' and prompt = 'Horn works';`)).toBe('no')

  await page.reload()

  const conflict = page.getByTestId('field-inspection-conflict')

  await expect(conflict).toContainText('NO, Silent', { timeout: 30000 })
  await conflict.getByRole('button', { name: 'Use mine' }).click()
  await refused(page, 0)
  await waiting(page, 0)
  expect(psql(`select response_value from public.forge_inspection_items where inspection_id = '${fx.shared}' and prompt = 'Horn works';`)).toBe('yes')
})

test('a shared phone: unsent work is warned about, kept, and never seen or sent by the next person', async ({ page, context }) => {
  const title = `${TAG} loose plate`

  // Signing out ends all of the person's sessions, which would sign out the tests running beside this one. The phone
  // is told it worked; the sessions themselves stay.
  let signOuts = 0

  await context.route('**/auth/v1/logout**', route => {
    if (route.request().method() === 'POST') signOuts++

    return route.fulfill({ status: 204, headers: { 'access-control-allow-origin': origin, 'access-control-allow-headers': '*, authorization, apikey, x-client-info, x-supabase-api-version', 'access-control-allow-credentials': 'true' } })
  })

  await prepare(page)
  line.blocked = '/field/offline/sync'
  await open(page)('/field/report/hazard')
  await page.locator('#report-title').fill(title)
  await page.locator('#report-description').fill('Loose floor plate by the lift.')

  for (let step = 0; step < 8 && !(await page.getByTestId('field-report-send').isVisible()); step++) {
    const location = page.locator('#report-location_id')

    if ((await location.count()) && !(await location.inputValue())) await location.selectOption(LOCATION)
    await page.getByTestId('field-report-next').click()
  }

  await page.getByTestId('field-report-photo').setInputFiles({ name: 'plate.png', mimeType: 'image/png', buffer: PNG })
  await page.getByTestId('field-report-send').click()
  await expect(page.getByTestId('field-queued')).toHaveAttribute('data-state', 'waiting', { timeout: 60000 })

  await open(page)('/field/me')
  await page.getByTestId('field-sign-out').click()
  await expect(page.getByTestId('field-sign-out-warning')).toContainText('2 items have not been sent')
  await page.getByTestId('field-sign-out-anyway').click()
  await expect.poll(async () => (await context.cookies()).filter(cookie => /auth-token/.test(cookie.name) && cookie.value).length, { timeout: 60000 }).toBe(0)

  // The copies are gone; the work isn't.
  expect(await stored(page, 'cache')).toEqual([])
  expect((await stored(page, 'meta')).filter(row => row.key === 'active')).toEqual([])
  expect((await stored(page, 'queue')).map(row => row.userId)).toEqual([ADMIN, ADMIN])

  // Nobody is signed in: the offline page opens for no one.
  await goOffline(context)
  await open(page)('/field/unsent')
  await expect(page.getByTestId('field-offline-locked')).toBeVisible({ timeout: 30000 })
  await expect(page.locator('body')).not.toContainText(title)
  await goOnline(context)

  // The next person, with everything working again.
  line.blocked = null
  await prepare(page, 'user@forge2.local')
  await expect(page.getByTestId('field-unsent')).toContainText('Everything has been sent')
  await waiting(page, 0)
  await expect(page.locator('body')).not.toContainText(title)
  await goOffline(context)
  await open(page)('/field/unsent')
  await expect(page.getByTestId('field-unsent')).toContainText('Everything has been sent', { timeout: 30000 })
  await goOnline(context)
  expect(psql(`select count(*) from public.forge_observations where title = '${title}';`)).toBe('0')
  expect((await stored(page, 'queue')).length).toBe(2)
  await open(page)('/field/me')
  await page.getByTestId('field-sign-out').click()
  await expect(page.getByTestId('field-sign-out-warning')).toHaveCount(0)
  await expect.poll(async () => (await context.cookies()).filter(cookie => /auth-token/.test(cookie.name) && cookie.value).length, { timeout: 60000 }).toBe(0)

  expect(signOuts).toBe(2)

  // Back again: it goes out as theirs, with its photo.
  await prepare(page)
  await waiting(page, 0)
  expect(
    psql(`select count(*) || '|' || min(o.created_by::text) || '|' || min(o.status) || '|' || (select count(*) from public.forge_record_evidence e where e.resource_id = min(o.id::text)::uuid)
          from public.forge_observations o where o.title = '${title}';`)
  ).toBe(`1|${ADMIN}|submitted|1`)
})

test('online-only actions say they need a connection, are off, and are never queued', async ({ page, context }) => {
  await prepare(page)
  await open(page)(`/field/equipment/${fx.asset}`)
  await expect(page.getByTestId('field-service-open')).toBeEnabled({ timeout: 30000 })
  await expect(page.getByTestId('field-online-only')).toHaveCount(0)

  // The connection drops with the page open.
  await goOffline(context)
  await expect(page.getByTestId('field-online-only')).toContainText('needs a connection')
  await expect(page.getByTestId('field-service-open')).toBeDisabled()

  for (const [address, text] of [
    [`/field/equipment/${fx.asset}`, 'Taking equipment out of service'],
    ['/field/permits', 'Permits need a connection'],
    ['/field/report/incident', 'Incident, near miss and security reports need a connection'],
    [`/field/loto/lockouts/${fx.asset}`, 'Applying, verifying and removing locks needs a connection'],
    ['/field/fleet', 'Vehicle inspections need a connection'],
    ['/field/supplies/request', 'Supply requests need a connection']
  ]) {
    await open(page)(address)
    await expect(page.getByTestId('field-online-only')).toContainText(text, { timeout: 30000 })
  }

  expect(await stored(page, 'queue')).toEqual([])
  await goOnline(context)
  expect(psql(`select status from public.forge_assets where id = '${fx.asset}';`)).toBe('active')
})

test('module checks (F8a) keep their answers when the connection drops, are never queued, and are sent once', async ({ page, context }) => {
  const checks = () => psql(`select count(*) from public.forge_crane_inspections where crane_id = '${fx.crane}';`)

  await prepare(page, 'user@forge2.local')
  await open(page)(`/field/cranes/${fx.crane}/inspect`)

  const form = page.locator('[data-inspection-form="frequent"]')
  const notes = form.locator('textarea[name="notes"]')
  const submit = form.getByRole('button', { name: 'Submit inspection' })

  await form.locator('[data-all-ok]').click()
  await notes.fill('Before the drop')

  // The phone knows it is offline.
  await goOffline(context)
  await expect(page.getByTestId('field-offline-note')).toContainText('can only be sent online')
  await submit.click()
  await expect(form.locator('[data-inspection-error]')).toContainText('No connection')

  // The phone says it is online, but nothing gets through.
  await context.setOffline(false)
  await submit.click()
  await expect(form.locator('[data-inspection-error]')).toContainText('may or may not have been saved', { timeout: 30000 })
  await expect(notes).toHaveValue('Before the drop')
  expect(checks()).toBe('0')
  expect(await stored(page, 'queue')).toEqual([])

  await goOnline(context)
  await submit.click()
  await page.waitForURL(/\/field\/cranes\/[0-9a-f-]+\?done=/, { timeout: 60000 })
  expect(checks()).toBe('1')

  // Opened without a connection.
  await goOffline(context)

  for (const address of [`/field/cranes/${fx.crane}/inspect`, '/field/machines', '/field/warehouse', '/field/manufacturing']) {
    await open(page)(address)
    await expect(page.getByTestId('field-online-only')).toHaveAttribute('data-reason', 'module_check', { timeout: 30000 })
  }

  expect(await stored(page, 'queue')).toEqual([])
  await goOnline(context)
  expect(checks()).toBe('1')
})

test('a new version waits for Update and keeps unsent work; the worker keeps nothing of anyone’s', async ({ page, context }) => {
  await prepare(page)
  await goOffline(context)
  await open(page)(`/field/forms/${fx.form}`)
  await formReady(page)
  await area(page).fill('Before the update')
  await page.locator('[data-form-field="ok"]').getByText('Yes', { exact: true }).click()
  await page.getByRole('button', { name: 'Submit' }).click()
  await waiting(page, 1)

  // A deployment, while the queue still can't be sent.
  line.blocked = '/field/offline/sync'
  line.build = 'next-build'
  await goOnline(context)
  await open(page)('/field')
  await expect(page.getByTestId('field-update')).toBeVisible({ timeout: 60000 })
  await expect(page.getByTestId('field-update')).toContainText('Your unsent work stays on this phone')
  await waiting(page, 1)

  const loaded = page.waitForEvent('load')

  await page.getByTestId('field-update').getByRole('button', { name: 'Update' }).click()
  await loaded
  await expect(page.getByTestId('field-update')).toHaveCount(0)
  await waiting(page, 1)

  const kept = await page.evaluate(async () => {
    const names = await caches.keys()

    return { names, paths: (await Promise.all(names.map(async name => (await (await caches.open(name)).keys()).map(request => new URL(request.url).pathname)))).flat(), shell: await (await caches.match(`${location.pathname.replace(/\/field$/, '')}/field-offline`)).text() }
  })

  expect(kept.names).toEqual([`forge-field-shell:${BASE}:next-build`])
  expect(kept.paths.filter(address => address !== BASE + '/field-offline' && !address.startsWith(BASE + '/_next/static/'))).toEqual([])
  for (const text of ['forge2.local', ORG, ADMIN, TAG]) expect(kept.shell).not.toContain(text)

  const before = Number(submissions(fx.form))

  line.blocked = null
  await waiting(page, 0)
  expect(Number(submissions(fx.form)) - before).toBe(1)

  // Only Field addresses are the worker's: the rest of the site fails as it always did.
  const scope = await page.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).map(entry => new URL(entry.scope).pathname))

  expect(scope).toEqual([BASE + '/field'])
  await goOffline(context)
  await expect(open(page)('/dashboard')).rejects.toThrow(/ERR_/)
  await goOnline(context)
})
