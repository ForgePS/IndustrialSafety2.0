#!/usr/bin/env node
/**
 * Validates or imports a JSA template package (seeds/jsa/industries/<industry>/) as platform (global) templates.
 *
 *   node --experimental-strip-types apps/web/scripts/jsa/import-template-package.mjs \
 *     --package=apps/web/seeds/jsa/industries/rice-processing [--apply]
 *
 * Without --apply only validation runs and nothing is written. With --apply the package is imported only when it
 * validates completely (every manifest template present with authored content and the expected step count);
 * otherwise nothing is written and the package is recorded as awaiting_source or failed. Running it again is safe:
 * unchanged templates are skipped and changed content becomes a new template revision.
 *
 * Environment (for --apply): SUPABASE_URL (or NEXT_PUBLIC_SUPABASE_URL) and SUPABASE_SERVICE_ROLE_KEY.
 * Exit code: 0 valid/imported, 1 invalid or blocked, 2 usage or connection error.
 */
import { readFileSync, readdirSync, existsSync } from 'node:fs'
import { join, resolve } from 'node:path'

const args = Object.fromEntries(
  process.argv.slice(2).map(arg => {
    const [key, ...rest] = arg.replace(/^--/, '').split('=')
    return [key, rest.length ? rest.join('=') : true]
  })
)

if (!args.package) {
  console.error('Usage: import-template-package.mjs --package=<dir> [--apply]')
  process.exit(2)
}

const dir = resolve(String(args.package))
const manifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'))
const templateDir = join(dir, 'templates')
const files = existsSync(templateDir) ? readdirSync(templateDir).filter(f => f.endsWith('.json')).sort() : []
const templates = files.map(f => JSON.parse(readFileSync(join(templateDir, f), 'utf8')))

const { importTemplatePackage } = await import('../../src/lib/forgeJsaTemplateImport.ts')

let client
if (args.apply) {
  const url = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!url || !key) {
    console.error('SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required for --apply.')
    process.exit(2)
  }
  const { createClient } = await import('@supabase/supabase-js')
  client = createClient(url, key, { auth: { persistSession: false } })
} else {
  // Validation only: an in-memory reader that knows the manifest categories and has no stored templates.
  const rows = { forge_jsa_template_categories: manifest.categories.map(c => ({ category_key: c.key })), forge_jsa_templates: [] }
  const query = table => {
    const q = {
      select: () => q,
      eq: () => q,
      in: () => q,
      is: () => q,
      then: (ok, fail) => Promise.resolve({ data: rows[table] || [], error: null }).then(ok, fail)
    }
    return q
  }
  client = { from: query }
}

let report
try {
  report = await importTemplatePackage(client, {
    organizationId: null,
    actorUserId: null,
    industryKey: manifest.industry_key,
    manifest,
    templates,
    mode: args.apply ? 'apply' : 'validate'
  })
} catch (error) {
  console.error('Import failed:', error.message)
  process.exit(2)
}

console.log(`Package ${manifest.package_key}: ${templates.length} template file(s), ${report.stepCount} step(s)`)
if (report.blocked) console.log('BLOCKED: ' + report.blocked)
for (const issue of report.issues.slice(0, 100)) console.log(`  [${issue.code}]${issue.template ? ' ' + issue.template : ''} ${issue.message}`)
if (report.issues.length > 100) console.log(`  ... ${report.issues.length - 100} more`)
console.log('Plan:', JSON.stringify(report.summary))
console.log(report.ok ? (args.apply ? 'Imported.' : 'Valid. Re-run with --apply to import.') : 'Nothing imported.')
process.exit(report.ok ? 0 : 1)
