/**
 * A record's workflow instance is created by the first page render that finds none (ensureWorkflowInstance).
 * Next.js memoizes identical GET fetches within a render, so a memoized "no instance" used to be served:
 *  - to the re-read after a concurrent load inserted the instance first: a duplicate-key 500;
 *  - to getAllowedTransitions in the render that created it: no workflow actions until a reload.
 * Several simultaneous first loads of a new draft JSA must all render, all offer Submit, and leave one instance.
 *
 * Needs a local stack: NEXT_PUBLIC_SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY (or API_URL / SERVICE_ROLE_KEY).
 */
const fs = require('fs')
const path = require('path')
const { test, expect } = require('@playwright/test')
const { baseURL, login } = require('./nx02h-playwright-helpers.cjs')

const ORG_A = '20000000-0000-4000-8000-000000000100'
const USER_A = '20000000-0000-4000-8000-000000000001'
const LOADS = 6
const ROUNDS = 3

const env = {}
const envPath = path.join(__dirname, '..', '.env.local')
for (const line of fs.existsSync(envPath) ? fs.readFileSync(envPath, 'utf8').split(/\r?\n/) : []) {
  const m = line.match(/^([A-Z0-9_]+)=(.*)$/)
  if (m) env[m[1]] = m[2]
}
const apiUrl = process.env.API_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || env.NEXT_PUBLIC_SUPABASE_URL
const serviceKey = process.env.SERVICE_ROLE_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || env.SUPABASE_SERVICE_ROLE_KEY

async function rest(method, urlPath, body) {
  const res = await fetch(apiUrl + urlPath, {
    method,
    headers: {
      apikey: serviceKey,
      Authorization: 'Bearer ' + serviceKey,
      'Content-Type': 'application/json',
      Prefer: 'return=representation'
    },
    body: body ? JSON.stringify(body) : undefined
  })
  const data = await res.json().catch(() => null)
  expect(res.ok, method + ' ' + urlPath + ' ' + JSON.stringify(data)).toBeTruthy()
  return data
}

test('simultaneous first loads of a new JSA: no 500, workflow actions on every load, one instance', async ({ page }) => {
  test.setTimeout(180000)
  await login(page, 'admin@forge2.local')

  for (let round = 0; round < ROUNDS; round++) {
    // Inserted directly so no workflow instance exists until a page render creates it.
    const [jsa] = await rest('POST', '/rest/v1/forge_jsas', {
      organization_id: ORG_A,
      jsa_number: 'JSA-WF-FIRST-LOAD-' + Date.now() + '-' + round,
      title: 'Workflow first load ' + round,
      status: 'draft',
      version: 1,
      created_by: USER_A,
      updated_by: USER_A
    })

    const loads = await Promise.all(
      Array.from({ length: LOADS }, () =>
        page.request.get(baseURL + '/jsas/' + jsa.id).then(async response => ({
          status: response.status(),
          submit: (await response.text()).includes('jsa-transition-submit')
        }))
      )
    )

    expect(loads.map(load => load.status), 'round ' + round + ' statuses').toEqual(Array(LOADS).fill(200))
    expect(loads.map(load => load.submit), 'round ' + round + ' Submit offered on every load').toEqual(Array(LOADS).fill(true))

    const instances = await rest('GET', '/rest/v1/forge_workflow_instances?resource_type=eq.jsa&resource_id=eq.' + jsa.id + '&select=id')
    expect(instances.length, 'one workflow instance').toBe(1)

    await rest('DELETE', '/rest/v1/forge_workflow_events?resource_type=eq.jsa&resource_id=eq.' + jsa.id)
    await rest('DELETE', '/rest/v1/forge_workflow_instances?resource_type=eq.jsa&resource_id=eq.' + jsa.id)
    await rest('DELETE', '/rest/v1/forge_jsas?id=eq.' + jsa.id)
  }
})
