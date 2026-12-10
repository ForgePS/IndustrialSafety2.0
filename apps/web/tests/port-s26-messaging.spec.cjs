/**
 * Port slice 26 browser checks: Messaging, in a throwaway company with its own users (see port-s26-shared.cjs).
 *
 * - Alice and Bob chat in two browsers: live updates, a reply, a removal already on screen, read by, and the header badge.
 * - A third member and the company's owner get a 404 from the page, the poll, uploads and downloads.
 * - Files: upload, download, a mislabeled file, an unsent file, a removed message's file, and files turned off.
 * - Failed sends are retried with the same key. Groups: owner rules, and an open page that stops when access is lost.
 * - Announcements: a group, a template, compose, preview, send, read and acknowledge, counts, CSV and scheduling; a
 *   location-scoped sender's limits. Preferences, text consent by the person and by an administrator, and settings.
 * - An emergency drill alert texts an employee without an account, then its all-clear.
 * - No sideways scrolling at 390 px.
 *
 * Every send is checked first: capture folders set, no provider settings, and nobody else's texts waiting.
 *
 * Run from apps/web: SMOKE_BASE_URL=http://localhost:3000 npx playwright test tests/port-s26-messaging.spec.cjs --reporter=line --workers=1
 */
const { test, expect: baseExpect } = require('@playwright/test')

const s26 = require('./port-s26-shared.cjs')

const { BASE, PASSWORD, RUN, addMember, addPerson, asMember, call, capturedTexts, cleanUp, newCompany, newPhone, newUser, ok, psql, requireCapture, requireQuietQueues, rows, rpc, until } = s26
const expect = baseExpect.configure({ timeout: 30000 })
const TAG = `PW-S26 ${RUN}`
const t = { pages: {} }

test.describe.configure({ mode: 'serial' })
test.setTimeout(900000)

const open = async (page, url) => {
  const response = await page.goto(BASE + url, { timeout: 240000 })

  await page.waitForLoadState('load')

  return response
}

/** Each person has one browser context for the whole run. */
const pageFor = async (browser, user) => {
  if (t.pages[user.id]) return t.pages[user.id]
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } })
  const page = await context.newPage()

  page.on('dialog', dialog => dialog.accept())
  await page.goto(BASE + '/auth/login', { timeout: 240000 })
  await page.waitForLoadState('networkidle')
  await page.locator('input[name="email"]').fill(user.email)
  await page.locator('input[name="password"]').fill(PASSWORD)
  await page.getByRole('button', { name: /Sign in to Forge Industrial Safety 2\.0/i }).click()
  await page.waitForURL(url => !url.pathname.startsWith('/auth/login'), { timeout: 240000 })
  t.pages[user.id] = page

  return page
}

/** Fills the box and sends. The box can be filled before the page is ready for it, so check it stuck. */
const say = async (page, text) => {
  const box = page.locator('[data-thread-composer] textarea')

  await expect(async () => {
    await box.fill(text)
    await expect(page.locator('[data-send-message]')).toBeEnabled({ timeout: 1000 })
  }).toPass()
  await page.locator('[data-send-message]').click()
  await expect(page.locator('[data-message-body]', { hasText: text })).toBeVisible()
}

/** Clicks until the dialog opens: the first click can come before the page is ready for it. */
const openDialog = async (button, dialog) =>
  expect(async () => {
    if (!(await dialog.isVisible())) await button.click()
    await expect(dialog).toBeVisible({ timeout: 2000 })
  }).toPass({ timeout: 60000 })

const messageWith = (page, text) => page.locator('[data-message]').filter({ has: page.locator('[data-message-body]', { hasText: text }) })

const pick = async (scope, name) => {
  await scope.locator('[data-people-picker] input').fill(name)
  await scope.locator(`[data-pick-person="${name}"]`).click()
  await expect(scope.locator(`[data-picked-person="${name}"]`)).toBeVisible()
}

/** The statuses a person gets from a conversation's page, poll and upload route, and from a file. */
const statuses = async (page, threadId, fileId) => {
  const { request } = page.context()

  return Promise.all([
    request.get(`${BASE}/messaging/t/${threadId}`).then(response => response.status()),
    request.get(`${BASE}/messaging/t/${threadId}/messages?after=0&from=0`).then(response => response.status()),
    request
      .post(`${BASE}/messaging/t/${threadId}/files`, { multipart: { file: { name: 'x.txt', mimeType: 'text/plain', buffer: Buffer.from('x') } } })
      .then(response => response.status()),
    request.get(`${BASE}/messaging/files/${fileId}`, { maxRedirects: 0 }).then(response => response.status())
  ])
}

const upload = (page, threadId, name, buffer) =>
  page.context().request.post(`${BASE}/messaging/t/${threadId}/files`, { multipart: { file: { name, mimeType: 'text/plain', buffer } } })

const announcementByTitle = async title => (await rows(`forge_msg_announcements?organization_id=eq.${t.org.id}&title=eq.${encodeURIComponent(title)}&select=*`))[0]

const guardSends = () => {
  requireCapture()
  requireQuietQueues()
}

test.beforeAll(async () => {
  guardSends()
  t.owner = await newUser(`Olive Owner ${RUN}`)
  t.org = await newCompany(TAG, t.owner)
  await addMember(t.org, t.owner, { role: 'company-owner' })
  t.alice = await asMember(t.org, 'Alice', { role: 'employee' })
  t.bob = await asMember(t.org, 'Bob', { role: 'employee' })
  t.dana = await asMember(t.org, 'Dana', { role: 'employee' })
  t.sam = await asMember(t.org, 'Sam', { role: 'supervisor', locations: [t.org.north] })
  t.aliceRecord = await addPerson(t.org, 'Alice', { user: t.alice, phone: newPhone(), location: t.org.north, jobTitle: 'Press operator' })
  await addPerson(t.org, 'Bob', { user: t.bob, location: t.org.south })

  // No account: reached only by text.
  t.worker = await addPerson(t.org, 'Walt', { phone: newPhone(), location: t.org.south })
})

test.afterAll(async () => {
  for (const page of Object.values(t.pages)) await page.context().close().catch(() => {})
  const left = await cleanUp()

  console.log('Left over: ' + (left.length ? left.join('; ') : 'nothing'))
  baseExpect(left).toEqual([])
})

test('two people chat live, with a reply, a removal and an unread badge', async ({ browser }) => {
  const alice = await pageFor(browser, t.alice)
  const bob = await pageFor(browser, t.bob)

  await open(alice, '/messaging')
  const dialog = alice.locator('[data-new-conversation-dialog]')

  await openDialog(alice.locator('[data-new-conversation]'), dialog)
  await dialog.locator('[data-people-picker] input').fill(t.bob.name)
  await expect(dialog.locator(`[data-pick-person="${t.bob.name}"]`)).toContainText(`South ${RUN}`)
  await dialog.locator(`[data-pick-person="${t.bob.name}"]`).click()
  await dialog.locator('[data-start-conversation]').click()
  await alice.waitForURL(/\/messaging\/t\//, { timeout: 240000 })
  t.direct = alice.url().split('/').pop()
  await expect(alice.locator('[data-thread-title]')).toHaveText(t.bob.name)
  await say(alice, `Hello Bob ${RUN} https://example.com/page.`)
  const link = alice.locator('[data-message-body] a')

  await expect(link).toHaveAttribute('href', 'https://example.com/page')
  await expect(link).toHaveAttribute('rel', 'noopener noreferrer nofollow')
  await say(alice, '<img src=x onerror=alert(1)>')
  await expect(alice.locator('[data-message-body] img')).toHaveCount(0)

  // Bob's badge and one notice, without the text.
  await open(bob, '/messaging')
  await expect(bob.locator('[data-messages-icon]').first()).toHaveAttribute('data-messages-icon', '2')
  await expect(bob.locator(`[data-thread="${t.alice.name}"]`)).toHaveAttribute('data-thread-unread', '2')
  const notice = await until(async () => (await rows(`forge_notification_deliveries?recipient_user_id=eq.${t.bob.id}&link_path=eq./messaging/t/${t.direct}&select=*`))[0], "Bob's notice")

  expect(notice.title).toBe('New message from ' + t.alice.name)
  expect(JSON.stringify(notice)).not.toContain('Hello Bob')

  await bob.locator(`[data-thread="${t.alice.name}"]`).click()
  await expect(bob.locator('[data-message-body]').first()).toContainText('Hello Bob')
  await expect(bob.locator('[data-messages-icon]').first()).toHaveAttribute('data-messages-icon', '0')
  await expect(alice.locator('[data-read-by]')).toContainText(t.bob.name)
  await until(async () => (await rows(`forge_notification_deliveries?id=eq.${notice.id}&select=read_at`))[0].read_at, 'the notice to be read')

  // Both pages stay open from here: everything below arrives through the poll.
  await say(bob, `Live from Bob ${RUN}`)
  await expect(alice.locator('[data-message-body]', { hasText: `Live from Bob ${RUN}` })).toBeVisible()
  await messageWith(alice, `Live from Bob ${RUN}`).locator('[data-message-action="reply"]').click()
  await expect(alice.locator('[data-replying-to]')).toContainText('Live from Bob')
  await say(alice, `Replying ${RUN}`)
  await expect(messageWith(bob, `Replying ${RUN}`).locator('[data-message-reply]')).toContainText('Live from Bob')

  await messageWith(bob, `Live from Bob ${RUN}`).locator('[data-message-action="remove"]').click()
  await expect(alice.locator('[data-message-removed]')).toHaveCount(1)
  await expect(messageWith(alice, `Replying ${RUN}`).locator('[data-message-reply]')).toContainText('Message removed')
  await expect(alice.locator('[data-thread-panel]')).not.toContainText('Live from Bob')
  const response = await alice.context().request.get(`${BASE}/messaging/t/${t.direct}/messages`)

  expect(await response.text()).not.toContain('Live from Bob')
})

test('earlier messages load, search finds a conversation, and a hidden tab reads nothing', async ({ browser }) => {
  const alice = await pageFor(browser, t.alice)
  const bob = await pageFor(browser, t.bob)

  t.long = await call('forge_msg_start_thread', {
    p_organization_id: t.org.id,
    p_actor_user_id: t.bob.id,
    p_type: 'group',
    p_title: `Long ${RUN}`,
    p_description: null,
    p_user_ids: [t.alice.id]
  })

  const send = body =>
    call('forge_msg_send', { p_organization_id: t.org.id, p_actor_user_id: t.bob.id, p_thread_id: t.long, p_data: { client_key: require('crypto').randomUUID(), body, links: [], attachment_ids: [] } })

  for (let index = 1; index <= 105; index += 1) await send(`Line ${index}`)
  await open(alice, '/messaging?q=' + encodeURIComponent(`long ${RUN}`))
  await expect(alice.locator('[data-threads="1"]')).toContainText('Line 105')
  await open(alice, '/messaging/t/' + t.long)
  await expect(alice.locator('[data-messages="100"]')).toBeVisible()
  await expect(alice.locator('[data-message="5"]')).toHaveCount(0)
  await expect(async () => {
    await alice.locator('[data-load-earlier]').click({ timeout: 2000 })
    await expect(alice.locator('[data-messages="105"]')).toBeVisible({ timeout: 5000 })
  }).toPass()
  await expect(alice.locator('[data-load-earlier]')).toHaveCount(0)
  await expect(alice.locator('[data-message-grouped]').first()).toBeAttached()

  // Pretend the tab is hidden: no more polls, and nothing is marked read.
  const position = async () => Number(psql(`select last_read_seq from public.forge_msg_members where thread_id = '${t.long}' and user_id = '${t.alice.id}';`))

  await alice.locator('[role="log"]').evaluate(element => element.scrollTo(0, element.scrollHeight))
  await until(async () => (await position()) === 105, 'everything to be read')
  await alice.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' })
    document.dispatchEvent(new Event('visibilitychange'))
  })
  let polls = 0

  // One poll may still be on its way.
  await alice.waitForTimeout(1500)
  alice.on('request', request => {
    if (request.url().includes('/messages?after=')) polls += 1
  })
  await send('While hidden')
  await alice.waitForTimeout(11000)
  expect(polls).toBe(0)
  expect(await position()).toBe(105)
  await alice.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' })
    document.dispatchEvent(new Event('visibilitychange'))
  })
  await expect(alice.locator('[data-message="106"]')).toBeVisible()
  await until(async () => (await position()) === 106, 'the new message to be read')

  // Scrolled up, a new message isn't on screen, so it isn't read.
  await alice.locator('[role="log"]').evaluate(element => element.scrollTo(0, 0))
  await alice.waitForTimeout(500)
  await send('Below the fold')
  await expect(alice.locator('[data-message="107"]')).toBeAttached()
  await alice.waitForTimeout(6000)
  expect(await position()).toBe(106)
  expect(bob).toBeTruthy()
})

test('a send that gets no answer is tried again with the same key and arrives once', async ({ browser }) => {
  const alice = await pageFor(browser, t.alice)
  const text = `Retry ${RUN}`

  await open(alice, '/messaging/t/' + t.direct)

  // The first send reaches the server, but its answer is lost.
  let lost = false

  await alice.route('**/messaging/t/**', async route => {
    const request = route.request()

    if (!lost && request.method() === 'POST' && (request.postData() || '').includes(text)) {
      lost = true
      await route.fetch()

      return route.abort()
    }

    return route.continue()
  })
  const box = alice.locator('[data-thread-composer] textarea')

  await expect(async () => {
    await box.fill(text)
    await expect(alice.locator('[data-send-message]')).toBeEnabled({ timeout: 1000 })
  }).toPass()
  await alice.locator('[data-send-message]').click()
  await expect(alice.locator('[data-outgoing="failed"]')).toBeVisible()
  expect(lost).toBe(true)
  await alice.locator('[data-outgoing-action="retry"]').click()
  await expect(alice.locator('[data-outgoing]')).toHaveCount(0)
  await alice.unroute('**/messaging/t/**')
  await expect(alice.locator('[data-message-body]', { hasText: text })).toHaveCount(1)
  expect(psql(`select count(*) from public.forge_msg_messages where thread_id = '${t.direct}' and body = '${text}';`)).toBe('1')
})

test('files are shared, checked and kept private; a third member and the company owner get a 404 everywhere', async ({ browser }) => {
  const alice = await pageFor(browser, t.alice)
  const bob = await pageFor(browser, t.bob)
  const contents = `File for Bob ${RUN}`

  await open(alice, '/messaging/t/' + t.direct)
  await expect(async () => {
    await alice.locator('[data-thread-file]').setInputFiles({ name: 'notes.txt', mimeType: 'text/html', buffer: Buffer.from(contents) })
    await expect(alice.locator('[data-draft-file="notes.txt"]').first()).toBeVisible({ timeout: 20000 })
  }).toPass({ timeout: 120000 })

  const file = (await rows(`forge_msg_attachments?thread_id=eq.${t.direct}&select=*`))[0]

  // The type comes from the checked name, not the browser. Until it is sent, only Alice can open it.
  expect(file.mime_type).toBe('text/plain')
  expect(file.storage_path.startsWith(`${t.org.id}/${t.direct}/`)).toBe(true)
  const get = page => page.context().request.get(`${BASE}/messaging/files/${file.id}`, { maxRedirects: 0 })

  expect((await get(bob)).status()).toBe(404)
  expect((await get(alice)).status()).toBe(307)
  await alice.locator('[data-send-message]').click()
  await expect(alice.locator('[data-message-file="notes.txt"]')).toBeVisible()

  const redirect = await get(bob)
  const signed = new URL(redirect.headers().location)

  expect(redirect.status()).toBe(307)
  // A one-minute download link: Supabase Storage's signed URL, or a presigned S3 one off Supabase
  // (FORGE_STORAGE_PROVIDER=s3), where the attachment header is a signed response override.
  if (process.env.FORGE_STORAGE_PROVIDER === 's3') {
    expect(signed.searchParams.get('X-Amz-Expires')).toBe('60')
    expect(signed.searchParams.get('response-content-disposition')).toContain('attachment')
  } else {
    expect(signed.searchParams.has('download')).toBe(true)
    const token = JSON.parse(Buffer.from(signed.searchParams.get('token').split('.')[1], 'base64url').toString())

    expect(token.exp - token.iat).toBe(60)
  }
  const download = await fetch(signed)

  expect(await download.text()).toBe(contents)
  expect(download.headers.get('content-disposition')).toContain('attachment')

  // Not really a picture, a type that isn't allowed, and the anti-virus test file (built here so this file isn't one).
  for (const [name, body, error] of [
    ['photo.png', '<script>alert(1)</script>', "contents don't match"],
    ['page.svg', '<svg/>', "can't be shared"],
    ['test.txt', ['X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-', 'ANTIVIRUS-TEST-FILE!$H+H*'].join(''), 'security scan']
  ]) {
    const response = await upload(alice, t.direct, name, Buffer.from(body))

    expect(response.status()).toBe(400)
    expect((await response.json()).error).toContain(error)
  }

  const large = await upload(alice, t.direct, 'large.txt', Buffer.alloc(27 * 1024 * 1024, 'a'))

  expect(large.status()).toBe(413)
  await alice.locator('[data-thread-file]').setInputFiles({ name: 'photo.png', mimeType: 'image/png', buffer: Buffer.from('not a picture') })
  await expect(alice.getByText(/contents don't match/).first()).toBeVisible()

  for (const user of [t.dana, t.owner]) {
    const page = await pageFor(browser, user)

    expect(await statuses(page, t.direct, file.id)).toEqual([404, 404, 404, 404])
    expect((await open(page, '/messaging/t/' + t.direct)).status()).toBe(404)
    await expect(page.locator('[data-thread-panel]')).toHaveCount(0)
    await open(page, '/messaging')
    await expect(page.locator(`[data-thread="${t.alice.name}"]`)).toHaveCount(0)
  }

  // Signed out: the routes refuse too.
  const visitor = await browser.newContext()
  const poll = await visitor.request.get(`${BASE}/messaging/t/${t.direct}/messages`, { maxRedirects: 0 })

  expect(poll.status()).toBe(404)
  expect((await visitor.request.get(`${BASE}/messaging/files/${file.id}`, { maxRedirects: 0 })).status()).toBe(404)
  await visitor.close()

  // Once the message is removed, nobody can open its file, not even its sender.
  const fileMessage = alice.locator('[data-message]').filter({ has: alice.locator('[data-message-file="notes.txt"]') })

  await fileMessage.locator('[data-message-action="remove"]').click()
  await expect(alice.locator('[data-message-file="notes.txt"]')).toHaveCount(0)
  expect((await get(alice)).status()).toBe(404)
  expect((await get(bob)).status()).toBe(404)
})

test('only its owner edits or closes a group, and an open page stops when access is lost', async ({ browser }) => {
  const alice = await pageFor(browser, t.alice)
  const bob = await pageFor(browser, t.bob)
  const dana = await pageFor(browser, t.dana)
  const title = `Crew ${RUN}`

  await open(alice, '/messaging')
  const dialog = alice.locator('[data-new-conversation-dialog]')

  await openDialog(alice.locator('[data-new-conversation]'), dialog)
  await dialog.locator('[data-thread-type-group]').check()
  await dialog.locator('input[name="title"]').fill(title)
  await pick(dialog, t.bob.name)
  await pick(dialog, t.dana.name)
  await dialog.locator('[data-start-conversation]').click()
  await alice.waitForURL(/\/messaging\/t\//, { timeout: 240000 })
  t.group = alice.url().split('/').pop()
  await say(alice, `Group secret ${RUN}`)

  await open(bob, '/messaging/t/' + t.group)
  await expect(bob.locator('[data-thread-title]')).toHaveText(title)
  await expect(bob.locator('[data-thread-action="edit"]')).toHaveCount(0)
  await expect(bob.locator('[data-thread-action="close"]')).toHaveCount(0)
  await expect(bob.locator('[data-thread-action="leave"]')).toBeVisible()
  await expect(bob.locator('[data-message-body]', { hasText: 'Group secret' })).toBeVisible()
  await open(dana, '/messaging/t/' + t.group)
  await expect(dana.locator('[data-message-body]', { hasText: 'Group secret' })).toBeVisible()

  // Alice removes Bob and renames the group while both have it open.
  const edit = alice.locator('[data-thread-dialog="edit"]')

  await openDialog(alice.locator('[data-thread-action="edit"]'), edit)
  await edit.locator('input[name="title"]').fill(title + ' renamed')
  await edit.getByRole('button', { name: `Remove ${t.bob.name}` }).click()
  await edit.locator('[data-thread-confirm="edit"]').click()
  await expect(bob.locator('[data-thread-lost]')).toBeVisible()
  await expect(bob.getByText('Group secret')).toHaveCount(0)
  let polls = 0

  bob.on('request', request => {
    if (request.url().includes(`/messaging/t/${t.group}/messages`)) polls += 1
  })
  await bob.waitForTimeout(7000)
  expect(polls).toBe(0)
  expect((await open(bob, '/messaging/t/' + t.group)).status()).toBe(404)
  await expect(dana.locator('[data-thread-title]')).toHaveText(title + ' renamed')

  // Mute is per person. Then Alice closes the group for everyone.
  await dana.locator('[data-thread-action="mute"]').click()
  await expect(dana.locator('[data-thread-action="mute"]')).toHaveAttribute('aria-pressed', 'true')
  await openDialog(alice.locator('[data-thread-action="close"]'), alice.locator('[data-thread-dialog="close"]'))
  await alice.locator('[data-thread-confirm="close"]').click()
  await alice.waitForURL(url => url.pathname === '/messaging', { timeout: 240000 })
  await expect(dana.locator('[data-thread-lost]')).toBeVisible()
  expect((await open(alice, '/messaging/t/' + t.group)).status()).toBe(404)
})

test('settings, groups and templates are for managers', async ({ browser }) => {
  const owner = await pageFor(browser, t.owner)
  const alice = await pageFor(browser, t.alice)

  for (const path of ['settings', 'groups', 'templates', 'consents', 'announcements/new']) {
    await open(alice, '/messaging/' + path)
    await expect(alice).toHaveURL(BASE + '/messaging/announcements')
  }

  await expect(alice.getByRole('navigation', { name: 'Messaging' }).getByRole('link')).toHaveText(['Conversations', 'Announcements', 'My preferences'])

  // Texts are off in a new company, so the compose page says why.
  await open(owner, '/messaging/announcements/new')
  await expect(owner.locator('[data-sms-unavailable="off"]')).toBeVisible()
  await expect(owner.locator('input[name="sendSms"]')).toBeDisabled()

  await open(owner, '/messaging/settings')
  await expect(owner.locator('[data-sms-provider="configured"]')).toBeVisible()
  await expect(owner.locator('[data-messaging-settings]')).toContainText('sends nothing by itself')

  const save = async (texts, files) => {
    await expect(async () => {
      await owner.locator('input[name="smsEnabled"]').setChecked(texts)
      await owner.locator('input[name="allowAttachments"]').setChecked(files)
      await owner.locator('input[name="reminderHours"]').fill('48')
      await owner.locator('[data-save-settings]').click()
      await until(async () => psql(`select sms_enabled || ',' || allow_attachments || ',' || ack_reminder_hours from public.forge_msg_settings where organization_id = '${t.org.id}';`) === `${texts},${files},48`, 'the settings', 8000)
    }).toPass({ timeout: 60000 })
  }

  await save(true, false)
  expect((await upload(alice, t.direct, 'a.txt', Buffer.from('a'))).status()).toBe(403)
  await open(alice, '/messaging/t/' + t.direct)
  await expect(alice.locator('[data-thread-file]')).toHaveCount(0)
  await open(owner, '/messaging/settings')
  await save(true, true)

  await open(owner, '/messaging/groups')
  const group = owner.locator('[data-form-dialog="group"]')

  await openDialog(owner.locator('[data-open-form="group"]').first(), group)
  await group.locator('input[name="name"]').fill(`North crew ${RUN}`)
  await group.getByLabel(`North ${RUN}`).check()
  await group.locator('[data-save-form]').click()
  await expect(owner.locator(`[data-group="North crew ${RUN}"]`)).toContainText('1 location')

  await open(owner, '/messaging/templates')
  const template = owner.locator('[data-form-dialog="template"]')

  await openDialog(owner.locator('[data-open-form="template"]').first(), template)
  await template.locator('input[name="name"]').fill(`Template ${RUN}`)
  await template.locator('input[name="title"]').fill(`Policy ${RUN}`)
  await template.locator('textarea[name="body"]').fill(`Read the new policy ${RUN}`)
  await template.locator('input[name="requireAck"]').check()
  await template.locator('[data-save-form]').click()
  await expect(owner.locator(`[data-template="Template ${RUN}"]`)).toContainText('Needs acknowledgment')
})

test('a person changes their email preferences, and signs and stops one kind of text at a time', async ({ browser }) => {
  const alice = await pageFor(browser, t.alice)
  const dana = await pageFor(browser, t.dana)
  const card = purpose => alice.locator(`[data-consent-purpose="${purpose}"]`)

  await open(alice, '/messaging/preferences')
  await expect(async () => {
    await alice.locator('input[name="messageEmail"]').check()
    await alice.locator('input[name="announcementEmail"]').uncheck()
    await alice.locator('[data-save-preferences]').click()
    await until(
      async () => psql(`select message_email || ',' || announcement_email from public.forge_msg_preferences where organization_id = '${t.org.id}' and user_id = '${t.alice.id}';`) === 'true,false',
      'the preferences',
      8000
    )
  }).toPass({ timeout: 60000 })
  await expect(alice.locator('[data-messaging-preferences]')).toContainText('always come through')

  await expect(alice.locator('[data-consent-phone]')).toContainText(t.aliceRecord.phone)
  for (const purpose of ['emergency', 'announcements']) {
    await expect(card(purpose).locator('input[name="agreed"]')).not.toBeChecked()
    await expect(card(purpose).locator('[data-consent-agree]')).toBeDisabled()
  }

  await expect(card('announcements').locator('[data-consent-wording]')).toContainText('not a condition of employment')
  await expect(async () => {
    await card('announcements').locator('input[name="agreed"]').check()
    await card('announcements').locator('input[name="signatureName"]').fill('Alice Signed')
    await expect(card('announcements').locator('[data-consent-agree]')).toBeEnabled({ timeout: 1000 })
  }).toPass()
  await card('announcements').locator('[data-consent-agree]').click()
  await expect(card('announcements')).toHaveAttribute('data-consent-on', 'true')
  await expect(card('emergency')).toHaveAttribute('data-consent-on', 'false')

  // The server chose the wording, not the browser.
  const [signed] = await rows(`forge_sms_consents?personnel_id=eq.${t.aliceRecord.id}&select=purpose,method,consent_version,consent_text,phone,signature_name`)

  expect(signed).toMatchObject({ purpose: 'announcements', method: 'self', consent_version: '2026-12-announcements-v1', phone: t.aliceRecord.phone, signature_name: 'Alice Signed' })
  expect(signed.consent_text).toContain('company announcements by SMS')

  await card('announcements').locator('[data-consent-stop]').click()
  await expect(card('announcements')).toHaveAttribute('data-consent-on', 'false')
  await expect(card('announcements')).toContainText('Opted out')

  // Audit entries have facts only.
  const audit = psql(`select string_agg(action || after_value::text, ' ') from public.forge_creator_audit_log where organization_id = '${t.org.id}' and entity_id = '${t.aliceRecord.id}';`)

  expect(audit).toContain('sms_consent.authorized')
  expect(audit).toContain('sms_consent.revoked')
  expect(audit).not.toContain('Alice Signed')
  expect(audit).not.toContain(t.aliceRecord.phone.slice(1))

  await open(dana, '/messaging/preferences')
  await expect(dana.locator('[data-consent-no-record]')).toBeVisible()
})

test('an administrator records a signed form with evidence, and after STOP is refused and the person is told why', async ({ browser }) => {
  const owner = await pageFor(browser, t.owner)
  const alice = await pageFor(browser, t.alice)
  const card = purpose => owner.locator(`[data-consent-purpose="${purpose}"]`)

  await open(owner, '/messaging/consents?status=no_consent&purpose=emergency&q=Walt')
  const row = owner.locator(`[data-consent-person="${t.worker.name}"]`)

  await expect(row).toContainText('•••-•••-' + t.worker.phone.slice(-4))
  expect(await owner.content()).not.toContain(t.worker.phone.slice(1))
  await row.click()
  await owner.waitForURL('**/messaging/consents/' + t.worker.id, { timeout: 240000 })
  await owner.waitForLoadState('networkidle')
  await card('emergency').locator('input[name="signatureName"]').fill('Walt Signed')
  await card('emergency').locator('input[name="agreed"]').check()
  await card('emergency').locator('[data-consent-record]').click()
  await expect(owner.getByText('Say where the signed form is kept.').first()).toBeVisible()
  await card('emergency').locator('textarea[name="evidenceNote"]').fill('Binder 4')
  await card('emergency').locator('[data-consent-record]').click()
  await expect(card('emergency')).toHaveAttribute('data-consent-on', 'true')
  await expect(card('announcements')).toHaveAttribute('data-consent-on', 'false')
  await expect(owner.locator('[data-consent-history="1"]')).toContainText('Binder 4')
  expect(await owner.content()).not.toContain(t.worker.phone.slice(1))

  // Recorded and then stopped, which adds to the history.
  await card('announcements').locator('input[name="signatureName"]').fill('Walt Signed')
  await card('announcements').locator('input[name="agreed"]').check()
  await card('announcements').locator('textarea[name="evidenceNote"]').fill('Binder 5')
  await card('announcements').locator('[data-consent-record]').click()
  await expect(owner.locator('[data-consent-history="2"]')).toBeVisible()
  await card('announcements').locator('[data-consent-revoke]').click()
  await expect(owner.locator('[data-consent-history="3"]')).toBeVisible()
  await expect(card('emergency')).toHaveAttribute('data-consent-on', 'true')

  // Alice's number replies STOP.
  psql(`begin; set local session_replication_role = replica;
    insert into public.forge_sms_consents (organization_id, personnel_id, purpose, action, method, phone)
    values ('${t.org.id}', '${t.aliceRecord.id}', 'announcements', 'revoked', 'carrier_stop', '${t.aliceRecord.phone}'); commit;`)
  await open(owner, '/messaging/consents/' + t.aliceRecord.id)
  await expect(card('announcements')).toContainText('Only the person can turn texts back on')
  await expect(card('announcements').locator('[data-consent-record]')).toHaveCount(0)
  await open(alice, '/messaging/preferences')
  const warning = alice.locator('[data-consent-purpose="announcements"] [data-consent-carrier-stop]')

  await expect(warning).toContainText('Signing again in Forge is not enough')
  await expect(warning).not.toContainText('START')
})

test('an announcement is written from a template, previewed, sent, read and acknowledged', async ({ browser }) => {
  const owner = await pageFor(browser, t.owner)
  const alice = await pageFor(browser, t.alice)
  const bob = await pageFor(browser, t.bob)
  const title = `Policy ${RUN}`

  guardSends()
  await open(owner, '/messaging/announcements/new')
  const form = owner.locator('[data-announcement-form]')

  await expect(async () => {
    await form.locator('select[name="template"]').selectOption('')
    await form.locator('select[name="template"]').selectOption({ label: `Template ${RUN}` })
    await expect(form.locator('input[name="title"]')).toHaveValue(title, { timeout: 1000 })
  }).toPass()
  await expect(form.locator('input[name="requireAck"]')).toBeChecked()

  // Clocks skip 2:30 AM on March 14, 2027 in Chicago, so that time doesn't exist.
  await form.locator('input[name="expiresAt"]').fill('2027-03-14T02:30')
  await form.locator('[data-announcement-save]').click()
  await expect(owner.getByText(/doesn't exist/).first()).toBeVisible()
  await form.locator('input[name="expiresAt"]').fill('2027-07-01T09:00')
  await form.locator('input[name="scope"][value="targeted"]').check()
  await form.getByLabel(`North crew ${RUN}`).check()
  await form.locator('input[name="sendSms"]').check()
  await form.locator('textarea[name="smsText"]').fill('New policy. Reply STOP to opt out.')
  await expect(form.locator('[data-sms-parts="1"]')).toContainText('Reply STOP')
  await form.locator('[data-announcement-save]').click()
  await owner.waitForURL(/\/messaging\/announcements\/[0-9a-f-]{36}$/, { timeout: 240000 })
  const row = await announcementByTitle(title)

  // 9:00 AM in July in Chicago is 14:00 UTC.
  expect(new Date(row.expires_at).toISOString()).toBe('2027-07-01T14:00:00.000Z')
  expect(row.status).toBe('draft')

  // Not sent yet, so nobody else can open it.
  expect((await open(alice, '/messaging/announcements/' + row.id)).status()).toBe(404)
  await owner.waitForLoadState('networkidle')
  await owner.locator('[data-announcement-preview-button]').click()
  const preview = owner.locator('[data-announcement-preview]')

  // Alice is the only one at North. She has stopped announcement texts.
  await expect(preview).toHaveAttribute('data-announcement-preview', '1')
  await expect(preview).toHaveAttribute('data-announcement-preview-texts', '0')
  guardSends()
  await owner.locator('[data-announcement-action="send"]').click()
  await owner.locator('[data-announcement-confirm]').click()
  const summary = owner.locator('[data-announcement-summary]')

  await expect(summary).toHaveAttribute('data-total', '1')
  await expect(summary).toHaveAttribute('data-read', '0')

  // Alice turned announcement emails off, but this one needs an acknowledgment.
  await expect(owner.locator(`[data-recipient="${t.alice.name}"] [data-recipient-email]`)).toHaveText('Waiting to be sent')

  // Bob wasn't sent it.
  expect((await open(bob, '/messaging/announcements/' + row.id)).status()).toBe(404)
  expect((await bob.context().request.get(`${BASE}/messaging/announcements/${row.id}/export`)).status()).toBe(404)

  // Fetching the page, as a prefetch would, doesn't mark it read. Opening it does.
  await alice.context().request.get(`${BASE}/messaging/announcements/${row.id}`)
  await open(alice, '/messaging/announcements')
  const mine = alice.locator(`[data-my-announcement="${title}"]`)

  await expect(mine).toHaveAttribute('data-read', 'false')
  await expect(mine).toHaveAttribute('data-needs-ack', 'true')
  await mine.click()
  await expect(alice.locator('[data-announcement-body]')).toContainText('Read the new policy')
  await expect(alice.locator('[data-announcement-sender], [data-recipient]')).toHaveCount(0)
  expect((await alice.context().request.get(`${BASE}/messaging/announcements/${row.id}/export`)).status()).toBe(404)
  await until(async () => (await rows(`forge_msg_recipients?announcement_id=eq.${row.id}&select=read_at`))[0].read_at, 'it to be read')
  expect((await rows(`forge_msg_recipients?announcement_id=eq.${row.id}&select=acknowledged_at`))[0].acknowledged_at).toBeNull()
  await alice.waitForLoadState('networkidle')
  await alice.locator('[data-announcement-acknowledge]').click()
  await expect(alice.locator('[data-my-acknowledgment="true"]')).toBeVisible()

  // A name that starts like a formula comes out harmless in the export.
  psql(`begin; set local session_replication_role = replica; update public.forge_msg_recipients set name = '=HYPERLINK("x")' where announcement_id = '${row.id}'; commit;`)
  await open(owner, '/messaging/announcements/' + row.id)
  await expect(summary).toHaveAttribute('data-read', '1')
  await expect(summary).toHaveAttribute('data-acknowledged', '1')
  const csv = await (await owner.context().request.get(`${BASE}/messaging/announcements/${row.id}/export`)).text()

  expect(csv).toContain(`"'=HYPERLINK(""x"")"`)

  // Expired: still opens, marked as expired.
  psql(`begin; set local session_replication_role = replica; update public.forge_msg_announcements set expires_at = now() - interval '1 hour' where id = '${row.id}'; commit;`)
  expect((await open(alice, '/messaging/announcements/' + row.id)).status()).toBe(200)
  await expect(alice.locator('[data-announcement-expired]')).toBeVisible()
  const audit = psql(`select string_agg(action || coalesce(after_value::text, ''), ' ') from public.forge_creator_audit_log where entity_id = '${row.id}';`)

  expect(audit).toContain('announcement.sent')
  expect(audit).not.toContain('Read the new policy')
})

test('a supervisor can only send to their own locations, and can schedule, unschedule and cancel', async ({ browser }) => {
  const sam = await pageFor(browser, t.sam)
  const title = `North only ${RUN}`

  // Announcements for the whole company, or another location, aren't theirs.
  const make = async (name, audience) =>
    call('forge_msg_announcement_save', {
      p_organization_id: t.org.id,
      p_actor_user_id: t.owner.id,
      p_id: null,
      p_data: { title: name, body: 'B', audience: { scope: 'company', locationIds: [], departmentIds: [], personnelIds: [], ...audience }, group_ids: [] }
    })

  const company = await make(`Company ${RUN}`, {})
  const south = await make(`South ${RUN}`, { scope: 'targeted', locationIds: [t.org.south] })

  await open(sam, '/messaging/announcements?view=sent')
  await expect(sam.locator(`[data-our-announcement="Policy ${RUN}"]`)).toHaveCount(0)

  for (const id of [company, south]) {
    for (const path of ['', '/edit', '/export']) expect((await sam.context().request.get(`${BASE}/messaging/announcements/${id}${path}`)).status()).toBe(404)
  }

  await open(sam, '/messaging/announcements/new')
  const form = sam.locator('[data-announcement-form]')

  await expect(form.locator('input[name="scope"][value="company"]')).toHaveCount(0)
  await expect(form.locator('[data-people-picker], input[name="departmentIds"]')).toHaveCount(0)
  await expect(form.getByLabel(`South ${RUN}`)).toHaveCount(0)
  await sam.waitForLoadState('networkidle')
  await form.locator('input[name="title"]').fill(title)
  await form.locator('textarea[name="body"]').fill('North news')
  await form.getByLabel(`North ${RUN}`).check()

  // The page only offers North, so change what the browser sends: the server must refuse it.
  const tamper = async (from, to, problem) => {
    await sam.route('**/messaging/announcements/new', route => {
      const request = route.request()
      const body = request.postData() || ''

      return request.method() === 'POST' && body.includes(from) ? route.continue({ postData: body.replaceAll(from, to) }) : route.continue()
    })
    await form.locator('[data-announcement-save]').click()
    await expect(sam.getByText(problem).first()).toBeVisible()
    await sam.unroute('**/messaging/announcements/new')
  }

  await tamper(t.org.north, t.org.south, 'You can only send announcements to your own locations.')
  await tamper('"scope":"targeted"', '"scope":"company"', 'You can only send announcements to your own locations, not the whole company.')
  expect(await announcementByTitle(title)).toBeUndefined()

  await form.locator('[data-announcement-save]').click()
  await sam.waitForURL(/\/messaging\/announcements\/[0-9a-f-]{36}$/, { timeout: 240000 })
  const { id } = await announcementByTitle(title)

  await sam.waitForLoadState('networkidle')
  await sam.locator('[data-announcement-preview-button]').click()
  await expect(sam.locator('[data-announcement-preview="1"]')).toBeVisible()
  const local = psql(`select to_char((now() + interval '3 days') at time zone 'America/Chicago', 'YYYY-MM-DD"T"HH24:MI');`)

  await sam.locator('input[name="scheduledFor"]').fill(local)
  await sam.locator('[data-announcement-action="schedule"]').click()
  await sam.locator('[data-announcement-confirm]').click()
  await expect(sam.locator('[data-announcement-status="scheduled"]')).toBeVisible()
  expect(psql(`select to_char(scheduled_for at time zone 'America/Chicago', 'YYYY-MM-DD"T"HH24:MI') from public.forge_msg_announcements where id = '${id}';`)).toBe(local)

  // Someone else changes it: this page's buttons are refused until it is reloaded.
  await ok(
    rpc('forge_msg_announcement_status', { p_organization_id: t.org.id, p_actor_user_id: t.owner.id, p_id: id, p_action: 'unschedule' }),
    'Unscheduling'
  )
  await sam.locator('[data-announcement-action="unschedule"]').click()
  await expect(sam.getByText(/The announcement changed/).first()).toBeVisible()
  await open(sam, '/messaging/announcements/' + id)
  await expect(sam.locator('[data-announcement-status="draft"]')).toBeVisible()
  await sam.waitForLoadState('networkidle')
  await sam.locator('[data-announcement-action="cancel"]').click()
  await sam.locator('[data-announcement-confirm]').click()
  await expect(sam.locator('[data-announcement-status="canceled"]')).toBeVisible()
})

test('an emergency drill texts an employee without an account, and so does its all-clear', async ({ browser }) => {
  const owner = await pageFor(browser, t.owner)
  const headline = `Drill ${RUN}`
  const texts = () => capturedTexts().filter(text => text.body.includes(headline))

  guardSends()
  await open(owner, '/emergency/alerts/new')
  await owner.waitForLoadState('networkidle')
  const form = owner.locator('[data-emergency-compose]')

  await form.locator('input[name="headline"]').fill(headline)
  await form.locator('textarea[name="message"]').fill('Practice only.')
  await form.locator('input[name="isDrill"]').check()
  await owner.locator('[data-emergency-preview-button]').click()

  // Walt is the only one who agreed to emergency texts.
  await expect(owner.locator('[data-emergency-preview-texts="1"]')).toBeVisible()
  guardSends()
  await owner.locator('[data-emergency-send]').click()
  await owner.locator('[data-emergency-confirm]').click()
  await owner.waitForURL(/\/emergency\/alerts\/[0-9a-f-]{36}$/, { timeout: 240000 })
  const [first] = await until(async () => (texts().length ? texts() : null), 'the drill text')

  expect(first.to).toBe(t.worker.phone)
  expect(first.body.startsWith('[DRILL] ')).toBe(true)
  expect(first.body).not.toContain('Open the alert')

  guardSends()
  await owner.waitForLoadState('networkidle')
  await owner.locator('[data-emergency-clear-open]').click()
  await owner.locator('[data-emergency-clear-submit]').click()
  await expect(owner.locator('[data-emergency-alert-status="cleared"]')).toBeVisible()
  await until(async () => texts().length === 2, 'the all-clear text')
  const clear = texts().find(text => text.file !== first.file)

  expect(clear.to).toBe(t.worker.phone)
  expect(clear.body).toContain('ALL CLEAR')
  expect(clear.body).toContain('[DRILL]')
})

test('nothing scrolls sideways at phone width', async ({ browser }) => {
  const owner = await pageFor(browser, t.owner)
  const alice = await pageFor(browser, t.alice)
  const [sent] = await rows(`forge_msg_announcements?organization_id=eq.${t.org.id}&status=eq.sent&select=id&limit=1`)

  const fits = async (page, path) => {
    expect((await open(page, path)).status()).toBe(200)
    await page.waitForTimeout(500)
    const { scroll, width } = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, width: document.documentElement.clientWidth }))

    expect(scroll, `${path} scrolls sideways`).toBeLessThanOrEqual(width + 1)
  }

  for (const page of [owner, alice]) await page.setViewportSize({ width: 390, height: 844 })
  await open(alice, '/messaging/t/' + t.direct)
  await say(alice, 'W'.repeat(300))
  for (const path of ['/messaging', '/messaging/t/' + t.direct, '/messaging/announcements', '/messaging/preferences']) await fits(alice, path)

  for (const path of [
    '/messaging/announcements?view=sent',
    '/messaging/announcements/new',
    '/messaging/announcements/' + sent.id,
    '/messaging/groups',
    '/messaging/templates',
    '/messaging/consents',
    '/messaging/consents/' + t.worker.id,
    '/messaging/settings'
  ]) {
    await fits(owner, path)
  }
})
