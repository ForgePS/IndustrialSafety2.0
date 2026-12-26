/**
 * Field slice F4 browser check: LOTO, JSAs and permits in the Field app, on a phone (390×844) with one tablet check.
 *
 * Seeds by SQL: an approved LOTO procedure (one energy source, two steps) and an active confined space permit with
 * the employee named as entrant. The JSA goes through the real lifecycle over REST (site validation, signed
 * supervisor and safety manager reviews, activation; tests/nx02-jsa-flow.cjs), then gets an authorized run with the
 * employee on its crew. Then:
 * - LOTO: the employee finds the machine, reads the steps and signs the procedure; admin starts a lockout from the
 *   Field app, checks the steps, verifies zero energy, removes the lock and returns the machine to service.
 * - JSA: the employee sees the run waiting for their signature, signs with a drawn signature, then stops the work.
 * - Permits: the employee signs the permit; admin records a passing gas test, signs the entrant in, records a failing
 *   test (the permit is suspended) and signs the entrant out. The printed permit carries a QR code to its Field page.
 * - On a tablet the Field tabs are a rail and the LOTO list still works.
 *
 * Everything is tagged "PW-F4 <run>"; clean-up removes it.
 *
 * Needs API_URL / SERVICE_ROLE_KEY (or the NEXT_PUBLIC_SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY in .env.local) for the
 * JSA fixture.
 *
 * Run from apps/web: SMOKE_BASE_URL=http://localhost:3000 npx playwright test tests/field-f4-safety.spec.cjs --reporter=line --workers=1
 */
const { execSync } = require('child_process')
const { test, expect: baseExpect } = require('@playwright/test')
const { createJsaFlow } = require('./nx02-jsa-flow.cjs')
const { serviceRestEnv } = require('./nx02h-playwright-helpers.cjs')

// The dev server compiles each page on its first visit, which can take longer than the default 5 s.
const expect = baseExpect.configure({ timeout: 90000 })

const baseURL = process.env.SMOKE_BASE_URL || 'http://127.0.0.1:3000'
const DB_CONTAINER = process.env.SUPABASE_DB_CONTAINER || 'supabase_db_forge-industrial-safety-2-0'
const ORG = '20000000-0000-4000-8000-000000000100'
const ADMIN = '20000000-0000-4000-8000-000000000001'
const USER = '20000000-0000-4000-8000-000000000002'
const LOCATION = '20000000-0000-4000-8000-000000000300'
const RUN = Date.now().toString().slice(-6)
const TAG = `PW-F4 ${RUN}`
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1'

test.describe.configure({ mode: 'serial' })
test.setTimeout(900000)
test.use({ userAgent: IPHONE, viewport: { width: 390, height: 844 }, hasTouch: true })

const psql = sql =>
  execSync(`docker exec -i ${DB_CONTAINER} psql -U supabase_admin -d postgres -v ON_ERROR_STOP=1 -q -t -A`, { input: sql, stdio: ['pipe', 'pipe', 'pipe'] })
    .toString()
    .trim()

const open = async (page, url) => {
  await page.goto(baseURL + url, { timeout: 240000 })
  await page.waitForLoadState('networkidle')
}

async function login(page, email = 'user@forge2.local') {
  await page.context().clearCookies()
  await page.goto(baseURL + '/auth/login', { timeout: 240000 })
  await page.locator('input[name="email"]').fill(email)
  await page.locator('input[name="password"]').fill('ForgeDev2!')
  await page.getByRole('button', { name: /Sign in to Forge Industrial Safety 2\.0/i }).click()
  await page.waitForURL(url => !url.pathname.startsWith('/auth/login'), { timeout: 240000 })
}

/** Draws a short stroke on the signature pad inside `scope`. */
async function sign(page, scope) {
  const pad = scope.getByTestId('signature-pad')

  await pad.scrollIntoViewIfNeeded()
  const box = await pad.boundingBox()

  await page.mouse.move(box.x + 30, box.y + box.height / 2)
  await page.mouse.down()
  await page.mouse.move(box.x + 90, box.y + 30, { steps: 6 })
  await page.mouse.move(box.x + 160, box.y + box.height - 30, { steps: 6 })
  await page.mouse.move(box.x + 230, box.y + 40, { steps: 6 })
  await page.mouse.up()
}

const state = {}

test.beforeAll(async () => {
  const mePersonnel = psql(`select id from public.forge_personnel where organization_id = '${ORG}' and auth_user_id = '${USER}' and archived_at is null order by created_at limit 1;`)

  if (!mePersonnel) throw new Error('The seeded employee has no personnel record.')
  state.mePersonnel = mePersonnel

  // LOTO: an approved procedure on a new machine.
  state.assetId = psql(`insert into public.forge_assets (organization_id, asset_number, name, location_id, created_by, updated_by)
    values ('${ORG}', 'PWF4-${RUN}', '${TAG} Bagger', '${LOCATION}', '${ADMIN}', '${ADMIN}') returning id;`)
  state.procedureId = psql(`insert into public.forge_loto_procedures (organization_id, procedure_number, asset_id, title, status, revision_number, approved_at, approved_by, created_by, updated_by)
    values ('${ORG}', public.next_forge_loto_number('${ORG}'), '${state.assetId}', '${TAG} Bagger LOTO', 'approved', 1, now(), '${ADMIN}', '${ADMIN}', '${ADMIN}') returning id;`)
  psql(`insert into public.forge_loto_energy_sources (organization_id, procedure_id, energy_type, energy_code, source_name, isolation_location, verification_method, sort_order, created_by, updated_by)
    values ('${ORG}', '${state.procedureId}', 'electrical', 'E1', '480V main disconnect', 'MCC-3 bucket 4', 'Press start; nothing moves', 1, '${ADMIN}', '${ADMIN}');
    insert into public.forge_loto_steps (organization_id, procedure_id, step_type, title, instructions, sort_order, created_by, updated_by) values
      ('${ORG}', '${state.procedureId}', 'isolate', 'Open the disconnect', 'Turn MCC-3 bucket 4 to OFF.', 1, '${ADMIN}', '${ADMIN}'),
      ('${ORG}', '${state.procedureId}', 'lock_tag', 'Apply your lock', 'Lock and tag the disconnect handle.', 2, '${ADMIN}', '${ADMIN}');`)

  // JSA: driven to active through the signed reviews (no lifecycle bypass), then an authorized run with the
  // employee on the crew. A run only starts on an active, site-validated JSA, and only goes active once authorized.
  const flow = createJsaFlow({ ...serviceRestEnv(), organizationId: ORG, actorUserId: ADMIN, source: 'field_f4_spec' })
  const draft = await flow.createDraft({ title: `${TAG} Tank cleaning`, locationId: LOCATION, extra: { jsa_number: `PWF4-${RUN}` } })

  state.jsaId = draft.id
  await flow.seedContent(state.jsaId, { stepTitle: 'Drain the tank', hazard: 'Chemical splash' })
  psql(`update public.forge_jsa_steps set description = 'Open the bottom valve to the sump.' where jsa_id = '${state.jsaId}' and step_number = 1;
    insert into public.forge_jsa_ppe_items (organization_id, jsa_id, label, required, sort_order) values ('${ORG}', '${state.jsaId}', 'Chemical gloves', true, 1);
    insert into public.forge_jsa_permit_requirements (organization_id, jsa_id, permit_type_key, required, verification_requirements, sort_order) values ('${ORG}', '${state.jsaId}', 'confined_space', true, 'Check the posted entry permit', 1);`)
  await flow.driveToActive(state.jsaId)
  state.executionId = psql(`insert into public.forge_jsa_executions (organization_id, jsa_id, execution_number, status, location_id, created_by) values ('${ORG}', '${state.jsaId}', 'PWF4-${RUN}', 'briefing', '${LOCATION}', '${ADMIN}') returning id;`)
  psql(`insert into public.forge_jsa_execution_participants (organization_id, execution_id, personnel_id, user_id, role, requires_acknowledgement) values ('${ORG}', '${state.executionId}', '${mePersonnel}', '${USER}', 'crew', true);
    update public.forge_jsa_executions set authorization_status = 'authorized', authorized_by = '${ADMIN}', authorized_at = now() where id = '${state.executionId}';
    update public.forge_jsa_executions set status = 'active', started_at = now() where id = '${state.executionId}';`)

  // Permit: an active confined space permit; the employee is the entrant.
  state.spaceId = psql(`insert into public.forge_confined_spaces (organization_id, location_id, name, space_code, permit_required, hazards) values ('${ORG}', '${LOCATION}', '${TAG} Tank', 'T-${RUN}', true, '{toxic}') returning id;`)
  state.supervisor = psql(`insert into public.forge_personnel (organization_id, first_name, last_name, location_id) values ('${ORG}', 'PWF4', 'Supervisor ${RUN}', '${LOCATION}') returning id;`)
  state.attendant = psql(`insert into public.forge_personnel (organization_id, first_name, last_name, location_id) values ('${ORG}', 'PWF4', 'Attendant ${RUN}', '${LOCATION}') returning id;`)
  state.permitNumber = psql(`select public.next_forge_permit_number('${ORG}', 'confined_space');`)
  state.permitId = psql(`insert into public.forge_permits (organization_id, permit_number, permit_type, location_id, space_id, title, work_description, valid_from, valid_until, created_by, requested_by)
    values ('${ORG}', '${state.permitNumber}', 'confined_space', '${LOCATION}', '${state.spaceId}', '${TAG} Tank entry', 'Clean the tank floor', now() - interval '1 hour', now() + interval '6 hours', '${ADMIN}', '${ADMIN}') returning id;`)
  psql(`insert into public.forge_permit_people (organization_id, permit_id, role, personnel_id, added_by) values
      ('${ORG}', '${state.permitId}', 'entry_supervisor', '${state.supervisor}', '${ADMIN}'),
      ('${ORG}', '${state.permitId}', 'attendant', '${state.attendant}', '${ADMIN}'),
      ('${ORG}', '${state.permitId}', 'entrant', '${mePersonnel}', '${ADMIN}');
    begin; select set_config('forge.permit_workflow', 'on', true);
    update public.forge_permits set status = 'active', requested_at = now(), approved_at = now(), approved_by = '${ADMIN}', issued_at = now(), issued_by = '${ADMIN}' where id = '${state.permitId}';
    commit;`)
})

test.afterAll(() => {
  const ids = (...values) => values.filter(Boolean).map(id => `'${id}'`).join(',') || 'null'

  psql(`begin;
    set local session_replication_role = replica;
    delete from public.forge_notification_events where resource_id in (${ids(state.permitId, state.executionId, state.jsaId)});
    delete from public.forge_record_acknowledgements where organization_id = '${ORG}' and resource_id in (${ids(state.procedureId, state.jsaId, state.permitId)});
    delete from public.forge_loto_application_locks where application_id in (select id from public.forge_loto_applications where procedure_id = '${state.procedureId}');
    delete from public.forge_loto_applications where procedure_id = '${state.procedureId}';
    delete from public.forge_loto_procedures where id = '${state.procedureId}';
    delete from public.forge_assets where id = '${state.assetId}';
    delete from public.forge_jsa_activity where jsa_id = '${state.jsaId}';
    delete from public.forge_workflow_idempotency_keys where workflow_instance_id in (select id from public.forge_workflow_instances where resource_id = '${state.jsaId}');
    delete from public.forge_workflow_events where resource_id = '${state.jsaId}';
    delete from public.forge_workflow_instances where resource_id = '${state.jsaId}';
    delete from public.forge_jsa_approvals where jsa_id = '${state.jsaId}';
    delete from public.forge_jsa_controls where jsa_id = '${state.jsaId}';
    delete from public.forge_jsa_hazards where jsa_id = '${state.jsaId}';
    delete from public.forge_jsa_revisions where jsa_id = '${state.jsaId}';
    delete from public.forge_jsa_risk_history where jsa_id = '${state.jsaId}';
    delete from public.forge_jsa_execution_participants where execution_id = '${state.executionId}';
    delete from public.forge_jsa_executions where jsa_id = '${state.jsaId}';
    delete from public.forge_jsa_steps where jsa_id = '${state.jsaId}';
    delete from public.forge_jsa_ppe_items where jsa_id = '${state.jsaId}';
    delete from public.forge_jsa_permit_requirements where jsa_id = '${state.jsaId}';
    delete from public.forge_jsas where id = '${state.jsaId}';
    delete from public.forge_permit_entries where permit_id = '${state.permitId}';
    delete from public.forge_permit_gas_tests where permit_id = '${state.permitId}';
    delete from public.forge_permit_people where permit_id = '${state.permitId}';
    delete from public.forge_permit_activity where permit_id = '${state.permitId}';
    delete from public.forge_permit_notice_log where permit_id = '${state.permitId}';
    delete from public.forge_permits where id = '${state.permitId}';
    delete from public.forge_confined_spaces where id = '${state.spaceId}';
    delete from public.forge_personnel where id in (${ids(state.supervisor, state.attendant)});
    commit;`)
})

test('LOTO: the employee finds the machine, reads the steps and signs the procedure', async ({ page }) => {
  await login(page)
  await open(page, '/field')
  await page.locator('[data-field-action="loto"]').click()
  await page.waitForURL(url => url.pathname === '/field/loto')

  await page.getByLabel('Search machines and procedures').fill(`${TAG} Bagger`)
  await page.getByRole('button', { name: 'Search' }).click()
  await page.waitForURL(url => url.searchParams.get('q') === `${TAG} Bagger`)

  const row = page.locator('[data-field-procedure]').filter({ hasText: `${TAG} Bagger` })

  await expect(row).toHaveCount(1)
  await row.click()
  await page.waitForURL(url => url.pathname === `/field/loto/${state.procedureId}`, { timeout: 240000 })
  await expect(page.getByRole('heading', { level: 1, name: `${TAG} Bagger` })).toBeVisible()
  await expect(page.locator('[data-field-energy="E1"]')).toContainText('MCC-3 bucket 4')
  await expect(page.locator('[data-field-step]')).toHaveCount(2)
  await expect(page.locator('[data-field-step="1"]')).toContainText('Open the disconnect')
  await expect(page.getByTestId('field-loto-start')).toHaveCount(0)

  const block = page.locator('[data-field-sign="loto"]')

  await expect(block.getByRole('button', { name: 'Sign' })).toBeDisabled()
  await sign(page, block)
  await block.getByRole('button', { name: 'Sign' }).click()
  // The page refresh after signing can replace the confirmation with the signed panel before it is seen.
  await expect(page.getByTestId('field-signed').or(page.getByTestId('field-loto-signed')).first()).toBeVisible()
  await page.reload()
  await expect(page.getByTestId('field-loto-signed')).toContainText('You signed Rev 1')
  await expect(page.getByTestId('field-loto-signed').getByRole('img', { name: 'Your signature' })).toBeVisible()
})

test('LOTO: admin starts a lockout on the phone and runs it to return to service', async ({ page }) => {
  await login(page, 'admin@forge2.local')
  await open(page, `/field/loto/${state.procedureId}`)
  await page.getByTestId('field-loto-start').click()
  await page.getByPlaceholder('e.g. Replace drive belt on conveyor C-3').fill('Clear a jam in the bagger')
  await page.getByPlaceholder('Name').first().fill('Pat Mechanic')
  await page.getByPlaceholder('Lock / tag #').first().fill('L-' + RUN)
  await page.getByText('Affected employees have been told').click()
  await page.getByText('Require a try-start').click()
  await page.getByRole('button', { name: 'Issue Lockout' }).click()
  await page.waitForURL(url => url.pathname.startsWith('/field/loto/lockouts/'), { timeout: 120000 })
  await expect(page.locator('[data-field-lockout-page]')).toBeVisible()
  await expect(page.locator('[data-field-tab]')).toHaveCount(5)

  const lockoutStatus = () => psql(`select status from public.forge_loto_applications where procedure_id = '${state.procedureId}' order by started_at desc limit 1;`)

  for (const label of ['Open the disconnect', 'Apply your lock']) {
    await page.locator('label').filter({ hasText: label }).locator('input[type="checkbox"]').check()
  }

  await page.locator('label').filter({ hasText: 'Zero energy confirmed' }).locator('input[type="checkbox"]').check()
  await page.getByRole('button', { name: 'Verify', exact: true }).click()
  await expect.poll(lockoutStatus, { timeout: 60000 }).toBe('verified')
  await expect(page.getByText('Return to Service', { exact: true }).first()).toBeVisible({ timeout: 60000 })

  await page.getByRole('button', { name: 'Remove', exact: true }).click()
  await page.getByPlaceholder(/Required when removing someone else/).fill('Holder present; job done')
  await page.getByRole('button', { name: 'Remove lock' }).click()
  await expect(page.getByText('Note: Holder present; job done')).toBeVisible({ timeout: 60000 })

  for (const box of await page.locator('label').filter({ has: page.locator('input[type="checkbox"]') }).locator('input[type="checkbox"]').all()) {
    if (!(await box.isChecked()) && (await box.isEnabled())) await box.check()
  }

  await page.getByRole('button', { name: 'Return to Service' }).click()
  await expect.poll(lockoutStatus, { timeout: 60000 }).toBe('completed')
})

test('JSA: the employee signs the run they are on, then stops the work', async ({ page }) => {
  await login(page)
  await open(page, '/field/jsa')

  const run = page.locator(`[data-field-jsa-run="PWF4-${RUN}"]`)

  await expect(run).toContainText('Sign')
  await run.click()
  await page.waitForURL(url => url.pathname === `/field/jsa/${state.executionId}`, { timeout: 240000 })
  await expect(page.getByRole('heading', { level: 1, name: `${TAG} Tank cleaning` })).toBeVisible()
  await expect(page.locator('[data-field-jsa-step="1"]')).toContainText('Drain the tank')
  await expect(page.getByText('Chemical gloves')).toBeVisible()
  await expect(page.getByTestId('field-jsa-revision')).toContainText(/Revision 00 · Active.* · Effective \d{4}-\d{2}-\d{2}/)
  await expect(page.locator('section[aria-labelledby="field-jsa-permits"]')).toContainText('Check the posted entry permit')
  await expect(page.locator('section[aria-labelledby="field-jsa-stop"]')).toContainText('Guarding missing or energy not isolated')
  await expect(page.locator('section[aria-labelledby="field-jsa-emergency"]')).toContainText('call the emergency coordinator')

  const block = page.locator('[data-field-sign="jsa"]')

  await sign(page, block)
  await block.getByRole('button', { name: 'Sign' }).click()
  // The page refresh after signing can replace the confirmation with the signed panel before it is seen.
  await expect(page.getByTestId('field-signed').or(page.getByTestId('field-jsa-signed')).first()).toBeVisible()
  await page.reload()
  await expect(page.getByTestId('field-jsa-signed')).toBeVisible()
  await expect(page.getByText(/1 of 1 signed/)).toBeVisible()

  // My Work no longer lists the sign-off.
  await open(page, '/field/work')
  await expect(page.getByText(`${TAG} Tank cleaning`)).toHaveCount(0)

  await open(page, `/field/jsa/${state.executionId}`)
  await page.getByTestId('field-stop-work').click()
  await page.getByLabel('Why is the work being stopped?').fill('Strong solvent smell at the hatch')
  await page.getByRole('button', { name: 'Stop the work now' }).click()
  await expect(page.getByTestId('field-jsa-stopped')).toContainText('Strong solvent smell at the hatch')
  expect(psql(`select status || '|' || stop_reason from public.forge_jsa_executions where id = '${state.executionId}';`)).toBe('stopped|Strong solvent smell at the hatch')
})

test('Permits: the entrant signs; admin tests the air, signs them in, and a failing test suspends the permit', async ({ page }) => {
  await login(page)
  await open(page, '/field/permits')

  const listed = page.locator(`[data-field-permit="${state.permitNumber}"]`)

  await expect(listed).toContainText('You: Entrant')
  await listed.click()
  await page.waitForURL(url => url.pathname === `/field/permits/${state.permitId}`, { timeout: 240000 })
  await expect(page.locator(`[data-field-permit-page="${state.permitNumber}"]`)).toBeVisible()
  await expect(page.getByTestId('field-gas-test')).toHaveCount(0)
  await expect(page.getByTestId('field-stop-work')).toBeVisible()

  const block = page.locator('[data-field-sign="permit"]')

  await sign(page, block)
  await block.getByRole('button', { name: 'Sign' }).click()
  // The page refresh after signing can replace the confirmation with the signed panel before it is seen.
  await expect(page.getByTestId('field-signed').or(page.getByTestId('field-permit-signed')).first()).toBeVisible()
  await page.reload()
  await expect(page.getByTestId('field-permit-signed')).toBeVisible()

  await login(page, 'admin@forge2.local')
  await open(page, `/field/permits/${state.permitId}`)

  const gas = page.getByTestId('field-gas-test')
  const fillGas = async (o2, lel, h2s, co) => {
    await gas.locator('input[name="gas-o2"]').fill(o2)
    await gas.locator('input[name="gas-lel"]').fill(lel)
    await gas.locator('input[name="gas-h2s"]').fill(h2s)
    await gas.locator('input[name="gas-co"]').fill(co)
    await gas.getByRole('button', { name: 'Record gas test' }).click()
  }

  await fillGas('20.9', '0', '0', '0')
  await expect(gas.getByTestId('field-permit-outcome')).toContainText('Gas test passed')

  const entry = page.getByTestId('field-entry-log')

  await entry.getByRole('button', { name: 'Sign in' }).click()
  await expect(entry.getByTestId('field-permit-outcome')).toContainText('signed in to the space')
  await expect(entry.getByText(/Inside since/)).toBeVisible()

  await fillGas('18.0', '0', '0', '0')
  await expect(page.getByTestId('field-permit-outcome').first()).toContainText('Get everyone out of the space')
  await expect(page.getByTestId('field-permit-suspended')).toBeVisible()
  await expect(page.getByTestId('field-permit-status')).toHaveText('Suspended')

  await page.getByTestId('field-entry-log').getByRole('button', { name: 'Sign out' }).click()
  await expect(page.getByTestId('field-entry-log').getByTestId('field-permit-outcome')).toContainText('signed out of the space')

  await open(page, `/permits/confined-space/${state.permitId}/print`)
  await expect(page.locator('[data-permit-field-qr]')).toHaveAttribute('data-permit-field-qr', new RegExp(`/field/permits/${state.permitId}$`))
})

test('on a tablet the Field tabs are a rail and the LOTO list still works', async ({ page }) => {
  await page.setViewportSize({ width: 820, height: 1180 })
  await login(page)
  await open(page, '/field/loto')

  const nav = page.getByRole('navigation', { name: 'Field app' })
  const box = await nav.boundingBox()

  expect(box.height).toBeGreaterThan(box.width)
  await expect(page.getByRole('heading', { level: 1, name: 'Lockout / Tagout' })).toBeVisible()
})
