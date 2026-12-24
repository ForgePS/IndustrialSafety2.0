// Next Imports
import { NextResponse, type NextRequest } from 'next/server'

// Third-party Imports
import { updateSession } from '@repo/supabase/middleware'

// Config Imports
import authConfig from '@configs/authConfig'

import { companyWriteRefusal } from '@/lib/companyWriteGuard'
import { updateCognitoSession } from '@/lib/platform/cognitoMiddleware'
import { SUPPORT_SESSION_COOKIE, isSupportWriteBlocked } from '@/lib/forgeSupportAccessRules'

export async function middleware(request: NextRequest) {
  // Forge Support sessions are read-only: while the session cookie is set, nothing but the support endpoints may be
  // written to, whatever the page or action (server actions are POSTs to the page). See lib/forgeSupportAccess.ts.
  if (
    isSupportWriteBlocked({
      method: request.method,
      pathname: request.nextUrl.pathname,
      hasSessionCookie: request.cookies.has(SUPPORT_SESSION_COOKIE)
    })
  ) {
    return NextResponse.json({ error: 'Forge Support sessions are read-only.' }, { status: 403 })
  }

  // A write from a page that shows another company than the open one is refused (docs/COMPANY_WRITE_GUARD.md).
  const refuseWrite = (person: () => Promise<string | null>) => companyWriteRefusal(request, person)

  // Inside 1.0, sign-in comes from 1.0's Cognito session (docs/INTEGRATION_2X_INTO_1X_PLAN.md).
  if (process.env.FORGE_AUTH_PROVIDER === 'cognito') return await updateCognitoSession(request, refuseWrite)

  return await updateSession(request, authConfig.providers.magicLink, refuseWrite)
}

export const config = {
  matcher: [
    /*
     * Match all request paths except for the ones starting with:
     * - _next/static (static files)
     * - _next/image (image optimization files)
     * - favicon.ico (favicon file)
     * - field-sw.js and field-offline (the Field app's service worker and offline page, the same for everyone)
     * - api/health (the load balancer's health check, which must not depend on sign-in)
     * Feel free to modify this pattern to include more paths.
     */
    '/((?!_next/static|_next/image|favicon.ico|field-sw\\.js$|field-offline$|api/health$|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)'
  ]
}
