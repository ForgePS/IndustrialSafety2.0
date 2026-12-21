/**
 * 2.0 runs under BASEPATH=/v2 on AWS, and fetch does not add the base path, so a client fetch('/x') reaches 1.0's
 * CloudFront behaviour (static files, GET only) and every upload fails there. Plain <a href> and window.location have the
 * same gap. That code wraps app URLs in appPath() (src/lib/appPath.ts); this test keeps it that way.
 * Run: node --experimental-strip-types --test apps/web/tests/app-path.test.cjs
 */
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const path = require('path')

const SRC = path.join(__dirname, '../src')

const sourceFiles = dir =>
  fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const full = path.join(dir, entry.name)

    if (entry.isDirectory()) return sourceFiles(full)

    return /\.(ts|tsx)$/.test(entry.name) ? [full] : []
  })

test('appPath puts the build-time base path in front', () => {
  const load = () => {
    delete require.cache[require.resolve(path.join(SRC, 'lib/appPath.ts'))]

    return require(path.join(SRC, 'lib/appPath.ts'))
  }

  const before = process.env.NEXT_PUBLIC_FORGE_BASEPATH

  try {
    delete process.env.NEXT_PUBLIC_FORGE_BASEPATH
    assert.equal(load().appPath('/company/settings/logo'), '/company/settings/logo')
    process.env.NEXT_PUBLIC_FORGE_BASEPATH = '/v2'
    assert.equal(load().appPath('/company/settings/logo'), '/v2/company/settings/logo')
  } finally {
    if (before === undefined) delete process.env.NEXT_PUBLIC_FORGE_BASEPATH
    else process.env.NEXT_PUBLIC_FORGE_BASEPATH = before
  }
})

test('no fetch of a root-relative app URL without appPath', () => {
  const offenders = sourceFiles(SRC).flatMap(file =>
    fs
      .readFileSync(file, 'utf8')
      .split('\n')
      .map((line, index) => ({ line, index }))
      .filter(({ line }) => /\bfetch\(\s*['"`]\//.test(line))
      .map(({ index }) => `${path.relative(SRC, file)}:${index + 1}`)
  )

  assert.deepEqual(offenders, [])
})

/** The href expression of every plain <a>, with its line. Attributes may be on their own lines. */
const anchorHrefs = text =>
  [...text.matchAll(/<a\s(?:[^>]|=>)*?\bhref=/g)].map(match => {
    const start = match.index + match[0].length
    let end = start

    if (text[start] === '{') {
      for (let depth = 0; end < text.length; end++) {
        if (text[end] === '{') depth++
        if (text[end] === '}' && --depth === 0) break
      }
    } else end = text.indexOf(text[start], start + 1)

    // {expression} without its braces, or 'text' with its quotes.
    const href = text[start] === '{' ? text.slice(start + 1, end).trim() : text.slice(start, end + 1)

    return { href, line: text.slice(0, start).split('\n').length }
  })

// Hrefs that need no base path: already prefixed, not an app path, or a full URL held in a variable.
const PREFIXED = /^(appPath\(|`\$\{(basePath|process\.env\.BASEPATH \|\| '')\}\/|\(process\.env\.BASEPATH \|\| ''\) \+)/
const NOT_APP_PATH = /^['"`](mailto:|tel:|https?:|#|\?)/
const FULL_URLS = new Set(['issue.external_url', 'l.issue.external_url', 'part.href', 'photo.url', 'platformOrigin', '"${escapeHtml(link)}"'])
const anchorOk = href => PREFIXED.test(href) || NOT_APP_PATH.test(href) || FULL_URLS.has(href)

// location = '/x', location.href = '/x', location.assign('/x'), location.replace('/x'), window.open('/x'), also after ||.
const RAW_LOCATION =
  /(?:\b(?:window|document|globalThis)\.location(?:\.href)?\s*=(?!=)|(?<![\w.])location\.href\s*=(?!=)|\blocation\.(?:assign|replace)\(|\bwindow\.open\()(?:[^\n]*(?:\|\||\?\??|:)\s*|\s*)['"`]\//

const rawLocationLines = text =>
  [...text.matchAll(new RegExp(RAW_LOCATION, 'g'))].map(match => text.slice(0, match.index).split('\n').length)

const offendersIn = find =>
  sourceFiles(SRC).flatMap(file => find(fs.readFileSync(file, 'utf8')).map(found => `${path.relative(SRC, file)}:${found}`))

test('the anchor and location checks catch raw app URLs', () => {
  const bad = ["<a href='/x'>", '<a href="/x">', "<a href={'/x/' + id}>", '<a href={`/x/${id}`}>', "<a\n  onClick={() => go()}\n  href={exportHref('csv')}\n>", '<a href={csvHref} download>']
  const good = ["<a href={appPath('/x')}>", '<a href={`${basePath}/x`}>', "<a href='#top'>", '<a href={`mailto:${email}`}>', '<a href={part.href}>', "<Link href='/x'>"]

  for (const text of bad) assert.equal(anchorHrefs(text).filter(({ href }) => !anchorOk(href)).length, 1, text)
  for (const text of good) assert.equal(anchorHrefs(text).filter(({ href }) => !anchorOk(href)).length, 0, text)

  const badLocation = ["window.location.assign('/x')", "window.location.href = '/x?y=' + id", "window.location = `/x`", "location.replace('/x')", "window.location.assign(url || '/')", "window.open('/x')"]
  const goodLocation = ["window.location.assign(appPath('/x'))", "window.location.assign(url || appPath('/'))", "if (window.location.pathname === '/x') return", "const location = '/x'", "window.open(result.url, '_blank')"]

  for (const text of badLocation) assert.equal(rawLocationLines(text).length, 1, text)
  for (const text of goodLocation) assert.equal(rawLocationLines(text).length, 0, text)
})

test('no plain <a href> to an app URL without appPath', () => {
  const offenders = offendersIn(text => anchorHrefs(text).filter(({ href }) => !anchorOk(href)).map(({ href, line }) => `${line} ${href}`))

  assert.deepEqual(offenders, [], 'Wrap the href in appPath(). A variable that always holds a full URL goes in FULL_URLS.')
})

test('no location change to a root-relative app URL without appPath', () => {
  assert.deepEqual(offendersIn(rawLocationLines), [])
})
