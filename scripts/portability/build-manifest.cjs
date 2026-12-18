#!/usr/bin/env node
// Builds integration/manifest.json: what this 2.0 release adds to 1.0 (modules, permissions, menu
// entries, routes). 1.0 reads it at deploy time to register them (docs/INTEGRATION_2X_INTO_1X_PLAN.md).
//
//   node scripts/portability/build-manifest.cjs                write integration/manifest.json
//   node scripts/portability/build-manifest.cjs --out <file>   write it somewhere else
//
// The manifest is a release artifact, not a committed file: it is built from the release's own migrations
// and routes when the release is built (git-ignored here). CI builds it on every pull request and uploads it,
// so a build failure (such as a cron route with no scheduled job) still fails the pull request.
//
// Needs a database with all migrations applied (local Supabase, or SUPABASE_DB_URL in CI). Registry
// rows come from migrations only; seed data (tenants, demo records) is never read.
const fs = require('fs')
const path = require('path')
const { query } = require('./db.cjs')

const root = path.resolve(__dirname, '..', '..')
const outIndex = process.argv.indexOf('--out')
const manifestPath = outIndex === -1 ? path.join(root, 'integration', 'manifest.json') : path.resolve(process.argv[outIndex + 1])
const appDir = path.join(root, 'apps', 'web', 'src', 'app')

// json_agg separates elements with newlines, which would split the psql row; JSON text never holds
// a raw newline (strings escape it), so removing them is safe.
const json = sql => {
  const rows = query(`select replace(coalesce(json_agg(t), '[]'::json)::text, E'\\n', '') from (${sql}) t`)

  return JSON.parse(rows[0][0])
}

const features = json(`
  select feature_key as key, name, category, feature_type as type, platform_state as state,
         requires_entitlement as "requiresEntitlement", tenant_configurable as "tenantConfigurable"
  from public.forge_feature_registry order by feature_key`)

const permissions = json(`
  select permission_key as key, feature_key as feature, permission_group as "group", action,
         scope_options as scopes, default_scope as "defaultScope", tenant_assignable as "tenantAssignable",
         is_sensitive as sensitive
  from public.forge_permission_registry order by permission_key`)

// The sidebar reads menu entries from forge_experience_elements (src/lib/forgeExperience.ts).
const navigation = json(`
  select e.element_key as key, p.element_key as parent, coalesce(e.default_label, e.name) as label, e.route,
         f.feature_key as feature, e.category, e.sort_order as "sortOrder", e.platform_enabled as enabled,
         coalesce((e.settings->>'route_live')::boolean, false) as "routeLive"
  from public.forge_experience_elements e
  left join public.forge_experience_elements p on p.id = e.parent_id
  left join public.forge_feature_registry f on f.id = e.feature_id
  where e.element_type = 'menu'
  order by e.element_key`)

// Every page and API route, with route groups like (back) removed.
const routes = { pages: [], api: [] }

const walk = (dir, segments) => {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    if (entry.isDirectory()) {
      if (entry.name.startsWith('_')) continue
      walk(path.join(dir, entry.name), /^\(.*\)$/.test(entry.name) ? segments : [...segments, entry.name])
      continue
    }

    const route = '/' + segments.join('/')

    if (/^page\.(tsx|ts|jsx|js)$/.test(entry.name)) routes.pages.push(route)
    if (/^route\.(tsx|ts|js)$/.test(entry.name)) (route.startsWith('/api/') ? routes.api : routes.pages).push(route)
  }
}

walk(appDir, [])
routes.pages.sort()
routes.api.sort()

// Scheduled jobs come from the list the cron runner uses (apps/web/scripts/forge-cron-jobs.json), so 1.0's
// schedules and GitHub's can't drift apart. Times match .github/workflows/forge-crons.yml, in EventBridge syntax.
const cadenceSchedule = { frequent: 'rate(5 minutes)', hourly: 'cron(7 * * * ? *)', daily: 'cron(15 11 * * ? *)' }
const cronJobs = JSON.parse(fs.readFileSync(path.join(root, 'apps', 'web', 'scripts', 'forge-cron-jobs.json'), 'utf8'))

const scheduledJobs = cronJobs.map(job => {
  if (!cadenceSchedule[job.cadence]) throw new Error(`Scheduled job ${job.name} has an unknown cadence "${job.cadence}".`)

  return { key: job.name, method: 'POST', path: job.path, secret: job.secret, schedule: cadenceSchedule[job.cadence] }
})

const unscheduled = routes.api.filter(route => /\/cron$/.test(route) && !cronJobs.some(job => job.path.split('?')[0] === route))

if (unscheduled.length) {
  console.error(`These cron routes have no scheduled job in apps/web/scripts/forge-cron-jobs.json: ${unscheduled.join(', ')}`)
  process.exit(1)
}

const webPackage = JSON.parse(fs.readFileSync(path.join(root, 'apps', 'web', 'package.json'), 'utf8'))
const migrations = fs.readdirSync(path.join(root, 'apps', 'web', 'supabase', 'migrations')).filter(file => /^\d{14}_/.test(file)).sort()

const manifest = {
  product: 'forge-industrial-safety-2.0',
  version: webPackage.version,
  basePath: '/v2',
  schemaVersion: migrations[migrations.length - 1].slice(0, 14),
  database: { schema: 'forge2', ledger: 'forge2.schema_migrations' },
  modules: features,
  permissions,
  navigation,
  routes,
  scheduledJobs
}

const text = JSON.stringify(manifest, null, 2) + '\n'

fs.mkdirSync(path.dirname(manifestPath), { recursive: true })
fs.writeFileSync(manifestPath, text)
console.log(`wrote ${path.relative(root, manifestPath)}: ${features.length} modules/features, ${permissions.length} permissions, ${navigation.length} menu entries, ${routes.pages.length} pages, ${routes.api.length} API routes`)
