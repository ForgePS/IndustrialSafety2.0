#!/usr/bin/env node
// Local stack only, never in production. A stand-in for the part of Supabase's auth admin API that
// a few Playwright specs use to make and remove test users (POST/GET /auth/v1/admin/users,
// DELETE /auth/v1/admin/users/<id>). Off Supabase a person's 2.0 user row is created by
// forge_identity_link_user on their first sign-in through 1.0; the specs need the row (and its id)
// before that, so this writes forge2_auth.users directly. The next sign-in through the Cognito
// stand-in links that row by email. Password sign-in (/auth/v1/token) belongs to 1.0 and is refused.
//
// Started by scripts/portability/aurora-stack.cjs; reached through the stack's gateway.
const http = require('http')
const { query } = require('../../../scripts/portability/db.cjs')

const port = Number(process.env.AUTH_ADMIN_PORT || 54446)
const serviceKey = process.env.AUTH_ADMIN_SERVICE_KEY || ''

const literal = value => (value === null || value === undefined ? 'null' : `'${String(value).replace(/'/g, "''")}'`)

const userJson = `json_build_object(
  'id', u.id, 'email', u.email, 'aud', 'authenticated', 'role', 'authenticated',
  'user_metadata', u.raw_user_meta_data, 'app_metadata', '{"provider":"email","providers":["email"]}'::jsonb,
  'email_confirmed_at', u.email_confirmed_at, 'created_at', u.created_at, 'updated_at', u.updated_at)`

const one = sql => {
  const rows = query(sql)

  return rows.length ? JSON.parse(rows[0][0]) : null
}

const readBody = req =>
  new Promise(resolve => {
    let data = ''

    req.on('data', chunk => (data += chunk))
    req.on('end', () => resolve(data ? JSON.parse(data) : {}))
  })

const send = (res, status, body) => {
  res.writeHead(status, { 'content-type': 'application/json' })
  res.end(JSON.stringify(body))
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost')

  try {
    if (url.pathname === '/auth/v1/health') return send(res, 200, { name: 'forge2-stack auth admin stand-in' })

    if (url.pathname === '/auth/v1/token') {
      return send(res, 400, { error: 'unsupported', error_description: 'Sign-in belongs to 1.0 (Cognito) off Supabase.' })
    }

    const key = String(req.headers.apikey || req.headers.authorization || '').replace(/^Bearer\s+/i, '')

    if (!serviceKey || key !== serviceKey) return send(res, 401, { msg: 'service role key required' })

    const match = /^\/auth\/v1\/admin\/users(?:\/([0-9a-f-]{36}))?$/i.exec(url.pathname)

    if (!match) return send(res, 404, { msg: 'not found' })

    const [, id] = match

    if (req.method === 'POST' && !id) {
      const body = await readBody(req)
      const email = String(body.email || '').trim().toLowerCase()

      if (!email) return send(res, 422, { msg: 'email required' })

      const metadata = JSON.stringify(body.user_metadata || {})
      const user = one(
        `with u as (
           insert into forge2_auth.users (id, email, raw_user_meta_data, email_confirmed_at)
           values (gen_random_uuid(), ${literal(email)}, ${literal(metadata)}::jsonb, ${body.email_confirm ? 'now()' : 'null'})
           returning *)
         select ${userJson} from u`
      )

      return send(res, 200, user)
    }

    if (req.method === 'GET' && !id) {
      const perPage = Math.min(Number(url.searchParams.get('per_page')) || 50, 1000)
      const page = Math.max(Number(url.searchParams.get('page')) || 1, 1)
      const users = one(
        `select coalesce(json_agg(${userJson} order by u.created_at), '[]') from (
           select * from forge2_auth.users where deleted_at is null order by created_at limit ${perPage} offset ${(page - 1) * perPage}) u`
      )

      return send(res, 200, { users, aud: 'authenticated' })
    }

    if (req.method === 'GET' && id) {
      const user = one(`select ${userJson} from forge2_auth.users u where u.id = ${literal(id)}`)

      return user ? send(res, 200, user) : send(res, 404, { msg: 'User not found' })
    }

    if (req.method === 'PUT' && id) {
      // Passwords mean nothing here (1.0 signs people in); email and metadata are kept.
      const body = await readBody(req)
      const user = one(
        `with u as (
           update forge2_auth.users set
             email = coalesce(${literal(body.email ? String(body.email).trim().toLowerCase() : null)}, email),
             raw_user_meta_data = raw_user_meta_data || ${literal(JSON.stringify(body.user_metadata || {}))}::jsonb,
             email_confirmed_at = case when ${body.email_confirm ? 'true' : 'false'} then coalesce(email_confirmed_at, now()) else email_confirmed_at end,
             updated_at = now()
           where id = ${literal(id)} returning *)
         select ${userJson} from u`
      )

      return user ? send(res, 200, user) : send(res, 404, { msg: 'User not found' })
    }

    if (req.method === 'DELETE' && id) {
      query(`delete from forge2_auth.users where id = ${literal(id)}`)

      return send(res, 200, {})
    }

    return send(res, 405, { msg: 'method not allowed' })
  } catch (error) {
    return send(res, 500, { msg: String(error.stderr || error.message).trim() })
  }
})

// All interfaces: the gateway container reaches the host through host.docker.internal.
server.listen(port, '0.0.0.0', () => console.log(`Auth admin stand-in on :${port}`))
