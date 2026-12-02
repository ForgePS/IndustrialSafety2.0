/**
 * Port slice 26: /api/messaging/cron end to end, against the running dev server in capture mode.
 *
 * Everything belongs to throwaway companies (see port-s26-shared.cjs). Before every call it checks that nothing but this
 * run's texts and announcements could be sent. Announcement texts only go out from 8:00 to 20:00 company time, so the
 * test picks its own company's time zone to make it midday or midnight there. The rule itself isn't touched.
 *
 * Run from apps/web (dev server running): node tests/port-s26-messaging-cron.cjs
 */
const crypto = require('crypto')
const assert = require('node:assert/strict')

const s26 = require('./port-s26-shared.cjs')

const { BASE, RUN, addMember, addPerson, asMember, asReplica, call, capturedTexts, cleanUp, env, newCompany, newPhone, newUser, ok, psql, requireCapture, requireQuietQueues, rest, rows, rpc } = s26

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

/** A time zone where it is this hour now. */
const zoneAt = hour => {
  let offset = hour - new Date().getUTCHours()

  if (offset < -12) offset += 24
  if (offset > 14) offset -= 24

  return offset === 0 ? 'Etc/GMT' : `Etc/GMT${offset > 0 ? '-' : '+'}${Math.abs(offset)}`
}

const setZone = hour => psql(`update public.organizations set timezone = '${zoneAt(hour)}' where id = '${t.org.id}';`)

const cronOnly = async authorization => {
  const response = await fetch(BASE + '/api/messaging/cron', { headers: authorization ? { Authorization: authorization } : {} })

  return { status: response.status, body: await response.json().catch(() => null) }
}

/** Checks first, every time, that only this run's records could be sent. */
const cron = async (times = 1) => {
  requireCapture()
  requireQuietQueues()
  const answers = await Promise.all(Array.from({ length: times }, () => cronOnly('Bearer ' + env.FORGE_CRON_SECRET)))

  for (const answer of answers) assert.equal(answer.status, 200, JSON.stringify(answer.body))

  return answers.map(answer => answer.body)
}

const sum = (answers, key) => answers.reduce((total, answer) => total + (answer[key] || 0), 0)
const as = (user, org = t.org) => ({ p_organization_id: org.id, p_actor_user_id: user.id })
const announcement = async id => (await rows(`forge_msg_announcements?id=eq.${id}&select=*`))[0]
const events = (id, type) => rows(`forge_notification_events?resource_id=eq.${id}&event_type=eq.${type}&select=id,body,forge_notification_deliveries(channel,status,recipient_user_id)`)

const draft = (user, data = {}, org = t.org) =>
  call('forge_msg_announcement_save', {
    ...as(user, org),
    p_id: null,
    p_data: { title: `PW-S26 cron ${RUN}`, body: 'Body', audience: { scope: 'company', locationIds: [], departmentIds: [], personnelIds: [] }, group_ids: [], send_email: false, ...data }
  })

/** Schedules it properly, then makes it due now. */
const scheduleDue = async (user, data, org = t.org) => {
  const id = await draft(user, data, org)

  await ok(rpc('forge_msg_announcement_status', { ...as(user, org), p_id: id, p_action: 'schedule', p_at: new Date(Date.now() + 600000).toISOString() }), 'Scheduling')
  asReplica(`update public.forge_msg_announcements set scheduled_for = now() - interval '1 minute' where id = '${id}';`)

  return id
}

const consent = async (person, purpose, action = 'authorized', org = t.org, user = t.owner) =>
  ok(
    rpc('forge_sms_record_consent', {
      ...as(user, org),
      p_personnel_id: person.id,
      p_data: {
        purpose,
        action,
        method: 'admin',
        ...(action === 'authorized' ? { consent_text: 'Wording', consent_version: 'test', signature_name: 'Signed Name', evidence_note: 'Filed' } : {})
      }
    }),
    'Recording a consent'
  )

const queueEmergency = (person, body, org = t.org) =>
  asReplica(`insert into public.forge_sms_outbox (organization_id, purpose, source_id, step, personnel_id, recipient_name, phone, body, expires_at)
    values ('${org.id}', 'emergency', '${crypto.randomUUID()}', 'test', '${person.id}', 'Test', '${person.phone}', '${body}', now() + interval '1 hour');`)

const publish = async id => {
  const { updated_at: version } = await announcement(id)

  return call('forge_msg_announcement_publish', {
    ...as(t.owner),
    p_id: id,
    p_recipients: [t.worker, t.leaver].map(person => ({ user_id: null, personnel_id: person.id, name: person.name, location_id: null })),
    p_updated_at: version
  })
}

const main = async () => {
  assert.ok(env.FORGE_CRON_SECRET, 'FORGE_CRON_SECRET is needed in apps/web/.env.local.')
  requireCapture()
  requireQuietQueues()

  t.owner = await newUser(`Owner ${RUN}`)
  t.org = await newCompany(`PW-S26 cron ${RUN}`, t.owner, { timezone: zoneAt(12) })
  await addMember(t.org, t.owner, { role: 'company-owner' })
  t.reader = await asMember(t.org, 'Reader', { role: 'employee' })
  t.supervisor = await asMember(t.org, 'Supervisor', { role: 'supervisor', locations: [t.org.north] })
  t.worker = await addPerson(t.org, 'Worker', { phone: newPhone(), location: t.org.north })
  t.leaver = await addPerson(t.org, 'Leaver', { phone: newPhone(), location: t.org.north })
  await addPerson(t.org, 'Reader', { user: t.reader, location: t.org.north })
  for (const person of [t.worker, t.leaver]) await consent(person, 'announcements')
  await consent(t.worker, 'emergency')
  await ok(rpc('forge_msg_save_settings', { ...as(t.owner), p_data: { sms_enabled: true } }), 'Turning texts on')

  await check('a missing or wrong secret is refused', async () => {
    for (const value of [null, 'Bearer wrong', 'Bearer ' + 'x'.repeat(env.FORGE_CRON_SECRET.length), env.FORGE_CRON_SECRET]) {
      assert.equal((await cronOnly(value)).status, 401)
    }
  })

  await check('two overlapping runs publish a due announcement exactly once and text it once, with the right text', async () => {
    const body = `PW-S26 ${RUN} scheduled. Reply STOP to opt out.`
    const id = await scheduleDue(t.owner, { send_sms: true, sms_text: body })
    const answers = await cron(2)
    const row = await announcement(id)

    assert.deepEqual([row.status, row.sent_by], ['sent', t.owner.id])
    assert.equal(sum(answers, 'sent'), 1)
    assert.equal((await events(id, 'announcement_sent')).length, 1)
    const recipients = await rows(`forge_msg_recipients?announcement_id=eq.${id}&select=user_id,personnel_id`)

    // Three members, plus two employees who are only texted.
    assert.equal(recipients.length, 5)
    assert.equal(psql(`select count(*) from public.forge_creator_audit_log where entity_id = '${id}' and action = 'announcement.sent';`), '1')
    const texts = capturedTexts().filter(text => text.body === body)

    assert.deepEqual(texts.map(text => text.to).sort(), [t.worker.phone, t.leaver.phone].sort())
    assert.equal((await cron())[0].sent, 0)
    assert.equal(capturedTexts().filter(text => text.body === body).length, 2)
  })

  await check('an announcement text is not sent when its consent ended after it was queued', async () => {
    const body = `PW-S26 ${RUN} revoked`
    const id = await draft(t.owner, { send_sms: true, sms_text: body })

    assert.equal((await publish(id)).sms.queued, 2)
    await consent(t.leaver, 'announcements', 'revoked')
    await cron()
    assert.deepEqual(
      capturedTexts()
        .filter(text => text.body === body)
        .map(text => text.to),
      [t.worker.phone]
    )
    const [skipped] = await rows(`forge_sms_outbox?source_id=eq.${id}&personnel_id=eq.${t.leaver.id}&select=status,last_error`)

    assert.equal(skipped.status, 'skipped')
    assert.match(skipped.last_error, /revoked/)
    await consent(t.leaver, 'announcements')
  })

  await check('at midnight an emergency text goes out and an announcement text waits until the day', async () => {
    const emergency = `PW-S26 ${RUN} emergency`
    const body = `PW-S26 ${RUN} night`

    setZone(0)

    try {
      const id = await draft(t.owner, { send_sms: true, sms_text: body })

      await publish(id)
      queueEmergency(t.worker, emergency)
      await cron()
      assert.deepEqual(
        capturedTexts()
          .filter(text => [emergency, body].includes(text.body))
          .map(text => [text.to, text.body]),
        [[t.worker.phone, emergency]]
      )
      assert.equal(psql(`select string_agg(distinct status, ',') from public.forge_sms_outbox where source_id = '${id}';`), 'pending')
    } finally {
      setZone(12)
    }

    await cron()
    assert.equal(capturedTexts().filter(text => text.body === body).length, 2)
  })

  await check('when the scheduler has lost their rights it goes back to draft with the problem, and one notice, across two runs', async () => {
    const id = await scheduleDue(t.supervisor, { audience: { scope: 'targeted', locationIds: [t.org.north], departmentIds: [], personnelIds: [] } })

    psql(`delete from public.forge_tenant_user_roles where organization_id = '${t.org.id}' and user_id = '${t.supervisor.id}';`)
    const answers = await cron(2)
    const row = await announcement(id)

    assert.deepEqual([row.status, row.scheduled_for], ['draft', null])
    assert.match(row.problem, /can no longer send/)
    assert.equal(sum(answers, 'returned'), 1)
    const found = await events(id, 'announcement_not_sent')

    assert.equal(found.length, 1)
    assert.deepEqual([...new Set(found[0].forge_notification_deliveries.map(delivery => delivery.recipient_user_id))], [t.supervisor.id])
    assert.equal((await events(id, 'announcement_sent')).length, 0)
    await addMember(t.org, t.supervisor, { role: 'supervisor' })
  })

  await check('when the audience is outside their locations, or the scheduler has left, it goes back to draft', async () => {
    const targeted = { audience: { scope: 'targeted', locationIds: [t.org.south], departmentIds: [], personnelIds: [] } }
    const outside = await scheduleDue(t.supervisor, targeted)
    const left = await scheduleDue(t.reader, {})

    psql(`update public.organization_memberships set is_active = false where organization_id = '${t.org.id}' and user_id = '${t.reader.id}';`)

    try {
      await cron()
      assert.match((await announcement(outside)).problem, /your own locations/)
      assert.match((await announcement(left)).problem, /no longer active/)
    } finally {
      psql(`update public.organization_memberships set is_active = true where organization_id = '${t.org.id}' and user_id = '${t.reader.id}';`)
    }
  })

  await check('an archived saved group sends it back to draft, instead of being skipped', async () => {
    const group = await call('forge_msg_group_save', {
      ...as(t.owner),
      p_group_id: null,
      p_data: { name: `PW-S26 ${RUN}`, location_ids: [t.org.north], department_ids: [], personnel_ids: [] }
    })

    // It also has a location of its own, so sending without the group would have worked.
    const id = await scheduleDue(t.owner, { audience: { scope: 'targeted', locationIds: [t.org.north], departmentIds: [], personnelIds: [] }, group_ids: [group] })

    await call('forge_msg_group_save', { ...as(t.owner), p_group_id: group, p_data: { archive: true } })
    await cron()
    const row = await announcement(id)

    assert.equal(row.status, 'draft')
    assert.match(row.problem, /was archived/)
  })

  await check('an acknowledgment reminder is sent once across overlapping and later runs', async () => {
    const id = await draft(t.owner, { require_ack: true, ack_due_at: new Date(Date.now() + 2 * 3600000).toISOString() })
    const { updated_at: version } = await announcement(id)

    await call('forge_msg_announcement_publish', { ...as(t.owner), p_id: id, p_recipients: [{ user_id: t.reader.id, personnel_id: null, name: 'Reader', location_id: null }], p_updated_at: version })
    assert.equal(sum(await cron(2), 'reminders'), 1)
    assert.equal((await cron())[0].reminders, 0)
    const found = await events(id, 'announcement_reminder')

    assert.equal(found.length, 1)
    assert.deepEqual(found[0].forge_notification_deliveries.map(delivery => delivery.channel).sort(), ['email', 'in_app'])
  })

  await check('with the messaging feature off, announcements wait and emergency texts still go out', async () => {
    const body = `PW-S26 ${RUN} feature off`
    const id = await scheduleDue(t.owner, {})
    const feature = enabled =>
      psql(`update public.forge_tenant_entitlement_overrides set enabled = ${enabled} where organization_id = '${t.org.id}' and feature_id = (select id from public.forge_feature_registry where feature_key = 'messaging');`)

    feature(false)

    try {
      queueEmergency(t.worker, body)
      await cron()
      assert.equal((await announcement(id)).status, 'scheduled')
      assert.equal(capturedTexts().filter(text => text.body === body).length, 1)
    } finally {
      feature(true)
    }

    await cron()
    assert.equal((await announcement(id)).status, 'sent')
  })

  await check('every captured text was to a fictitious number', async () => {
    const texts = capturedTexts()

    assert.ok(texts.length > 0)
    for (const text of texts) assert.match(text.to, /^\+1\d{3}55501\d\d$/)
  })

  // Nothing in this run was emailed: the emails stay in the outbox until clean-up.
  await check('no email left the outbox', async () => {
    const emails = await ok(rest(`forge_notification_deliveries?organization_id=eq.${t.org.id}&channel=eq.email&select=status`), 'Loading emails')

    assert.ok(emails.length > 0)
    assert.deepEqual([...new Set(emails.map(email => email.status))], ['pending'])
  })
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
