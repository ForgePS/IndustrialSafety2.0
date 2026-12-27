import { NextResponse } from 'next/server'

import { loadCompanyLogo } from '@/lib/forgeCompanyLogo'
import { companyLogoVariant } from '@/lib/forgeCompanyLogoRules'
import { getTenantContext } from '@/lib/forgeTenantContext'

/**
 * The active company's logo for the app sidebar. Any active member of the company can read it; others get 404.
 * The sidebar adds ?v=<stored file name>, and a replaced logo gets a new file name, so the browser can cache it.
 * ?variant=dark is the company's logo for dark mode.
 */
export async function GET(request: Request) {
  const { activeOrganization } = await getTenantContext()

  if (!activeOrganization) return new NextResponse(null, { status: 404 })

  const logo = await loadCompanyLogo(activeOrganization.id, companyLogoVariant(new URL(request.url).searchParams.get('variant')))

  if (!logo) return new NextResponse(null, { status: 404 })

  return new NextResponse(Buffer.from(logo.bytes), {
    headers: {
      'Content-Type': logo.type,
      'Cache-Control': 'private, max-age=86400',
      'X-Content-Type-Options': 'nosniff'
    }
  })
}
