/**
 * Port slice 26 (Messaging): unit tests for src/lib/forgeMessagingRules.ts and src/lib/forgeSmsAws.ts. Nothing is sent.
 * Run: node --experimental-strip-types --test apps/web/tests/port-s26-messaging-rules.test.cjs
 */
const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('path')

const rules = require(path.join(__dirname, '../src/lib/forgeMessagingRules.ts'))
const aws = require(path.join(__dirname, '../src/lib/forgeSmsAws.ts'))

const id = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const bytes = (...values) => new Uint8Array(values)
const textBytes = value => new Uint8Array(Buffer.from(value))

test('conversation titles and previews', () => {
  assert.equal(rules.threadTitle({ thread_type: 'direct', title: null }, ['Ana']), 'Ana')
  assert.equal(rules.threadTitle({ thread_type: 'group', title: 'Night shift' }, ['Ana']), 'Night shift')
  assert.equal(rules.threadTitle({ thread_type: 'group', title: null }, ['A', 'B', 'C', 'D', 'E']), 'A, B, C +2')
  assert.equal(rules.messagePreview({ body: 'secret', removed_at: '2026-12-01' }), 'Message removed')
  assert.equal(rules.messagePreview({ body: 'a\n b' }), 'a b')
  assert.equal(rules.messagePreview({ body: '', files: 2 }), 'Shared 2 files')
  assert.equal(rules.messagePreview({ body: 'x'.repeat(300) }).length, 160)
})

test('a message needs content, a key and web links only', () => {
  assert.ok(rules.cleanMessage({ body: 'hi' }).error)
  assert.match(rules.cleanMessage({ clientKey: id(1), body: '  ' }).error, /Write a message/)
  assert.match(rules.cleanMessage({ clientKey: id(1), links: ['javascript:alert(1)'] }).error, /http/)
  assert.ok(rules.cleanMessage({ clientKey: id(1), body: 'x'.repeat(8001) }).error)
  assert.deepEqual(rules.cleanMessage({ clientKey: id(1), body: ' hi ', links: ['https://a.test', 'https://a.test'] }), {
    clientKey: id(1), body: 'hi', links: ['https://a.test'], replyToId: null, attachmentIds: []
  })
})

test('links in text are split out, without the sentence punctuation', () => {
  assert.deepEqual(rules.linkParts('See https://a.test/x. Then javascript:alert(1)'), [
    { text: 'See ', href: null },
    { text: 'https://a.test/x', href: 'https://a.test/x' },
    { text: '. Then javascript:alert(1)', href: null }
  ])
})

test('files: type comes from the name and must match the bytes; SVG and HTML are refused', () => {
  assert.deepEqual(rules.checkFile('../../a.PNG', bytes(0x89, 0x50, 0x4e, 0x47)), { name: '.._.._a.PNG', mime: 'image/png' })
  assert.match(rules.checkFile('a.png', textBytes('<script>')).error, /don't match/)
  assert.ok(rules.checkFile('a.svg', textBytes('<svg/>')).error)
  assert.ok(rules.checkFile('a.html', textBytes('<html>')).error)
  assert.ok(rules.checkFile('noextension', textBytes('x')).error)
  assert.match(rules.checkFile('a.txt', bytes()).error, /empty/)
  assert.equal(rules.checkFile('a.docx', bytes(0x50, 0x4b, 3, 4)).mime.includes('wordprocessingml'), true)
  assert.equal(rules.opensInline('application/pdf'), true)
  assert.equal(rules.opensInline('image/svg+xml'), false)
  assert.equal(rules.opensInline('text/plain'), false)
})

test('saved groups are added to a targeted audience, and scope is checked on the result', () => {
  const group = { location_ids: [id(1)], department_ids: [id(2)], personnel_ids: [] }
  const targeted = { scope: 'targeted', locationIds: [id(1)], departmentIds: [], personnelIds: [] }
  const merged = rules.withGroups(targeted, [group])

  assert.deepEqual(merged, { scope: 'targeted', locationIds: [id(1)], departmentIds: [id(2)], personnelIds: [] })
  assert.equal(rules.announceScopeProblem(merged, null), null)
  assert.equal(rules.announceScopeProblem(targeted, [id(1)]), null)
  assert.match(rules.announceScopeProblem(targeted, [id(9)]), /own locations/)
  // A group can't be used to reach a department at another site.
  assert.match(rules.announceScopeProblem(merged, [id(1)]), /Departments and people/)
  assert.match(rules.announceScopeProblem({ ...targeted, scope: 'company', locationIds: [] }, [id(1)]), /whole company/)
  assert.ok(rules.announceScopeProblem(targeted, []))
})

test('announcements: texts, dates and acknowledgments', () => {
  const now = new Date('2026-12-01T12:00:00Z')
  const base = { title: 'T', body: 'B' }
  const ok = rules.cleanAnnouncement({ ...base, ackDueAt: '2020-01-01T00:00:00Z', smsText: 'unused' }, now)

  assert.equal(ok.ackDueAt, null)
  assert.equal(ok.smsText, null)
  assert.equal(ok.sendEmail, true)
  assert.match(rules.cleanAnnouncement({ ...base, sendSms: true }, now).error, /Write the text/)
  assert.match(rules.cleanAnnouncement({ ...base, sendSms: true, smsText: 'x'.repeat(321) }, now).error, /320/)
  assert.match(rules.cleanAnnouncement({ ...base, requireAck: true, ackDueAt: '2026-11-30T00:00:00Z' }, now).error, /future/)
  assert.match(rules.cleanAnnouncement({ ...base, expiresAt: 'soon' }, now).error, /valid date/)
  assert.match(rules.cleanAnnouncement({ ...base, requireAck: true, ackDueAt: '2026-12-05T00:00:00Z', expiresAt: '2026-12-04T00:00:00Z' }, now).error, /before/)
})

test('people without an account are added only when it is texted, and are not counted as unread', () => {
  const recipients = [{ userId: id(1), personnelId: id(2), name: 'A', locationId: null }]

  const exclusions = [
    { personnelId: id(3), name: 'B', reason: 'no_account' },
    { personnelId: id(4), name: 'C', reason: 'not_active' }
  ]

  assert.equal(rules.publishRecipients(recipients, exclusions, false).length, 1)
  assert.deepEqual(rules.publishRecipients(recipients, exclusions, true).map(person => person.name), ['A', 'B'])
  assert.deepEqual(
    rules.readSummary([
      { user_id: id(1), read_at: 'x', acknowledged_at: 'x' },
      { user_id: id(2), read_at: null, acknowledged_at: null },
      { user_id: null, read_at: null, acknowledged_at: null }
    ]),
    { total: 3, online: 2, textOnly: 1, read: 1, acknowledged: 1, ackPercent: 50 }
  )
})

test('phone numbers match forge_sms_e164', () => {
  assert.equal(rules.toE164('870-555-0101'), '+18705550101')
  assert.equal(rules.toE164('1 (870) 555-0101'), '+18705550101')
  assert.equal(rules.toE164('+44 20 7946 0958'), '+442079460958')
  for (const bad of ['', null, '555-0101', '0870555010', '+0123456789', 'call me']) {
    // Ten digits starting with 0 become +10..., which the pattern allows; everything else is refused.
    if (bad === '0870555010') assert.equal(rules.toE164(bad), '+10870555010')
    else assert.equal(rules.toE164(bad), null)
  }

  assert.equal(rules.maskPhone('+18705550101'), '•••-•••-0101')
})

test('text message parts: GSM, extended and Unicode', () => {
  assert.deepEqual(rules.smsParts('a'.repeat(160)), { length: 160, parts: 1, gsm: true })
  assert.equal(rules.smsParts('a'.repeat(161)).parts, 2)
  assert.equal(rules.smsParts('€').length, 2)
  assert.deepEqual(rules.smsParts('’'.repeat(71)), { length: 71, parts: 2, gsm: false })
  assert.equal(rules.smsParts('').parts, 0)
})

test('emergency texts: drills are marked first, and never ask someone to open the alert', () => {
  const notice = { title: '[DRILL] FIRE: Building 2', body: "Leave now.\n\nOpen the alert and tell us if you're safe." }

  assert.equal(rules.emergencySmsText('Acme', notice), '[DRILL] Acme: FIRE: Building 2\nLeave now.')
  assert.equal(rules.emergencySmsText('Acme', { title: 'ALL CLEAR: X', body: 'y'.repeat(900) }).length, 600)
  assert.equal(rules.emergencySmsExpiry('issued', new Date('2026-12-01T00:00:00Z')), '2026-12-01T02:00:00.000Z')
})

test('consent: 1.0 emergency wording is unchanged and never covers announcements', () => {
  assert.equal(rules.SMS_CONSENTS.emergency.version, '2026-09-v1')
  assert.match(rules.SMS_CONSENTS.emergency.text, /^I authorize transactional emergency and safety SMS alerts \(evacuation, shelter-in-place, severe weather, all-clear, and drills\) to the SMS Notification number shown below\.\n\n/)
  assert.doesNotMatch(rules.SMS_CONSENTS.emergency.text, /announcement/i)
  assert.notEqual(rules.SMS_CONSENTS.announcements.version, rules.SMS_CONSENTS.emergency.version)

  const sign = { purpose: 'emergency', action: 'authorized', agreed: true, signatureName: 'Ana Lee' }

  assert.deepEqual(rules.cleanConsent(sign, 'self'), { purpose: 'emergency', action: 'authorized', signatureName: 'Ana Lee', evidenceNote: null })
  assert.ok(rules.cleanConsent({ ...sign, agreed: false }, 'self').error)
  assert.ok(rules.cleanConsent({ ...sign, signatureName: '' }, 'self').error)
  assert.match(rules.cleanConsent(sign, 'admin').error, /signed form is kept/)
  assert.ok(rules.cleanConsent({ ...sign, purpose: 'marketing' }, 'self').error)
  assert.equal(rules.cleanConsent({ purpose: 'emergency', action: 'revoked' }, 'self').action, 'revoked')
})

test('AWS signing matches the published Signature Version 4 "post-vanilla" example', () => {
  const headers = aws.signAwsPost({
    service: 'service',
    region: 'us-east-1',
    host: 'example.amazonaws.com',
    headers: {},
    body: '',
    credentials: { accessKeyId: 'AKIDEXAMPLE', secretAccessKey: 'wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY' },
    now: new Date('2015-08-30T12:36:00Z')
  })

  assert.equal(
    headers.authorization,
    'AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE/20150830/us-east-1/service/aws4_request, SignedHeaders=host;x-amz-date, Signature=5da7c1a2acd57cee7505fc6676e4e544621c30862966e37dddb68e92efbe5d6b'
  )
  assert.equal(headers.host, undefined)
})

test('AWS request and answers: lifetime, opt-out, retry and missing id', () => {
  const config = { region: 'us-east-1', originationIdentity: 'pool-1', credentials: { accessKeyId: 'a', secretAccessKey: 'b', sessionToken: 't' } }
  const request = aws.awsSmsRequest(config, { to: '+18705550101', body: 'hi', ttlSeconds: 1 })

  assert.equal(request.url, 'https://sms-voice.us-east-1.amazonaws.com/')
  assert.deepEqual(JSON.parse(request.body), {
    DestinationPhoneNumber: '+18705550101', OriginationIdentity: 'pool-1', MessageBody: 'hi', MessageType: 'TRANSACTIONAL', TimeToLive: 5
  })
  assert.match(request.headers.authorization, /SignedHeaders=content-type;host;x-amz-date;x-amz-security-token;x-amz-target/)

  assert.deepEqual(aws.readAwsSmsResponse(200, { MessageId: 'm1' }), { ok: true, messageId: 'm1' })
  assert.equal(aws.readAwsSmsResponse(200, {}).ok, false)
  assert.equal(aws.readAwsSmsResponse(200, {}).retryable, false)
  assert.equal(aws.readAwsSmsResponse(200, {}, true).ok, true)
  const stop = aws.readAwsSmsResponse(400, { __type: 'com.amazonaws.x#ConflictException', Reason: 'DESTINATION_PHONE_NUMBER_OPTED_OUT' })

  assert.equal(stop.optedOut, true)
  assert.equal(stop.retryable, false)
  assert.equal(aws.readAwsSmsResponse(400, { __type: 'ConflictException', Reason: 'DESTINATION_PHONE_NUMBER_NOT_VERIFIED' }).optedOut, false)
  assert.equal(aws.readAwsSmsResponse(400, { __type: 'ThrottlingException' }).retryable, true)
  assert.equal(aws.readAwsSmsResponse(503, null).retryable, true)
  assert.equal(aws.readAwsSmsResponse(400, { __type: 'ValidationException' }).retryable, false)
})
