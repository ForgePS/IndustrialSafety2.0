import { NextResponse, type NextRequest } from 'next/server'

import { COMPANY_HEADER, REFUSED_HEADER, isCheckedWrite, refusesWrite } from '@/lib/companyWriteRules'
import { ACTIVE_ORGANIZATION_COOKIE, loadTenantCompanies, pickOpenCompany } from '@/lib/forgeTenantCompanies'

const escapeHtml = (text: string) => text.replace(/[&<>"']/g, character => `&#${character.charCodeAt(0)};`)

/**
 * The company write guard, called by the middleware once it knows who is signed in: an answer that refuses the write,
 * or null to let it through. It runs before any action or route, so a refused write has changed nothing. The open
 * company is worked out as getTenantContext does it, without support sessions, whose writes are refused earlier.
 */
export const companyWriteRefusal = async (request: NextRequest, person: () => Promise<string | null>): Promise<NextResponse | null> => {
  if (!isCheckedWrite(request.method, request.nextUrl.pathname)) return null

  const userId = await person()

  // Signed out: nothing is saved for a company, and the action or route says so itself.
  if (!userId) return null

  const { organizations, error } = await loadTenantCompanies(userId)

  if (error) {
    console.error('[company-write-guard] memberships', error.code)

    return NextResponse.json({ error: 'That did not work. Try again.' }, { status: 503, headers: { 'Cache-Control': 'no-store' } })
  }

  const open = pickOpenCompany(organizations, request.cookies.get(ACTIVE_ORGANIZATION_COOKIE)?.value)

  const refused = refusesWrite({
    sent: request.headers.get(COMPANY_HEADER),
    fromBrowser: request.headers.has('sec-fetch-site'),
    openId: open?.id || null,
    companies: organizations.length
  })

  if (!refused) return null

  const headers = { 'Cache-Control': 'no-store', [REFUSED_HEADER]: '1' }

  // A form sent as a page load, before the page's code had loaded: the answer is what the person sees.
  if (request.headers.get('sec-fetch-mode') === 'navigate') {
    return new NextResponse(
      `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Not saved</title><body style="font-family:system-ui;max-width:36rem;margin:3rem auto;padding:0 1rem"><h1>Not saved</h1><p>The page hadn’t finished loading, so we couldn’t tell which company it was for. ${escapeHtml(open?.name || 'No company')} is open now. Go back, wait for the page to load, and save again.</p><button type="button" onclick="history.back()" style="padding:.75rem 1.25rem;font-size:1rem">Go back</button></body></html>`,
      { status: 409, headers: { ...headers, 'Content-Type': 'text/html; charset=utf-8' } }
    )
  }

  return NextResponse.json({ code: 'other_company', error: 'Not saved: another company is open now.', id: open?.id || null, name: open?.name || null }, { status: 409, headers })
}
