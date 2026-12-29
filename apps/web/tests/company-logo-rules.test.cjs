/**
 * Unit tests for the company logo rules (src/lib/forgeCompanyLogoRules.ts): the file type is read from its first
 * bytes, and a stored path must belong to the company.
 * Run: node --experimental-strip-types --test apps/web/tests/company-logo-rules.test.cjs
 */
const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('path')

const logo = require(path.join(__dirname, '../src/lib/forgeCompanyLogoRules.ts'))

const ORG = '7d000000-0000-4000-8000-00000000a001'

test('type: PNG and JPEG by their first bytes; anything else, including SVG and a renamed file, is refused', () => {
  assert.equal(logo.sniffCompanyLogo(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])), 'image/png')
  assert.equal(logo.sniffCompanyLogo(new Uint8Array([0xff, 0xd8, 0xff, 0xe0])), 'image/jpeg')
  assert.equal(logo.sniffCompanyLogo(new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"></svg>')), null)
  assert.equal(logo.sniffCompanyLogo(new TextEncoder().encode('RIFF....WEBP')), null)
  assert.equal(logo.sniffCompanyLogo(new Uint8Array([0x89, 0x50])), null)
  assert.equal(logo.sniffCompanyLogo(new Uint8Array()), null)
})

test('path: a new name per upload under the company, and only paths of that company are read', () => {
  assert.equal(logo.companyLogoPath(ORG, 'abc', 'image/png'), `${ORG}/logo-abc.png`)
  assert.equal(logo.companyLogoPath(ORG, 'abc', 'image/jpeg'), `${ORG}/logo-abc.jpg`)
  assert.equal(logo.isCompanyLogoPath(ORG, `${ORG}/logo-abc.png`), true)
  assert.equal(logo.isCompanyLogoPath(ORG, `20000000-0000-4000-8000-000000000100/logo-abc.png`), false)
  assert.equal(logo.isCompanyLogoPath(ORG, `${ORG}/logo-../../x.png`), false)
  assert.equal(logo.isCompanyLogoPath(ORG, null), false)
  assert.equal(logo.isCompanyLogoPath(ORG, ''), false)
})

test('variant: only "dark" is the dark mode logo, and each has its own column', () => {
  assert.equal(logo.companyLogoVariant('dark'), 'dark')
  for (const value of [null, undefined, '', 'main', 'logo_url']) assert.equal(logo.companyLogoVariant(value), 'main')
  assert.deepEqual(logo.COMPANY_LOGO_COLUMN, { main: 'logo_path', dark: 'logo_dark_path' })
})

test('data URL: the bytes as base64 with their type', () => {
  assert.equal(logo.companyLogoDataUrl({ bytes: new Uint8Array([0xff, 0xd8, 0xff]), type: 'image/jpeg' }), 'data:image/jpeg;base64,/9j/')
})
