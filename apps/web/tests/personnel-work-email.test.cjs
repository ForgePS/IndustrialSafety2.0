const test = require('node:test')
const assert = require('node:assert/strict')

test('a person is emailed at work first, then at their own address', async () => {
  const { personnelSendEmail } = await import('../src/lib/forgePersonnelEmail.ts')

  assert.equal(personnelSendEmail({ work_email: ' ann@mill.test ', email: 'ann@home.test' }), 'ann@mill.test')
  assert.equal(personnelSendEmail({ work_email: null, email: 'ann@home.test' }), 'ann@home.test')
  assert.equal(personnelSendEmail({ work_email: '', email: 'ann@home.test' }), 'ann@home.test')
  assert.equal(personnelSendEmail({ work_email: 'n/a', email: 'ann@home.test' }), 'ann@home.test')
  assert.equal(personnelSendEmail({ work_email: null, email: null }), null)
})

test("a file that lists the work address as the email doesn't replace the person's own", async () => {
  const { isTheirWorkEmail } = await import('../src/lib/forgePersonnelEmail.ts')

  assert.equal(isTheirWorkEmail({ work_email: 'Ann@Mill.test' }, 'ann@mill.test'), true)
  assert.equal(isTheirWorkEmail({ work_email: 'ann@mill.test' }, 'ann@new.test'), false)
  assert.equal(isTheirWorkEmail({ work_email: null }, undefined), false)
})

test('imports match on either address and read work email columns', async () => {
  const rules = await import('../src/lib/forgeImportRules.ts')

  assert.deepEqual(rules.importMatchKeys('personnel', { email: 'a@home.test', work_email: 'A@mill.test' }), ['email:a@home.test', 'email:a@mill.test'])
  assert.deepEqual(rules.importMatchKeys('personnel', { email: 'a@mill.test', work_email: 'A@mill.test' }), ['email:a@mill.test'])
  const field = rules.IMPORT_FIELDS.personnel.find(item => item.key === 'work_email')

  assert.ok(field.aliases.includes('workemail') && field.aliases.includes('companyemail'))
  assert.ok(!rules.IMPORT_FIELDS.personnel.find(item => item.key === 'email').aliases.includes('workemail'))
})
