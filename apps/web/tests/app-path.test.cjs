/**
 * 2.0 runs under BASEPATH=/v2 on AWS, and fetch does not add the base path, so a client fetch('/x') reaches 1.0's
 * CloudFront behaviour (static files, GET only) and every upload fails there. Plain <a href>, window.location, native
 * <form action> and <img src> have the same gap. That code wraps app URLs in appPath() (src/lib/appPath.ts); this test keeps it that way.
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

/** lib/forgeNotifications.ts with its database client replaced, compiled here because Node can't strip its constructor(private x). */
const loadNotifications = () => {
  const ts = require('typescript')
  const source = fs.readFileSync(path.join(SRC, 'lib/forgeNotifications.ts'), 'utf8')
  const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } })
  const loaded = { exports: {} }

  const load = name => {
    if (name === '@repo/supabase/server') return { createServiceRoleClient: () => assert.fail('no database in this test') }

    return require(name.startsWith('@/') ? path.join(SRC, name.slice(2) + '.ts') : name)
  }

  new Function('require', 'module', 'exports', outputText)(load, loaded, loaded.exports)

  return loaded.exports
}

test('the link in a notification email has the base path once, whatever the configured address ends with', () => {
  const { renderNotificationEmail } = loadNotifications()
  const names = ['BASEPATH', 'NEXT_PUBLIC_FORGE_BASEPATH', 'NEXT_PUBLIC_APP_URL', 'NEXT_PUBLIC_SITE_URL']
  const before = { ...process.env }
  const notice = { title: 'Ticket updated', body: 'A reply', link_path: '/help-desk/tickets/1?tab=a' }

  try {
    for (const [base, app, site, expected] of [
      ['/v2', 'https://app.example.test/v2', '', 'https://app.example.test/v2'],
      ['/v2', 'https://app.example.test/v2/', '', 'https://app.example.test/v2'],
      ['/v2', 'https://app.example.test', '', 'https://app.example.test/v2'],
      ['', 'https://app.example.test', '', 'https://app.example.test'],
      ['', 'https://app.example.test/', '', 'https://app.example.test'],
      ['/v2', 'https://app.example.test/v2', 'https://site.example.test', 'https://app.example.test/v2'],
      ['/v2', '', 'https://site.example.test/v2', 'https://site.example.test/v2'],
      ['/v2', '', 'https://site.example.test', 'https://site.example.test/v2'],
      ['', '', 'https://site.example.test', 'https://site.example.test']
    ]) {
      Object.assign(process.env, { BASEPATH: base, NEXT_PUBLIC_FORGE_BASEPATH: base, NEXT_PUBLIC_APP_URL: app, NEXT_PUBLIC_SITE_URL: site })
      const { text, html } = renderNotificationEmail(notice)
      const label = JSON.stringify({ base, app, site })

      assert.equal(text.match(/Open in Forge: (.*)$/)?.[1], expected + notice.link_path, label)
      assert.equal(html.match(/<a href="([^"]*)">Open in Forge<\/a>/)?.[1], expected + notice.link_path, label)
    }

    const linkless = { ...notice, link_path: null }

    assert.doesNotMatch(renderNotificationEmail(linkless).html, /Open in Forge/, 'a notice without a page has no link')
    for (const name of ['NEXT_PUBLIC_APP_URL', 'NEXT_PUBLIC_SITE_URL']) delete process.env[name]
    for (const base of ['', '/v2']) {
      Object.assign(process.env, { BASEPATH: base, NEXT_PUBLIC_FORGE_BASEPATH: base })
      const { text, html } = renderNotificationEmail(notice)

      assert.doesNotMatch(text + html, /Open in Forge/, `no address is configured, so no link (base path "${base}")`)
    }
  } finally {
    for (const name of names) {
      if (before[name] === undefined) delete process.env[name]
      else process.env[name] = before[name]
    }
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

test('appUrl keeps the base path, whatever NEXT_PUBLIC_APP_URL ends with', () => {
  const { appUrl } = require(path.join(SRC, 'lib/appPath.ts'))
  const before = { ...process.env }

  try {
    for (const [base, configured, expected] of [
      ['/v2', 'https://app.example.test/v2', 'https://app.example.test/v2/scan/x'],
      ['/v2', 'https://app.example.test/v2/', 'https://app.example.test/v2/scan/x'],
      ['/v2', 'https://app.example.test', 'https://app.example.test/v2/scan/x'],
      ['/v2', '', 'http://localhost:3000/v2/scan/x'],
      ['', 'https://app.example.test', 'https://app.example.test/scan/x'],
      ['', '', 'http://localhost:3000/scan/x']
    ]) {
      process.env.NEXT_PUBLIC_FORGE_BASEPATH = base
      process.env.NEXT_PUBLIC_APP_URL = configured
      assert.equal(appUrl('/scan/x', 'http://localhost:3000/v2/q/x?y=1'), expected)
    }
  } finally {
    for (const name of ['NEXT_PUBLIC_FORGE_BASEPATH', 'NEXT_PUBLIC_APP_URL']) {
      if (before[name] === undefined) delete process.env[name]
      else process.env[name] = before[name]
    }
  }
})

// Redirects from route handlers. new URL('/x', origin) drops the base path, and redirect() adds it in pages and server
// actions but not in a route.ts. Variables that hold a full address: signed storage URLs, and an emailed link's target.
const FULL_REDIRECTS = new Set(['url', 'result.url', 'signed.url', 'redirectTo'])
// cognitoMiddleware.ts: `next` already has the base path, and 1.0's sign-in page is outside the app.
const MIDDLEWARE_REDIRECTS = new Set(['`${origin}${next}`', 'loginRedirectUrl(next, config)', 'loginRedirectUrl(here, config)'])

/** The first argument of every redirect, with its line. A bare redirect() counts only in a route handler. */
const redirectTargets = (text, isRoute) =>
  [...text.matchAll(isRoute ? /\bResponse\.redirect\(|NextResponse\.redirect\(|(?<![\w.])(?:permanentRedirect|redirect)\(/g : /\bResponse\.redirect\(|NextResponse\.redirect\(/g)].map(match => {
    const start = match.index + match[0].length
    let end = start

    for (let depth = 0; end < text.length; end++) {
      if ('([{'.includes(text[end])) depth++
      else if (')]}'.includes(text[end]) && depth-- === 0) break
      else if (text[end] === ',' && depth === 0) break
    }

    return { value: text.slice(start, end).trim(), bare: !match[0].includes('Response'), line: text.slice(0, match.index).split('\n').length }
  })

const badRedirects = (text, isRoute = true) => [
  ...redirectTargets(text, isRoute).filter(({ value, bare }) => !(bare ? /^appPath\(/ : /^appUrl\(/).test(value) && !FULL_REDIRECTS.has(value) && !MIDDLEWARE_REDIRECTS.has(value)),
  // An app path resolved against an origin first, then kept in a variable.
  ...[...text.matchAll(/(?<!redirect\()\bnew URL\(\s*['"`]\/[^\n]*/g)].map(match => ({ value: match[0], line: text.slice(0, match.index).split('\n').length }))
]

test('the redirect check catches app paths without the base path', () => {
  const bad = [
    "return NextResponse.redirect(new URL('/q/unavailable', request.url))",
    'return NextResponse.redirect(new URL(destinationPath, appOrigin))',
    'return NextResponse.redirect(new URL(`/x/${id}`, request.url), 308)',
    'return Response.redirect(`${origin}/x`)',
    "const url = new URL('/x', request.url)\nreturn NextResponse.redirect(url)",
    "redirect('/auth/error')",
    'return NextResponse.redirect(\r\n  new URL(path, origin)\r\n)'
  ]
  const good = ["return NextResponse.redirect(appUrl('/x', request.url), 308)", 'return NextResponse.redirect(signed.url, { headers })', "redirect(appPath('/auth/error'))", 'const url = new URL(request.url)', "const at = new URL('https://example.com')"]

  for (const text of bad) assert.equal(badRedirects(text).length, 1, text)
  for (const text of good) assert.equal(badRedirects(text).length, 0, text)
  assert.equal(badRedirects("redirect('/dashboard')", false).length, 0)
})

test('no redirect from a route handler to an app page without the base path', () => {
  const offenders = sourceFiles(SRC).flatMap(file =>
    badRedirects(fs.readFileSync(file, 'utf8'), path.basename(file) === 'route.ts').map(({ value, line }) => `${path.relative(SRC, file)}:${line} ${value}`)
  )

  assert.deepEqual(offenders, [], 'Use appUrl(path, request.url) from lib/appPath.ts. A variable that always holds a full URL goes in FULL_REDIRECTS.')
})

/** The value of one attribute on every native <tag>, with its line. Attributes may be on their own lines. */
const attrValues = (text, tag, attr) =>
  [...text.matchAll(new RegExp(`<${tag}(?=\\s)(?:[^>]|=>)*?\\s${attr}=`, 'g'))].map(match => {
    const start = match.index + match[0].length
    let end = start

    if (text[start] === '{') {
      for (let depth = 0; end < text.length; end++) {
        if (text[end] === '{') depth++
        if (text[end] === '}' && --depth === 0) break
      }
    } else end = text.indexOf(text[start], start + 1)

    // {expression} without its braces, or 'text' with its quotes.
    const value = text[start] === '{' ? text.slice(start + 1, end).trim() : text.slice(start, end + 1)

    return { value, line: text.slice(0, start).split('\n').length }
  })

const anchorHrefs = text => attrValues(text, 'a', 'href').map(({ value, line }) => ({ href: value, line }))

// Hrefs that need no base path: already prefixed, not an app path, or a full URL held in a variable.
const PREFIXED = /^(appPath\(|`\$\{(basePath|process\.env\.BASEPATH \|\| '')\}\/|\(process\.env\.BASEPATH \|\| ''\) \+)/
const NOT_APP_PATH = /^['"`](mailto:|tel:|https?:|#|\?)/
// telHref() (lib/forgeFieldOpsRules.ts) always returns a tel: link. Only a lone call with a plain argument counts.
const TEL_HREF = /^telHref\([\w.]+\)$/
// r.source_url: JSA regulatory references; custom ones must start with https:// (forgeJsaManagement.ts), library rows are seeded full URLs.
const FULL_URLS = new Set(['issue.external_url', 'l.issue.external_url', 'part.href', 'photo.url', 'platformOrigin', '"${escapeHtml(link)}"', 'r.source_url'])
const anchorOk = href => PREFIXED.test(href) || NOT_APP_PATH.test(href) || TEL_HREF.test(href) || FULL_URLS.has(href)

// Native forms. next/form's <Form> adds the base path itself. Variables that hold a server action or handler, not a URL:
const ACTION_FUNCTIONS = new Set(['submit'])
const actionOk = value =>
  PREFIXED.test(value) || NOT_APP_PATH.test(value) || ACTION_FUNCTIONS.has(value) || /^\w+(Form|Action)$/.test(value) || /^\w+\.bind\(/.test(value) || /^(async )?\([^)]*\) =>/.test(value)

// Images whose source is held in a variable: data URLs (signatures, logos on print pages), object URLs and signed storage URLs.
// props.logoSrc (WalkthroughPlayer): presentation/play/page.tsx already puts BASEPATH in front; public links use a data URL.
const FULL_IMAGE_URLS = new Set([
  'logo', 'logoUrl', 'companyLogoDataUrl(logo)', 'image', 'value', 'value.image', 'field.signed.image', 'src', 'photo.url', 'photo.preview', 'previewUrl',
  'props.logoSrc', 'data.signatureImage', 'row.signatureImage', 'consent.employeeSignature', 'consent.witnessSignature', 'refusal.employeeSignature', 'refusal.witnessSignature',
  'observation.observerSignature', 'observation.secondObserverSignature', 'inspection.signature.value', 'issue.signature_data_url'
])
const imageOk = value => PREFIXED.test(value) || /^['"`](data:|blob:|https?:)/.test(value) || FULL_IMAGE_URLS.has(value)

const badActions = text => attrValues(text, 'form', 'action').filter(({ value }) => !actionOk(value))
const badImages = text => attrValues(text, 'img', 'src').filter(({ value }) => !imageOk(value))

// location = '/x', location.href = '/x', location.assign('/x'), location.replace('/x'), window.open('/x'), also after ||.
const RAW_LOCATION =
  /(?:\b(?:window|document|globalThis)\.location(?:\.href)?\s*=(?!=)|(?<![\w.])location\.href\s*=(?!=)|\blocation\.(?:assign|replace)\(|\bwindow\.open\()(?:[^\n]*(?:\|\||\?\??|:)\s*|\s*)['"`]\//

const rawLocationLines = text =>
  [...text.matchAll(new RegExp(RAW_LOCATION, 'g'))].map(match => text.slice(0, match.index).split('\n').length)

const offendersIn = find =>
  sourceFiles(SRC).flatMap(file => find(fs.readFileSync(file, 'utf8')).map(found => `${path.relative(SRC, file)}:${found}`))

test('the anchor and location checks catch raw app URLs', () => {
  const bad = ["<a href='/x'>", '<a href="/x">', "<a href={'/x/' + id}>", '<a href={`/x/${id}`}>', "<a\n  onClick={() => go()}\n  href={exportHref('csv')}\n>", '<a href={csvHref} download>', "<a href={telHref(phone) || '/x'}>"]
  const good = ["<a href={appPath('/x')}>", '<a href={`${basePath}/x`}>', "<a href='#top'>", '<a href={`mailto:${email}`}>', '<a href={part.href}>', '<a href={telHref(main.phone)}>', "<Link href='/x'>"]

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

test('the form and image checks catch raw app URLs', () => {
  const badForm = ["<form action='/x'>", '<form method="get" action="/x">', "<form action={'/x/' + id}>", '<form action={`/x/${id}`}>', '<form action={action}>', "<form\r\n  onChange={() => go()}\r\n  action='/x'\r\n>"]
  const goodForm = ["<form action={appPath('/x')}>", '<form action={appPath(action)}>', '<form action={saveAction}>', '<form action={beginInspection.bind(null, id)}>', '<form action={() => signOut()}>', '<form onSubmit={submit}>', "<Form action='/x'>", "<form data-action='/x'>"]

  for (const text of badForm) assert.equal(badActions(text).length, 1, text)
  for (const text of goodForm) assert.equal(badActions(text).length, 0, text)

  const badImage = ["<img src='/x.png'>", '<img alt="" src="/x.png">', '<img src={`/x/${id}`}>', '<img src={companyLogoSrc}>', "<img\r\n  onError={() => setFailed(true)}\r\n  src='/x.png'\r\n/>"]
  const goodImage = ["<img src={appPath('/x.png')}>", "<img src='data:image/png;base64,AA'>", '<img src={photo.url}>', "<img data-src='/x.png'>"]

  for (const text of badImage) assert.equal(badImages(text).length, 1, text)
  for (const text of goodImage) assert.equal(badImages(text).length, 0, text)
})

test('no native <form action> to an app URL without appPath', () => {
  const offenders = offendersIn(text => badActions(text).map(({ value, line }) => `${line} ${value}`))

  assert.deepEqual(offenders, [], 'Wrap the action in appPath(). A server action not named ...Action or ...Form goes in ACTION_FUNCTIONS.')
})

test('no <img src> to an app URL without appPath', () => {
  const offenders = offendersIn(text => badImages(text).map(({ value, line }) => `${line} ${value}`))

  assert.deepEqual(offenders, [], 'Wrap the src in appPath(). A variable that always holds a full or data URL goes in FULL_IMAGE_URLS.')
})

// An address kept in a url variable or passed as uploadUrl={...}: the fetch that uses it can't be seen on the same line.
const RAW_URL_VALUE = /(?:\b(?:const|let) \w*(?:url|Url|URL)\w* = |\b\w*(?:url|Url|URL)=\{?[^}\n]*?)(?:['"`]\/[a-zA-Z]|`\$\{scanPath)/
const rawUrlValue = line => RAW_URL_VALUE.test(line) && !line.includes('appPath(')

// Wrapped where they are used: uploadPhoto() (components/sanitation/FieldForms.tsx) and the workers' comp PDF links.
const WRAPPED_LATER = ['const photoUrl = `/sanitation/tasks/', "const PHOTO_URL = '/sanitation/reports/photos'", 'const pdfUrl = `/api/workers-comp/forms/']

test('no address held in a url variable without appPath', () => {
  const bad = ['const url = `/messaging/t/${id}/messages`', '<Form uploadUrl={`/warehouse/racks/${id}/photos`} />', '<Form uploadUrl={`${scanPath(token)}/photos`} />', "<Form uploadUrl='/x' />"]
  const good = ['const url = appPath(`/messaging/t/${id}`)', '<Form uploadUrl={appPath(`/x/${id}`)} />', '<Form uploadUrl={uploadUrl} />', "const url = 'https://example.com/x'"]

  for (const line of bad) assert.equal(rawUrlValue(line), true, line)
  for (const line of good) assert.equal(rawUrlValue(line), false, line)

  const offenders = offendersIn(text =>
    text.split('\n').flatMap((line, index) => (rawUrlValue(line) && !WRAPPED_LATER.some(known => line.includes(known)) ? [`${index + 1} ${line.trim()}`] : []))
  )

  assert.deepEqual(offenders, [], 'Wrap the address in appPath().')
})

// Cookies limited to some pages. The browser compares the path with the address, base path included, so under /v2 a cookie
// for '/scan/x' is never sent back and the sign-in it holds is lost on the next request. Setting and deleting alike.
const PACKAGES = path.join(__dirname, '../../../packages')
const COOKIE_PATH_OK = [/^['"]\/['"]$/, /^appPath\(/, /^basePath \|\| '\/'$/, /^\(process\.env\.BASEPATH \|\| ''\) \+/]

/** The path given to every cookie set or deleted through next/headers cookies(), a response's cookies or useCookie. */
const cookiePaths = text => {
  const jars = [...text.matchAll(/\b(?:const|let) (\w+) = await cookies\(\)/g)].map(match => match[1])
  const setters = [...text.matchAll(/\[\s*\w+,\s*(\w+)(?:,\s*\w+)?\s*\] = useCookie\(/g)].map(match => match[1])
  const target = ['\\(await cookies\\(\\)\\)\\.(?:set|delete)', '\\.cookies\\.(?:set|delete)', ...jars.map(name => `\\b${name}\\.(?:set|delete)`), ...setters.map(name => `\\b${name}`)].join('|')

  return [...text.matchAll(new RegExp(`(?:${target})\\(`, 'g'))].flatMap(call => {
    const start = call.index + call[0].length
    let end = start

    for (let depth = 1; end < text.length; end++) {
      if ('([{'.includes(text[end])) depth++
      if (')]}'.includes(text[end]) && --depth === 0) break
    }

    const line = text.slice(0, call.index).split('\n').length

    return [...text.slice(start, end).matchAll(/\bpath(?:\s*:\s*([^\n]*)|(?=\s*[,}]))/g)].map(([, rest]) => {
      if (rest === undefined) return { value: 'path', line }

      // Up to the comma or brace that ends the value.
      let stop = 0

      for (let depth = 0; stop < rest.length; stop++) {
        if ('([{'.includes(rest[stop])) depth++
        else if (')]}'.includes(rest[stop]) && depth-- === 0) break
        else if (rest[stop] === ',' && depth === 0) break
      }

      return { value: rest.slice(0, stop).trim(), line }
    })
  })
}

const badCookiePaths = text => cookiePaths(text).filter(({ value }) => !COOKIE_PATH_OK.some(ok => ok.test(value)))

test('the cookie check catches paths without the base path', () => {
  const bad = [
    "(await cookies()).set(NAME, value, {\r\n  httpOnly: true,\r\n  path: cookiePath(qr),\r\n  expires\r\n})",
    '(await cookies()).delete({ name: NAME, path: cookiePath(qr) })',
    'const store = await cookies()\nstore.set(NAME, value, { path: `/training-portal/${token}`, maxAge: 60 })',
    'const jar = await cookies()\njar.delete({ name: NAME, path: `/training-portal/${token}` })',
    "response.cookies.set(NAME, value, { path: '/scan' })",
    'response.cookies.set(NAME, value, { path, maxAge: 60 })',
    "const [_, save] = useCookie('x')\nsave('1', { path: '/field' })"
  ]
  const good = [
    '(await cookies()).set(NAME, value, { path: appPath(`/scan/${qr.token}`), expires })',
    "response.cookies.set(NAME, '', { path: '/', maxAge: 0 })",
    "response.cookies.set(NAME, '', { path: basePath || '/', maxAge: 0 })",
    "(await cookies()).set(NAME, value, {\n  path: (process.env.BASEPATH || '') + '/walkthrough/' + token,\n  maxAge: 60\n})",
    'const store = await cookies()\nstore.delete(NAME)'
  ]

  for (const text of bad) assert.equal(badCookiePaths(text).length, 1, text)
  for (const text of good) assert.equal(badCookiePaths(text).length, 0, text)
})

test('no cookie limited to a path without the base path', () => {
  const packages = fs.readdirSync(PACKAGES).map(name => path.join(PACKAGES, name, 'src')).filter(dir => fs.existsSync(dir))
  const found = [SRC, ...packages].flatMap(sourceFiles).map(file => ({ file: path.relative(path.join(SRC, '../../..'), file), text: fs.readFileSync(file, 'utf8') }))

  // The check still sees the cookies it is about: the scan and training portal sign-ins, set and deleted, and the walkthrough PIN.
  for (const [name, count] of [['forgeScanContext.ts', 2], ['actions.ts', 2], ['forgeWalkthrough.ts', 1]]) {
    const limited = found.filter(({ file }) => path.basename(file) === name).flatMap(({ text }) => cookiePaths(text)).filter(({ value }) => !/^['"]\/['"]$/.test(value))

    assert.equal(limited.length, count, name)
  }

  const offenders = found.flatMap(({ file, text }) => badCookiePaths(text).map(({ value, line }) => `${file}:${line} ${value}`))

  assert.deepEqual(offenders, [], 'Wrap the path in appPath(), for setting and deleting the cookie alike.')
})
