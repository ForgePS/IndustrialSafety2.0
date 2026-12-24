/**
 * New Course page: study materials and test questions are saved with the course, and a failed upload can be
 * retried without making a second course.
 *
 * Run: pnpm exec playwright test apps/web/tests/training-course-create-content.spec.cjs --reporter=line --workers=1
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
const PDF = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n')

test.describe.configure({ mode: 'serial' })
test.setTimeout(300000)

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
const post = async (table, body) => (await rest('/rest/v1/' + table, { method: 'POST', body }))[0]

async function login(page, email) {
  await page.goto(baseURL + '/auth/login')
  await page.locator('input[name="email"]').fill(email)
  await page.locator('input[name="password"]').fill('ForgeDev2!')
  await page.getByRole('button', { name: /Sign in to Forge Industrial Safety 2\.0/i }).click()
  await page.waitForURL(url => !url.pathname.startsWith('/auth/login'), { timeout: 30000 })
}

const open = async (page, url) => {
  await page.goto(url.startsWith('http') ? url : baseURL + url)
  await page.waitForLoadState('networkidle')
}

const poll = (fn, message) => expect.poll(fn, { message, timeout: 30000 })

const TITLES = [`Create Full ${RUN}`, `Create Retry ${RUN}`, `Create Plain ${RUN}`]
const courses = title => rest(`/rest/v1/forge_training_courses?organization_id=eq.${ORG}&title=eq.${encodeURIComponent(title)}&select=id`)
const versionsOf = id => rest(`/rest/v1/forge_training_course_versions?course_id=eq.${id}&select=id,status,forge_training_sections(title,material_id),forge_training_questions(stem,choices,correct_index)`)
const pdf = name => ({ name, mimeType: 'application/pdf', buffer: PDF })

test.afterAll(async () => {
  for (const title of TITLES) {
    for (const { id } of await courses(title)) {
      const files = await rest(`/rest/v1/forge_training_materials?course_id=eq.${id}&select=storage_path`)
      if (files.length) await rest('/storage/v1/object/forge-training', { method: 'DELETE', body: { prefixes: files.map(file => file.storage_path) } }).catch(() => {})
      await rest(`/rest/v1/forge_training_courses?id=eq.${id}`, { method: 'DELETE' })
    }
  }
})

const start = async (page, title) => {
  await login(page, 'admin@forge2.local')
  await open(page, '/training/courses/create')
  // Clicks before React attaches to the page do nothing, and the dev server can be slow to get there.
  await page.waitForFunction(() => {
    const button = [...document.querySelectorAll('button')].find(item => item.textContent === 'Save Course')
    return button && Object.keys(button).some(key => key.startsWith('__reactProps'))
  })
  await page.getByPlaceholder('Enter course title').fill(title)
}

test('a course is saved with its materials, typed questions and imported questions', async ({ page }) => {
  await start(page, TITLES[0])
  const materials = page.getByTestId('starter-materials')
  await materials.getByLabel('Study material files').setInputFiles([pdf('guide.pdf'), { name: 'old.ppt', mimeType: 'application/vnd.ms-powerpoint', buffer: PDF }])
  await expect(materials.getByLabel('Title for guide.pdf')).toHaveValue('guide')
  await expect(materials.getByLabel('Title for old.ppt')).toHaveCount(0)
  await materials.getByLabel('Title for guide.pdf').fill('Lockout guide')

  const panel = page.getByTestId('starter-questions')
  await panel.getByRole('button', { name: 'Add Question' }).click()
  const first = panel.locator('[data-starter-question="1"]')
  await first.getByLabel('Question 1').fill('Who removes the lock?')
  await page.getByRole('button', { name: 'Save Course' }).click()
  await expect(page.getByText('Question 1: enter at least 2 answers.')).toBeVisible()
  expect(await courses(TITLES[0])).toHaveLength(0)

  // Answer A is left blank, so the saved correct answer must move with it.
  await first.getByLabel('Answer B', { exact: true }).fill('Anyone')
  await first.getByLabel('Answer C', { exact: true }).fill('The person who placed it')
  await first.getByLabel('Answer C is correct').check()
  await panel.getByRole('button', { name: 'Paste Questions' }).click()
  await panel.getByLabel('Questions to import').fill('1. Is power off enough?\nA) Yes\nB) No\nAnswer: B')
  await panel.getByRole('button', { name: 'Read Questions' }).click()
  await expect(panel.locator('[data-starter-question="2"]').getByLabel('Question 2')).toHaveValue('Is power off enough?')
  if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT, fullPage: true })

  await page.getByRole('button', { name: 'Save Course' }).click()
  await page.waitForURL(/\/training\/courses\/[0-9a-f-]+\/content$/)
  await expect(page.getByTestId('training-questions')).toContainText('Who removes the lock?')
  await expect(page.getByTestId('training-sections')).toContainText('Lockout guide')

  const [course] = await courses(TITLES[0])
  const [version] = await versionsOf(course.id)
  expect(version.status).toBe('draft')
  expect(version.forge_training_sections).toHaveLength(1)
  expect(version.forge_training_sections[0].material_id).toBeTruthy()
  expect(version.forge_training_questions).toEqual(expect.arrayContaining([
    { stem: 'Who removes the lock?', choices: ['Anyone', 'The person who placed it'], correct_index: 1 },
    { stem: 'Is power off enough?', choices: ['Yes', 'No'], correct_index: 1 }
  ]))
})

test('saving again after a failed upload finishes the same course', async ({ page }) => {
  await start(page, TITLES[1])
  await page.getByLabel('Study material files').setInputFiles([pdf('one.pdf'), pdf('two.pdf')])
  let uploads = 0
  await page.route('**/api/training/materials', route => (++uploads === 2 ? route.fulfill({ status: 500, json: { error: 'Unable to upload the file.' } }) : route.continue()))
  await page.getByRole('button', { name: 'Save Course' }).click()
  await expect(page.getByText(/two\.pdf: Unable to upload/)).toBeVisible()
  await expect(page.getByTestId('starter-materials').getByText('Uploaded', { exact: true })).toHaveCount(1)
  await page.getByRole('button', { name: 'Save Course' }).click()
  await page.waitForURL(/\/content$/)

  const saved = await courses(TITLES[1])
  expect(saved).toHaveLength(1)
  expect(uploads).toBe(3)
  expect(await rest(`/rest/v1/forge_training_materials?course_id=eq.${saved[0].id}&select=id`)).toHaveLength(2)
  const [version] = await versionsOf(saved[0].id)
  expect(version.forge_training_sections.map(section => section.title).sort()).toEqual(['one', 'two'])
})

test('a course without content still opens its own page', async ({ page }) => {
  await start(page, TITLES[2])
  await page.getByRole('button', { name: 'Save Course' }).click()
  await page.waitForURL(/\/training\/courses\/[0-9a-f-]{36}$/)
  await expect(page.getByRole('link', { name: 'Content & Quiz' })).toBeVisible()
  const [course] = await courses(TITLES[2])
  expect(await versionsOf(course.id)).toHaveLength(0)
})
