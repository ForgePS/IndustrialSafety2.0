/**
 * The company write guard's rules, and a check that no way to write goes around it (docs/COMPANY_WRITE_GUARD.md).
 *
 *   node --experimental-strip-types --test tests/company-write-guard.test.cjs
 */
const assert = require('node:assert/strict')
const { readFileSync, readdirSync } = require('node:fs')
const { join, relative, sep } = require('node:path')
const test = require('node:test')

const rules = require('../src/lib/companyWriteRules.ts')

const SRC = join(__dirname, '..', 'src')
const APP = join(SRC, 'app')

const filesUnder = dir =>
  readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const path = join(dir, entry.name)

    return entry.isDirectory() ? filesUnder(path) : /\.(ts|tsx)$/.test(entry.name) ? [path] : []
  })

const read = path => readFileSync(path, 'utf8')
const name = path => relative(SRC, path).split(sep).join('/')

/** The address of an app file: its folder, without route groups. */
const address = path =>
  '/' +
  relative(APP, join(path, '..'))
    .split(sep)
    .filter(part => part && !/^\(.*\)$/.test(part))
    .join('/')

const files = filesUnder(SRC)
const appFiles = files.filter(path => path.startsWith(APP + sep))

test('which writes are checked', () => {
  assert.equal(rules.isCheckedWrite('GET', '/dashboard'), false)
  assert.equal(rules.isCheckedWrite('POST', '/dashboard'), true)
  assert.equal(rules.isCheckedWrite('delete', '/documents/1/versions/2'), true)
  assert.equal(rules.isCheckedWrite('POST', '/scan/abc/report'), false)
  assert.equal(rules.isCheckedWrite('POST', '/scanners'), true, 'a longer name isn’t an exempt path')
  assert.equal(rules.isCheckedWrite('POST', '/field/report'), true)
  assert.equal(rules.isCheckedWrite('POST', '/field/offline/sync'), false)
})

test('when a write is refused', () => {
  const write = { sent: 'a', fromBrowser: true, openId: 'a', companies: 2 }

  assert.equal(rules.refusesWrite(write), false)
  assert.equal(rules.refusesWrite({ ...write, openId: 'b' }), true)
  assert.equal(rules.refusesWrite({ ...write, openId: 'b', companies: 1 }), true, 'the person left the page’s company')
  assert.equal(rules.refusesWrite({ ...write, openId: null, companies: 0 }), true)
  assert.equal(rules.refusesWrite({ ...write, sent: rules.NO_COMPANY, openId: null, companies: 0 }), false)
  assert.equal(rules.refusesWrite({ ...write, sent: 'change', openId: 'b' }), true, 'no word gets a write through')
  assert.equal(rules.refusesWrite({ ...write, sent: null }), true, 'several companies and no way to tell')
  assert.equal(rules.refusesWrite({ ...write, sent: null, companies: 1 }), false)
  assert.equal(rules.refusesWrite({ ...write, sent: null, fromBrowser: false }), false)
})

test('nothing in the browser writes without going through fetch', () => {
  const around = files.filter(path => /new XMLHttpRequest|sendBeacon\(|\baxios\b/.test(read(path))).map(name)

  assert.deepEqual(around, [], 'only fetch carries the page’s company; add the header there too')
})

test('forms that post as a page load go only to exempt addresses', () => {
  const posts = files.flatMap(path =>
    [...read(path).matchAll(/<form[^>]*method=['"]post['"][^>]*action=\{appPath\('([^']+)'\)\}/gi)].map(match => match[1])
  )

  assert.ok(posts.length, 'the pattern still finds the ones there are')
  assert.deepEqual(posts.filter(path => !rules.isExemptWrite(path)), [], 'a plain post has no header')
})

test('the middleware sees every address that takes a write', () => {
  const source = read(join(SRC, 'middleware.ts'))
  const matcher = new RegExp('^' + source.match(/'(\/\(\(\?!.*)'\s*\n\s*\]/)[1].replace(/\\\\/g, '\\') + '$')
  const writes = appFiles.filter(path => /route\.ts$/.test(path) && /export (async function|const) (POST|PUT|PATCH|DELETE)\b/.test(read(path))).map(address)

  assert.ok(writes.length > 50)
  assert.deepEqual(writes.filter(path => !matcher.test(path)), [])
  assert.match(source, /updateCognitoSession\(request, refuseWrite\)/)
  assert.match(source, /updateSession\(request, [\w.]+, refuseWrite\)/)
})

test('exempt addresses don’t use the open company', () => {
  // These check the company themselves, or are the change of company.
  const own = /^app\/(field\/offline|field\/push|api\/active-company)\//
  const usesOpen = /\b(getTenantContext|requireTenantPermission|fieldSession|requireMember)\(/

  const wrong = appFiles.filter(path => rules.isExemptWrite(address(path)) && !own.test(name(path)) && usesOpen.test(read(path))).map(name)

  assert.deepEqual(wrong, [], 'these would save to the open company without the check')
})

test('every page of the app marks its company, or is exempt or public', () => {
  const guarded = [join(APP, '(back)', 'layout.tsx'), join(SRC, 'components', 'field', 'FieldFrame.tsx')]

  for (const path of guarded) assert.match(read(path), /<CompanyGuard /, name(path))

  assert.match(read(join(APP, 'layout.tsx')), /<CompanyGuardDialog \/>/, 'the dialog outlives the page')

  // A new top-level folder has to be put in one of these on purpose.
  const PUBLIC = ['(front)', 'q', 'loto-print', 'field-offline', 'field-sw.js', '[...not-found]']
  const MARKED = ['(back)', 'field']

  const unknown = readdirSync(APP, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && entry.name !== 'api')
    .map(entry => entry.name)
    .filter(folder => !PUBLIC.includes(folder) && !MARKED.includes(folder) && !rules.isExemptWrite('/' + folder))

  assert.deepEqual(unknown, [])
})
