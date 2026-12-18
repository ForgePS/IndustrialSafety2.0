/**
 * 2.0 runs under BASEPATH=/v2 on AWS, and fetch does not add the base path, so a client fetch('/x') reaches 1.0's
 * CloudFront behaviour (static files, GET only) and every upload fails there. Client code wraps app URLs in appPath()
 * (src/lib/appPath.ts); this test keeps it that way.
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
