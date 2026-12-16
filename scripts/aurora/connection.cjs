// Database connections for the tools that run as ECS one-off tasks against 1.0's Aurora (migrate-aurora,
// migrate-tenant), and the two database layouts 2.0 runs on. See docs/DEPLOY_2X_PRODUCTION_PLAN.md.
//
// A connection is named by an environment prefix, e.g. FORGE_2X_DATABASE:
//   <prefix>_URL          postgresql://user:password@host:5432/db?sslmode=require (local runs, CI)
//   <prefix>_SECRET_ARN   a Secrets Manager secret, read through the AWS SDK with the task role's credentials.
//                         Either a URL, or RDS's JSON shape { username, password, host, port, dbname }.
//   <prefix>_HOST, _PORT, _NAME, _SSLMODE
//                         override or fill in what the secret leaves out (1.0's secrets may hold only a login).
//                         A connection built from a secret defaults to sslmode=require.
//
// Every tool talks to Postgres through psql. The password goes to psql through PGPASSWORD, never on its command
// line. FORGE_PSQL_DOCKER=<container> runs psql inside that container instead of on the host (local machines
// without psql); the URL is then as seen from inside the container.
const { spawnSync } = require('child_process')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { lex } = require('../portability/sql.cjs')

// ---------------------------------------------------------------------------
// Layouts: where 2.0's tables and its users live
// ---------------------------------------------------------------------------

const LAYOUTS = {
  // 2.0 on its own Supabase project, and the local Supabase stack the tests run against.
  supabase: { name: 'supabase', schema: 'public', authSchema: 'auth', searchPath: null },
  // 2.0 inside 1.0's Aurora (integration/aurora/00_platform_shim.sql).
  aurora: { name: 'aurora', schema: 'forge2', authSchema: 'forge2_auth', searchPath: 'forge2, forge2_ext' }
}

const layoutNamed = name => {
  const layout = LAYOUTS[String(name || 'supabase').toLowerCase()]

  if (!layout) throw new Error(`Unknown 2.0 database layout "${name}". Use supabase or aurora.`)

  return layout
}

// Rewrites schema-qualified names written for Supabase (public.x, auth.users) to the layout's schemas. Only SQL code
// is touched: string literals hold copied customer data and logical names (forge_legacy_links.target_table =
// 'auth.users'), so they stay exactly as written.
const toLayout = (sql, layout) => {
  if (layout.schema === 'public' && layout.authSchema === 'auth') return sql

  const schemas = { public: layout.schema, auth: layout.authSchema }

  return lex(sql)
    .map(segment => (segment.kind === 'code' ? segment.text.replace(/(^|[^\w."$])(public|auth)(\s*\.)/gi, (match, lead, name, dot) => lead + schemas[name.toLowerCase()] + dot) : segment.text))
    .join('')
}

// ---------------------------------------------------------------------------
// Resolving a connection
// ---------------------------------------------------------------------------

const parseUrl = text => {
  let url

  try {
    url = new URL(text)
  } catch {
    throw new Error('The database URL is not a valid postgresql:// URL.')
  }

  if (!/^postgres(ql)?:$/.test(url.protocol)) throw new Error('The database URL must start with postgresql://.')

  const password = url.password ? decodeURIComponent(url.password) : ''

  url.password = ''

  return { url: url.toString(), password }
}

// A secret's text as a connection: a URL, or RDS's JSON. `overrides` fills in host, port, dbname, sslmode.
const connectionFromSecret = (secretString, overrides = {}) => {
  const text = String(secretString || '').trim()

  if (/^postgres(ql)?:\/\//.test(text)) return applyOverrides(parseUrl(text), overrides)

  let secret

  try {
    secret = JSON.parse(text)
  } catch {
    throw new Error('The database secret is neither a postgresql:// URL nor JSON.')
  }

  const username = secret.username || secret.user
  const host = overrides.host || secret.host
  const dbname = overrides.dbname || secret.dbname || secret.database

  if (!username || !secret.password) throw new Error('The database secret has no username or password.')
  if (!host) throw new Error('The database secret has no host; set <prefix>_HOST.')
  if (!dbname) throw new Error('The database secret has no dbname; set <prefix>_NAME.')

  const url = new URL('postgresql://localhost')

  url.username = encodeURIComponent(username)
  url.hostname = host
  url.port = String(overrides.port || secret.port || 5432)
  url.pathname = '/' + encodeURIComponent(dbname)
  url.searchParams.set('sslmode', overrides.sslmode || 'require')

  return { url: url.toString(), password: String(secret.password) }
}

const applyOverrides = ({ url, password }, overrides) => {
  const parsed = new URL(url)

  if (overrides.host) parsed.hostname = overrides.host
  if (overrides.port) parsed.port = String(overrides.port)
  if (overrides.dbname) parsed.pathname = '/' + encodeURIComponent(overrides.dbname)
  if (overrides.sslmode) parsed.searchParams.set('sslmode', overrides.sslmode)

  return { url: parsed.toString(), password }
}

const regionOfArn = arn => (/^arn:aws[\w-]*:secretsmanager:([a-z0-9-]+):/.exec(arn) || [])[1]

// Reads a secret with the AWS SDK (the task role's credentials in ECS, the usual credential chain elsewhere).
const readSecret = async arn => {
  let sdk

  try {
    sdk = require('@aws-sdk/client-secrets-manager')
  } catch {
    throw new Error('Reading a Secrets Manager secret needs @aws-sdk/client-secrets-manager (installed in the tools image, scripts/aurora/Dockerfile).')
  }

  const client = new sdk.SecretsManagerClient({ region: process.env.AWS_REGION || regionOfArn(arn) })
  const result = await client.send(new sdk.GetSecretValueCommand({ SecretId: arn }))

  if (!result.SecretString) throw new Error(`Secret ${arn} has no text value.`)

  return result.SecretString
}

/**
 * The connection named by an environment prefix, or null when none of its variables are set.
 * `fallbackUrlVars` are older variable names still honoured (SUPABASE_DB_URL for the copy tool's target).
 */
const resolveConnection = async (prefix, { env = process.env, fallbackUrlVars = [], secretReader = readSecret } = {}) => {
  const overrides = { host: env[`${prefix}_HOST`], port: env[`${prefix}_PORT`], dbname: env[`${prefix}_NAME`], sslmode: env[`${prefix}_SSLMODE`] }
  const secretArn = env[`${prefix}_SECRET_ARN`]
  const urlVar = [`${prefix}_URL`, ...fallbackUrlVars].find(name => env[name])

  if (secretArn && env[`${prefix}_URL`]) throw new Error(`Set ${prefix}_URL or ${prefix}_SECRET_ARN, not both.`)

  if (secretArn) return { ...connectionFromSecret(await secretReader(secretArn), overrides), source: `secret ${secretArn}` }
  if (urlVar) return { ...applyOverrides(parseUrl(env[urlVar]), overrides), source: urlVar }

  return null
}

// host:port/db, for logs. Never includes the password.
const describe = connection => {
  const url = new URL(connection.url)

  return `${decodeURIComponent(url.username) || '(default user)'}@${url.hostname || 'localhost'}${url.port ? ':' + url.port : ''}${url.pathname} (${connection.source || 'url'})`
}

// ---------------------------------------------------------------------------
// psql
// ---------------------------------------------------------------------------

/**
 * psql against a connection. `settings` become session settings through PGOPTIONS (search_path, role), so they
 * hold for every statement of the session without being part of the SQL. Returns spawnSync's result.
 */
// PGOPTIONS for session settings: -c name=value for each one that is set. Values may not contain spaces (search
// paths are written without them).
const pgOptions = (settings = {}, existing = '') =>
  [
    existing,
    ...Object.entries(settings)
      .filter(([, value]) => value)
      .map(([name, value]) => `-c ${name}=${String(value).replace(/\s+/g, '')}`)
  ]
    .filter(Boolean)
    .join(' ')

// `-f -` (a script on stdin) becomes `-f <temp file>` when psql runs on this machine. Piped, a script psql stops
// part way through (ON_ERROR_STOP, a dropped connection) leaves the rest unwritten: spawnSync then reports EPIPE
// instead of psql's own error, which is what the operator needs. A file also keeps a copy's 100+ MB script out of
// a pipe. Returns the arguments to run and a cleanup.
const scriptFromFile = (args, input) => {
  const at = args.findIndex((arg, index) => arg === '-f' && args[index + 1] === '-')

  if (input === undefined || at < 0) return { args, input, cleanup: () => {} }

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'forge-psql-'))
  const file = path.join(dir, 'script.sql')

  fs.writeFileSync(file, input, { mode: 0o600 })

  return { args: [...args.slice(0, at + 1), file, ...args.slice(at + 2)], input: undefined, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) }
}

const spawnPsql = (connection, args, { input, settings = {}, env = process.env } = {}) => {
  const childEnv = { ...env, PGPASSWORD: connection.password || env.PGPASSWORD || '', PGOPTIONS: pgOptions(settings, env.PGOPTIONS), PGAPPNAME: env.PGAPPNAME || 'forge2-tools' }
  const container = env.FORGE_PSQL_DOCKER
  // Inside a container psql can't open this machine's files, so the script stays on stdin there.
  const script = container ? { args, input, cleanup: () => {} } : scriptFromFile(args, input)
  const psqlArgs = [connection.url, '-X', ...script.args]
  const [command, commandArgs] = container
    ? ['docker', ['exec', '-i', '-e', 'PGPASSWORD', '-e', 'PGOPTIONS', '-e', 'PGAPPNAME', container, 'psql', ...psqlArgs]]
    : ['psql', psqlArgs]

  let result

  try {
    result = spawnSync(command, commandArgs, { input: script.input, env: childEnv, encoding: 'utf8', maxBuffer: 1024 * 1024 * 1024 })
  } finally {
    script.cleanup()
  }

  if (result.error) {
    // psql may have said why it stopped before the pipe broke: keep that.
    const stderr = String(result.stderr || '').trim()
    const error = new Error(`Could not run psql${container ? ` in ${container}` : ''}: ${result.error.message}${stderr ? `\n${stderr}` : ''}`)

    error.stdout = result.stdout
    error.stderr = result.stderr
    error.status = result.status
    throw error
  }

  return result
}

// As spawnPsql, but throws on failure with psql's stderr (the shape execFileSync errors have, which callers read).
const runPsql = (connection, args, options) => {
  const result = spawnPsql(connection, args, options)

  if (result.status !== 0) {
    const error = new Error(String(result.stderr || '').trim() || `psql exited with ${result.status}`)

    error.stdout = result.stdout
    error.stderr = result.stderr
    error.status = result.status
    throw error
  }

  return result.stdout
}

module.exports = { LAYOUTS, layoutNamed, toLayout, parseUrl, connectionFromSecret, resolveConnection, readSecret, describe, pgOptions, scriptFromFile, spawnPsql, runPsql }
