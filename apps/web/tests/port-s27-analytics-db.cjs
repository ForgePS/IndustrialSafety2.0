/**
 * Port slice 27 (Analytics): database contract checks. Analytics has no tables; the slice adds the feature (on the
 * internal-demo and enterprise plans), the menu entry (System Tools, needs analytics.view) and the permission
 * (organization-wide, not scopable), granted to the supervisor, safety manager, administrators, owner and read-only
 * roles and templates, and not to employees. Running the migration again changes nothing.
 * Run from the repo root: node apps/web/tests/port-s27-analytics-db.cjs   (needs Docker)
 */
const fs = require('fs')
const path = require('path')
const assert = require('node:assert/strict')
const { execFileSync } = require('child_process')

const DB_CONTAINER = process.env.SUPABASE_DB_CONTAINER || 'supabase_db_forge-industrial-safety-2-0'
const ORG = '20000000-0000-4000-8000-000000000100'
const MIGRATION = path.join(__dirname, '../supabase/migrations/20261207100000_s27_analytics.sql')

const psql = sql =>
  execFileSync('docker', ['exec', '-i', DB_CONTAINER, 'psql', '-U', 'postgres', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', '-q', '-t', '-A', '-F', '|'], { input: sql, stdio: ['pipe', 'pipe', 'pipe'] })
    .toString()
    .trim()

const rows = sql => (psql(sql) ? psql(sql).split('\n') : [])

const snapshot = () =>
  psql(`select md5(string_agg(x, ',' order by x)) from (
    select feature_key || category || sort_order::text as x from public.forge_feature_registry where feature_key = 'analytics'
    union all select element_key || route || category || settings::text from public.forge_experience_elements where element_key = 'nav.analytics'
    union all select permission_key || feature_key || tenant_can_scope::text || default_scope from public.forge_permission_registry where permission_key = 'analytics.view'
    union all select 'tpl:' || rt.template_key || tp.allowed::text || tp.scope from public.forge_role_template_permissions tp join public.forge_role_templates rt on rt.id = tp.template_id join public.forge_permission_registry p on p.id = tp.permission_id where p.permission_key = 'analytics.view'
    union all select 'role:' || r.id::text || rp.allowed::text || rp.scope from public.forge_tenant_role_permissions rp join public.forge_tenant_roles r on r.id = rp.role_id join public.forge_permission_registry p on p.id = rp.permission_id where p.permission_key = 'analytics.view'
  ) s;`)

const main = () => {
  // Feature and plans.
  assert.deepEqual(rows(`select category, feature_type, platform_state, requires_entitlement from public.forge_feature_registry where feature_key = 'analytics';`), ['Analytics|module|enabled|t'])
  assert.deepEqual(
    rows(`select p.plan_key from public.forge_plan_entitlements e join public.forge_plans p on p.id = e.plan_id join public.forge_feature_registry f on f.id = e.feature_id where f.feature_key = 'analytics' and e.enabled order by 1;`),
    ['enterprise', 'internal-demo']
  )

  // Menu entry.
  assert.deepEqual(
    rows(`select e.route, e.category, e.platform_enabled, e.settings->>'route_live', e.settings->>'required_permission', f.feature_key
      from public.forge_experience_elements e join public.forge_feature_registry f on f.id = e.feature_id where e.element_key = 'nav.analytics';`),
    ['/analytics|System Tools|t|true|analytics.view|analytics']
  )

  // Permission: organization-wide, opens the pages only.
  assert.deepEqual(rows(`select feature_key, tenant_assignable, tenant_can_scope, default_scope from public.forge_permission_registry where permission_key = 'analytics.view';`), ['analytics|t|f|organization'])

  assert.deepEqual(
    rows(`select rt.template_key from public.forge_role_template_permissions tp join public.forge_role_templates rt on rt.id = tp.template_id join public.forge_permission_registry p on p.id = tp.permission_id
      where p.permission_key = 'analytics.view' and tp.allowed order by 1;`),
    ['company-admin', 'read-only', 'safety-manager', 'supervisor']
  )

  const granted = rows(`select distinct r.role_key from public.forge_tenant_role_permissions rp join public.forge_tenant_roles r on r.id = rp.role_id join public.forge_permission_registry p on p.id = rp.permission_id
    where p.permission_key = 'analytics.view' and rp.allowed and r.organization_id = '${ORG}' order by 1;`)

  for (const role of ['company-administrator', 'company-owner', 'supervisor']) assert.ok(granted.includes(role), `${role} has analytics.view`)
  assert.ok(!granted.includes('employee'), 'employees do not get analytics.view')
  assert.deepEqual(
    rows(`select distinct rp.scope from public.forge_tenant_role_permissions rp join public.forge_permission_registry p on p.id = rp.permission_id where p.permission_key = 'analytics.view';`),
    ['organization']
  )

  // Seeded users: the admin (company owner) has it, the employee doesn't.
  const has = email =>
    psql(`select count(*) from auth.users u join public.forge_tenant_user_roles ur on ur.user_id = u.id join public.forge_tenant_roles r on r.id = ur.role_id and r.organization_id = '${ORG}'
      join public.forge_tenant_role_permissions rp on rp.role_id = r.id and rp.allowed join public.forge_permission_registry p on p.id = rp.permission_id and p.permission_key = 'analytics.view'
      where u.email = '${email}';`) !== '0'

  assert.equal(has('admin@forge2.local'), true)
  assert.equal(has('user@forge2.local'), false)

  // No tables of its own.
  assert.deepEqual(rows(`select table_name from information_schema.tables where table_schema = 'public' and table_name like 'forge_analytics%';`), [])

  // Running the migration again changes nothing.
  const before = snapshot()

  psql(fs.readFileSync(MIGRATION, 'utf8'))
  assert.equal(snapshot(), before)

  console.log('port-s27-analytics-db: all checks passed')
}

main()
