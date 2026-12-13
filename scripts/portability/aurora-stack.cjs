#!/usr/bin/env node
// 2.0 off Supabase, the way it will run in 1.0's AWS (docs/INTEGRATION_2X_INTO_1X_PLAN.md, phase 2):
// plain Postgres 15 with the Aurora shim and the translated migrations, PostgREST behind the
// /rest/v1 gateway, MinIO for S3, and the local Cognito stand-in for sign-in.
//
//   node scripts/portability/aurora-stack.cjs up         containers, schema, seed, buckets (fresh each time)
//   node scripts/portability/aurora-stack.cjs build      production build of 2.0 in cognito + s3 mode
//   node scripts/portability/aurora-stack.cjs start      Cognito stand-in, auth admin stand-in and 2.0 (background)
//   node scripts/portability/aurora-stack.cjs test [spec ...]  Playwright specs against it (default: all)
//   node scripts/portability/aurora-stack.cjs env        print the environment 2.0 and the specs get
//   node scripts/portability/aurora-stack.cjs stop       stop what start started
//   node scripts/portability/aurora-stack.cjs down       stop, then remove the containers and their data
//
// Ports: Postgres 54440, gateway (2.0's "Supabase URL") 54441, MinIO 54442, Cognito stand-in 4021,
// auth admin stand-in 54446, 2.0 on 3021. Logs and pids go to integration/aurora/stack/.run.
const fs = require('fs')
const path = require('path')
const http = require('http')
const crypto = require('crypto')
const { execFileSync, spawn, spawnSync } = require('child_process')

const root = path.resolve(__dirname, '..', '..')
const stackDir = path.join(root, 'integration', 'aurora', 'stack')
const runDir = path.join(stackDir, '.run')
const webDir = path.join(root, 'apps', 'web')
const compose = ['compose', '-f', path.join(stackDir, 'docker-compose.yml')]

const DB_CONTAINER = 'forge2-stack-db'

process.env.FORGE_DB_CONTAINER = DB_CONTAINER
delete process.env.SUPABASE_DB_URL

const { query, runScript } = require('./db.cjs')
const { applyShim, applyMigrations, firstLines } = require('./migrate.cjs')
const { translateMigration } = require('./sql.cjs')

const PORTS = { gateway: 54441, minio: 54442, platform: 4021, authAdmin: 54446, app: 3021 }
const JWT_SECRET = process.env.FORGE2_JWT_SECRET || 'forge2-local-jwt-secret-at-least-32-characters'
const AUTHENTICATOR_PASSWORD = process.env.FORGE2_AUTHENTICATOR_PASSWORD || 'forge2-local-authenticator'
const MINIO = { user: 'forge2local', password: 'forge2-local-secret' }
const BUCKETS = { files: 'forge2-files', legacy: 'forge-1x-documents-local' }

// PostgREST keys, as Supabase's anon and service_role keys but for the forge2 roles.
const sign = claims => {
  const part = value => Buffer.from(JSON.stringify(value)).toString('base64url')
  const body = `${part({ alg: 'HS256', typ: 'JWT' })}.${part(claims)}`

  return `${body}.${crypto.createHmac('sha256', JWT_SECRET).update(body).digest('base64url')}`
}

const KEYS = {
  anon: sign({ iss: 'forge2-local', role: 'forge2_anon', iat: 1700000000, exp: 4100000000 }),
  service: sign({ iss: 'forge2-local', role: 'forge2_service', iat: 1700000000, exp: 4100000000 })
}

const appUrl = `http://localhost:${PORTS.app}`
const platformApi = `http://127.0.0.1:${PORTS.platform}`
const platformBrowser = `http://localhost:${PORTS.platform}`
const gatewayUrl = `http://127.0.0.1:${PORTS.gateway}`

// Everything 2.0 needs at build time and run time on this stack.
const appEnv = {
  NEXT_PUBLIC_APP_URL: appUrl,
  NEXT_PUBLIC_APP_DOMAIN: 'localhost',
  NEXT_PUBLIC_APP_NAME: 'Forge Industrial Safety 2.0',
  NEXT_PUBLIC_APP_TITLE: '%s | Forge Industrial Safety 2.0',
  NEXT_PUBLIC_APP_DESCRIPTION: 'Forge Industrial Safety 2.0',
  NEXT_PUBLIC_SUPABASE_URL: gatewayUrl,
  NEXT_PUBLIC_SUPABASE_ANON_KEY: KEYS.anon,
  SUPABASE_SERVICE_ROLE_KEY: KEYS.service,
  NEXT_PUBLIC_AUTH_PASSWORD: 'true',
  NEXT_PUBLIC_AUTH_MAGIC_LINK: 'false',
  SESSION_SECRET: 'forge2-stack-session-secret',
  FORGE_AUTH_PROVIDER: 'cognito',
  NEXT_PUBLIC_FORGE_AUTH_PROVIDER: 'cognito',
  FORGE_COGNITO_ISSUER: `${platformApi}/local-pool`,
  FORGE_COGNITO_CLIENT_ID: 'forge2-local',
  FORGE_PLATFORM_API_URL: platformApi,
  FORGE_PLATFORM_LOGIN_URL: `${platformBrowser}/auth/login`,
  FORGE_APP_ORIGIN: appUrl,
  NEXT_PUBLIC_FORGE_PLATFORM_LOGIN_URL: `${platformBrowser}/auth/login`,
  NEXT_PUBLIC_FORGE_PLATFORM_LOGOUT_URL: `${platformBrowser}/api/v1/auth/session/logout`,
  FORGE_STORAGE_PROVIDER: 's3',
  AWS_REGION: 'us-east-1',
  AWS_ACCESS_KEY_ID: MINIO.user,
  AWS_SECRET_ACCESS_KEY: MINIO.password,
  FORGE_S3_ENDPOINT: `http://127.0.0.1:${PORTS.minio}`,
  FORGE_S3_BUCKET: BUCKETS.files,
  FORGE_S3_KEY_PREFIX: 'forge2/',
  FORGE_1X_DOCUMENT_BUCKET: BUCKETS.legacy,
  FORGE_AI_TEST_PROVIDER: '1',
  FORGE_AI_PROVIDER_OVERRIDE: 'test',
  FORGE_AI_CRON_SECRET: 'forge-stack-cron-secret-0123456789',
  FORGE_CRON_SECRET: 'forge-stack-cron-secret-0123456789',
  HELPDESK_CRON_SECRET: 'forge-stack-cron-secret-0123456789',
  // Outgoing email is written here instead of sent; specs read it back.
  FORGE_EMAIL_CAPTURE_DIR: path.join(runDir, 'emails'),
  FORGE_SMS_CAPTURE_DIR: path.join(runDir, 'texts')
}

// What the specs read: the same names CI's Supabase job sets, pointed at this stack.
const testEnv = {
  ...appEnv,
  SMOKE_BASE_URL: appUrl,
  API_URL: gatewayUrl,
  ANON_KEY: KEYS.anon,
  SERVICE_ROLE_KEY: KEYS.service,
  SUPABASE_DB_CONTAINER: DB_CONTAINER,
  DEV_PLATFORM_URL: platformBrowser,
  DEV_PLATFORM_LOGIN_PATH: '/auth/login',
  COGNITO_SMOKE: '1',
  FORGE_STACK: 'aurora'
}

const docker = (args, options = {}) => execFileSync('docker', args, { stdio: 'inherit', cwd: stackDir, ...options })

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

const waitFor = async (label, check, seconds = 120) => {
  for (let i = 0; i < seconds; i += 1) {
    if (await check().catch(() => false)) return

    await sleep(1000)
  }

  throw new Error(`${label} did not come up within ${seconds}s`)
}

const httpStatus = url =>
  new Promise(resolve => {
    const request = http.get(url, response => {
      response.resume()
      resolve(response.statusCode)
    })

    request.on('error', () => resolve(0))
    request.setTimeout(3000, () => request.destroy())
  })

const step = label => console.log(`\n== ${label}`)

const seedFiles = () => {
  const dir = path.join(webDir, 'supabase')

  return ['seed.sql', ...fs.readdirSync(path.join(dir, 'seeds')).filter(file => file.endsWith('.sql')).sort().map(file => `seeds/${file}`)].map(
    file => path.join(dir, file)
  )
}

const createBuckets = async () => {
  const { S3Client, CreateBucketCommand, HeadBucketCommand } = require(require.resolve('@aws-sdk/client-s3', { paths: [webDir] }))
  const client = new S3Client({
    region: 'us-east-1',
    endpoint: appEnv.FORGE_S3_ENDPOINT,
    forcePathStyle: true,
    credentials: { accessKeyId: MINIO.user, secretAccessKey: MINIO.password }
  })

  for (const Bucket of Object.values(BUCKETS)) {
    const exists = await client.send(new HeadBucketCommand({ Bucket })).then(() => true, () => false)

    if (!exists) await client.send(new CreateBucketCommand({ Bucket }))
  }
}

const up = async () => {
  step('Containers (fresh)')
  docker([...compose, '--profile', 'api', 'down', '-v', '--remove-orphans'])
  docker([...compose, 'up', '-d', '--wait', 'db', 'minio'])

  step('Platform shim and translated migrations (as forge2_migrator)')
  applyShim('postgres')
  query(`alter role forge2_authenticator password '${AUTHENTICATOR_PASSWORD}'`)

  const { files, dropped } = applyMigrations('postgres')

  console.log(`${files.length} migrations applied (${dropped} statements dropped: Supabase-only or provided by the shim)`)

  step('Translated seed (local stack only)')
  runScript(fs.readFileSync(path.join(stackDir, 'seed-auth-columns.sql'), 'utf8'), { database: 'postgres' })

  for (const file of seedFiles()) {
    const { sql } = translateMigration(fs.readFileSync(file, 'utf8'))

    try {
      // Supabase runs the seed as postgres; here too, in 2.0's schemas.
      runScript(`set search_path = forge2, forge2_ext;\n${sql}`, { database: 'postgres' })
    } catch (error) {
      throw new Error(`${path.relative(root, file)}: ${firstLines(error)}`)
    }

    console.log(path.relative(webDir, file))
  }

  runScript(fs.readFileSync(path.join(stackDir, 'spec-compat.sql'), 'utf8'), { database: 'postgres' })

  step('PostgREST and gateway')
  docker([...compose, '--profile', 'api', 'up', '-d', 'postgrest', 'gateway'])
  await waitFor('gateway', async () => (await httpStatus(`${gatewayUrl}/rest/v1/`)) === 200)

  step('MinIO buckets')
  await createBuckets()

  console.log(`\nStack is up. 2.0's Supabase URL is ${gatewayUrl}; next: build, start, test.`)
}

const build = () => {
  step('Production build in cognito + s3 mode')

  // Clear the previous build first, without following links. With output: 'standalone' on Windows,
  // .next/standalone/node_modules links into the workspace's node_modules, and Next's own clean-up
  // of it on the next build empties the real packages (next, react, the AWS SDK, ...).
  fs.rmSync(path.join(webDir, '.next'), { recursive: true, force: true })

  const result = spawnSync('pnpm', ['--filter', 'forge-industrial-safety-2.0-web', 'build'], {
    cwd: root,
    stdio: 'inherit',
    shell: process.platform === 'win32',
    env: { ...process.env, ...appEnv }
  })

  if (result.status !== 0) process.exit(result.status || 1)
}

const background = (name, command, args, env, cwd = root) => {
  fs.mkdirSync(runDir, { recursive: true })

  const log = fs.openSync(path.join(runDir, `${name}.log`), 'w')
  const child = spawn(command, args, {
    cwd,
    env: { ...process.env, ...env },
    detached: true,
    stdio: ['ignore', log, log],
    windowsHide: true
  })

  fs.writeFileSync(path.join(runDir, `${name}.pid`), String(child.pid))
  child.unref()
}

const start = async () => {
  step('Cognito stand-in, auth admin stand-in, 2.0')
  background('dev-platform', process.execPath, [
    path.join(__dirname, 'dev-platform.cjs'),
    '--port', String(PORTS.platform),
    '--app', appUrl,
    '--login-path', '/auth/login',
    '--e2e-form'
  ], {})
  background('auth-admin', process.execPath, [path.join(stackDir, 'auth-admin.cjs')], {
    FORGE_DB_CONTAINER: DB_CONTAINER,
    AUTH_ADMIN_PORT: String(PORTS.authAdmin),
    AUTH_ADMIN_SERVICE_KEY: KEYS.service
  })
  // Next's own binary through node, not pnpm: a detached pnpm on Windows needs a shell, which drops the log.
  const next = require.resolve('next/dist/bin/next', { paths: [webDir] })

  background('web', process.execPath, [next, 'start', '--hostname', '127.0.0.1', '--port', String(PORTS.app)], appEnv, webDir)

  await waitFor('Cognito stand-in', async () => (await httpStatus(`${platformApi}/auth/login`)) === 200)
  await waitFor('auth admin stand-in', async () => (await httpStatus(`${gatewayUrl}/auth/v1/health`)) === 200)
  // Ready when 2.0 answers in cognito mode: a signed-out /dashboard redirects to the stand-in.
  await waitFor('2.0', async () => (await httpStatus(`http://127.0.0.1:${PORTS.app}/dashboard`)) === 307, 180)

  // The fixture script CI runs before the Supabase browser suites (a second tenant). The NX-02R specs
  // need tests/setup-nx02r-playwright.mjs as well; it adds a second Cypress location that other specs
  // don't expect, so run it just before those.
  for (const script of ['setup-support-smoke.mjs']) {
    const result = spawnSync(process.execPath, [path.join(webDir, 'tests', script)], { stdio: 'inherit', env: { ...process.env, ...testEnv } })

    if (result.status !== 0) throw new Error(`${script} failed`)
  }

  console.log(`2.0 is on ${appUrl} (logs in ${path.relative(root, runDir)})`)
}

const stop = () => {
  if (!fs.existsSync(runDir)) return

  for (const file of fs.readdirSync(runDir).filter(name => name.endsWith('.pid'))) {
    const pid = Number(fs.readFileSync(path.join(runDir, file), 'utf8'))

    try {
      if (process.platform === 'win32') execFileSync('taskkill', ['/pid', String(pid), '/t', '/f'], { stdio: 'ignore' })
      else process.kill(-pid, 'SIGTERM')
    } catch {
      // Already gone.
    }

    fs.rmSync(path.join(runDir, file))
  }
}

const test = specs => {
  // Playwright's default match also picks up the node:test *.test.cjs files, so filter to specs.
  const args = ['exec', 'playwright', 'test', ...(specs.length ? specs : ['apps/web/tests/.*\\.spec\\.cjs']), '--reporter=line', '--workers=1']
  const result = spawnSync('pnpm', args, {
    cwd: root,
    stdio: 'inherit',
    shell: process.platform === 'win32',
    env: { ...process.env, ...testEnv }
  })

  process.exit(result.status ?? 1)
}

const main = async () => {
  const [command, ...rest] = process.argv.slice(2)

  if (command === 'up') return up()
  if (command === 'build') return build()
  if (command === 'start') return start()
  if (command === 'test') return test(rest)
  if (command === 'stop') return stop()
  if (command === 'env') {
    for (const [name, value] of Object.entries(testEnv)) console.log(`${name}=${value}`)

    return
  }
  if (command === 'down') {
    stop()
    docker([...compose, '--profile', 'api', 'down', '-v', '--remove-orphans'])

    return
  }

  console.error('Usage: aurora-stack.cjs up | build | start | test [spec ...] | env | stop | down')
  process.exit(2)
}

main().catch(error => {
  console.error(error.message)
  process.exit(1)
})
