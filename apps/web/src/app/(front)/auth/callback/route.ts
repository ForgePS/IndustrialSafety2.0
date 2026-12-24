// Next Imports
import { NextResponse } from 'next/server'

// Util Imports
import { createClient } from '@repo/supabase/server'

import { appUrl } from '@/lib/appPath'

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url)
  const code = searchParams.get('code')
  const requested = searchParams.get('next') ?? '/'
  const next = requested.startsWith('/') ? requested : '/'
  const forwardedHost = request.headers.get('x-forwarded-host') // original origin before load balancer
  const fallback = forwardedHost && process.env.NODE_ENV !== 'development' ? `https://${forwardedHost}` : request.url

  if (code) {
    const supabase = await createClient()
    const { error } = await supabase.auth.exchangeCodeForSession(code)

    return NextResponse.redirect(appUrl(error ? `/auth/error?message=${error.message}` : next, fallback))
  }

  // return the user to an error page with instructions
  return NextResponse.redirect(appUrl('/auth/error', fallback))
}
