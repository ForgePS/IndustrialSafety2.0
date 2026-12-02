/**
 * Port slice 26 (Messaging): database contract checks, in two throwaway companies (see port-s26-shared.cjs).
 *
 * Conversations: who can read them, concurrent sends and the retry key, unread counts, mark-read limits, replies,
 * removals, attachments, owner rules and notices. Consent: signing, evidence, the number shown, number changes, STOP, and
 * the append-only records. Texts: claiming, announcement hours, leases, cancellation and the queue. Announcements:
 * publishing once, versions, recipients, preferences, and reminders. Races use two real database connections. Direct
 * writes, anon and signed-in users are refused.
 *
 * Nothing is sent: texts are only claimed and finished in the database.
 *
 * Run from apps/web: node --experimental-strip-types tests/port-s26-messaging-db.test.cjs   (needs Docker)
 */
const crypto = require('crypto')
const assert = require('node:assert/strict')

const { SMS_CONSENTS } = require('../src/lib/forgeMessagingRules.ts')

const s26 = require('./port-s26-shared.cjs')

const { RUN, addMember, addPerson, asMember, asReplica, call, cleanUp, fails, hold, newCompany, newPhone, newUser, ok, psql, psqlAsync, request, requireQuietQueues, rest, rows, rpc, tokenFor } = s26

const results = { passed: 0, failed: [] }
const t = {}

const check = async (label, work) => {
  try {
    await work()
    results.passed += 1
    console.log('ok   ' + label)
  } catch (error) {
    results.failed.push(label)
    console.log('FAIL ' + label + '\n     ' + String(error.stderr || error.stack || error).slice(0, 1500))
  }
}

const as = (user, org = t.org) => ({ p_organization_id: org.id, p_actor_user_id: user.id })
const view = (user, thread, extra = {}, org = t.org) => call('forge_msg_view', { p_organization_id: org.id, p_user_id: user.id, p_thread_id: thread, ...extra })
const access = (user, thread, org = t.org) => call('forge_msg_access', { p_organization_id: org.id, p_user_id: user.id, p_thread_id: thread })
const start = (user, others, title = null) =>
  call('forge_msg_start_thread', { ...as(user), p_type: title ? 'group' : 'direct', p_title: title, p_description: null, p_user_ids: others.map(other => other.id) })
const sendRaw = (user, thread, data = {}, org = t.org) =>
  rpc('forge_msg_send', { ...as(user, org), p_thread_id: thread, p_data: { client_key: crypto.randomUUID(), body: 'Hello', links: [], attachment_ids: [], ...data } })
const send = async (user, thread, data) => (await ok(sendRaw(user, thread, data), 'Sending'))[0]
const inbox = async (user, thread) => (await call('forge_msg_overview', { p_organization_id: t.org.id, p_user_id: user.id })).find(row => row.thread_id === thread)
const notices = thread => rows(`forge_notification_events?resource_id=eq.${thread}&event_type=eq.message_received&select=id,title,body,payload,forge_notification_deliveries(channel,status,title,body,link_path)`)

const consent = (actor, person, purpose, action, data = {}, org = t.org) =>
  rpc('forge_sms_record_consent', {
    ...as(actor, org),
    p_personnel_id: person.id,
    p_data: {
      purpose,
      action,
      method: 'self',
      ...(action === 'authorized' ? { consent_text: SMS_CONSENTS[purpose]?.text, consent_version: SMS_CONSENTS[purpose]?.version, signature_name: 'Test Signature' } : {}),
      ...data
    }
  })
const paper = (person, purpose, data = {}, actor = t.owner, org = t.org) => consent(actor, person, purpose, 'authorized', { method: 'admin', evidence_note: 'Filed in the office', ...data }, org)
const status = async (person, purpose, org = t.org) => (await call('forge_sms_status', { p_organization_id: org.id, p_personnel_id: person.id, p_purpose: purpose }))[0]

const settings = (data, org = t.org) => ok(rpc('forge_msg_save_settings', { ...as(t.owner, org), p_data: data }), 'Saving settings')
const draft = (data = {}) =>
  call('forge_msg_announcement_save', {
    ...as(t.owner),
    p_id: null,
    p_data: { title: `DB-S26 ${RUN}`, body: 'Body', audience: { scope: 'company', locationIds: [], departmentIds: [], personnelIds: [] }, group_ids: [], send_email: true, ...data }
  })
const announcement = async id => (await rows(`forge_msg_announcements?id=eq.${id}&select=*`))[0]
const recipient = (user, person = null) => ({ user_id: user?.id || null, personnel_id: person?.id || null, name: 'Recipient', location_id: null })
const publishRaw = (id, recipients, version) => rpc('forge_msg_announcement_publish', { ...as(t.owner), p_id: id, p_recipients: recipients, p_updated_at: version })
const publish = async (id, recipients) => ok(publishRaw(id, recipients, (await announcement(id)).updated_at), 'Publishing')
const setStatus = (id, action, extra = {}) => rpc('forge_msg_announcement_status', { ...as(t.owner), p_id: id, p_action: action, ...extra })

/** A queued text, put straight into the outbox. */
const queueText = (person, { purpose = 'emergency', minutes = 60, createdMinutesAgo = 0, source = crypto.randomUUID(), org = t.org } = {}) => {
  const id = crypto.randomUUID()

  asReplica(`insert into public.forge_sms_outbox (id, organization_id, purpose, source_id, step, personnel_id, recipient_name, phone, body, expires_at, created_at, next_attempt_at)
    values ('${id}', '${org.id}', '${purpose}', '${source}', '${id}', '${person.id}', 'Test', '${person.phone}', 'Test text', now() + interval '${minutes} minutes', now() - interval '${createdMinutesAgo} minutes', now() - interval '2 days');`)

  return id
}
const textRow = async id => (await rows(`forge_sms_outbox?id=eq.${id}&select=*`))[0]
const claim = (data = {}, org = t.org) => call('forge_sms_claim', { p_limit: 20, p_now: null, p_organization_id: org.id, ...data })
const finish = (row, result) => call('forge_sms_finish', { p_id: row.id, p_lease_token: row.lease_token, p_result: result })
const clearTexts = () => asReplica(`delete from public.forge_sms_outbox where organization_id in ('${t.org.id}', '${t.other.id}');`)

/** A check that starts and ends with nothing queued, so one failure can't cause the next. */
const textCheck = (label, work) =>
  check(label, async () => {
    clearTexts()

    try {
      await work()
    } finally {
      clearTexts()
    }
  })

/** Noon in Chicago is 17:00 or 18:00 UTC, so 18:00 UTC is always inside 8:00-20:00 there, and 06:00 UTC never is. */
const at = hour => {
  const date = new Date()

  date.setUTCHours(hour, 0, 0, 0)

  return date
}

const conversations = async () => {
  const { anna, ben, cara, owner, outsider } = t
  const direct = await start(anna, [ben])

  await check('a direct conversation is reused, whoever starts it, even at the same moment', async () => {
    assert.equal(await start(ben, [anna]), direct)
    const both = await Promise.all([start(ben, [cara]), start(cara, [ben])])

    assert.equal(both[0], both[1])
  })

  const group = await start(anna, [ben, cara], `DB-S26 group ${RUN}`)
  const first = await send(anna, group, { body: 'Private text' })

  await check('only current members can read a conversation; an owner of the company, an outsider and another company cannot', async () => {
    assert.equal((await view(ben, group)).messages[0].body, 'Private text')
    for (const user of [owner, outsider]) assert.equal(await view(user, group), null)
    assert.equal(await view(anna, group, {}, t.other), null)
    assert.equal(await access(owner, group), null)
    assert.equal(await inbox(owner, group), undefined)
    await fails(sendRaw(owner, group), /not found/i, 'A company owner sending to a conversation they are not in')
    await fails(sendRaw(outsider, group, {}, t.other), /not found/i, 'Sending through another company')
  })

  await check("a member of the conversation who isn't active in the company can't read or send", async () => {
    asReplica(`update public.organization_memberships set is_active = false where organization_id = '${t.org.id}' and user_id = '${cara.id}';`)

    try {
      assert.equal(await view(cara, group), null)
      assert.equal(await inbox(cara, group), undefined)
      await fails(sendRaw(cara, group), /not found|not active/i, 'An inactive member sending')
    } finally {
      asReplica(`update public.organization_memberships set is_active = true where organization_id = '${t.org.id}' and user_id = '${cara.id}';`)
    }
  })

  await check('20 sends at once get consecutive numbers', async () => {
    const busy = await start(anna, [ben, cara], `DB-S26 busy ${RUN}`)
    const sent = await Promise.all(Array.from({ length: 20 }, (_, index) => send([anna, ben, cara][index % 3], busy, { body: 'Message ' + index })))

    assert.deepEqual(
      sent.map(row => Number(row.seq)).sort((a, b) => a - b),
      Array.from({ length: 20 }, (_, index) => index + 1)
    )
  })

  await check('the same key sent ten times at once makes one message, and nobody else can use that key', async () => {
    const key = crypto.randomUUID()
    const sent = await Promise.all(Array.from({ length: 10 }, () => send(anna, direct, { client_key: key, body: 'Once' })))

    assert.equal(new Set(sent.map(row => row.message_id)).size, 1)
    assert.equal(sent.filter(row => row.created).length, 1)
    await fails(sendRaw(ben, direct, { client_key: key }), /already used/i, "Someone else's key")
  })

  await check("unread counts leave out a person's own messages, removed ones and (in the header) muted conversations", async () => {
    const thread = await start(anna, [cara])
    const header = () => call('forge_msg_unread', { p_organization_id: t.org.id, p_user_id: cara.id })
    const before = await header()

    await send(anna, thread)
    const removed = await send(anna, thread)

    assert.equal(Number((await inbox(cara, thread)).unread), 2)
    assert.equal(Number((await inbox(anna, thread)).unread), 0)
    assert.equal(await header(), before + 2)
    await ok(rpc('forge_msg_remove', { ...as(anna), p_message_id: removed.message_id }), 'Removing')
    assert.equal(Number((await inbox(cara, thread)).unread), 1)
    await ok(rpc('forge_msg_set_muted', { ...as(cara), p_thread_id: thread, p_muted: true }), 'Muting')
    assert.equal(await header(), before)
    assert.equal(Number((await inbox(cara, thread)).unread), 1)
  })

  await check('marking read stops at the last message and never goes back', async () => {
    const thread = await start(owner, [ben], `DB-S26 read ${RUN}`)
    const mark = seq => ok(rpc('forge_msg_mark_read', { ...as(ben), p_thread_id: thread, p_seq: seq }), 'Marking read')
    const read = async () => Number((await inbox(ben, thread)).last_read_seq)

    await send(owner, thread)
    await send(owner, thread)
    await mark(1)
    assert.equal(await read(), 1)
    await mark(999999)
    assert.equal(await read(), 2)
    await mark(1)
    assert.equal(await read(), 2)
    await fails(rpc('forge_msg_mark_read', { ...as(outsider), p_thread_id: thread, p_seq: 1 }), /not found|not active/i, 'An outsider marking read')
  })

  await check("replies stay in their conversation, and a removed message's text, links and files are never returned", async () => {
    const secret = await send(ben, group, { body: 'Secret to remove', links: ['https://example.com/secret'] })
    const reply = await send(cara, group, { body: 'A reply', reply_to_id: secret.message_id })

    assert.equal((await view(anna, group)).messages.find(row => row.id === reply.message_id).reply.body, 'Secret to remove')
    await fails(sendRaw(anna, direct, { reply_to_id: secret.message_id }), /replying to/i, 'Replying across conversations')
    await fails(rpc('forge_msg_remove', { ...as(anna), p_message_id: secret.message_id }), /./, "Removing someone else's message")
    await ok(rpc('forge_msg_remove', { ...as(ben), p_message_id: secret.message_id }), 'Removing')
    const after = await view(anna, group)

    assert.ok(!JSON.stringify(after).includes('Secret to remove') && !JSON.stringify(after).includes('example.com/secret'))
    assert.equal(after.messages.find(row => row.id === reply.message_id).reply.removed, true)
    await fails(sendRaw(anna, group, { reply_to_id: secret.message_id }), /replying to/i, 'Replying to a removed message')

    // A poll that only asks for newer messages, from a page that starts at the reply, still says it was removed.
    const poll = await view(anna, group, { p_after: Number(reply.seq), p_from: Number(reply.seq) })

    assert.deepEqual([poll.messages.length, poll.removed_ids], [0, [secret.message_id]])

    const last = await send(ben, group, { body: 'Last secret' })

    await ok(rpc('forge_msg_remove', { ...as(ben), p_message_id: last.message_id }), 'Removing')
    assert.ok(!JSON.stringify(await inbox(anna, group)).includes('Last secret'))
  })

  await check('messages page backwards and forwards by number', async () => {
    const long = await start(anna, [ben], `DB-S26 long ${RUN}`)

    for (let index = 0; index < 7; index += 1) await send(anna, long, { body: String(index + 1) })
    const seqs = async extra => {
      const page = await view(ben, long, { p_limit: 3, ...extra })

      return [page.messages.map(row => Number(row.seq)), page.more]
    }

    assert.deepEqual(await seqs({}), [[5, 6, 7], true])
    assert.deepEqual(await seqs({ p_before: 5 }), [[2, 3, 4], true])
    assert.deepEqual(await seqs({ p_before: 2 }), [[1], false])
    assert.deepEqual(await seqs({ p_after: 2 }), [[3, 4, 5], true])
    assert.deepEqual(await seqs({ p_after: 5 }), [[6, 7], false])
  })

  await check('attachments: only the uploader can send one, once, in its own conversation, while attachments are on', async () => {
    const add = (user, thread, path = `${t.org.id}/${thread}/${crypto.randomUUID()}`) =>
      rpc('forge_msg_add_attachment', { ...as(user), p_thread_id: thread, p_path: path, p_name: 'a.txt', p_mime: 'text/plain', p_bytes: 5 })

    const file = await ok(add(anna, group), 'Adding a file')

    await fails(add(owner, group), /not found/i, 'A non-member adding a file')
    await fails(add(anna, group, `${t.other.id}/${group}/x`), /path/i, "A path in another company's folder")
    await fails(sendRaw(ben, group, { attachment_ids: [file] }), /attached/i, "Sending someone else's file")
    await fails(sendRaw(anna, direct, { attachment_ids: [file] }), /attached/i, 'Sending it in another conversation')
    const sent = await send(anna, group, { body: '', attachment_ids: [file] })

    assert.equal((await view(ben, group)).messages.find(row => row.id === sent.message_id).files[0].id, file)
    await fails(sendRaw(anna, group, { attachment_ids: [file] }), /attached/i, 'Sending it twice')
    await settings({ allow_attachments: false })

    try {
      await fails(add(anna, group), /turned off/i, 'Adding a file with attachments off')
    } finally {
      await settings({ allow_attachments: true })
    }
  })

  await check('notices: one per person per unread stretch, without the text, even when sends race; email only if chosen', async () => {
    const title = `DB-S26 notices ${RUN}`
    const thread = await start(anna, [ben, cara, owner], title)
    const queue = message => call('forge_msg_queue_notices', { p_organization_id: t.org.id, p_message_id: message.message_id })

    await ok(rpc('forge_msg_save_preferences', { ...as(ben), p_message_email: true, p_announcement_email: true }), 'Saving preferences')
    await ok(rpc('forge_msg_set_muted', { ...as(owner), p_thread_id: thread, p_muted: true }), 'Muting')
    const sent = []

    for (let index = 0; index < 6; index += 1) sent.push(await send(anna, thread, { body: 'Hidden words' }))
    const counts = await Promise.all(sent.map(queue))

    assert.equal(
      counts.reduce((sum, value) => sum + value, 0),
      2
    )

    let found = await notices(thread)

    assert.deepEqual(found.map(row => row.payload.recipient_user_id).sort(), [ben.id, cara.id].sort())
    assert.ok(!JSON.stringify(found).includes('Hidden words'))
    assert.equal(found[0].title, `New message from ${anna.name}`)
    assert.equal(found[0].body, `In ${title}.`)
    assert.equal(found[0].forge_notification_deliveries[0].link_path, '/messaging/t/' + thread)
    const channels = user => found.find(row => row.payload.recipient_user_id === user.id).forge_notification_deliveries.map(row => row.channel + ':' + row.status).sort()

    assert.deepEqual(channels(ben), ['email:pending', 'in_app:sent'])
    assert.deepEqual(channels(cara), ['in_app:sent'])

    // Ben reads, so the next message starts a new stretch for him only.
    await ok(rpc('forge_msg_mark_read', { ...as(ben), p_thread_id: thread, p_seq: 6 }), 'Marking read')
    assert.equal(await queue(sent[5]), 0, 'A message already read')
    assert.equal(await queue(await send(anna, thread)), 1)
    const removed = await send(anna, thread)

    await ok(rpc('forge_msg_remove', { ...as(anna), p_message_id: removed.message_id }), 'Removing')
    assert.equal(await queue(removed), 0)
    found = await notices(thread)
    assert.equal(found.length, 3)
  })

  await check('the owner alone edits and closes a group; removed people lose access and added people see earlier messages', async () => {
    const thread = await start(anna, [ben], `DB-S26 owner ${RUN}`)
    const update = (user, people, title = 'Renamed') =>
      rpc('forge_msg_update_group', { ...as(user), p_thread_id: thread, p_title: title, p_description: null, p_user_ids: people.map(person => person.id) })

    await send(anna, thread, { body: 'Earlier' })
    await fails(update(ben, [anna, ben]), /owner/i, 'A member editing')
    await fails(rpc('forge_msg_archive_group', { ...as(ben), p_thread_id: thread }), /owner/i, 'A member closing')
    await fails(update(anna, [anna, outsider]), /active in the company/i, 'Adding someone from another company')
    await ok(update(anna, [anna, cara]), 'Editing')
    assert.equal(await view(ben, thread), null, 'Removed')
    await fails(sendRaw(ben, thread), /not found/i, 'A removed member sending')
    assert.equal((await view(cara, thread)).messages[0].body, 'Earlier')

    // The owner leaves, so Cara takes over.
    await ok(rpc('forge_msg_leave', { ...as(anna), p_thread_id: thread }), 'Leaving')
    assert.equal((await view(cara, thread)).owner_user_id, cara.id)
    await fails(rpc('forge_msg_leave', { ...as(anna), p_thread_id: direct }), /mute/i, 'Leaving a direct conversation')
    await ok(rpc('forge_msg_archive_group', { ...as(cara), p_thread_id: thread }), 'Closing')
    assert.equal(await view(cara, thread), null, 'Closed')
    assert.equal(await access(cara, thread), null)
    assert.equal(await inbox(cara, thread), undefined)
    await fails(sendRaw(cara, thread), /not found/i, 'Sending to a closed group')
  })

  await check('the people search covers only active members and employees of the company, and treats % as text', async () => {
    const find = (kind, query) => call('forge_msg_people', { p_organization_id: t.org.id, p_kind: kind, p_query: query })

    assert.deepEqual((await find('members', anna.name)).map(row => row.id), [anna.id])
    assert.deepEqual(await find('members', outsider.name), [])
    assert.deepEqual(await find('members', '%'), [])
    const [employee] = await find('employees', t.worker.name)

    assert.deepEqual([employee.id, employee.location], [t.worker.id, `North ${RUN}`])
  })

  t.direct = direct
  t.group = group
  t.message = first
}

const consents = async () => {
  await settings({ sms_enabled: true })
  await settings({ sms_enabled: true }, t.other)
  const { anna, ben, annaRecord, worker, owner, ownerRecord } = t

  await check('a person signs only for themself, with the wording and a signature, for the number they saw', async () => {
    await fails(consent(ben, annaRecord, 'emergency', 'authorized'), /only sign for yourself/i, "Signing someone else's")
    await fails(consent(anna, annaRecord, 'emergency', 'authorized', { signature_name: ' ' }), /signature/i, 'No signature')
    await fails(consent(anna, annaRecord, 'emergency', 'authorized', { consent_text: '' }), /wording/i, 'No wording')
    await fails(consent(anna, annaRecord, 'emergency', 'authorized', { phone_shown: '+12025550199' }), /number on the record changed/i, 'Another number')
    await fails(consent(anna, annaRecord, 'marketing', 'authorized', { consent_text: 'x', consent_version: 'x' }), /invalid/i, 'An unknown purpose')
    assert.equal((await status(annaRecord, 'emergency')).reason, 'no_consent')
  })

  await check('each purpose is separate', async () => {
    await ok(consent(anna, annaRecord, 'emergency', 'authorized', { phone_shown: annaRecord.phone }), 'Signing')
    assert.equal((await status(annaRecord, 'emergency')).eligible, true)
    assert.equal((await status(annaRecord, 'announcements')).reason, 'no_consent')
    await ok(consent(anna, annaRecord, 'announcements', 'authorized', { phone_shown: annaRecord.phone }), 'Signing')
    await ok(consent(anna, annaRecord, 'emergency', 'revoked'), 'Stopping')
    assert.equal((await status(annaRecord, 'emergency')).reason, 'revoked')
    assert.equal((await status(annaRecord, 'announcements')).eligible, true)
  })

  await check("an administrator needs evidence and the number's last digits, and can't record their own", async () => {
    await fails(paper(worker, 'emergency', { evidence_note: ' ' }), /signed form/i, 'No evidence')
    await fails(paper(worker, 'emergency', { phone_shown: '0000' }), /number on the record changed/i, 'Other digits')
    await fails(paper(ownerRecord, 'emergency'), /preferences/i, 'Their own')
    await fails(paper(worker, 'emergency', {}, owner, t.other), /not found/i, "Another company's employee")
    await ok(paper(worker, 'emergency', { phone_shown: worker.phone.slice(-4) }), 'Recording')
    assert.equal((await status(worker, 'emergency')).eligible, true)
  })

  await check('changing the number ends the consent until it is signed again, and other formats of the same number count', async () => {
    const set = phone => ok(rest(`forge_personnel?id=eq.${worker.id}`, { method: 'PATCH', body: { phone } }), 'Changing the number')

    await set(newPhone())
    assert.equal((await status(worker, 'emergency')).reason, 'phone_changed')
    await set('n/a')
    assert.equal((await status(worker, 'emergency')).reason, 'no_phone')
    await fails(paper(worker, 'announcements'), /no valid mobile/i, 'Signing without a number')
    await set(`(${worker.phone.slice(2, 5)}) ${worker.phone.slice(5, 8)}-${worker.phone.slice(8)}`)
    assert.equal((await status(worker, 'emergency')).eligible, true)
    await set(worker.phone)
  })

  await check('the consent list shows every employee once, with the last four digits only', async () => {
    const people = await call('forge_sms_people', { p_organization_id: t.org.id })

    assert.equal(people.length, Number(psql(`select count(*) from public.forge_personnel where organization_id = '${t.org.id}';`)))
    assert.equal(people.find(person => person.id === worker.id).last4, worker.phone.slice(-4))
    assert.ok(!JSON.stringify(people).includes(worker.phone.slice(1)))
    assert.ok(!people.some(person => person.id === t.otherWorker.id))
  })

  await textCheck('STOP ends every consent for the number, for both purposes and in every company; then only the person can sign', async () => {
    const shared = newPhone()
    const here = await addPerson(t.org, 'Stopper', { user: ben, phone: shared })
    const there = await addPerson(t.other, 'Stopper', { phone: shared })

    await ok(consent(ben, here, 'emergency', 'authorized', { phone_shown: shared }), 'Signing')
    await ok(consent(ben, here, 'announcements', 'authorized', { phone_shown: shared }), 'Signing')
    await ok(paper(there, 'emergency', {}, t.outsider, t.other), 'Recording')
    queueText(here)
    const [row] = await claim()

    assert.equal(row.phone, shared)
    assert.equal(await finish(row, { ok: false, opted_out: true }), 'skipped')

    for (const [person, purpose, org] of [[here, 'emergency', t.org], [here, 'announcements', t.org], [there, 'emergency', t.other]]) {
      assert.equal((await status(person, purpose, org)).reason, 'revoked')
    }

    const listed = (await call('forge_sms_people', { p_organization_id: t.org.id, p_personnel_ids: [here.id] }))[0]

    assert.equal(listed.purposes.emergency.stopped, true)
    for (const purpose of ['emergency', 'announcements']) await fails(paper(here, purpose), /replied STOP/i, 'An administrator after STOP')
    await fails(paper(there, 'emergency', {}, t.outsider, t.other), /replied STOP/i, 'An administrator in the other company')
    await ok(consent(ben, here, 'emergency', 'authorized', { phone_shown: shared }), 'Signing again')
    assert.equal((await status(here, 'emergency')).eligible, true)
    assert.equal((await status(here, 'announcements')).reason, 'revoked')
    await fails(paper(here, 'announcements'), /replied STOP/i, 'The other purpose stays blocked')
    clearTexts()
  })

  await check('consent records are never changed or deleted, even by the server', async () => {
    const before = psql(`select string_agg(id || action, ',' order by seq) from public.forge_sms_consents where organization_id = '${t.org.id}';`)
    const where = `forge_sms_consents?organization_id=eq.${t.org.id}`

    await fails(rest(where, { method: 'PATCH', body: { action: 'authorized' } }), /./, 'Changing')
    await fails(rest(where, { method: 'DELETE' }), /./, 'Deleting')
    assert.equal(psql(`select string_agg(id || action, ',' order by seq) from public.forge_sms_consents where organization_id = '${t.org.id}';`), before)
  })

  await textCheck('a STOP waits for a consent being recorded at the same moment, so it is always the latest record', async () => {
    const phone = newPhone()
    const person = await addPerson(t.org, 'Racer', { phone })

    await ok(paper(person, 'emergency'), 'Recording')
    queueText(person)
    const [row] = await claim()

    const data = JSON.stringify({ purpose: 'announcements', action: 'authorized', method: 'admin', consent_text: 'w', consent_version: 'v', signature_name: 'S', evidence_note: 'E' })
    const signing = await hold(`select public.forge_sms_record_consent('${t.org.id}', '${owner.id}', '${person.id}', '${data}');`)
    const started = Date.now()

    assert.equal(await finish(row, { ok: false, opted_out: true }), 'skipped')
    assert.ok(Date.now() - started > 300, 'The STOP should have waited for the consent.')
    assert.equal((await signing.done).code, 0)
    for (const purpose of ['emergency', 'announcements']) assert.equal((await status(person, purpose)).reason, 'revoked')
    clearTexts()
  })

  await textCheck("a STOP also waits for someone else's first consent for the same number", async () => {
    const phone = newPhone()
    const person = await addPerson(t.org, 'Sharer', { phone })

    // No consent row yet, so only the lock on the number holds the STOP back.
    const other = await addPerson(t.org, 'Sharer two', { phone })

    await ok(paper(person, 'emergency'), 'Recording')
    queueText(person)
    const [row] = await claim()

    const data = JSON.stringify({ purpose: 'emergency', action: 'authorized', method: 'admin', consent_text: 'w', consent_version: 'v', signature_name: 'S', evidence_note: 'E' })
    const signing = await hold(`select public.forge_sms_record_consent('${t.org.id}', '${owner.id}', '${other.id}', '${data}');`)
    const started = Date.now()

    assert.equal(await finish(row, { ok: false, opted_out: true }), 'skipped')
    assert.ok(Date.now() - started > 300, 'The STOP should have waited for the consent.')
    assert.equal((await signing.done).code, 0)
    assert.equal((await status(person, 'emergency')).reason, 'revoked')
    assert.equal((await status(other, 'emergency')).reason, 'revoked')
    await fails(paper(other, 'emergency'), /replied STOP/i, 'An administrator after STOP')
    clearTexts()
  })
}

const texts = async () => {
  const { worker } = t

  for (const purpose of ['emergency', 'announcements']) await ok(paper(worker, purpose), 'Recording')

  await textCheck('emergency texts go first, at any hour; announcement texts only from 8:00 to 20:00 company time', async () => {
    const announce = queueText(worker, { purpose: 'announcements', minutes: 2880, createdMinutesAgo: 30 })
    const emergency = queueText(worker, { minutes: 2880 })

    assert.deepEqual((await claim({ p_now: at(6).toISOString() })).map(row => row.id), [emergency], 'At night')
    asReplica(`update public.forge_sms_outbox set status = 'pending', lease_token = null, lease_until = null, next_attempt_at = now() - interval '2 days' where organization_id = '${t.org.id}';`)
    assert.deepEqual((await claim({ p_now: at(18).toISOString() })).map(row => row.id), [emergency, announce], 'By day')
  })

  await textCheck('the hours follow the company time zone', async () => {
    // 03:00 UTC is 22:00 or 21:00 the day before in Chicago, and noon in Tokyo.
    queueText(worker, { purpose: 'announcements', minutes: 2880 })
    assert.equal((await claim({ p_now: at(3).toISOString() })).length, 0)
    psql(`update public.organizations set timezone = 'Asia/Tokyo' where id = '${t.org.id}';`)

    try {
      assert.equal((await claim({ p_now: at(3).toISOString() })).length, 1)
    } finally {
      psql(`update public.organizations set timezone = 'America/Chicago' where id = '${t.org.id}';`)
    }
  })

  await textCheck('expired texts, and texts queued before texts were turned off, are not sent', async () => {
    const old = queueText(worker, { minutes: -1 })

    assert.equal((await claim()).length, 0)
    assert.equal((await textRow(old)).status, 'expired')
    const waiting = queueText(worker)

    await settings({ sms_enabled: false })

    try {
      assert.equal((await claim()).length, 0)
      assert.equal((await textRow(waiting)).status, 'skipped')
    } finally {
      await settings({ sms_enabled: true })
    }
  })

  await textCheck('25 texts that can no longer be sent do not hold up the one behind them', async () => {
    const stranger = await addPerson(t.org, 'Unsigned', { phone: newPhone() })
    const blocked = Array.from({ length: 25 }, () => queueText(stranger, { createdMinutesAgo: 10 }))
    const wanted = queueText(worker)

    assert.deepEqual((await claim({ p_limit: 5 })).map(row => row.id), [wanted])
    const skipped = psql(`select count(*) from public.forge_sms_outbox where id in (${blocked.map(id => `'${id}'`).join(',')}) and status = 'skipped';`)

    assert.equal(skipped, '25')
  })

  await textCheck('only the worker holding the lease can finish a text, once; failures are retried, and later given up on', async () => {
    const id = queueText(worker)
    const [row] = await claim()

    assert.equal(await finish({ ...row, lease_token: crypto.randomUUID() }, { ok: true }), null)
    assert.equal((await textRow(id)).status, 'sending')
    assert.equal(await finish(row, { ok: false, retryable: true, error: 'busy' }), 'pending')
    assert.equal(await finish(row, { ok: true }), null, 'A used lease')
    asReplica(`update public.forge_sms_outbox set attempts = 4, next_attempt_at = now() where id = '${id}';`)
    assert.equal(await finish((await claim())[0], { ok: false, retryable: true, error: 'busy' }), 'failed')
  })

  await textCheck('when a sender dies, an emergency text is sent again and an announcement text is not', async () => {
    const emergency = queueText(worker, { minutes: 2880 })
    const announce = queueText(worker, { purpose: 'announcements', minutes: 2880 })

    asReplica(`update public.forge_sms_outbox set status = 'sending', attempts = 1, lease_token = gen_random_uuid(), lease_until = now() - interval '1 minute' where organization_id = '${t.org.id}';`)
    assert.deepEqual((await claim()).map(row => row.id), [emergency])
    assert.equal((await textRow(announce)).status, 'uncertain')
  })

  await textCheck('a canceled text is never retried, whether it was waiting, failed or its sender died', async () => {
    const source = crypto.randomUUID()
    const cancel = () => call('forge_sms_cancel', { p_organization_id: t.org.id, p_source_id: source })
    const failing = queueText(worker, { source })
    const [row] = await claim()
    const waiting = queueText(worker, { source })

    assert.equal(await cancel(), 2)
    assert.equal(await cancel(), 0)
    assert.equal((await textRow(waiting)).status, 'canceled')
    assert.equal((await textRow(failing)).status, 'sending')
    assert.equal(await finish(row, { ok: false, retryable: true, error: 'busy' }), 'canceled')

    const dying = queueText(worker, { source })

    await claim()
    await cancel()
    asReplica(`update public.forge_sms_outbox set lease_until = now() - interval '1 minute' where id = '${dying}';`)
    assert.equal((await claim()).length, 0)
    assert.equal((await textRow(dying)).status, 'uncertain')
  })

  await textCheck('two workers on two connections never take the same text', async () => {
    const ids = Array.from({ length: 6 }, () => queueText(worker))
    const first = await hold(`select id from public.forge_sms_claim(3, null, '${t.org.id}');`)
    const second = await psqlAsync(`select id from public.forge_sms_claim(10, null, '${t.org.id}');`)
    const one = (await first.done).out.split('\n').map(line => line.trim()).filter(line => ids.includes(line))
    const two = second.out.split('\n').map(line => line.trim()).filter(Boolean)

    assert.equal(one.length, 3)
    assert.equal(two.length, 3)
    assert.deepEqual([...one, ...two].sort(), [...ids].sort())
  })
}

const announcements = async () => {
  const { anna, ben, cara, owner, outsider, worker, annaRecord } = t

  await check('two publishes on two connections: one sends, the other is refused', async () => {
    const id = await draft()
    const version = psql(`select updated_at from public.forge_msg_announcements where id = '${id}';`)
    const list = JSON.stringify([recipient(anna), recipient(ben)])
    const sql = `select public.forge_msg_announcement_publish('${t.org.id}', '${owner.id}', '${id}', '${list}', '${version}');`
    const first = await hold(sql)
    const started = Date.now()
    const second = await psqlAsync(sql)

    assert.ok(Date.now() - started > 500, 'The second should have waited for the first.')
    assert.equal((await first.done).code, 0)
    assert.notEqual(second.code, 0)
    assert.match(second.error, /announcement is sent/)
    assert.equal((await rows(`forge_msg_recipients?announcement_id=eq.${id}&select=id`)).length, 2)
    assert.equal((await rows(`forge_notification_events?resource_id=eq.${id}&select=id`)).length, 1)
  })

  await check('an old version is refused when publishing and when changing the status, with nothing sent', async () => {
    const id = await draft()
    const old = (await announcement(id)).updated_at

    await ok(rpc('forge_msg_announcement_save', { ...as(owner), p_id: id, p_data: { title: 'Changed', body: 'B', audience: { scope: 'company' } } }), 'Saving again')
    assert.equal((await fails(publishRaw(id, [recipient(anna)], old), /changed/i, 'An old version')).data.code, '40001')
    await fails(setStatus(id, 'cancel', { p_updated_at: old }), /changed/i, 'Canceling an old version')
    assert.equal((await announcement(id)).status, 'draft')
    assert.equal((await rows(`forge_msg_recipients?announcement_id=eq.${id}&select=id`)).length, 0)
  })

  await check('recipients from another company, or an account that does not match the employee, are refused', async () => {
    const id = await draft()
    const { updated_at: version } = await announcement(id)

    for (const bad of [recipient(outsider), recipient(null, t.otherWorker), recipient(ben, annaRecord), { ...recipient(anna), location_id: t.other.north }]) {
      await fails(publishRaw(id, [recipient(owner), bad], version), /belong to the company/i, 'A foreign recipient')
    }

    assert.equal((await announcement(id)).status, 'draft')
  })

  await check('email follows the preference, except when an acknowledgment is required', async () => {
    await ok(rpc('forge_msg_save_preferences', { ...as(cara), p_message_email: false, p_announcement_email: false }), 'Saving preferences')

    const emailed = async id =>
      (await rows(`forge_notification_deliveries?channel=eq.email&link_path=eq./messaging/announcements/${id}&select=recipient_user_id`)).map(row => row.recipient_user_id).sort()

    const plain = await draft()

    await publish(plain, [recipient(anna), recipient(cara)])
    assert.deepEqual(await emailed(plain), [anna.id])
    const required = await draft({ require_ack: true })

    await publish(required, [recipient(anna), recipient(cara)])
    assert.deepEqual(await emailed(required), [anna.id, cara.id].sort())
    const none = await draft({ send_email: false })

    await publish(none, [recipient(anna)])
    assert.deepEqual(await emailed(none), [])
  })

  await check('someone without an account is kept only if they are texted, and emergency consent alone is not enough', async () => {
    const emergencyOnly = await addPerson(t.org, 'Emergency only', { phone: newPhone() })

    await ok(paper(emergencyOnly, 'emergency'), 'Recording')
    const id = await draft({ send_sms: true, sms_text: 'Test. Reply STOP to opt out.' })
    const result = await publish(id, [recipient(anna), recipient(null, worker), recipient(null, emergencyOnly)])

    assert.equal(result.recipients, 2)
    assert.equal(result.sms.queued, 1)
    const queued = await rows(`forge_sms_outbox?source_id=eq.${id}&select=phone,body`)

    assert.deepEqual(queued, [{ phone: worker.phone, body: 'Test. Reply STOP to opt out.' }])
    const { updated_at: version } = await announcement(await draft())

    assert.ok(version)
    const alone = await draft({ send_sms: true, sms_text: 'Test' })

    await fails(publishRaw(alone, [recipient(null, emergencyOnly)], (await announcement(alone)).updated_at), /nobody would receive/i, 'Nobody reached')
    clearTexts()
  })

  await check('only recipients can open or acknowledge it, and the first time counts', async () => {
    const id = await draft({ require_ack: true })
    const seen = (user, acknowledge, org = t.org) => rpc('forge_msg_announcement_seen', { p_organization_id: org.id, p_user_id: user.id, p_id: id, p_acknowledge: acknowledge })

    await publish(id, [recipient(anna)])
    await fails(seen(ben, false), /not found/i, 'Someone it was not sent to')
    await fails(seen(outsider, false, t.other), /not found/i, 'Another company')
    await ok(seen(anna, true), 'Acknowledging')
    const [before] = await rows(`forge_msg_recipients?announcement_id=eq.${id}&select=read_at,acknowledged_at`)

    await ok(seen(anna, true), 'Acknowledging again')
    assert.deepEqual((await rows(`forge_msg_recipients?announcement_id=eq.${id}&select=read_at,acknowledged_at`))[0], before)
  })

  await check('an acknowledgment reminder goes out once, to people who have not acknowledged, whatever their preference', async () => {
    const due = new Date(Date.now() + 2 * 3600000).toISOString()
    const id = await draft({ require_ack: true, ack_due_at: due })

    await publish(id, [recipient(anna), recipient(cara), recipient(ben)])
    await ok(rpc('forge_msg_announcement_seen', { p_organization_id: t.org.id, p_user_id: ben.id, p_id: id, p_acknowledge: true }), 'Acknowledging')
    const runs = await Promise.all([1, 2, 3].map(() => call('forge_msg_send_ack_reminders', { p_organization_id: t.org.id })))

    assert.equal(
      runs.reduce((sum, value) => sum + value, 0),
      2
    )

    const events = await rows(`forge_notification_events?resource_id=eq.${id}&event_type=eq.announcement_reminder&select=forge_notification_deliveries(channel,recipient_user_id)`)

    assert.deepEqual(
      events
        .flatMap(event => event.forge_notification_deliveries)
        .map(row => row.recipient_user_id + row.channel)
        .sort(),
      [anna, cara].flatMap(user => [user.id + 'email', user.id + 'in_app']).sort()
    )
  })

  await check('if the reminder notices cannot be written, nobody is marked as reminded', async () => {
    const id = await draft({ require_ack: true, ack_due_at: new Date(Date.now() + 3600000).toISOString() })

    await publish(id, [recipient(anna)])

    // Rolled back, so the failing constraint never exists outside this transaction.
    const result = psql(`
      begin;
      alter table public.forge_notification_events add constraint pw_s26_${RUN} check (event_type <> 'announcement_reminder') not valid;
      do $x$ begin perform public.forge_msg_send_ack_reminders('${t.org.id}'); raise notice 'sent'; exception when check_violation then null; end $x$;
      select count(*) from public.forge_msg_recipients where announcement_id = '${id}' and reminded_at is not null;
      rollback;`)

    assert.equal(result.split('\n').pop().trim(), '0')
    assert.equal(await call('forge_msg_send_ack_reminders', { p_organization_id: t.org.id }), 1)
  })

  await check('a saved group must belong to the company', async () => {
    const save = data => rpc('forge_msg_group_save', { ...as(owner), p_group_id: null, p_data: { name: `DB-S26 ${RUN}`, location_ids: [], department_ids: [], personnel_ids: [], ...data } })

    await fails(save({}), /at least one/i, 'An empty group')
    await fails(save({ location_ids: [t.other.north] }), /belong to the company/i, "Another company's location")
    const id = await ok(save({ location_ids: [t.org.north] }), 'Saving')

    await fails(save({ location_ids: [t.org.north] }), /./, 'The same name')
    await ok(rpc('forge_msg_group_save', { ...as(owner), p_group_id: id, p_data: { archive: true } }), 'Archiving')
    await fails(
      rpc('forge_msg_announcement_save', { ...as(owner), p_id: null, p_data: { title: 'T', body: 'B', audience: { scope: 'targeted' }, group_ids: [id] } }),
      /group was not found/i,
      'An archived group'
    )
  })
}

const refusals = async () => {
  const TABLES = ['settings', 'preferences', 'threads', 'members', 'messages', 'attachments', 'groups', 'templates', 'announcements', 'recipients'].map(name => 'forge_msg_' + name)

  TABLES.push('forge_sms_consents', 'forge_sms_outbox')

  await check('even the server cannot write to the tables directly, only through the functions', async () => {
    const blocked = (sql, label) => {
      // Each in its own transaction: a function call earlier in one turns writes on for the rest of it.
      const result = psql(`set role service_role; do $x$ begin ${sql}; raise exception 'ALLOWED'; exception when others then
        if sqlerrm = 'ALLOWED' then raise; end if; end $x$; reset role; select 'blocked';`)

      assert.match(result, /blocked/, label)
    }

    blocked(`insert into public.forge_msg_members (thread_id, organization_id, user_id) values ('${t.direct}', '${t.org.id}', '${t.owner.id}')`, 'Adding a member')
    blocked(`update public.forge_msg_messages set body = 'x' where id = '${t.message.message_id}'`, 'Changing a message')
    blocked(`delete from public.forge_msg_messages where id = '${t.message.message_id}'`, 'Deleting a message')
    blocked(`update public.forge_msg_settings set sms_enabled = true where organization_id = '${t.org.id}'`, 'Changing settings')
    blocked(`update public.forge_msg_announcements set body = 'x' where organization_id = '${t.org.id}'`, 'Changing an announcement')
    blocked(
      `insert into public.forge_sms_consents (organization_id, personnel_id, purpose, action, method, phone, consent_text, consent_version, signature_name)
       values ('${t.org.id}', '${t.worker.id}', 'emergency', 'authorized', 'admin', '${t.worker.phone}', 'x', 'x', 'x')`,
      'Adding a consent'
    )
    await fails(
      rest('forge_msg_members', { method: 'POST', body: { thread_id: t.direct, organization_id: t.org.id, user_id: t.owner.id } }),
      /./,
      'Adding a member through the API'
    )
    assert.equal((await view(t.ben, t.group)).messages.find(row => row.id === t.message.message_id).body, 'Private text')
  })

  await check('anon and signed-in users cannot read or write any table, even conversations they are in', async () => {
    const token = await tokenFor(t.anna)

    for (const who of [s26.ANON_KEY, token]) {
      for (const table of TABLES) {
        const read = await rest(`${table}?select=*&limit=1`, { token: who })

        assert.ok(read.status >= 400 || (Array.isArray(read.data) && read.data.length === 0), `${table} was readable: ${read.status}`)
        const write = await rest(table, { method: 'POST', body: { organization_id: t.org.id }, token: who })

        assert.ok(write.status >= 400, `${table} was writable: ${write.status}`)
      }
    }
  })

  await check('anon and signed-in users cannot run any of the functions', async () => {
    const open = psql(`select string_agg(p.oid::regprocedure::text, ', ') from pg_proc p
      where p.pronamespace = 'public'::regnamespace and (p.proname like 'forge\\_msg\\_%' or p.proname like 'forge\\_sms\\_%')
        and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute'));`)

    assert.equal(open, '')
    const closed = psql(`select count(*) from pg_proc p where p.pronamespace = 'public'::regnamespace
      and (p.proname like 'forge\\_msg\\_%' or p.proname like 'forge\\_sms\\_%') and not has_function_privilege('service_role', p.oid, 'execute');`)

    assert.equal(closed, '0', 'The server can run them all')
    const token = await tokenFor(t.anna)
    const body = { p_organization_id: t.org.id, p_user_id: t.anna.id, p_thread_id: t.group }

    for (const who of [s26.ANON_KEY, token]) assert.ok([401, 403, 404].includes((await rpc('forge_msg_view', body, { token: who })).status))
  })

  await check("the file bucket is private: a signed-in user can't list it or download from it", async () => {
    const token = await tokenFor(t.anna)
    const bucket = await ok(request('/storage/v1/bucket/forge-messaging'), 'Loading the bucket')

    assert.equal(bucket.public, false)
    const list = await request('/storage/v1/object/list/forge-messaging', { method: 'POST', body: { prefix: t.org.id }, token })

    assert.ok(list.status >= 400 || (Array.isArray(list.data) && !list.data.length))
  })
}

const main = async () => {
  // Claims expire other companies' texts only when no company is given, and these always give one. This is still a
  // good sign that nothing else is going on.
  requireQuietQueues()
  t.owner = await newUser(`Owner ${RUN}`)
  t.outsider = await newUser(`Outsider ${RUN}`)
  t.org = await newCompany(`DB-S26 ${RUN}`, t.owner)
  t.other = await newCompany(`DB-S26 other ${RUN}`, t.outsider)
  await addMember(t.org, t.owner, { role: 'company-owner' })
  await addMember(t.other, t.outsider, { role: 'company-owner' })
  t.anna = await asMember(t.org, 'Anna')
  t.ben = await asMember(t.org, 'Ben')
  t.cara = await asMember(t.org, 'Cara')
  t.annaRecord = await addPerson(t.org, 'Anna', { user: t.anna, phone: newPhone() })
  t.ownerRecord = await addPerson(t.org, 'Owner', { user: t.owner, phone: newPhone() })
  t.worker = await addPerson(t.org, 'Worker', { phone: newPhone(), location: t.org.north })
  t.otherWorker = await addPerson(t.other, 'Worker', { phone: newPhone() })

  await conversations()
  await consents()
  await texts()
  await announcements()
  await refusals()
}

main()
  .catch(error => {
    results.failed.push('setup')
    console.log('FAIL setup\n     ' + String(error.stderr || error.stack || error))
  })
  .finally(async () => {
    const left = await cleanUp()

    if (left.length) results.failed.push('clean-up: ' + left.join('; '))
    console.log(`\n${results.passed} passed, ${results.failed.length} failed`)
    for (const label of results.failed) console.log('  ' + label)
    console.log('Left over: ' + (left.length ? left.join('; ') : 'nothing'))
    process.exit(results.failed.length ? 1 : 0)
  })
