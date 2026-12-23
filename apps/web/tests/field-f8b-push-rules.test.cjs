/**
 * Field slice F8b (push notifications): unit tests for what a push says, where it may go, how it is encrypted and
 * signed, and the service worker's part. The worker runs in a sandbox.
 * Run: node --experimental-strip-types --test apps/web/tests/field-f8b-push-rules.test.cjs
 */
const test = require('node:test')
const assert = require('node:assert/strict')
const crypto = require('node:crypto')
const path = require('path')
const vm = require('vm')

const SRC = path.join(__dirname, '../src')
const rules = require(path.join(SRC, 'lib/forgePushRules.ts'))
const web = require(path.join(SRC, 'lib/forgeWebPush.ts'))
const { serviceWorkerSource } = require(path.join(SRC, 'lib/fieldOffline/serviceWorker.ts'))

const ALERT = '00000000-0000-4000-8000-0000000000aa'
const event = (extra = {}) => ({ source_module: 'corrective_actions', event_type: 'assigned', resource_id: ALERT, by_person: true, is_drill: false, event_at: '2026-12-21T10:00:00Z', ...extra })
const emergency = (type = 'issued', extra = {}) => event({ source_module: 'emergency_alerts', event_type: 'emergency_alert_' + type, ...extra })

const newKeys = () => {
  const curve = crypto.createECDH('prime256v1')

  curve.generateKeys()

  return { FORGE_PUSH_PUBLIC_KEY: curve.getPublicKey('base64url'), FORGE_PUSH_PRIVATE_KEY: Buffer.concat([Buffer.alloc(32), curve.getPrivateKey()]).subarray(-32).toString('base64url'), FORGE_PUSH_SUBJECT: 'mailto:push@example.com' }
}

test('only the known push services, over HTTPS, may be called', () => {
  for (const url of [
    'https://fcm.googleapis.com/fcm/send/abc:def',
    'https://updates.push.services.mozilla.com/wpush/v2/abc',
    'https://web.push.apple.com/QABC',
    'https://wns2-by3p.notify.windows.com/w/?token=abc%2b'
  ])
    assert.ok(rules.pushEndpoint(url), url)

  for (const url of [
    'http://fcm.googleapis.com/fcm/send/abc',
    'https://127.0.0.1/x',
    'https://169.254.169.254/latest/meta-data',
    'https://localhost/x',
    'https://[::1]/x',
    'https://postgrest.internal/x',
    'https://evil.example/fcm.googleapis.com',
    'https://fcm.googleapis.com.evil.example/x',
    'https://evilfcm.googleapis.com/x',
    'https://evilnotify.windows.com/x',
    'https://fcm.googleapis.com@127.0.0.1/x',
    'https://user:pass@fcm.googleapis.com/x',
    'https://fcm.googleapis.com:8443/x',
    'https://fcm.googleapis.com\\@127.0.0.1/x',
    'https://fcm.googleapis.com/',
    'https://fcm.googleapis.com/x y',
    'https://fcm.googleapis.com/' + 'x'.repeat(1000),
    'file:///etc/passwd',
    '',
    null,
    { toString: () => 'https://fcm.googleapis.com/x' }
  ])
    assert.equal(rules.pushEndpoint(url), null, String(url))
})

test('a subscription needs a real key and secret', () => {
  const good = { endpoint: 'https://fcm.googleapis.com/fcm/send/a', p256dh: newKeys().FORGE_PUSH_PUBLIC_KEY, auth: crypto.randomBytes(16).toString('base64url') }

  assert.deepEqual(rules.cleanSubscription({ ...good, extra: 1 }), good)
  for (const bad of [{ p256dh: 'x' }, { auth: 'x' }, { auth: undefined }, { endpoint: 'https://example.com/x' }]) assert.equal(rules.cleanSubscription({ ...good, ...bad }), null)
  assert.equal(rules.cleanSubscription(null), null)
})

test('each notice gets its kind', () => {
  const kind = (source_module, event_type) => rules.pushKind({ source_module, event_type })

  assert.equal(kind('emergency_alerts', 'emergency_alert_issued'), 'emergency')
  assert.equal(kind('emergency_alerts', 'emergency_alert_update'), 'emergency')
  assert.equal(kind('emergency_alerts', 'emergency_alert_all_clear'), 'all_clear')
  assert.equal(kind('emergency_alerts', 'emergency_alert_need_help'), 'help')
  for (const type of ['assigned', 'jsa_assigned', 'training_assignment', 'reassigned']) assert.equal(kind('training', type), 'work', type)
  assert.equal(kind('messaging', 'message_received'), 'message')
  assert.equal(kind('messaging', 'announcement_sent'), 'announcement')
  for (const type of ['overdue', 'unassigned_items', 'fleet_dvir_defects']) assert.equal(kind('fleet', type), 'alert', type)
  assert.equal(kind('sanitation', 'task_assigned'), 'alert', 'My Work has no cleaning tasks')
})

test('a push names nobody and nothing, and opens only Field pages', () => {
  const secret = { title: 'Ann Smith is hurt', body: 'Plant 4', link_path: '/workers-comp/1', organization_id: 'org', user_id: 'user' }

  for (const source of [emergency('issued', secret), emergency('need_help', secret), event(secret), event({ ...secret, event_type: 'message_received' }), event({ ...secret, event_type: 'overdue' })]) {
    const message = rules.pushMessage(source)

    assert.doesNotMatch(JSON.stringify(message), /Ann|Plant|workers-comp|"org"|"user"/)
    assert.match(message.url, /^\/field\//)
    assert.ok(JSON.stringify(message).length < 400)
  }

  assert.equal(rules.pushMessage(emergency()).url, `/field/emergency/alerts/${ALERT}`)
  assert.equal(rules.pushMessage(emergency('issued', { resource_id: '../../x' })).url, '/field/emergency')
  assert.equal(rules.pushMessage(emergency(), 2).url, '/field/alerts', 'another company may be open on the phone')
})

test('emergencies stand out, drills say so, and scheduled reminders are quiet', () => {
  assert.equal(rules.pushMessage(emergency()).title, 'Emergency alert')
  assert.equal(rules.pushMessage(emergency('issued', { is_drill: true })).title, 'Drill: emergency alert')
  assert.equal(rules.pushMessage(emergency('need_help', { is_drill: true })).title, 'Drill: someone needs help')
  assert.equal(rules.pushMessage(emergency('issued', { by_person: false })).urgent, true)
  assert.equal(rules.pushMessage(emergency('issued', { by_person: false })).quiet, undefined)
  assert.equal(rules.pushMessage(event({ event_type: 'overdue', by_person: false })).quiet, true)
  assert.equal(rules.pushMessage(event()).quiet, undefined)
  assert.equal(rules.pushMessage(event({ event_type: 'announcement_sent', by_person: false })).quiet, undefined)
  assert.equal(rules.pushMessage(emergency('all_clear')).tag, rules.pushMessage(emergency()).tag, 'the all-clear replaces the alert')
  assert.notEqual(rules.pushMessage(emergency('need_help')).tag, rules.pushMessage(emergency()).tag)
})

test('what the push service answers decides what happens next', () => {
  assert.deepEqual([201, 404, 410, 429, 500, 503, 400, 403, 413, 302].map(rules.pushResult), ['sent', 'gone', 'gone', 'retry', 'retry', 'retry', 'refused', 'refused', 'refused', 'refused'])

  const outcome = (results, extra) => rules.pushOutcome(results, { urgent: false, attempts: 1, ...extra }).status

  assert.equal(outcome(['sent', 'retry']), 'sent')
  assert.equal(outcome(['sent', 'retry'], { urgent: true }), 'pending', 'an emergency tries the other phone again')
  assert.equal(outcome(['sent', 'retry'], { urgent: true, attempts: 5 }), 'sent')
  assert.equal(outcome(['retry']), 'pending')
  assert.equal(outcome(['retry'], { attempts: 5 }), 'failed')
  assert.equal(outcome(['refused', 'gone']), 'failed')
  assert.equal(outcome(['gone']), 'skipped')
  assert.equal(outcome([]), 'skipped')
})

test('the encryption matches the example published in RFC 8291', () => {
  const body = web.encryptPush(
    'When I grow up, I want to be a watermelon',
    { p256dh: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4', auth: 'BTBZMqHH6r4Tts7J_aSIgg' },
    { salt: Buffer.from('DGv6ra1nlYgDCS1FRnbzlw', 'base64url'), privateKey: Buffer.from('yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw', 'base64url') }
  )

  assert.equal(
    body.toString('base64url'),
    'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN'
  )
})

test('the request is signed for its push service, and says how urgent it is', () => {
  const env = newKeys()
  const keys = web.pushKeys(env)
  const phone = { endpoint: 'https://fcm.googleapis.com/fcm/send/abc', p256dh: newKeys().FORGE_PUSH_PUBLIC_KEY, auth: crypto.randomBytes(16).toString('base64url') }
  const { url, headers } = web.pushRequest(keys, phone, { text: '{}', topic: 'forge-emergency-x', urgency: 'high', ttlSeconds: 7199.6 })
  const [, token, key] = headers.Authorization.match(/^vapid t=([^,]+), k=(.+)$/)
  const [head, claims, signature] = token.split('.')
  const point = Buffer.from(env.FORGE_PUSH_PUBLIC_KEY, 'base64url')
  const publicKey = crypto.createPublicKey({ format: 'jwk', key: { kty: 'EC', crv: 'P-256', x: point.subarray(1, 33).toString('base64url'), y: point.subarray(33).toString('base64url') } })
  const { aud, exp, sub } = JSON.parse(Buffer.from(claims, 'base64url'))

  assert.equal(url, phone.endpoint)
  assert.equal(key, env.FORGE_PUSH_PUBLIC_KEY)
  assert.ok(crypto.verify('sha256', Buffer.from(`${head}.${claims}`), { key: publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(signature, 'base64url')))
  assert.deepEqual([aud, sub], ['https://fcm.googleapis.com', 'mailto:push@example.com'])
  assert.ok(exp > Date.now() / 1000 && exp <= Date.now() / 1000 + 24 * 3600)
  assert.deepEqual([headers.TTL, headers.Urgency, headers['Content-Encoding']], ['7199', 'high', 'aes128gcm'])
  assert.match(headers.Topic, /^[A-Za-z0-9_-]{32}$/)
})

test('without a full, matching key pair push is off', () => {
  const env = newKeys()

  assert.ok(web.pushKeys(env))
  assert.ok(web.pushKeys({ ...env, FORGE_PUSH_SUBJECT: 'https://example.com/contact' }))
  for (const key of Object.keys(env)) assert.equal(web.pushKeys({ ...env, [key]: '' }), null, key)
  assert.equal(web.pushKeys({}), null)
  assert.equal(web.pushKeys({ ...env, FORGE_PUSH_PUBLIC_KEY: newKeys().FORGE_PUSH_PUBLIC_KEY }), null, 'keys from two pairs')
  assert.equal(web.pushKeys({ ...env, FORGE_PUSH_SUBJECT: 'push@example.com' }), null)
})

// ---------------------------------------------------------------------------------------------------------------------
// The service worker
// ---------------------------------------------------------------------------------------------------------------------

const worker = ({ base = '/v2', pages = [], shown = [], me = 200 } = {}) => {
  const handlers = {}
  const log = { shown: [], opened: [], went: [], unsubscribed: 0 }

  const self = {
    location: new URL('https://app.example' + base + '/field-sw.js'),
    addEventListener: (type, handler) => (handlers[type] = handler),
    registration: {
      getNotifications: async ({ tag }) => shown.filter(one => one.tag === tag),
      showNotification: async (title, options) => void log.shown.push({ title, ...options }),
      pushManager: { getSubscription: async () => ({ unsubscribe: async () => void log.unsubscribed++ }) }
    },
    clients: {
      openWindow: async url => void log.opened.push(url),
      matchAll: async () =>
        pages.map(page => {
          const client = { visibilityState: 'hidden', ...page, focus: async () => client, navigate: async url => (page.stuck ? Promise.reject(new TypeError('not controlled')) : (log.went.push([page.url, url]), client)) }

          return client
        })
    }
  }

  const fetch = async address => (String(address.url || address).endsWith('/field/offline/me') ? new Response('{}', { status: me }) : { type: 'opaqueredirect', status: 0 })

  vm.runInNewContext(serviceWorkerSource({ base, build: 'b1' }), { self, caches: {}, fetch, URL, Response, Promise, setTimeout, clearTimeout, indexedDB: { open: () => { const request = {}; setImmediate(() => request.onerror()); return request } }, console })

  const run = async (type, extra) => {
    const waits = []

    handlers[type]({ ...extra, waitUntil: work => waits.push(work), respondWith: work => waits.push(work) })
    await Promise.all(waits)
    await new Promise(setImmediate)
    await Promise.all(waits)
  }

  const push = data => run('push', { data: { json: () => (typeof data === 'string' ? JSON.parse(data) : data) } })
  const click = data => run('notificationclick', { notification: { data, close: () => (log.closed = true) } })

  return { log, run, push, click }
}

test('the worker shows a push, under the base path', async () => {
  const { log, push } = worker()

  await push({ title: 'Emergency alert', body: 'Open it', url: '/field/emergency/alerts/1', tag: 'forge-emergency-1', at: 5, urgent: true })
  await push({ title: 'New alert', body: 'Open it', url: '/field/alerts', tag: 'forge-alert', at: 5, quiet: true })
  assert.deepEqual([log.shown[0].data.url, log.shown[0].requireInteraction, log.shown[0].renotify, log.shown[0].silent], ['https://app.example/v2/field/emergency/alerts/1', true, true, false])
  assert.deepEqual([log.shown[1].requireInteraction, log.shown[1].renotify, log.shown[1].silent], [false, false, true])
  assert.equal(log.shown[0].icon, '/v2/android-chrome-192x192.png')
})

test('a push that can’t be read still shows something, and never opens another address', async () => {
  const { log, push } = worker()

  await push('not json')

  for (const url of ['/dashboard', '//evil.example/field', 'https://evil.example/field', '/field/../dashboard', '/fieldwork', '@evil.example/field', null, 7]) await push({ title: 'x', url })
  assert.equal(log.shown.length, 9)
  for (const { data } of log.shown) assert.equal(data.url, 'https://app.example/v2/field/alerts')
})

test('an older message that arrives late doesn’t replace the newer one', async () => {
  const { log, push } = worker({ shown: [{ title: 'Emergency alert: all clear', body: 'b', tag: 'forge-emergency-1', data: { url: 'u', at: 10 } }] })

  await push({ title: 'Emergency alert', tag: 'forge-emergency-1', at: 5 })
  assert.deepEqual([log.shown[0].title, log.shown[0].data.at, log.shown[0].silent], ['Emergency alert: all clear', 10, true])
  await push({ title: 'Emergency alert', tag: 'forge-emergency-1', at: 11 })
  assert.equal(log.shown[1].title, 'Emergency alert')
})

test('a tap uses an open Field window, never one of 1.0 or the full site', async () => {
  const target = 'https://app.example/v2/field/work'
  const one = worker({ pages: [{ url: 'https://app.example/field' }, { url: 'https://app.example/v2/dashboard' }, { url: 'https://app.example/v2/field/me' }] })

  await one.click({ url: target })
  assert.deepEqual([one.log.went, one.log.opened, one.log.closed], [[['https://app.example/v2/field/me', target]], [], true])

  const none = worker({ pages: [{ url: 'https://app.example/field' }] })

  await none.click({ url: target })
  assert.deepEqual([none.log.went, none.log.opened], [[], [target]])

  const stuck = worker({ pages: [{ url: 'https://app.example/v2/field', stuck: true }] })

  await stuck.click({ url: target })
  assert.deepEqual(stuck.log.opened, [target])
  await stuck.click(null)
  assert.equal(stuck.log.opened[1], 'https://app.example/v2/field/alerts')
})

test('a worker that finds the person signed out ends their notifications', async () => {
  const visit = { request: { url: 'https://app.example/v2/field', mode: 'navigate', method: 'GET' } }
  const out = worker({ me: 401 })
  const still = worker({ me: 200 })

  await out.run('fetch', visit)
  await still.run('fetch', visit)
  assert.deepEqual([out.log.unsubscribed, still.log.unsubscribed], [1, 0])
})

test('the worker says it can show notifications when asked', async () => {
  const answers = []

  await worker().run('message', { data: { type: 'CAN_PUSH' }, ports: [{ postMessage: answer => answers.push(answer) }] })
  assert.deepEqual(answers, [true])
})
