import { NextResponse } from 'next/server'

import { getJsaActor, type JsaActor } from '@/lib/forgeJsaAccess'

/**
 * Shared plumbing for the JSA API routes (app/api/jsas/..., app/api/jsa/...): same-origin check on writes (cookie
 * sessions), a signed-in actor in an active organization (the tenant always comes from the session, never from
 * the request), a capped JSON body, and JSON errors with the service's status code. Authorization itself happens
 * in the services, which every route calls with the actor.
 */

const MAX_BODY_BYTES = 2_000_000

const sameOrigin = (request: Request) => {
  const origin = request.headers.get('origin')
  const host = request.headers.get('x-forwarded-host') || request.headers.get('host')

  if (!origin || !host) return false

  try {
    return new URL(origin).host === host
  } catch {
    return false
  }
}

export const jsonError = (error: string, status = 400, extra: Record<string, unknown> = {}) =>
  NextResponse.json({ error, ...extra }, { status, headers: { 'Cache-Control': 'no-store' } })

export const jsonOk = (body: Record<string, unknown>, status = 200) =>
  NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } })

/** Turns a service result ({ ok: true, ... } or { ok: false, error, status }) into a response. */
export const respond = (result: any, okStatus = 200) => {
  if (result && result.ok === false) {
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    const { ok: _ok, error, status, ...extra } = result

    
return jsonError(error || 'Request failed.', status || 400, extra)
  }

  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { ok: _ok, ...body } = result || {}

  
return jsonOk(body, okStatus)
}

type Handler<P> = (ctx: { request: Request; actor: JsaActor; params: P; body: any; url: URL }) => Promise<Response>

export const jsaRoute =
  <P extends Record<string, string> = Record<string, string>>(handler: Handler<P>) =>
  async (request: Request, context: { params: Promise<P> }) => {
    const write = !['GET', 'HEAD'].includes(request.method)

    if (write && !sameOrigin(request)) return jsonError('Invalid request origin.', 403)

    const actor = await getJsaActor()

    if (!actor) return jsonError('Sign in required.', 401)

    let body: Record<string, any> = {}

    if (write) {
      if (Number(request.headers.get('content-length') || 0) > MAX_BODY_BYTES) return jsonError('Request is too large.', 413)
      const text = await request.text()

      if (text.length > MAX_BODY_BYTES) return jsonError('Request is too large.', 413)

      if (text) {
        try {
          const parsed = JSON.parse(text)

          if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return jsonError('Send a JSON object.')
          body = parsed
        } catch {
          return jsonError('Invalid JSON.')
        }
      }


      // The tenant is never taken from the client.
      delete body.organization_id
      delete body.organizationId
    }

    try {
      return await handler({ request, actor, params: (await context.params) || ({} as P), body, url: new URL(request.url) })
    } catch (error) {
      console.error('JSA API error', error)
      
return jsonError('Unexpected error.', 500)
    }
  }

export const pageParams = (url: URL, defaultSize = 50) => {
  const page = Math.max(1, Number.parseInt(url.searchParams.get('page') || '1', 10) || 1)
  const pageSize = Math.min(200, Math.max(1, Number.parseInt(url.searchParams.get('pageSize') || String(defaultSize), 10) || defaultSize))

  
return { page, pageSize, from: (page - 1) * pageSize, to: page * pageSize - 1 }
}

export const fileResponse = (bytes: Uint8Array, filename: string, contentType: string) =>
  new NextResponse(Buffer.from(bytes), {
    headers: {
      'Content-Type': contentType,
      'Content-Disposition': 'attachment; filename="' + filename.replace(/[^A-Za-z0-9._-]/g, '_') + '"',
      'Cache-Control': 'no-store'
    }
  })
