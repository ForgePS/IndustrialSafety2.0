import { appPath } from '@/lib/appPath'
import { CHANGING_COMPANY, COMPANY_HEADER, NO_COMPANY, REFUSED_HEADER } from '@/lib/companyWriteRules'

/**
 * The browser's half of the company write guard. Server actions, uploads and API calls all go through `fetch`, so this
 * wraps it: every write to the app says which company the page shows. A refused write isn't handed back to the form as
 * a failure. It waits while the person is asked, and is sent again if they go back to the company it was typed for.
 */

export type Company = { id: string | null; name: string | null }

/** A refused write: `sendAgain` once the page's company is open again. */
export type HeldWrite = { page: Company; open: Company; sendAgain: () => void }

/** Between tabs of one browser: a company that has just been opened or shown. */
export const COMPANY_CHANNEL = 'forge-open-company'

/** Tells other tabs that this company is open now. They ask the server before they show anything. */
export const announceCompany = (organizationId: string) => {
  if (typeof BroadcastChannel === 'undefined') return

  const channel = new BroadcastChannel(COMPANY_CHANNEL)

  channel.postMessage(organizationId)
  channel.close()
}

const CHECK_TIMEOUT_MS = 10000

let changingTo: string | null = null
let hold: ((write: HeldWrite) => void) | null = null

/** The next change of company to this one is let through, whatever the page shows. */
export const expectCompanyChange = (organizationId: string) => {
  changingTo = organizationId
}

export const onRefusedWrite = (handler: (write: HeldWrite) => void) => {
  hold = handler

  return () => {
    if (hold === handler) hold = null
  }
}

/** The company the page shows, from CompanyGuard's marker. None on public pages. */
export const pageCompany = (): Company | null => {
  const marker = document.querySelector<HTMLElement>('[data-page-company]')

  return marker ? { id: marker.dataset.pageCompany || null, name: marker.dataset.pageCompanyName || null } : null
}

const isAppAddress = (address: URL) => {
  const base = appPath('')

  return address.origin === window.location.origin && (!base || address.pathname === base || address.pathname.startsWith(base + '/'))
}

export const installCompanyHeader = () => {
  const marked = window as Window & { forgeCompanyHeader?: boolean }

  if (marked.forgeCompanyHeader) return
  marked.forgeCompanyHeader = true

  const send = window.fetch.bind(window)

  window.fetch = async (input, init) => {
    const request = input instanceof Request ? input : null
    const method = (init?.method || request?.method || 'GET').toUpperCase()
    const page = method === 'GET' || method === 'HEAD' ? null : pageCompany()

    if (!page || !isAppAddress(new URL(request ? request.url : String(input), window.location.href))) return send(input, init)

    const headers = new Headers(init?.headers || request?.headers)

    // The change of company is a server action with the new company as its only argument.
    const changing = changingTo !== null && headers.has('next-action') && init?.body === JSON.stringify([changingTo])

    if (changing) changingTo = null
    headers.set(COMPANY_HEADER, changing ? CHANGING_COMPANY : page.id || NO_COMPANY)

    for (;;) {
      const response = await send(request ? request.clone() : input, { ...init, headers })

      if (response.status !== 409 || !response.headers.has(REFUSED_HEADER) || !hold) return response

      const open: Company = await response.json()
      const ask = hold

      await new Promise<void>(resolve => ask({ page, open, sendAgain: resolve }))
    }
  }
}

const answerWithin = async <T>(path: string, init: RequestInit, read: (response: Response) => Promise<T> | T): Promise<T | null> => {
  const stop = new AbortController()
  const timer = setTimeout(() => stop.abort(), CHECK_TIMEOUT_MS)

  try {
    return await read(await fetch(appPath(path), { cache: 'no-store', ...init, signal: stop.signal }))
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}

/** The company the server would use for a page or a save now. */
export const openCompany = async (): Promise<Company | 'signed out' | 'unreachable'> =>
  (await answerWithin('/api/active-company', {}, async response => {
    if (response.status === 401) return 'signed out' as const
    if (!response.ok) return 'unreachable' as const

    const company = await response.json()

    return company && 'id' in company ? (company as Company) : ('unreachable' as const)
  })) || 'unreachable'

/** Opens a company outside the router, whose queue waits for a held write. */
export const reopenCompany = async (organizationId: string): Promise<'open' | 'refused' | 'unreachable'> =>
  (await answerWithin(
    '/api/active-company',
    { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: organizationId }) },
    response => (response.ok ? ('open' as const) : response.status < 500 ? ('refused' as const) : ('unreachable' as const))
  )) || 'unreachable'
