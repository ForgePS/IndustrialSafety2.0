/**
 * Field slice F7a (working without a connection): unit tests for the rules, the queue and the service worker
 * (src/lib/fieldOffline). The queue runs over a store and a server in memory; the worker runs in a sandbox.
 * Run: node --experimental-strip-types --test apps/web/tests/field-f7-rules.test.cjs
 */
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const path = require('path')
const vm = require('vm')
const ts = require('typescript')

const SRC = path.join(__dirname, '../src')

const rules = require(path.join(SRC, 'lib/fieldOffline/rules.ts'))

/** queue.ts imports the rules by the app's "@/" alias, which node doesn't know. */
const { createQueue } = (() => {
  const { outputText } = ts.transpileModule(fs.readFileSync(path.join(SRC, 'lib/fieldOffline/queue.ts'), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } })
  const file = { exports: {} }

  new Function('module', 'exports', 'require', outputText)(file, file.exports, name => {
    assert.equal(name, '@/lib/fieldOffline/rules')

    return rules
  })

  return file.exports
})()

const { serviceWorkerSource } = require(path.join(SRC, 'lib/fieldOffline/serviceWorker.ts'))

const id = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const ORG = id(1)
const ANN = id(2)
const BEN = id(3)
const FORM = id(10)
const INSPECTION = id(11)
const Q1 = id(21)
const Q2 = id(22)
const DAY = 86_400_000
const owner = (userId = ANN, organizationId = ORG) => ({ scope: rules.scopeKey({ organizationId, userId }), organizationId, userId, organizationName: 'Demo' })

// ---------------------------------------------------------------------------------------------------------------------
// Rules
// ---------------------------------------------------------------------------------------------------------------------

test('saved copies expire, LOTO after a day', () => {
  const now = Date.UTC(2026, 11, 21)

  assert.equal(rules.cacheFresh('forms', now - 6 * DAY, now), true)
  assert.equal(rules.cacheFresh('forms', now - 8 * DAY, now), false)
  assert.equal(rules.cacheFresh('loto', now - 23 * 3_600_000, now), true)
  assert.equal(rules.cacheFresh('loto', now - 25 * 3_600_000, now), false)
  assert.equal(rules.cacheFresh('forms', now + DAY, now), false, 'a copy from the future means the clock was changed')
})

test('the offline pages open only for the last confirmed person, for 7 days', () => {
  const now = Date.UTC(2026, 11, 21)
  const person = { organizationId: ORG, userId: ANN, organizationName: 'Demo', personName: 'Ann', seenAt: now - 6 * DAY }

  assert.equal(rules.activePersonValid(person, now), true)
  assert.equal(rules.activePersonValid({ ...person, seenAt: now - 8 * DAY }, now), false)
  assert.equal(rules.activePersonValid(null, now), false)
  assert.equal(rules.activePersonValid({ ...person, userId: 'x' }, now), false)
})

test('saved copies are cut to their limits, and say what was left out', () => {
  const many = Array.from({ length: 70 }, (_, index) => ({ index }))

  assert.deepEqual([rules.boundItems('loto', many).items.length, rules.boundItems('loto', many).omitted], [60, 10])

  const big = rules.boundItems('reports', [{ text: 'x'.repeat(2_000_000) }])

  assert.deepEqual([big.items.length, big.omitted], [0, 1])
})

test('addresses open the right offline page; the rest say they need a connection', () => {
  const cases = {
    '/field': { view: 'home' },
    '/field/forms': { view: 'forms' },
    [`/field/forms/${FORM}?assignment=${Q1}`]: { view: 'form', id: FORM },
    [`/field/inspections/${INSPECTION}`]: { view: 'inspection', id: INSPECTION },
    '/field/report/hazard': { view: 'report_kind', slug: 'hazard' },
    '/field/report/incident': { view: 'online_only', reason: 'incident' },
    '/field/report/near-miss': { view: 'online_only', reason: 'incident' },
    [`/field/loto/${FORM}`]: { view: 'loto_procedure', id: FORM },
    [`/field/loto/lockouts/${FORM}`]: { view: 'online_only', reason: 'loto' },
    [`/field/permits/${FORM}`]: { view: 'online_only', reason: 'permit' },
    [`/field/equipment/${FORM}`]: { view: 'online_only', reason: 'service_status' },
    [`/field/dvir/${FORM}`]: { view: 'online_only', reason: 'dvir' },
    '/field/supplies/request': { view: 'online_only', reason: 'supplies' },
    [`/field/cranes/${FORM}/inspect`]: { view: 'online_only', reason: 'module_check' },
    '/field/manufacturing': { view: 'online_only', reason: 'module_check' },
    '/field/unsent': { view: 'unsent' },
    '/dashboard': { view: 'online_only', reason: 'other' }
  }

  for (const [address, view] of Object.entries(cases)) assert.deepEqual(rules.offlineView(address), view, address)
  for (const text of Object.values(rules.ONLINE_ONLY)) assert.match(text, /connection/)
})

test('only a clear answer about the item counts', () => {
  assert.equal(rules.outcomeOf(200, { status: 'done', result: 1 }).status, 'done')
  assert.equal(rules.outcomeOf(200, { status: 'rejected', error: 'No' }).status, 'rejected')
  assert.equal(rules.outcomeOf(200, { status: 'busy' }).status, 'busy')
  assert.equal(rules.outcomeOf(401, null).status, 'signed_out')
  assert.equal(rules.outcomeOf(409, { code: 'other_person' }).status, 'other_person')
  for (const [status, body] of [[200, null], [200, '<html>'], [404, null], [409, null], [500, { status: 'done' }], [503, null]]) assert.equal(rules.outcomeOf(status, body).status, 'unreachable', `${status}`)
})

test('answers merge: mine, theirs, or a conflict', () => {
  const none = { value: null, notes: null }
  const sent = (value, base, notes = null) => ({ value, notes, base })
  const merge = (now, mine) => rules.mergeAnswer(now, mine, 'pass_fail_na')

  assert.equal(merge(none, sent('pass', none)), 'take')
  assert.equal(merge({ value: 'pass', notes: null }, sent('pass', none)), 'keep', 'already there: a repeat')
  assert.equal(merge({ value: 'fail', notes: 'Loose' }, sent('pass', { value: 'pass', notes: null })), 'keep', 'not changed here')
  assert.equal(merge({ value: 'fail', notes: 'Loose' }, sent('pass', none)), 'conflict')
  assert.equal(merge({ value: 'FAIL', notes: ' ' }, sent('fail', none)), 'keep', 'case and blanks do not matter')
  assert.equal(rules.mergeAnswer({ value: '12.5', notes: null }, sent('12,5', none), 'number'), 'keep')
})

// ---------------------------------------------------------------------------------------------------------------------
// The queue
// ---------------------------------------------------------------------------------------------------------------------

const setup = () => {
  let rows = []
  let photos = new Map()
  let seq = 0
  let next = 1000
  const arrived = []
  const receipts = new Set()

  /** What the server does with each send, in order; afterwards it accepts. Repeats answer done without doing it again. */
  const script = []

  const store = {
    list: async scope => structuredClone(rows.filter(row => row.scope === scope).sort((a, b) => a.seq - b.seq)),
    change: async (scope, decide) => {
      const { change, result } = decide(await store.list(scope))

      rows = rows.filter(row => !(change.remove || []).includes(row.id))
      for (const gone of change.remove || []) photos.delete(gone)
      for (const row of change.put || []) rows = rows.map(old => (old.seq === row.seq ? structuredClone(row) : old))
      for (const row of change.add || []) rows.push({ ...structuredClone(row), seq: ++seq })
      for (const photo of change.photos || []) photos.set(photo.id, photo)

      return result
    }
  }

  const locks = new Map()

  const deps = {
    store,
    lock: (name, run) => {
      const turn = (locks.get(name) || Promise.resolve()).then(run, run)

      locks.set(name, turn)

      return turn
    },
    newId: () => id(++next),
    now: () => 1,
    send: async item => {
      const step = script.shift() || 'ok'

      if (step === 'offline') return { status: 'unreachable' }
      if (step === 'crash') throw new Error('dropped')
      if (typeof step === 'object') return await step
      if (!receipts.has(item.id)) arrived.push(item)
      receipts.add(item.id)

      return step === 'lost' ? { status: 'unreachable' } : { status: 'done', result: { id: item.id } }
    }
  }

  return { queue: createQueue(deps), again: () => createQueue(deps), script, arrived, photos, rows: () => rows, store }
}

const form = (n = 1) => ({ kind: 'form.submit', group: `form:${n}`, label: `Form ${n}`, href: '/field/forms', payload: { n, answers: {} } })
const photo = (group, photoId) => ({ id: photoId, kind: 'photo', group, label: 'Photo', href: null, payload: { size: 3 }, photo: { bytes: new ArrayBuffer(3), type: 'image/png', name: 'a.png' } })
const none = { value: null, notes: null }
const answers = values => Object.fromEntries(Object.entries(values).map(([key, value]) => [key, { value, notes: null, base: none }]))
const about = { group: `inspection:${INSPECTION}`, label: 'Inspection', href: null }

test('a lost answer: the item stays, is sent again with the same id, and is done once', async () => {
  const { queue, script, arrived, rows } = setup()

  script.push('lost')
  assert.equal((await queue.submit(owner(), [form()])).status, 'queued')
  assert.equal(rows().length, 1)
  assert.equal(await queue.flush(owner().scope), 'idle')
  assert.equal(arrived.length, 1)
  assert.equal(rows().length, 0)
})

test('items go in the order they were done, and stop at the first without an answer', async () => {
  const { queue, script, arrived } = setup()

  script.push('offline')
  await queue.submit(owner(), [form(1)])
  script.push('crash')
  await queue.submit(owner(), [form(2)])
  await queue.flush(owner().scope)
  assert.deepEqual(arrived.map(item => item.payload.n), [1, 2])
})

test('closing the app in the middle of sending loses nothing', async () => {
  const { queue, again, script, arrived, rows } = setup()

  script.push('offline')
  await queue.submit(owner(), [form()])
  for (const row of rows()) row.state = 'sending'
  await again().flush(owner().scope)
  assert.equal(arrived.length, 1)
})

test('two senders at once send an item once', async () => {
  const { queue, script, arrived } = setup()

  script.push('offline')
  await queue.submit(owner(), [form()])
  await Promise.all([queue.flush(owner().scope), queue.flush(owner().scope)])
  assert.equal(arrived.length, 1)
})

test('a refusal is kept with its reason, and holds back only its own record', async () => {
  const { queue, script, arrived, rows } = setup()

  script.push({ status: 'rejected', error: 'Closed' })

  const group = 'report:1'
  const outcome = await queue.submit(owner(), [{ ...form(1), group }, photo(group, id(50))])

  assert.deepEqual([outcome.status, outcome.error], ['rejected', 'Closed'])
  await queue.submit(owner(), [form(2)])
  assert.deepEqual(arrived.map(item => item.payload.n), [2])
  assert.deepEqual(rows().map(row => row.state), ['rejected', 'waiting'])

  // Dealt with: the photo behind it goes too.
  assert.equal((await queue.retry(owner().scope, outcome.id)).status, 'done')
  assert.equal(rows().length, 0)
})

test('another person on the phone: their queue is untouched and unseen', async () => {
  const { queue, script, arrived, store } = setup()

  script.push('offline')
  await queue.submit(owner(ANN), [form(1)])
  await queue.submit(owner(BEN), [form(2)])
  assert.deepEqual(arrived.map(item => item.userId), [BEN])
  assert.equal((await store.list(owner(BEN).scope)).length, 0)
  assert.equal((await store.list(owner(ANN).scope)).length, 1)

  // Signed out, or someone else signed in: sending stops, nothing is lost.
  for (const status of ['signed_out', 'other_person']) {
    script.push({ status })
    assert.equal(await queue.flush(owner(ANN).scope), status)
  }

  assert.equal((await store.list(owner(ANN).scope)).length, 1)
})

test('inspection answers gather into one item until it has been tried', async () => {
  const { queue, script, rows, arrived } = setup()
  const { scope } = owner()

  script.push('offline')
  await queue.submit(owner(), [form()])
  script.push('offline')
  await queue.submitAnswers(owner(), about, INSPECTION, answers({ [Q1]: 'pass' }))

  const first = rows()[1].id

  script.push('offline')
  await queue.submitAnswers(owner(), about, INSPECTION, { [Q1]: { value: 'fail', notes: 'Bent', base: { value: 'pass', notes: null } } })
  assert.equal(rows().length, 2)
  assert.notEqual(rows()[1].id, first, 'changed content never goes under an id the server may know')
  assert.deepEqual(rows()[1].payload.answers[Q1], { value: 'fail', notes: 'Bent', base: none }, 'the base is what the server had')

  // Tried, with no answer: it may have arrived, so it is sent again as it was and later answers follow it.
  script.push('ok', 'lost')
  await queue.flush(scope)
  script.push('offline')
  await queue.submitAnswers(owner(), about, INSPECTION, answers({ [Q2]: 'na' }))
  assert.equal(rows().length, 2)
  await queue.flush(scope)
  assert.deepEqual(arrived.map(item => item.kind), ['form.submit', 'inspection.answers', 'inspection.answers'])
})

test('someone else answered: using mine settles it', async () => {
  const { queue, script, rows, arrived } = setup()
  const current = { value: 'fail', notes: 'Loose' }

  script.push({ status: 'rejected', error: 'Someone else answered', detail: { conflicts: [{ itemId: Q1, prompt: 'Guards', current }] } })
  await queue.submitAnswers(owner(), about, INSPECTION, answers({ [Q1]: 'pass', [Q2]: 'pass' }))
  await queue.submitAnswers(owner(), about, INSPECTION, { [Q1]: { value: 'pass', notes: null, base: current } })
  assert.equal(rows().length, 0)
  assert.deepEqual(arrived[0].payload.answers[Q1].base, current, 'knowingly replaces theirs')
  assert.deepEqual(arrived[0].payload.answers[Q2].base, none)
})

test('a refused completion opens again without losing an answer', async () => {
  const { queue, script, rows } = setup()

  script.push({ status: 'rejected', error: 'Note missing', detail: { itemErrors: { [Q1]: 'Add a note' } } })

  const outcome = await queue.submit(owner(), [{ ...about, kind: 'inspection.complete', payload: { inspectionId: INSPECTION, critical: [Q1], answers: { ...answers({ [Q1]: 'fail' }), [Q2]: { ...none, base: none } } } }])
  const item = await queue.reopenCompletion(owner().scope, outcome.id)

  assert.deepEqual(item.payload.critical, [Q1])
  assert.deepEqual(rows().map(row => [row.kind, row.state, Object.keys(row.payload.answers)]), [['inspection.answers', 'waiting', [Q1]]])
})

test('deleting a photo takes it off the form that is still waiting', async () => {
  const { queue, script, rows, photos } = setup()
  const group = 'form:1'

  script.push({ status: 'rejected', error: 'Not an image' })
  await queue.submit(owner(), [photo(group, id(50))])
  await queue.submit(owner(), [{ ...form(1), payload: { answers: { pics: [id(50), id(51)], note: 'x' } } }])
  assert.equal(photos.size, 1)
  await queue.discard(owner().scope, item => item.id === id(50))
  assert.deepEqual(rows()[0].payload.answers, { pics: [id(51)], note: 'x' })
  assert.equal(photos.size, 0)
})

test('a full phone refuses new work and drops none', async () => {
  const { queue, script, rows } = setup()

  script.push('offline')
  await queue.submit(owner(), Array.from({ length: rules.MAX_QUEUE_ITEMS }, (_, n) => form(n)))
  assert.equal(rows().length, rules.MAX_QUEUE_ITEMS)
  assert.equal((await queue.submit(owner(), [form(999)])).status, 'full')
  assert.equal(rows().length, rules.MAX_QUEUE_ITEMS)
})

test('a slow network stops holding the person, and still sends', async () => {
  const { queue, script, arrived } = setup()
  let release

  script.push(new Promise(done => (release = done)))

  const outcome = await queue.submit(owner(), [form()], 30)

  assert.equal(outcome.status, 'queued')
  release({ status: 'unreachable' })
  await queue.flush(owner().scope)
  assert.equal(arrived.length, 1)
})

// ---------------------------------------------------------------------------------------------------------------------
// The service worker
// ---------------------------------------------------------------------------------------------------------------------

const worker = ({ base = '', build = 'b1', respond }) => {
  const stores = new Map()
  const handlers = {}
  const origin = 'https://app.example'
  const key = url => new URL(url.url || url, origin).pathname

  const caches = {
    open: async name => {
      if (!stores.has(name)) stores.set(name, new Map())
      const store = stores.get(name)

      return { match: async url => store.get(key(url))?.clone(), put: async (url, response) => void store.set(key(url), response) }
    },
    keys: async () => [...stores.keys()],
    delete: async name => stores.delete(name)
  }

  const requests = []

  const self = {
    location: new URL(origin + base + '/field-sw.js'),
    addEventListener: (type, handler) => (handlers[type] = handler),
    skipWaiting: () => (self.skipped = true),
    clients: { claim: async () => {} }
  }

  const fetch = async (input, options) => {
    requests.push([key(input), options])

    return respond(key(input), input)
  }

  vm.runInNewContext(serviceWorkerSource({ base, build }), { self, caches, fetch, URL, Response, Promise, setTimeout, clearTimeout, indexedDB: null, console })

  const run = async (type, event = {}) => {
    const waits = []
    let answer

    handlers[type]({ ...event, waitUntil: promise => waits.push(promise), respondWith: promise => (answer = promise) })
    await Promise.all(waits)

    return answer
  }

  const get = (address, mode = 'cors', method = 'GET') => run('fetch', { request: { url: new URL(address, origin).href, mode, method } })

  return { run, get, stores, requests, self }
}

const SHELL = base => `<link href="${base}/_next/static/css/a.css"><script src="${base}/_next/static/chunks/app/field-offline/page-1.js"></script><script>push("static/chunks/app/(x)/2.js")</script>`

const online = base => async address => {
  if (address.endsWith('/field-offline')) return new Response(SHELL(base))
  if (address.endsWith('.css')) return new Response('@font-face{src:url(/BASE/_next/static/media/f.woff2)}'.replace('/BASE', base))

  return new Response('live ' + address)
}

test('the worker keeps the offline page and its files, asked for without cookies', async () => {
  for (const base of ['', '/v2']) {
    const { run, stores, requests } = worker({ base, respond: online(base) })

    await run('install')
    assert.deepEqual([...stores.keys()], [`forge-field-shell:${base}:b1`])
    assert.deepEqual([...[...stores.values()][0].keys()].sort(), [`${base}/_next/static/chunks/app/(x)/2.js`, `${base}/_next/static/chunks/app/field-offline/page-1.js`, `${base}/_next/static/css/a.css`, `${base}/_next/static/media/f.woff2`, `${base}/field-offline`].sort())
    for (const [address, options] of requests) assert.equal(options.credentials, 'omit', address)
  }
})

test('the worker answers only for Field pages and its own files', async () => {
  const { run, get } = worker({ base: '/v2', respond: online('/v2') })

  await run('install')

  for (const address of ['/v2/dashboard', '/v2/fieldwork', '/v2/field-offline', '/field', '/', '/legacy/field/x', 'https://other.example/v2/field']) assert.equal(await get(address, 'navigate'), undefined, address)
  for (const address of ['/v2/field/offline/data', '/v2/field/forms?_rsc=1', '/v2/api/evidence/1', '/_next/static/chunks/a.js']) assert.equal(await get(address), undefined, address)
  assert.equal(await get('/v2/field', 'navigate', 'POST'), undefined)
  assert.equal(await (await get('/v2/field/forms', 'navigate')).text(), 'live /v2/field/forms')
})

test('an unreachable Field page shows the offline page; an error page of the app does not', async () => {
  let mode = 'up'
  const base = '/v2'

  const { run, get, stores } = worker({
    base,
    respond: async address => {
      if (mode === 'down') throw new TypeError('Failed to fetch')
      if (mode === 'deploying') return new Response('Bad gateway', { status: 502 })
      if (mode === 'missing') return new Response('Not found', { status: 404 })

      return online(base)(address)
    }
  })

  await run('install')

  const before = [...stores.values()][0].size

  for (mode of ['down', 'deploying']) assert.equal(await (await get('/v2/field/forms', 'navigate')).text(), SHELL(base), mode)
  mode = 'down'
  assert.match(await (await get('/v2/_next/static/css/a.css')).text(), /font-face/)
  mode = 'missing'
  assert.equal((await get('/v2/field/forms/x', 'navigate')).status, 404)
  assert.equal([...stores.values()][0].size, before, 'no visited page is ever kept')
})

test('a new version waits to be asked, and cleans up only after itself', async () => {
  const { run, stores, self } = worker({ base: '/v2', build: 'b2', respond: online('/v2') })

  for (const name of ['forge-field-shell:/v2:b1', 'forge-field-shell::b1', 'someone-elses']) stores.set(name, new Map())
  await run('install')
  assert.equal(self.skipped, undefined)
  await run('message', { data: { type: 'SKIP_WAITING' } })
  assert.equal(self.skipped, true)
  await run('activate')
  assert.deepEqual([...stores.keys()].sort(), ['forge-field-shell:/v2:b2', 'forge-field-shell::b1', 'someone-elses'].sort())
})

test('the worker never touches the queue', () => {
  const source = serviceWorkerSource({ base: '', build: 'x' })

  assert.doesNotMatch(source, /objectStore\('(queue|photos)'\)|deleteDatabase/)
  assert.match(fs.readFileSync(path.join(SRC, 'middleware.ts'), 'utf8'), /field-sw\\\\\.js\$\|field-offline\$/)
})

test('a Forge Support session has no Field access, so a customer’s data is never saved on a support phone', async () => {
  const { isSupportReadOnlyPermission } = await import('../src/lib/forgeSupportAccessRules.ts')

  assert.equal(isSupportReadOnlyPermission({ permissionKey: 'field.access', action: 'access' }), false)
  assert.equal(isSupportReadOnlyPermission({ permissionKey: 'field.access' }), false)
})

test('an item the server keeps failing on is set aside, not lost; a lost connection never does that', () => {
  const item = { id: 'a', state: 'sending', attempts: rules.MAX_SERVER_FAILURES }
  const failed = rules.outcomeOf(500, { error: 'crash' })
  const early = rules.applyOutcome({ ...item, attempts: 3 }, failed)
  const late = rules.applyOutcome(item, failed)

  assert.deepEqual([early.remove, early.stop, early.item.state], [false, true, 'waiting'])
  assert.deepEqual([late.remove, late.stop, late.item.state], [false, false, 'rejected'])

  for (const status of [0, 404, 502, 503]) assert.equal(rules.applyOutcome({ ...item, attempts: 999 }, rules.outcomeOf(status, null)).item.state, 'waiting')
})
