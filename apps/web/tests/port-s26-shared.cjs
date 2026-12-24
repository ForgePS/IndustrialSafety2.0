/**
 * Port slice 26: what the messaging DB, cron and browser tests share.
 *
 * Each run works in its own throwaway companies, with its own users and employees, so demo data, demo settings and demo
 * people's phones and consents are never touched. Phone numbers are fictitious (555-01xx). `cleanUp` deletes only rows
 * belonging to those companies and users, then looks through every uuid column in the database for anything left.
 *
 * Nothing real is ever sent: `requireCapture` fails unless the dev server's capture folders are set, and fails if any
 * text or email provider setting is. Sending is global (every company), so `requireQuietQueues` fails, and changes
 * nothing, when someone else has texts waiting or announcements due.
 */
const crypto = require('crypto')
const fs = require('fs')
const path = require('path')
const assert = require('node:assert/strict')
const { execFileSync, spawn } = require('child_process')

const WEB = path.join(__dirname, '..')
const ENV_FILES = ['.env.development.local', '.env.local', '.env.development', '.env']
const PROVIDER = /^(AWS_|RESEND|FORGE_SMS_(ORIGINATION_IDENTITY|REGION|CONFIGURATION_SET|PROTECT_CONFIGURATION_ID)$)/

// Read the same files as the dev server, in its order. Provider settings are remembered by name only.
const env = { ...process.env }
const providers = new Set(Object.keys(process.env).filter(key => PROVIDER.test(key) && process.env[key]))

// Off Supabase the AWS_ keys are the local S3 stand-in's (MinIO on a loopback FORGE_S3_ENDPOINT).
// They cannot send: texts go out through AWS only with FORGE_SMS_ORIGINATION_IDENTITY.
const localS3 = /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/|$)/.test(process.env.FORGE_S3_ENDPOINT || '')
const providerSetting = key => PROVIDER.test(key) && !(localS3 && key.startsWith('AWS_'))

for (const key of [...providers]) if (!providerSetting(key)) providers.delete(key)

for (const name of ENV_FILES) {
  const file = path.join(WEB, name)

  if (!fs.existsSync(file)) continue

  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const match = line.match(/^\s*(?:export\s+)?([A-Z0-9_]+)\s*=\s*(.*?)\s*$/)

    if (!match) continue
    const value = match[2].replace(/^(["'])(.*)\1$/, '$2')

    if (providerSetting(match[1]) && value) providers.add(match[1])
    if (env[match[1]] === undefined) env[match[1]] = value
  }
}

const BASE = env.SMOKE_BASE_URL || 'http://localhost:3000'
const API_URL = env.API_URL || env.NEXT_PUBLIC_SUPABASE_URL
const SERVICE_KEY = env.SERVICE_ROLE_KEY || env.SUPABASE_SERVICE_ROLE_KEY
const ANON_KEY = env.ANON_KEY || env.NEXT_PUBLIC_SUPABASE_ANON_KEY
const CONTAINER = env.SUPABASE_DB_CONTAINER || 'supabase_db_forge-industrial-safety-2-0'
const DEMO_ORG = '20000000-0000-4000-8000-000000000100'
const PASSWORD = 'ForgeDev2!'
const RUN = Date.now().toString().slice(-7) + crypto.randomBytes(2).toString('hex')

assert.ok(API_URL && SERVICE_KEY && ANON_KEY, 'The Supabase URL and keys are needed in apps/web/.env.local.')
assert.match(new URL(API_URL).hostname, /^(localhost|127\.0\.0\.1)$/, 'These tests only run against a local database.')
assert.match(new URL(BASE).hostname, /^(localhost|127\.0\.0\.1)$/, 'These tests only run against a local server.')

const orgs = []
const users = []
const phones = []

// ---------------------------------------------------------------------------
// Requests and SQL
// ---------------------------------------------------------------------------

const request = async (pathname, { method = 'GET', body, token, raw, contentType = 'application/json' } = {}) => {
  const response = await fetch(API_URL + pathname, {
    method,
    headers: { apikey: token ? ANON_KEY : SERVICE_KEY, Authorization: 'Bearer ' + (token || SERVICE_KEY), 'Content-Type': contentType, Prefer: 'return=representation' },
    body: raw || (body ? JSON.stringify(body) : undefined)
  })
  const text = await response.text()
  let data = null

  try {
    data = text ? JSON.parse(text) : null
  } catch {
    data = text
  }

  return { status: response.status, data }
}

const ok = async (promise, label) => {
  const result = await promise

  if (result.status >= 300) throw new Error(`${label} failed: ${result.status} ${JSON.stringify(result.data)}`)

  return result.data
}

const fails = async (promise, pattern, label) => {
  const result = await promise

  assert.ok(result.status >= 400, `${label} should fail but returned ${result.status} ${JSON.stringify(result.data)}`)
  assert.match(String(result.data?.message || JSON.stringify(result.data)), pattern, label)

  return result
}

const rest = (pathname, options) => request('/rest/v1/' + pathname, options)
const rpc = (name, body, options = {}) => request('/rest/v1/rpc/' + name, { ...options, method: 'POST', body })
const rows = (pathname, label = pathname) => ok(rest(pathname), label)
const call = (name, body) => ok(rpc(name, body), name)

const PSQL = ['exec', '-i', CONTAINER, 'psql', '-U', 'supabase_admin', '-d', 'postgres', '-qAt', '-v', 'ON_ERROR_STOP=1']

/** supabase_admin may switch the guards off (replica mode): used only to date rows, and to clean up. */
const psql = sql => execFileSync('docker', PSQL, { input: sql, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).trim()
const asReplica = sql => psql(`begin; set local session_replication_role = replica; ${sql} commit;`)

/** The same on its own connection, for races. Resolves with what happened instead of throwing. */
const psqlAsync = sql =>
  new Promise(resolve => {
    const child = spawn('docker', PSQL)
    let out = ''
    let error = ''

    child.stdout.on('data', chunk => (out += chunk))
    child.stderr.on('data', chunk => (error += chunk))
    child.on('close', code => resolve({ code, out: out.trim(), error }))
    child.stdin.end(sql)
  })

/**
 * Runs SQL in a transaction on its own connection and keeps it open for two seconds. Resolves once the SQL has run, so
 * its locks are certainly held, with a promise for the end of the transaction.
 */
const hold = async sql => {
  const name = `pw-s26-${RUN}-${crypto.randomBytes(3).toString('hex')}`
  const done = psqlAsync(`set application_name = '${name}'; begin; ${sql} select pg_sleep(2); commit;`)

  await until(
    async () => psql(`select count(*) from pg_stat_activity where application_name = '${name}' and state = 'active' and query like '%pg_sleep%' and wait_event = 'PgSleep';`) === '1',
    'the first connection',
    15000
  )

  return { done }
}

const quote = value => (value === null || value === undefined ? 'null' : `'${String(value).replace(/'/g, "''")}'`)
const uuidList = ids => `array[${ids.map(quote).join(',')}]::uuid[]`
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

/** Waits for check() to return something truthy. */
const until = async (check, label, ms = 30000) => {
  const end = Date.now() + ms

  for (;;) {
    const value = await check()

    if (value) return value
    if (Date.now() > end) throw new Error('Timed out waiting for ' + label)
    await sleep(250)
  }
}

// ---------------------------------------------------------------------------
// Send safety
// ---------------------------------------------------------------------------

const requireCapture = () => {
  assert.deepEqual([...providers], [], 'A text or email provider setting is present, so these tests will not trigger any sends.')

  for (const key of ['FORGE_SMS_CAPTURE_DIR', 'FORGE_EMAIL_CAPTURE_DIR']) {
    assert.ok(env[key], `${key} must be set in apps/web/.env.development.local, so nothing real is sent.`)
  }
}

/** Fails if sending now could send something that isn't this run's. */
const requireQuietQueues = () => {
  const mine = uuidList(orgs)
  const texts = psql(`select count(*) from public.forge_sms_outbox where status in ('pending','sending') and not (organization_id = any(${mine}));`)

  const due = psql(
    `select count(*) from public.forge_msg_announcements where not (organization_id = any(${mine}))
      and ((status = 'scheduled' and scheduled_for <= now() + interval '10 minutes')
        or (status = 'sent' and require_ack and ack_due_at <= now() + interval '8 days' and (expires_at is null or expires_at > now())));`
  )

  assert.equal(texts, '0', `${texts} texts that are not from this run are queued. Nothing was sent; deal with them first.`)
  assert.equal(due, '0', `${due} announcements that are not from this run are due, or could get reminders. Nothing was sent; deal with them first.`)
}

/** Captured texts to this run's numbers, oldest first, with their files. */
const capturedTexts = () => {
  const dir = env.FORGE_SMS_CAPTURE_DIR

  if (!dir || !fs.existsSync(dir)) return []

  return fs
    .readdirSync(dir)
    .filter(name => name.endsWith('.json'))
    .sort()
    .map(name => ({ file: path.join(dir, name), ...JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8')) }))
    .filter(text => phones.includes(text.to))
}

// ---------------------------------------------------------------------------
// Throwaway records
// ---------------------------------------------------------------------------

const area = 200 + crypto.randomInt(700)

/** A fictitious number that nothing in the database uses. A STOP covers a number everywhere, so this matters. */
const newPhone = () => {
  const phone = `+1${area}55501${String(phones.length).padStart(2, '0')}`

  assert.ok(phones.length < 100, 'Out of fictitious numbers.')

  const used = psql(
    `select (select count(*) from public.forge_personnel where public.forge_sms_e164(phone) = ${quote(phone)})
      + (select count(*) from public.forge_sms_consents where phone = ${quote(phone)}) + (select count(*) from public.forge_sms_outbox where phone = ${quote(phone)});`
  )

  assert.equal(used, '0', 'The test number is already used. Run the test again.')
  phones.push(phone)

  return phone
}

/** A user who can sign in. The middleware needs the email in user_metadata. */
const newUser = async name => {
  const email = `pw-s26-${RUN}-${users.length + 1}@example.test`

  const user = await ok(
    request('/auth/v1/admin/users', { method: 'POST', body: { email, password: PASSWORD, email_confirm: true, user_metadata: { name, email } } }),
    'Creating a test user'
  )

  users.push(user.id)

  return { id: user.id, email, name }
}

const tokenFor = async user =>
  (await ok(request('/auth/v1/token?grant_type=password', { method: 'POST', body: { email: user.email, password: PASSWORD } }), 'Signing in')).access_token

/**
 * A company with two locations, every feature turned on, and copies of the demo company's system roles and their
 * permissions. `owner` is a member through the trigger on organizations.
 */
const newCompany = async (name, owner, { timezone = 'America/Chicago' } = {}) => {
  const id = crypto.randomUUID()
  const north = crypto.randomUUID()
  const south = crypto.randomUUID()

  orgs.push(id)
  await ok(rest('organizations', { method: 'POST', body: { id, name, slug: `pw-s26-${RUN}-${orgs.length}`, status: 'active', created_by: owner.id, timezone } }), 'Creating a test company')
  await ok(rest('locations', { method: 'POST', body: [{ id: north, organization_id: id, name: `North ${RUN}` }, { id: south, organization_id: id, name: `South ${RUN}` }] }), 'Creating locations')

  psql(`
    insert into public.forge_tenant_entitlement_overrides (organization_id, feature_id, enabled, reason)
    select '${id}', f.id, true, 'PW-S26 ${RUN}' from public.forge_feature_registry f
    on conflict do nothing;
    insert into public.forge_tenant_roles (organization_id, name, role_key, is_system_role, is_active, sort_order)
    select '${id}', r.name, r.role_key, r.is_system_role, true, r.sort_order from public.forge_tenant_roles r
    where r.organization_id = '${DEMO_ORG}' and r.role_key is not null
      and not exists (select 1 from public.forge_tenant_roles x where x.organization_id = '${id}' and x.role_key = r.role_key);
    insert into public.forge_tenant_role_permissions (role_id, permission_id, allowed, scope)
    select n.id, p.permission_id, p.allowed, p.scope
    from public.forge_tenant_roles n
    join public.forge_tenant_roles r on r.organization_id = '${DEMO_ORG}' and r.role_key = n.role_key
    join public.forge_tenant_role_permissions p on p.role_id = r.id
    where n.organization_id = '${id}'
    on conflict do nothing;`)

  return { id, name, north, south }
}

/** Adds someone to a company, with a role and (for location-scoped roles) their locations. */
const addMember = async (org, user, { role = null, locations = [] } = {}) => {
  psql(`
    insert into public.organization_memberships (organization_id, user_id, role, is_active) values ('${org.id}', '${user.id}', 'member', true)
    on conflict (organization_id, user_id) do update set is_active = true;
    ${
      role
        ? `insert into public.forge_tenant_user_roles (organization_id, user_id, role_id)
           select '${org.id}', '${user.id}', id from public.forge_tenant_roles where organization_id = '${org.id}' and role_key = ${quote(role)};`
        : ''
    }
    ${locations.map(id => `insert into public.forge_tenant_user_location_access (organization_id, user_id, location_id) values ('${org.id}', '${user.id}', '${id}');`).join('\n')}`)

  if (role) {
    assert.equal(
      psql(`select count(*) from public.forge_tenant_user_roles u join public.forge_tenant_roles r on r.id = u.role_id where u.organization_id = '${org.id}' and u.user_id = '${user.id}' and r.role_key = ${quote(role)};`),
      '1',
      `The ${role} role was not given.`
    )
  }

  return user
}

/** An employee record, with or without an account. */
const addPerson = async (org, name, { user = null, phone = null, location = null, jobTitle = null } = {}) => {
  const [person] = await ok(
    rest('forge_personnel', {
      method: 'POST',
      body: { organization_id: org.id, first_name: name, last_name: RUN, auth_user_id: user?.id || null, phone, location_id: location, job_title: jobTitle, employment_status: 'active' }
    }),
    'Creating an employee'
  )

  return { id: person.id, name: `${name} ${RUN}`, phone }
}

const asMember = async (org, name, options = {}) => addMember(org, await newUser(`${name} ${RUN}`), options)

// ---------------------------------------------------------------------------
// Clean-up
// ---------------------------------------------------------------------------

/** Rows anywhere in the public schema that still hold one of this run's company or user ids. */
const leftovers = () => {
  const ids = uuidList([...orgs, ...users])

  const columns = psql(
    `select c.table_schema || '.' || quote_ident(c.table_name) || '|' || quote_ident(c.column_name) from information_schema.columns c
     join information_schema.tables t on t.table_schema = c.table_schema and t.table_name = c.table_name and t.table_type = 'BASE TABLE'
     where c.data_type = 'uuid' and (c.table_schema = 'public' or (c.table_schema = 'auth' and c.table_name = 'users'));`
  )
    .split('\n')
    .filter(Boolean)
    .map(line => line.trim().split('|'))

  const found = psql(
    columns.map(([table, column]) => `select '${table}.${column.replace(/"/g, '')}: ' || count(*) from ${table} where ${column} = any(${ids}) having count(*) > 0`).join('\nunion all\n') + ';'
  )

  return found ? found.split('\n').map(line => line.trim()) : []
}

/** Deletes this run's stored files, rows, users and captured texts. Returns what is left, which should be nothing. */
const cleanUp = async () => {
  const problems = []

  const step = async (label, work) => {
    try {
      await work()
    } catch (error) {
      problems.push(`${label}: ${String(error.stderr || error.message).slice(0, 500)}`)
    }
  }

  const mine = uuidList(orgs)
  const people = uuidList(users)

  if (orgs.length) {
    await step('stored files', async () => {
      const names = psql(`select name from storage.objects where bucket_id = 'forge-messaging' and split_part(name, '/', 1) = any(${mine}::text[]);`)
        .split('\n')
        .map(name => name.trim())
        .filter(Boolean)

      if (names.length) await ok(request('/storage/v1/object/forge-messaging', { method: 'DELETE', body: { prefixes: names } }), 'Deleting stored files')
    })
  }

  if (orgs.length || users.length) {
    await step('rows', async () => {
      // Replica mode turns off cascades too, so delete from every table that holds the company's rows. Role permissions
      // have no company of their own.
      asReplica(`
        delete from public.forge_tenant_role_permissions where role_id in (select id from public.forge_tenant_roles where organization_id = any(${mine}));
        delete from public.forge_notification_deliveries where event_id in (select id from public.forge_notification_events where organization_id = any(${mine}));
        do $clean$
        declare
          v_schema text;
          v_table text;
        begin
          -- Off Supabase (scripts/portability/aurora-stack.cjs) the tables live in forge2 and public holds views over them.
          for v_schema, v_table in
            select c.table_schema, c.table_name from information_schema.columns c
            join information_schema.tables t on t.table_schema = c.table_schema and t.table_name = c.table_name and t.table_type = 'BASE TABLE'
            where c.table_schema in ('public', 'forge2') and c.column_name = 'organization_id' and c.data_type = 'uuid'
          loop
            execute format('delete from %I.%I where organization_id = any($1)', v_schema, v_table) using ${mine};
          end loop;
        end;
        $clean$;
        delete from public.organizations where id = any(${mine});
        delete from public.forge_creator_audit_log where actor_user_id = any(${people}) or entity_id = any(${mine}::text[]);`)
    })
  }

  for (const id of users) {
    await step('user', async () => {
      const result = await request('/auth/v1/admin/users/' + id, { method: 'DELETE' })

      if (result.status >= 300 && result.status !== 404) throw new Error(`${result.status} ${JSON.stringify(result.data)}`)
    })
  }

  await step('captured texts', async () => {
    for (const text of capturedTexts()) fs.unlinkSync(text.file)
  })

  await step('leftover check', async () => {
    if (orgs.length || users.length) problems.push(...leftovers())

    if (orgs.length) {
      const files = psql(`select count(*) from storage.objects where bucket_id = 'forge-messaging' and split_part(name, '/', 1) = any(${mine}::text[]);`)

      if (files !== '0') problems.push(`${files} stored files`)
    }

    if (capturedTexts().length) problems.push('captured texts')
  })

  return problems
}

module.exports = {
  ANON_KEY,
  API_URL,
  BASE,
  DEMO_ORG,
  PASSWORD,
  RUN,
  addMember,
  addPerson,
  asMember,
  asReplica,
  call,
  capturedTexts,
  cleanUp,
  env,
  fails,
  hold,
  newCompany,
  newPhone,
  newUser,
  ok,
  psql,
  psqlAsync,
  quote,
  request,
  requireCapture,
  requireQuietQueues,
  rest,
  rows,
  rpc,
  sleep,
  tokenFor,
  until
}
