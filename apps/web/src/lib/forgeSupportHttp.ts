import { NextResponse } from 'next/server'

import { appPath } from '@/lib/appPath'
import { SUPPORT_SESSION_COOKIE } from '@/lib/forgeSupportAccessRules'

/** Forge Support route handlers (app/api/forge-support/*): same-origin checks, redirects and the session cookie. */

export const sameOrigin = (request: Request) => {
  const origin = request.headers.get('origin')
  const host = request.headers.get('x-forwarded-host') || request.headers.get('host')

  if (!origin || !host) return false

  try {
    return new URL(origin).host === host
  } catch {
    return false
  }
}

export const clientAddress = (request: Request) =>
  (request.headers.get('x-forwarded-for') || '').split(',')[0].trim() || request.headers.get('x-real-ip') || null

/**
 * 303 so the browser follows a form POST with a GET. The Location is relative to the host: behind the load balancer
 * request.url can carry the container's own host, and it never makes Next add the base path.
 */
export const redirectTo = (path: string) => new NextResponse(null, { status: 303, headers: { Location: appPath(path) } })

export const setSessionCookie = (response: NextResponse, sessionId: string, expiresAt: string) => {
  response.cookies.set(SUPPORT_SESSION_COOKIE, sessionId, {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    path: '/',
    expires: new Date(expiresAt)
  })

  return response
}

export const clearSessionCookie = (response: NextResponse) => {
  response.cookies.set(SUPPORT_SESSION_COOKIE, '', { httpOnly: true, sameSite: 'lax', secure: process.env.NODE_ENV === 'production', path: '/', maxAge: 0 })

  return response
}
