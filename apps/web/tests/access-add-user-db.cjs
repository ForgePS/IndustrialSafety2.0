/**
 * Adding a user to a company from Forge Creator: database contract checks for forge_access_add_member. Somebody new gets
 * a user that their first Forge sign-in then finds by email; somebody known is not made twice; an inactive member comes
 * back with only the role chosen now; roles stay in their own company; only the server may call it.
 * Every check runs in a transaction that is rolled back.
 * Run: node apps/web/tests/access-add-user-db.cjs   (needs Docker for the local database)
 */
const assert = require('node:assert/strict')
const { execFileSync } = require('child_process')

const DB_CONTAINER = process.env.SUPABASE_DB_CONTAINER || 'supabase_db_forge-industrial-safety-2-0'
const ORG = '20000000-0000-4000-8000-000000000100'
const ADMIN = '20000000-0000-4000-8000-000000000001'
const [OTHER, ROLE, ADMIN_ROLE, OFF_ROLE, OTHER_ROLE] = [1, 2, 3, 4, 5].map(n => `44000000-0000-4000-8000-00000000000${n}`)

/** Runs SQL as the database owner (rolled back) and returns its last line, or throws with the database's message. */
const sql = text => {
  try {
    const out = execFileSync('docker', ['exec', '-i', DB_CONTAINER, 'psql', '-X', '-U', 'postgres', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', '-qAt'], { input: `begin;\n${text}\nrollback;\n`, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] })

    return out.trim().split('\n').pop()
  } catch (error) {
    throw new Error(String(error.stderr || error.message))
  }
}

const SETUP = `
  insert into public.organizations (id, name, slug, status, created_by) values ('${OTHER}', 'Add user other', 'add-user-other', 'active', '${ADMIN}');
  insert into public.forge_tenant_roles (id, organization_id, name, is_active) values
    ('${ROLE}', '${ORG}', 'Add user role', true), ('${ADMIN_ROLE}', '${ORG}', 'Add user strong role', true),
    ('${OFF_ROLE}', '${ORG}', 'Add user off role', false), ('${OTHER_ROLE}', '${OTHER}', 'Add user other role', true);`
const text = value => (value === null ? 'null' : `'${value}'`)
const add = ({ email = 'New.Person@Example.test', name = 'New Person', role = ROLE, org = ORG } = {}) => `select public.forge_access_add_member('${ADMIN}', '${org}', ${text(email)}, ${text(name)}, '${role}');`
const PERSON = `(select user_id from public.users where email = 'new.person@example.test')`
const access = `
  select concat_ws('|', m.role, m.is_active, (select string_agg(r.name, ',' order by r.name) from public.forge_tenant_user_roles u join public.forge_tenant_roles r on r.id = u.role_id where u.organization_id = m.organization_id and u.user_id = m.user_id),
    (select count(*) from public.forge_user_permission_overrides o where o.organization_id = m.organization_id and o.user_id = m.user_id))
  from public.organization_memberships m where m.organization_id = '${ORG}' and m.user_id = ${PERSON};`

// Somebody new: one user, a membership and the role, written down in the audit log.
assert.equal(sql(`${SETUP} ${add()} ${access}`), 'member|t|Add user role|0')
assert.equal(sql(`${SETUP} ${add()} select concat_ws('|', (select count(*) from auth.users where email = 'new.person@example.test'), (select name from public.users where email = 'new.person@example.test'));`), '1|New Person')
assert.equal(sql(`${SETUP} ${add()} select action || '|' || (actor_user_id = '${ADMIN}') from public.forge_creator_audit_log where organization_id = '${ORG}' and entity_id = ${PERSON}::text;`), 'tenant_user.added|true')

// Their first Forge sign-in finds the user made here, whatever the capitals; it doesn't make another.
assert.equal(sql(`${SETUP} ${add()} select public.forge_identity_link_user('cognito', 'add-user-subject', 'NEW.person@example.test', 'Other Name') = ${PERSON};`), 't')
assert.equal(sql(`${SETUP} ${add()} select public.forge_identity_link_user('cognito', 'add-user-subject', 'new.person@example.test', null); ${add({ org: OTHER, role: OTHER_ROLE })}`).includes('"signed_in_before": true'), true)

// Somebody known joins a second company as the same person, and keeps their name; no name is needed.
assert.equal(sql(`${SETUP} ${add()} ${add({ org: OTHER, role: OTHER_ROLE, name: null })} select count(*) || '|' || (select count(*) from public.organization_memberships where user_id = ${PERSON}) from public.users where email = 'new.person@example.test';`), '1|2')
assert.throws(() => sql(`${SETUP} ${add()} ${add({ role: ADMIN_ROLE })}`), /already in this company/)

// Back after being made inactive: the role chosen now, and nothing from before.
assert.equal(
  sql(`${SETUP} ${add({ role: ADMIN_ROLE })}
    insert into public.forge_user_permission_overrides (organization_id, user_id, permission_id, override_state) select '${ORG}', ${PERSON}, id, 'allow' from public.forge_permission_registry limit 1;
    update public.organization_memberships set is_active = false, role = 'admin' where organization_id = '${ORG}' and user_id = ${PERSON};
    ${add()} ${access}`),
  'member|t|Add user role|0'
)

// What it refuses.
for (const role of [OFF_ROLE, OTHER_ROLE, OTHER]) assert.throws(() => sql(`${SETUP} ${add({ role })}`), /active roles/)
for (const email of ['', 'nobody', 'a b@example.test', null]) assert.throws(() => sql(`${SETUP} ${add({ email })}`), /valid email/)
assert.throws(() => sql(`${SETUP} ${add({ name: '  ' })}`), /person's name/)
assert.throws(() => sql(`${SETUP} ${add({ org: ROLE })}`), /no longer exists/)
for (const role of ['anon', 'authenticated']) assert.throws(() => sql(`${SETUP} set local role ${role}; ${add()}`), /permission denied/)
assert.equal(sql(`${SETUP} set local role service_role; ${add()}`).includes('"result": "added"'), true)

console.log('access add user: database checks passed')
