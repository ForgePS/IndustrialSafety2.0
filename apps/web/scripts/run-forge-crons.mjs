#!/usr/bin/env node
/**
 * Calls Forge's scheduled jobs (the /api/.../cron routes) for one cadence. The GitHub Actions workflow
 * .github/workflows/forge-crons.yml runs it on a schedule; any other scheduler (cron, Cloud Scheduler, a
 * platform cron) can run it the same way.
 *
 *   node apps/web/scripts/run-forge-crons.mjs --cadence=frequent|hourly|daily [--base=https://app.example.com] [--only=cranes,permits] [--list]
 *
 * Environment:
 *   FORGE_APP_URL          base URL of the deployed app (or --base)
 *   FORGE_CRON_SECRET      bearer secret for the module reminder jobs
 *   HELPDESK_CRON_SECRET   bearer secret for the helpdesk job
 *   FORGE_AI_CRON_SECRET   bearer secret for the Forge AI watch jobs
 *
 * A job whose secret is not set is skipped with a warning (the route would refuse it anyway). The script exits 1
 * when any job that ran failed, so the scheduler shows the run as failed. Every job is safe to run again: each
 * one records what it already sent.
 */
import { pathToFileURL } from 'node:url'

/** Every scheduled job, with how often it should run. Keep in step with the cron routes under src/app/api. */
export const FORGE_CRON_JOBS = [
  // Every few minutes: things people wait on.
  { name: 'helpdesk', path: '/api/helpdesk/cron', cadence: 'frequent', secret: 'HELPDESK_CRON_SECRET' },
  { name: 'permits', path: '/api/permits/cron', cadence: 'frequent', secret: 'FORGE_CRON_SECRET' },
  { name: 'reporting', path: '/api/reporting/cron', cadence: 'frequent', secret: 'FORGE_CRON_SECRET' },
  { name: 'forge-ai-events', path: '/api/forge-ai/watch/cron?mode=events', cadence: 'frequent', secret: 'FORGE_AI_CRON_SECRET' },
  { name: 'messaging', path: '/api/messaging/cron', cadence: 'frequent', secret: 'FORGE_CRON_SECRET' },
  { name: 'imports', path: '/api/imports/cron', cadence: 'frequent', secret: 'FORGE_CRON_SECRET' },

  // Hourly.
  { name: 'corrective-actions', path: '/api/corrective-actions/cron', cadence: 'hourly', secret: 'FORGE_CRON_SECRET' },
  { name: 'training', path: '/api/training/cron', cadence: 'hourly', secret: 'FORGE_CRON_SECRET' },
  { name: 'workers-comp', path: '/api/workers-comp/cron', cadence: 'hourly', secret: 'FORGE_CRON_SECRET' },
  { name: 'fleet', path: '/api/fleet/cron', cadence: 'hourly', secret: 'FORGE_CRON_SECRET' },
  { name: 'warehouse', path: '/api/warehouse/cron', cadence: 'hourly', secret: 'FORGE_CRON_SECRET' },
  { name: 'manufacturing', path: '/api/manufacturing/cron', cadence: 'hourly', secret: 'FORGE_CRON_SECRET' },

  // Daily: expiry and due-date reminders.
  { name: 'documents', path: '/api/documents/cron', cadence: 'daily', secret: 'FORGE_CRON_SECRET' },
  { name: 'forklifts', path: '/api/forklifts/cron', cadence: 'daily', secret: 'FORGE_CRON_SECRET' },
  { name: 'cranes', path: '/api/cranes/cron', cadence: 'daily', secret: 'FORGE_CRON_SECRET' },
  { name: 'machines', path: '/api/machines/cron', cadence: 'daily', secret: 'FORGE_CRON_SECRET' },
  { name: 'chemicals', path: '/api/chemicals/cron', cadence: 'daily', secret: 'FORGE_CRON_SECRET' },
  { name: 'supplies', path: '/api/supplies/cron', cadence: 'daily', secret: 'FORGE_CRON_SECRET' },
  { name: 'forge-ai', path: '/api/forge-ai/watch/cron', cadence: 'daily', secret: 'FORGE_AI_CRON_SECRET' }
]

export const CADENCES = ['frequent', 'hourly', 'daily']

const TIMEOUT_MS = 120_000

const parseArgs = argv => {
  const args = {}

  for (const arg of argv) {
    const match = arg.match(/^--([a-z-]+)(?:=(.*))?$/)

    if (match) args[match[1]] = match[2] ?? true
  }

  return args
}

/** The jobs to run for a cadence, optionally narrowed by name. */
export const jobsFor = (cadence, only) => {
  const names = only ? String(only).split(',').map(name => name.trim()).filter(Boolean) : null

  return FORGE_CRON_JOBS.filter(job => (names ? names.includes(job.name) : job.cadence === cadence))
}

const runJob = async (base, job, env) => {
  const secret = env[job.secret]

  if (!secret) return { job, status: 'skipped', detail: `${job.secret} is not set` }

  const started = Date.now()

  try {
    const response = await fetch(new URL(job.path, base), {
      method: 'POST',
      headers: { Authorization: `Bearer ${secret}`, 'Content-Type': 'application/json', 'User-Agent': 'forge-cron-runner' },
      signal: AbortSignal.timeout(TIMEOUT_MS)
    })
    const text = await response.text()

    return { job, status: response.ok ? 'ok' : 'failed', detail: `HTTP ${response.status} in ${Date.now() - started} ms ${text.slice(0, 300)}` }
  } catch (error) {
    return { job, status: 'failed', detail: `${error?.name || 'Error'}: ${error?.message || error}` }
  }
}

export const runCrons = async ({ cadence, base, only, env = process.env, log = console.log }) => {
  const jobs = jobsFor(cadence, only)

  if (!jobs.length) throw new Error(only ? `No job named ${only}.` : `No jobs for cadence ${cadence}.`)

  // One at a time: the jobs share the database and none is urgent to the second.
  const results = []

  for (const job of jobs) {
    const result = await runJob(base, job, env)

    log(`${result.status.padEnd(7)} ${job.name.padEnd(20)} ${result.detail}`)
    results.push(result)
  }

  return results
}

const main = async () => {
  const args = parseArgs(process.argv.slice(2))

  if (args.list) {
    for (const job of FORGE_CRON_JOBS) console.log(`${job.cadence.padEnd(9)} ${job.name.padEnd(20)} ${job.path} (${job.secret})`)

    return 0
  }

  const cadence = args.cadence

  if (!args.only && !CADENCES.includes(cadence)) {
    console.error(`Pass --cadence=${CADENCES.join('|')} (or --only=<job,...>).`)

    return 2
  }

  const base = args.base || process.env.FORGE_APP_URL

  if (!base) {
    console.error('Set FORGE_APP_URL (or pass --base=<url>).')

    return 2
  }

  const results = await runCrons({ cadence, base, only: args.only })
  const failed = results.filter(result => result.status === 'failed')
  const skipped = results.filter(result => result.status === 'skipped')

  console.log(`${results.length - failed.length - skipped.length} ok, ${skipped.length} skipped, ${failed.length} failed`)

  return failed.length ? 1 : 0
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().then(code => process.exit(code))
}
