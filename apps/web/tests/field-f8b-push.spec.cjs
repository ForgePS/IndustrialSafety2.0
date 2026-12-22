/**
 * Field slice F8b browser check: push notifications on a phone.
 *
 * - An emergency drill: the employee turns notifications on under Me; the alert, their call for help and the all-clear
 *   each reach the right phone at once; nothing sent holds the alert's words; the real service worker shows them, and a
 *   tap opens the alert.
 * - New work and messages reach the phone; a phone the push service says is gone is removed; someone who may no longer
 *   use the Field app gets nothing.
 * - Shared phones: signing out ends notifications here and on the server; the next person's phone is theirs alone.
 * - Turning them off; what the switch says on an iPhone's browser, when blocked, and before the app was updated.
 * - The address the browser gives is checked: other hosts, other sites and other people are refused.
 *
 * A test browser has no push service, so the page's subscribe call is replaced with one that makes real keys, and the
 * server writes its requests to FORGE_PUSH_CAPTURE_DIR. The test decrypts them as the browser would and hands them to
 * the real service worker through the browser's developer tools.
 *
 * Needs a production build started with FORGE_PUSH_CAPTURE_DIR and a throwaway FORGE_PUSH_* key pair (see
 * docs/PORT_F8B_FIELD_PUSH.md), and the same values in this process or .env.local. Run from apps/web:
 *   SMOKE_BASE_URL=http://localhost:3000 npx playwright test tests/field-f8b-push.spec.cjs --reporter=line --workers=4
 * Under a base path, include it: SMOKE_BASE_URL=http://localhost:3000/v2. With SMOKE_NO_PUSH_URL (the same build started
 * with FORGE_PUSH_PUBLIC_KEY empty) it also checks a server without keys.
 */
const crypto = require('crypto')
const { execFileSync } = require('child_process')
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

const ROOT = (process.env.SMOKE_BASE_URL || 'http://localhost:3000').replace(/\/+$/, '')
const ORIGIN = new URL(ROOT).origin
const BASE = new URL(ROOT).pathname.replace(/\/+$/, '')
const API_URL = process.env.NEXT_PUBLIC_SUPABASE_URL
const SERVICE = process.env.SUPABASE_SERVICE_ROLE_KEY
const CAPTURE = process.env.FORGE_PUSH_CAPTURE_DIR
const CONTAINER = process.env.SUPABASE_DB_CONTAINER || 'supabase_db_forge-industrial-safety-2-0'
const ORG = '20000000-0000-4000-8000-000000000100'
const ADMIN = '20000000-0000-4000-8000-000000000001'
const EMPLOYEE = '20000000-0000-4000-8000-000000000002'
const RUN = Date.now().toString().slice(-6) + (process.env.TEST_WORKER_INDEX || '')
const TAG = `PW-F8B ${RUN}`
const ANDROID = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36'
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1'

test.describe.configure({ mode: 'parallel' })
test.setTimeout(180000)
// The full browser: Playwright's smaller headless one has no notifications.
test.use({ channel: 'chromium', userAgent: ANDROID, viewport: { width: 390, height: 844 }, hasTouch: true })

const psql = sql =>
  execFileSync('docker', ['exec', '-i', CONTAINER, 'psql', '-U', 'supabase_admin', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', '-q', '-t', '-A'], { input: sql, stdio: ['pipe', 'pipe', 'pipe'] })
    .toString()
    .trim()

const made = { users: [], events: [], threads: [], alerts: [] }

/** A person of their own for a test, with the employee's roles: signing out ends all of a person's sessions. */
const newPerson = async name => {
  const email = `pw-f8b-${RUN}-${name}@example.com`

  const response = await fetch(API_URL + '/auth/v1/admin/users', {
    method: 'POST',
    headers: { apikey: SERVICE, Authorization: 'Bearer ' + SERVICE, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password: 'ForgeDev2!', email_confirm: true, user_metadata: { name: `${TAG} ${name}`, email } })
  })

  const { id } = await response.json()

  if (!id) throw new Error('The test person was not created: ' + response.status)
  made.users.push(id)
  psql(`insert into public.organization_memberships (organization_id, user_id, is_active) values ('${ORG}', '${id}', true) on conflict (organization_id, user_id) do update set is_active = true;
    insert into public.forge_tenant_user_roles (organization_id, user_id, role_id) select organization_id, '${id}', role_id from public.forge_tenant_user_roles where organization_id = '${ORG}' and user_id = '${EMPLOYEE}' on conflict do nothing;`)

  return { id, email }
}

// ---------------------------------------------------------------------------------------------------------------------
// The phone
// ---------------------------------------------------------------------------------------------------------------------

/** Stands in for the browser's push service: real keys, an address at Chrome's, kept across pages. */
const newPhone = async (context, { answer = '' } = {}) => {
  const curve = crypto.createECDH('prime256v1')

  curve.generateKeys()

  const phone = {
    name: crypto.randomBytes(6).toString('hex'),
    auth: crypto.randomBytes(16),
    curve
  }

  phone.endpoint = `https://fcm.googleapis.com/fcm/send/pw-f8b-${phone.name}${answer}`
  await context.grantPermissions(['notifications'], { origin: ORIGIN })
  await context.addInitScript(
    ({ endpoint, p256dh, auth }) => {
      if (!window.PushManager) return
      const bytes = text => Uint8Array.from(atob(text.replace(/-/g, '+').replace(/_/g, '/')), char => char.charCodeAt(0)).buffer
      const read = () => JSON.parse(localStorage.getItem('pw-push') || 'null')
      const phone = kept => kept && { endpoint: kept.endpoint, options: { applicationServerKey: Uint8Array.from(kept.key).buffer }, getKey: name => bytes(name === 'auth' ? auth : p256dh), unsubscribe: async () => (localStorage.removeItem('pw-push'), true) }

      PushManager.prototype.getSubscription = async () => phone(read())

      PushManager.prototype.subscribe = async ({ applicationServerKey, userVisibleOnly }) => {
        if (!userVisibleOnly) throw new Error('userVisibleOnly')
        localStorage.setItem('pw-push', JSON.stringify({ endpoint, key: [...new Uint8Array(applicationServerKey.buffer || applicationServerKey)] }))

        return phone(read())
      }
    },
    { endpoint: phone.endpoint, p256dh: curve.getPublicKey('base64url'), auth: phone.auth.toString('base64url') }
  )

  return phone
}

/** As a browser reads a push (RFC 8291). */
const decrypt = (phone, body) => {
  const salt = body.subarray(0, 16)
  const theirs = body.subarray(21, 21 + body[20])
  const sealed = body.subarray(21 + body[20])
  const derive = (key, from, info, length) => Buffer.from(crypto.hkdfSync('sha256', key, from, info, length))
  const secret = derive(phone.curve.computeSecret(theirs), phone.auth, Buffer.concat([Buffer.from('WebPush: info\0'), phone.curve.getPublicKey(), theirs]), 32)
  const decipher = crypto.createDecipheriv('aes-128-gcm', derive(secret, salt, 'Content-Encoding: aes128gcm\0', 16), derive(secret, salt, 'Content-Encoding: nonce\0', 12))

  decipher.setAuthTag(sealed.subarray(-16))
  const text = Buffer.concat([decipher.update(sealed.subarray(0, -16)), decipher.final()])

  return JSON.parse(text.subarray(0, text.lastIndexOf(2)).toString())
}

/** What the server sent to this phone, oldest first. */
const sentTo = phone =>
  (fs.existsSync(CAPTURE) ? fs.readdirSync(CAPTURE) : [])
    .sort()
    .flatMap(name => {
      try {
        return [JSON.parse(fs.readFileSync(path.join(CAPTURE, name), 'utf8'))]
      } catch {
        return [] // still being written
      }
    })
    .filter(request => request.url === phone.endpoint)
    .map(request => ({ ...request, message: decrypt(phone, Buffer.from(request.body, 'base64url')) }))

const waitFor = async (phone, count) => {
  await expect.poll(() => sentTo(phone).length, { timeout: 30000 }).toBe(count)

  return sentTo(phone)
}

const login = async (page, email) => {
  await page.goto(ROOT + '/auth/login')
  await page.locator('input[name="email"]').fill(email)
  await page.locator('input[name="password"]').fill('ForgeDev2!')
  await page.getByRole('button', { name: /Sign in to Forge Industrial Safety 2\.0/i }).click()
  await page.waitForURL(url => !url.pathname.startsWith(BASE + '/auth/login'), { timeout: 60000 })
}

const pushSwitch = page => page.getByTestId('field-push-switch')

const turnOn = async page => {
  await page.goto(ROOT + '/field/me')
  await expect(pushSwitch(page)).toBeEnabled({ timeout: 30000 })
  await expect(pushSwitch(page)).toHaveAttribute('aria-checked', 'false')
  await pushSwitch(page).click()
  await expect(pushSwitch(page)).toHaveAttribute('aria-checked', 'true')
}

const phonesOf = userId => psql(`select count(*) from public.forge_push_subscriptions where user_id = '${userId}' and organization_id = '${ORG}';`)
const owner = phone => psql(`select coalesce(string_agg(user_id::text, ','), 'nobody') from public.forge_push_subscriptions where endpoint = '${phone.endpoint}';`)

/** Hands a message to the page's real service worker, as the browser does when a push arrives. */
const deliver = async (context, page, message) => {
  const tools = await context.newCDPSession(page)
  let registrationId = ''

  tools.on('ServiceWorker.workerRegistrationUpdated', ({ registrations }) => {
    registrationId = registrations.find(one => !one.isDeleted && one.scopeURL.startsWith(ORIGIN + BASE + '/field'))?.registrationId || registrationId
  })
  await tools.send('ServiceWorker.enable')
  await expect.poll(() => registrationId).not.toBe('')
  await tools.send('ServiceWorker.deliverPushMessage', { origin: ORIGIN, registrationId, data: JSON.stringify(message) })
  await tools.detach()
}

const shown = page => page.evaluate(async () => (await (await navigator.serviceWorker.ready).getNotifications()).map(one => ({ title: one.title, body: one.body, url: one.data.url, silent: one.silent })))

/** A notice as the modules write it. */
const notice = (userId, title, type = 'assigned') => {
  const id = crypto.randomUUID()

  made.events.push(id)
  psql(`insert into public.forge_notification_events (id, organization_id, source_module, event_type, visibility, actor_user_id, title) values ('${id}', '${ORG}', 'corrective_actions', '${type}', 'customer', '${ADMIN}', '${title}');
    insert into public.forge_notification_deliveries (event_id, organization_id, recipient_user_id, recipient_audience, channel, status, title, body, link_path, sent_at)
    values ('${id}', '${ORG}', '${userId}', 'customer', 'in_app', 'sent', '${title}', 'Fix the guard on press 4', '/corrective-actions', now());`)

  return id
}

const pushRow = id => psql(`select status || coalesce(':' || last_error, '') from public.forge_notification_deliveries where event_id = '${id}' and channel = 'push';`)

const cron = async request => {
  const answer = await request.post(ROOT + '/api/notifications/push/cron', { headers: { Authorization: 'Bearer ' + process.env.FORGE_CRON_SECRET } })

  expect(answer.status()).toBe(200)

  return answer.json()
}

test.beforeAll(() => {
  if (!CAPTURE || !process.env.FORGE_PUSH_PUBLIC_KEY) throw new Error('Set FORGE_PUSH_CAPTURE_DIR and the FORGE_PUSH_* keys, for the server and for this test.')
  if (!/^http:\/\/(localhost|127\.0\.0\.1)[:/]/.test(ROOT + '/') || !/^http:\/\/(localhost|127\.0\.0\.1)[:/]/.test(API_URL + '/')) throw new Error('This test runs against local servers only.')
})

test.afterAll(() => {
  const list = ids => ids.map(id => `'${id}'`).join(',') || 'null'

  // Alerts, messages and their history can't be deleted otherwise.
  psql(`
    set session_replication_role = replica;
    delete from public.forge_push_subscriptions where endpoint like 'https://fcm.googleapis.com/fcm/send/pw-f8b-%' and (user_id in (${list(made.users)}) ${made.alerts.length ? `or user_id in ('${ADMIN}', '${EMPLOYEE}')` : ''});
    delete from public.forge_notification_deliveries where event_id in (select id from public.forge_notification_events where id in (${list(made.events)}) or resource_id in (${list([...made.alerts, ...made.threads])}));
    delete from public.forge_notification_events where id in (${list(made.events)}) or resource_id in (${list([...made.alerts, ...made.threads])});
    delete from public.forge_emergency_alert_responses where alert_id in (${list(made.alerts)});
    delete from public.forge_emergency_alert_recipients where alert_id in (${list(made.alerts)});
    delete from public.forge_emergency_alert_updates where alert_id in (${list(made.alerts)});
    delete from public.forge_emergency_alerts where id in (${list(made.alerts)});
    delete from public.forge_msg_members where thread_id in (${list(made.threads)});
    delete from public.forge_msg_messages where thread_id in (${list(made.threads)});
    delete from public.forge_msg_threads where id in (${list(made.threads)});
    update public.organization_memberships set is_active = false where user_id in (${list(made.users)});`)
})

// ---------------------------------------------------------------------------------------------------------------------

// One after the other: a company-wide alert goes to every member, the people of the next test too.
test.describe('sending', () => {
  test.describe.configure({ mode: 'serial' })

test('an emergency drill, a call for help and the all-clear reach the right phones, and say nothing private', async ({ browser }) => {
  const [office, floor] = await Promise.all([browser.newContext({ userAgent: ANDROID, viewport: { width: 1280, height: 900 } }), browser.newContext({ userAgent: ANDROID, viewport: { width: 390, height: 844 } })])
  const [adminPhone, workerPhone] = [await newPhone(office), await newPhone(floor)]
  const [admin, worker] = await Promise.all([office.newPage(), floor.newPage()])

  await Promise.all([login(admin, 'admin@forge2.local').then(() => turnOn(admin)), login(worker, 'user@forge2.local').then(() => turnOn(worker))])

  // Sent from the full site, by the module's own action.
  await admin.goto(ROOT + '/emergency/alerts/new')
  await admin.locator('select[name="alertType"]').selectOption('evacuation')
  await admin.getByLabel('Headline').fill(`${TAG} leave building 2`)
  await admin.getByLabel('Message', { exact: true }).fill('Chlorine at the north dock.')
  await admin.locator('input[name="isDrill"]').check()
  await admin.locator('[data-emergency-preview-button]').click()
  await expect(admin.locator('[data-emergency-preview]')).toContainText('Forge Demo User')
  await admin.locator('[data-emergency-send]').click()
  await admin.locator('[data-emergency-confirm]').click()
  await admin.waitForURL(/\/emergency\/alerts\/[0-9a-f-]{36}$/)
  const alertId = admin.url().split('/').pop()

  made.alerts.push(alertId)

  // At once, without the scheduled job.
  const [issued] = await waitFor(workerPhone, 1)

  expect(issued.message).toMatchObject({ title: 'Drill: emergency alert', url: `/field/emergency/alerts/${alertId}`, urgent: true })
  expect(JSON.stringify(issued.message)).not.toMatch(/PW-F8B|building|Chlorine/)
  expect(issued.headers.Urgency).toBe('high')
  expect(Number(issued.headers.TTL)).toBeGreaterThan(7000)
  expect(issued.headers.Authorization).toContain('k=' + process.env.FORGE_PUSH_PUBLIC_KEY)

  // The real worker shows it, and a tap brings the open window to the alert.
  await deliver(floor, worker, issued.message)
  await expect.poll(() => shown(worker)).toEqual([{ title: 'Drill: emergency alert', body: 'Open Forge Field now to read it.', url: `${ROOT}/field/emergency/alerts/${alertId}`, silent: false }])

  const sw = floor.serviceWorkers().find(one => one.url().endsWith('/field-sw.js'))

  await sw.evaluate(async () => {
    const [one] = await self.registration.getNotifications()

    // Bringing a window to the front needs a real tap, which a test can't make.
    WindowClient.prototype.focus = async function () {
      return this
    }

    self.dispatchEvent(new NotificationEvent('notificationclick', { notification: one }))
  })
  await worker.waitForURL(`${ROOT}/field/emergency/alerts/${alertId}`, { timeout: 30000 })
  await expect(worker.getByText(`${TAG} leave building 2`)).toBeVisible()
  await expect.poll(() => shown(worker)).toEqual([])

  // A call for help goes to whoever sent the alert.
  const before = sentTo(adminPhone).length

  await worker.getByRole('button', { name: 'I need help' }).click()
  const help = (await waitFor(adminPhone, before + 1)).pop()

  expect(help.message).toMatchObject({ title: 'Drill: someone needs help', urgent: true })
  expect(JSON.stringify(help.message)).not.toMatch(/Demo User|PW-F8B/)

  await admin.goto(ROOT + '/emergency/alerts/' + alertId)
  await admin.locator('[data-emergency-clear-open]').click()
  await admin.locator('[data-emergency-clear-submit]').click()
  const clear = (await waitFor(workerPhone, 2)).pop()

  expect(clear.message).toMatchObject({ title: 'Drill: emergency alert: all clear', tag: issued.message.tag })
  expect(clear.headers.Topic).toBe(issued.headers.Topic)

  // The first message arriving again after the all-clear doesn't bring the evacuation back.
  await deliver(floor, worker, clear.message)
  await expect.poll(async () => (await shown(worker)).map(one => one.title)).toEqual(['Drill: emergency alert: all clear'])
  await deliver(floor, worker, issued.message)
  await worker.waitForTimeout(1000)
  expect((await shown(worker)).map(one => one.title)).toEqual(['Drill: emergency alert: all clear'])

  await Promise.all([office.close(), floor.close()])
})

test('new work and messages arrive; a phone that is gone is removed; no access, no push', async ({ page, context, browser }) => {
  const [ann, ben] = [await newPerson('ann'), await newPerson('ben')]
  const phone = await newPhone(context)
  const other = await browser.newContext({ userAgent: ANDROID })
  const gone = await newPhone(other, { answer: '/answer-410' })
  const old = await other.newPage()

  await Promise.all([login(page, ann.email).then(() => turnOn(page)), login(old, ben.email).then(() => turnOn(old))])
  expect(owner(gone)).toBe(ben.id)

  expect((await page.request.post(ROOT + '/api/notifications/push/cron')).status()).toBe(401)

  // Three assignments make one notification.
  const work = [1, 2, 3].map(n => notice(ann.id, `${TAG} CAPA ${n}`))
  const lost = notice(ben.id, `${TAG} CAPA for Ben`)

  await cron(page.request)
  const [first] = await waitFor(phone, 1)

  expect(first.message).toMatchObject({ title: 'New work for you', url: '/field/work', tag: 'forge-work' })
  expect(JSON.stringify(first.message)).not.toMatch(/PW-F8B|guard/)
  for (const id of work) expect(pushRow(id)).toBe('sent')
  expect(pushRow(lost)).toBe('skipped:No phone has notifications on.')
  expect(owner(gone)).toBe('nobody')

  // A message sent in the app arrives at once.
  const thread = psql(`select public.forge_msg_start_thread('${ORG}', '${ann.id}', 'group', '${TAG} crew', null, array['${ben.id}']::uuid[]);`)

  made.threads.push(thread)
  await old.goto(`${ROOT}/field/messages/${thread}`)
  await old.locator('textarea').first().fill('Gate 3 code is 4412')
  await old.getByRole('button', { name: /^Send/ }).click()
  const message = (await waitFor(phone, 2)).pop().message

  expect(message).toMatchObject({ title: 'New message', url: '/field/messages' })
  expect(JSON.stringify(message)).not.toMatch(/4412|ben|crew/)
  await other.close()

  // Read in the app before the job ran: nothing to say.
  const read = notice(ann.id, `${TAG} read`)

  psql(`update public.forge_notification_deliveries set read_at = now() where event_id = '${read}' and channel = 'in_app';`)

  // Access is checked at the moment of sending, not when the phone was turned on.
  await cron(page.request)
  expect(pushRow(read)).toBe('skipped:Already read in the app.')
  psql(`delete from public.forge_tenant_user_roles where organization_id = '${ORG}' and user_id = '${ann.id}';`)
  const denied = notice(ann.id, `${TAG} no access`)

  await cron(page.request)
  expect(pushRow(denied)).toContain('skipped:The person can')
  expect(sentTo(phone)).toHaveLength(2)
})
})

test('a shared phone: signing out ends them, and the next person’s are theirs alone', async ({ page, context }) => {
  const [ann, ben] = [await newPerson('cat'), await newPerson('dan')]
  const phone = await newPhone(context)

  await login(page, ann.email)
  await turnOn(page)
  expect(owner(phone)).toBe(ann.id)
  await page.getByTestId('field-sign-out').click()
  await page.waitForURL(url => !url.pathname.startsWith(BASE + '/field'), { timeout: 60000 })
  expect(owner(phone)).toBe('nobody')

  await login(page, ben.email)
  await turnOn(page)
  expect(owner(phone)).toBe(ben.id)

  // Ben’s session ended without signing out here; Ann signs in on the same phone.
  await context.clearCookies()
  await login(page, ann.email)
  await page.goto(ROOT + '/field')
  await expect.poll(() => page.evaluate(() => localStorage.getItem('pw-push'))).toBe(null)
  await page.goto(ROOT + '/field/me')
  await expect(pushSwitch(page)).toBeEnabled({ timeout: 30000 })
  await expect(pushSwitch(page)).toHaveAttribute('aria-checked', 'false')
  await turnOn(page)
  expect([owner(phone), phonesOf(ben.id)]).toEqual([ann.id, '0'])
})

test('the switch turns off, comes back after a key change, and explains itself when it can’t work', async ({ page, context, browser }) => {
  const ann = await newPerson('eve')
  const phone = await newPhone(context)

  await login(page, ann.email)
  await turnOn(page)
  await page.reload()
  await expect(pushSwitch(page)).toHaveAttribute('aria-checked', 'true')

  // The browser holds a subscription made with an older server key: opening the app renews it.
  await page.evaluate(() => {
    const kept = JSON.parse(localStorage.getItem('pw-push'))

    localStorage.setItem('pw-push', JSON.stringify({ ...kept, endpoint: kept.endpoint + '-old', key: kept.key.map((byte, index) => (index ? byte ^ 1 : byte)) }))
  })
  await page.goto(ROOT + '/field')
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('pw-push'))?.endpoint)).toBe(phone.endpoint)
  expect(owner(phone)).toBe(ann.id)

  await page.goto(ROOT + '/field/me')
  await expect(pushSwitch(page)).toHaveAttribute('aria-checked', 'true', { timeout: 30000 })
  await pushSwitch(page).click()
  await expect(pushSwitch(page)).toHaveAttribute('aria-checked', 'false')
  expect(owner(phone)).toBe('nobody')
  expect(await page.evaluate(() => localStorage.getItem('pw-push'))).toBe(null)

  const state = await context.storageState()
  const about = async (options, script, text, url = ROOT) => {
    const own = await browser.newContext({ userAgent: ANDROID, viewport: { width: 390, height: 844 }, ...options, storageState: state })
    const view = await own.newPage()

    if (script) await own.addInitScript(script)
    await view.goto(url + '/field/me')
    await expect(view.getByTestId('field-push-about')).toContainText(text, { timeout: 30000 })
    await expect(pushSwitch(view)).toBeDisabled()
    await own.close()
  }

  await about({ userAgent: IPHONE }, () => { delete window.PushManager; delete window.Notification }, 'tap Share, then Add to Home Screen')
  await about({}, () => { delete window.PushManager }, 'can’t show notifications')
  await about({}, () => Object.defineProperty(Notification, 'permission', { get: () => 'denied' }), 'are blocked on this phone')

  // A worker from before this slice doesn't answer.
  await about({}, () => {
    Object.defineProperty(Notification, 'permission', { get: () => 'default' })
    const post = ServiceWorker.prototype.postMessage

    ServiceWorker.prototype.postMessage = function (message, ...rest) {
      if (message?.type !== 'CAN_PUSH') post.call(this, message, ...rest)
    }
  }, 'Update the app first')
  if (process.env.SMOKE_NO_PUSH_URL) await about({}, null, 'aren’t set up', process.env.SMOKE_NO_PUSH_URL)
})

test('the server refuses other addresses, other sites and other people', async ({ page, context }) => {
  const ann = await newPerson('fay')
  const phone = await newPhone(context)
  const body = { action: 'on', organizationId: ORG, userId: ann.id, endpoint: phone.endpoint, p256dh: phone.curve.getPublicKey('base64url'), auth: phone.auth.toString('base64url') }
  const post = async (data, headers = { Origin: ORIGIN }) => (await page.request.post(ROOT + '/field/push', { data, headers, maxRedirects: 0 })).status()

  expect(await post(body)).not.toBe(200)
  await login(page, ann.email)

  for (const endpoint of ['http://169.254.169.254/latest', 'https://169.254.169.254/latest', 'https://localhost:3000/x', 'https://postgrest.internal/x', 'https://fcm.googleapis.com.evil.example/x', 'https://fcm.googleapis.com@127.0.0.1/x', '', null]) expect(await post({ ...body, endpoint }), String(endpoint)).toBe(400)

  expect(await post({ ...body, replaces: 'https://127.0.0.1/x' })).toBe(400)
  expect(await post({ ...body, p256dh: 'short' })).toBe(400)
  expect(await post({ ...body, action: 'other' })).toBe(400)
  expect(await post(body, { Origin: 'https://evil.example' })).toBe(403)
  expect(await post({ ...body, userId: EMPLOYEE })).toBe(409)
  expect(await post({ ...body, organizationId: crypto.randomUUID() })).toBe(409)
  expect(owner(phone)).toBe('nobody')

  // Someone else's phone can't be turned off by naming it.
  psql(`select public.forge_push_subscribe('${ORG}', '${EMPLOYEE}', '${phone.endpoint}', '${body.p256dh}', '${body.auth}', '${process.env.FORGE_PUSH_PUBLIC_KEY}');`)
  for (const action of ['off', 'forget']) expect(await post({ ...body, action })).toBe(200)
  expect(owner(phone)).toBe(EMPLOYEE)
  psql(`delete from public.forge_push_subscriptions where endpoint = '${phone.endpoint}';`)
})
