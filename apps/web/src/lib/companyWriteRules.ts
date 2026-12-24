/**
 * The company write guard: the rules shared by the middleware, the browser and the tests (docs/COMPANY_WRITE_GUARD.md).
 *
 * A save uses the company the server has open for the browser (a cookie, checked against memberships). The page it was
 * typed on may show another one. So the page sends the company it shows with every write, and the middleware refuses a
 * write when that isn't the company the server would use. What the page sends only ever leads to a refusal: it never
 * chooses a company or gives access. No "@/" imports.
 */

/** The company the page was opened for. */
export const COMPANY_HEADER = 'x-forge-company'

/** What the header holds on a page of someone with no company. */
export const NO_COMPANY = 'none'

/** On the answer to a refused write. */
export const REFUSED_HEADER = 'x-forge-company-refused'

/** Writes that don't go to the open company, by the start of their path, and why. Everything else is checked. */
export const EXEMPT_WRITES: Record<string, string> = {
  '/auth': 'signing in and out',
  '/reset-password': 'signing in',
  '/scan': 'the company comes from the QR code',
  '/sign': 'the company comes from the emailed link',
  '/closeout': 'the company comes from the emailed link',
  '/walkthrough': 'the company comes from the emailed link',
  '/training-portal': 'the company comes from the portal sign-in',
  '/api/forms/sign': 'the company comes from the emailed link',
  '/api/closeout': 'the company comes from the emailed link',
  '/api/active-company': 'changes the open company',
  '/api/forge-support': 'Forge staff access, which names its company',
  '/api/v1': 'devices with their own keys',
  '/field/offline': 'each queued item names its company, and is checked there',
  '/field/push': 'names its company, and is checked there'
}

/** Writes a page sends on its own, which nobody waits for. Leaving the page cuts nothing off: the phone sends unsent work again. */
const BACKGROUND_WRITES = ['/api/active-company', '/api/forge-support', '/field/offline/sync', '/field/push']

export const isBackgroundWrite = (pathname: string) => BACKGROUND_WRITES.some(path => pathname === path || pathname.startsWith(path + '/'))

const READS = new Set(['GET', 'HEAD', 'OPTIONS'])

export const isExemptWrite = (pathname: string) => Object.keys(EXEMPT_WRITES).some(path => pathname === path || pathname.startsWith(path + '/'))

/** Whether a request has to be checked at all. */
export const isCheckedWrite = (method: string, pathname: string) => !READS.has(method.toUpperCase()) && !isExemptWrite(pathname)

/**
 * Whether to refuse a write by a signed-in person.
 *
 * Without the header the server can't tell what the page showed. That is a page from before this guard, or a form sent
 * before the page's code had loaded. With one company nothing can go wrong, so it is allowed; with several it is
 * refused. A client that isn't a browser (`fromBrowser`: it sent no Sec-Fetch-Site) has no page, so it is allowed.
 */
export const refusesWrite = ({ sent, fromBrowser, openId, companies }: { sent: string | null; fromBrowser: boolean; openId: string | null; companies: number }) => {
  if (sent) return sent !== (openId || NO_COMPANY)

  return fromBrowser && companies > 1
}
