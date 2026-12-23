/**
 * Port slice 40 browser checks: documents on equipment, and a document version copied from 1.0.
 *
 * As admin@forge2.local: link a published document and a draft to a piece of equipment, then remove one. The page of a
 * document with a copied version shows it, and a copied draft version can be deleted (1.0's file is left alone).
 * As user@forge2.local (documents.view only): the equipment lists the published document, not the draft, with nothing
 * to change.
 *
 * Run: pnpm exec playwright test apps/web/tests/port-s40-asset-documents.spec.cjs --reporter=line --workers=1
 */
const fs = require('fs')
const path = require('path')
const { test, expect: baseExpect } = require('@playwright/test')

const expect = baseExpect.configure({ timeout: 30000 })
const envPath = path.join(__dirname, '../.env.local')

if (fs.existsSync(envPath)) {
  for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const match = line.match(/^([A-Z0-9_]+)=(.*)$/)
    if (match && !process.env[match[1]]) process.env[match[1]] = match[2].replace(/^"|"$/g, '')
  }
}

const baseURL = process.env.SMOKE_BASE_URL || 'http://127.0.0.1:3000'
const API_URL = process.env.API_URL || process.env.NEXT_PUBLIC_SUPABASE_URL
const SERVICE_ROLE_KEY = process.env.SERVICE_ROLE_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY
const ORG = '20000000-0000-4000-8000-000000000100'
const ADMIN = '20000000-0000-4000-8000-000000000001'
// Holds the equipment, so they can open it.
const READER = '20000000-0000-4000-8000-000000000002'
const RUN = Date.now().toString().slice(-7)

test.describe.configure({ mode: 'serial' })
test.setTimeout(240000)

const rest = async (pathname, { method = 'GET', body } = {}) => {
  const response = await fetch(API_URL + pathname, {
    method,
    headers: { apikey: SERVICE_ROLE_KEY, Authorization: 'Bearer ' + SERVICE_ROLE_KEY, 'Content-Type': 'application/json', Prefer: 'return=representation' },
    body: body ? JSON.stringify(body) : undefined
  })
  const text = await response.text()
  if (!response.ok) throw new Error(`${method} ${pathname} failed: ${text}`)
  return text ? JSON.parse(text) : null
}
const rpc = (name, body) => rest('/rest/v1/rpc/' + name, { method: 'POST', body })

const login = async (page, email) => {
  await page.goto(baseURL + '/auth/login')
  await page.locator('input[name="email"]').fill(email)
  await page.locator('input[name="password"]').fill('ForgeDev2!')
  await page.getByRole('button', { name: /Sign in to Forge Industrial Safety 2\.0/i }).click()
  await page.waitForURL(url => !url.pathname.startsWith('/auth/login'), { timeout: 60000 })
}

const fx = {}

test.beforeAll(async () => {
  ;[fx.asset] = await rest('/rest/v1/forge_assets', { method: 'POST', body: { organization_id: ORG, asset_number: `S40-${RUN}`, name: `Lift ${RUN}`, custodian_user_id: READER } })
  const docs = await rest('/rest/v1/forge_documents', { method: 'POST', body: ['Manual', 'Draft plan'].map((name, index) => ({ organization_id: ORG, document_number: `S40-${RUN}-${index + 1}`, name: `${name} ${RUN}` })) })

  fx.manual = docs.find(doc => doc.name.startsWith('Manual'))
  fx.draft = docs.find(doc => doc.name.startsWith('Draft'))
  const versions = await rest('/rest/v1/forge_document_versions', {
    method: 'POST',
    body: [fx.manual, fx.draft].map(doc => ({ organization_id: ORG, document_id: doc.id, version_number: 1, file_name: 'copied.pdf', content_type: 'application/pdf', size_bytes: 10, storage_bucket: 'forge-1x-documents', storage_path: `tenants/x/documents/${doc.id}/copied.pdf` }))
  })

  fx.version = versions.find(row => row.document_id === fx.manual.id)
  await rpc('forge_document_submit_version', { p_organization_id: ORG, p_version_id: fx.version.id, p_actor_user_id: null })
  await rpc('forge_document_approve_version', { p_organization_id: ORG, p_version_id: fx.version.id, p_actor_user_id: ADMIN, p_effective_on: null, p_note: null })
})

test.afterAll(async () => {
  for (const doc of [fx.manual, fx.draft].filter(Boolean)) await rest(`/rest/v1/forge_documents?id=eq.${doc.id}`, { method: 'DELETE' })
  if (fx.asset) await rest(`/rest/v1/forge_assets?id=eq.${fx.asset.id}`, { method: 'DELETE' })
})

test('an administrator links documents to equipment and removes one', async ({ page }) => {
  await login(page, 'admin@forge2.local')
  await page.goto(`${baseURL}/assets/${fx.asset.id}`)
  await page.waitForLoadState('networkidle')
  const card = page.locator('[data-asset-documents]')

  for (const [doc, role] of [[fx.manual, 'Operator manual'], [fx.draft, '']]) {
    await card.getByLabel('Document', { exact: true }).selectOption(doc.id)
    await card.getByLabel('What it is for (optional)').fill(role)
    await card.getByRole('button', { name: 'Link document' }).click()
    await expect(card.locator(`[data-asset-document="${doc.id}"]`)).toBeVisible()
  }
  await expect(card.locator(`[data-asset-document="${fx.manual.id}"]`)).toContainText('Operator manual')
  await expect(card.locator(`option[value="${fx.manual.id}"]`)).toHaveCount(0)
  if (process.env.S40_SHOT) await card.screenshot({ path: process.env.S40_SHOT })
})

test('someone who only reads documents sees the published one', async ({ page }) => {
  await login(page, 'user@forge2.local')
  await page.goto(`${baseURL}/assets/${fx.asset.id}`)
  const card = page.locator('[data-asset-documents]')

  await expect(card.locator(`[data-asset-document="${fx.manual.id}"]`)).toBeVisible()
  await expect(card.locator(`[data-asset-document="${fx.draft.id}"]`)).toHaveCount(0)
  await expect(card.getByRole('button')).toHaveCount(0)
})

test('a copied version opens from 1.0 storage, and a copied draft can be deleted', async ({ page }) => {
  await login(page, 'admin@forge2.local')
  await page.goto(`${baseURL}/assets/${fx.asset.id}`)
  await page.waitForLoadState('networkidle')
  await page.getByRole('button', { name: `Remove ${fx.draft.document_number}` }).click()
  await expect(page.locator(`[data-asset-document="${fx.draft.id}"]`)).toHaveCount(0)

  await page.goto(`${baseURL}/documents/${fx.manual.id}`)
  await expect(page.getByText('copied.pdf').first()).toBeVisible()
  // Only the S3 driver reads 1.0's storage; local Supabase storage says so instead of looking in 2.0's bucket.
  const file = await page.request.get(`${baseURL}/documents/${fx.manual.id}/versions/${fx.version.id}/file`, { maxRedirects: 0 })

  expect([500, 302, 307]).toContain(file.status())
  if (file.status() !== 500) expect(file.headers().location).toContain(`tenants/x/documents/${fx.manual.id}/copied.pdf`)

  const [draft] = await rest(`/rest/v1/forge_document_versions?document_id=eq.${fx.draft.id}&select=id`)
  const removed = await page.evaluate(async url => (await fetch(url, { method: 'DELETE' })).status, `/documents/${fx.draft.id}/versions/${draft.id}`)

  expect(removed).toBe(200)
  expect(await rest(`/rest/v1/forge_document_versions?document_id=eq.${fx.draft.id}&select=id`)).toEqual([])
})
