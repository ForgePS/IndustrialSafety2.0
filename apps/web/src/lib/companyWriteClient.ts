import { appPath } from '@/lib/appPath'
import { COMPANY_HEADER, NO_COMPANY, REFUSED_HEADER, isBackgroundWrite } from '@/lib/companyWriteRules'

/**
 * The browser's half of the company write guard. Server actions, uploads and API calls all go through `fetch`, so this
 * wraps it: every write to the app says which company the page was opened for. A refused write isn't handed back to the
 * form as a failure. It waits while the person is asked, and is sent again if they go back to that company.
 *
 * A loaded page keeps the company it was opened for, even if it is redrawn for another. Code from before the redraw may
 * still be running, such as the rest of an upload, and can't be told from new code. Another company needs a new page
 * (`leaveForOpenCompany`).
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
const CHANGE_TIMEOUT_MS = 60000

let hold: ((write: HeldWrite) => void) | null = null
let redrawn: ((open: Company) => void) | null = null
let opened: Company | null = null
let writing = 0
let held = 0
let saved = false
let typedOn: string | null = null
let leaving = false
let cutOff: Array<() => void> = []

export const onRefusedWrite = (handler: (write: HeldWrite) => void) => {
  hold = handler

  return () => {
    if (hold === handler) hold = null
  }
}

/** The company this page was opened for: the first one CompanyGuard marked. None on public pages. */
export const pageCompany = (): Company | null => {
  if (opened) return opened

  const marker = document.querySelector<HTMLElement>('[data-page-company]')

  if (marker) opened = { id: marker.dataset.pageCompany || null, name: marker.dataset.pageCompanyName || null }

  return opened
}

/** CompanyGuard has drawn the page for this company. */
export const companyDrawn = (company: Company) => {
  if (!opened) opened = company
  else if (opened.id !== company.id && !leaving) redrawn?.(company)
}

export const onOtherCompanyDrawn = (handler: (open: Company) => void) => {
  redrawn = handler

  return () => {
    if (redrawn === handler) redrawn = null
  }
}

/** The address changed: what was typed on the one before is gone. */
export const forgetTyped = () => {
  if (typedOn !== window.location.pathname) typedOn = null
}

/** What would be cut off or lost if this page went away now. */
export const unfinished = () => ({ typed: typedOn === window.location.pathname, saving: writing > 0 })

export const hasHeldWrites = () => held > 0

/** Whether this page already saved something, which a refused write may be the rest of. */
export const savedBefore = () => saved

// Choices made without an event of their own: custom boxes and lists, a signature, and buttons that change a draft.
const CHOICES = '[role=checkbox],[role=switch],[role=radio],[role=option],[role=slider],[role=gridcell],[role=menuitemcheckbox],canvas,main button,[role=dialog] button'
const NOT_WORK = 'header,nav,aside,[cmdk-root],[data-company-box],[role=alertdialog],[role=searchbox],[role=tab],[type=search]'

/** Changed since the server sent it. The browser rewrites some filled-in values, such as dates, so those count only when they were empty. */
const isChanged = (field: HTMLInputElement | HTMLTextAreaElement) => {
  if (field.type === 'checkbox' || field.type === 'radio') return (field as HTMLInputElement).checked !== (field as HTMLInputElement).defaultChecked
  if (field.defaultValue && field.type !== 'text' && field.type !== 'textarea') return false

  return field.value !== '' && field.value !== field.defaultValue
}

/**
 * Notes that something was typed or chosen on this address. It can't tell whether that was saved, or whether a button
 * changed anything, so it errs towards a warning too many.
 */
const watchTyping = () => {
  const note = (event: Event) => {
    const target = event.target instanceof Element ? event.target : null

    if (!target || target.closest(NOT_WORK)) return

    if (event.type === 'click') {
      const choice = target.closest(CHOICES)

      if (!choice) return

      // A button that sends a form is a save, not a choice.
      if (choice instanceof HTMLButtonElement && choice.type === 'submit' && choice.form) return
    }

    typedOn = window.location.pathname
  }

  for (const type of ['input', 'change', 'click', 'drop', 'paste']) document.addEventListener(type, note, true)

  // What was typed before this code had loaded.
  for (const field of document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('input:not([type=hidden]),textarea')) {
    if (isChanged(field) && !field.closest(NOT_WORK)) typedOn = window.location.pathname
  }
}

const isAppAddress = (address: URL) => {
  const base = appPath('')

  return address.origin === window.location.origin && (!base || address.pathname === base || address.pathname.startsWith(base + '/'))
}

export const installCompanyHeader = () => {
  const marked = window as Window & { forgeCompanyHeader?: boolean }

  if (marked.forgeCompanyHeader) return
  marked.forgeCompanyHeader = true

  watchTyping()

  const send = window.fetch.bind(window)

  window.fetch = async (input, init) => {
    const request = input instanceof Request ? input : null
    const method = (init?.method || request?.method || 'GET').toUpperCase()
    const page = method === 'GET' || method === 'HEAD' ? null : pageCompany()
    const address = page && new URL(request ? request.url : String(input), window.location.href)

    if (!page || !address || !isAppAddress(address)) return send(input, init)

    const headers = new Headers(init?.headers || request?.headers)
    const counts = !isBackgroundWrite(address.pathname.slice(appPath('').length))

    headers.set(COMPANY_HEADER, page.id || NO_COMPANY)
    if (counts) writing++

    try {
      for (;;) {
        const response = await send(request ? request.clone() : input, { ...init, headers })

        if (response.status !== 409 || !response.headers.has(REFUSED_HEADER) || !hold) {
          if (counts && response.ok) saved = true

          return response
        }

        const open: Company = await response.json()

        held++
        await new Promise<void>(resolve => {
          const ask = () => hold?.({ page, open, sendAgain: resolve })

          // While the page is being left there is nothing to ask. If it stays after all, there is.
          if (leaving) cutOff.push(ask)
          else ask()
        })
        held--
      }
    } finally {
      if (counts) writing--
    }
  }
}

const answerWithin = async <T>(path: string, init: RequestInit, read: (response: Response) => Promise<T> | T, timeout = CHECK_TIMEOUT_MS): Promise<T | null> => {
  const stop = new AbortController()
  const timer = setTimeout(() => stop.abort(), timeout)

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

/**
 * Opens a company. A plain request, not a server action: an action would redraw this page for the new company, and waits
 * its turn behind a held write.
 */
export const changeCompany = async (organizationId: string): Promise<'open' | 'refused' | 'unreachable'> =>
  (await answerWithin(
    '/api/active-company',
    { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: organizationId }) },
    async response => {
      // An answer cut partway doesn't count.
      await response.text()

      return response.ok ? ('open' as const) : response.status < 500 ? ('refused' as const) : ('unreachable' as const)
    },
    CHANGE_TIMEOUT_MS
  )) || 'unreachable'

/** This page stays after all, so what was refused in the meantime is put to the person. */
const stay = () => {
  const waiting = cutOff

  leaving = false
  cutOff = []
  waiting.forEach(ask => ask())
}

// "Page not found" is answered with 200 when the page had already begun to arrive.
const NOT_FOUND = 'NEXT_HTTP_ERROR_FALLBACK;404'

const RECORD_ID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i

/**
 * Loads a new page for the company that is open now, in place of this one: the same address, or the start page when the
 * address isn't there in that company. The new page is fetched first, so that a missing page or a lost connection
 * doesn't end on an error. False when it couldn't be reached; then this page stays.
 *
 * `picked`: the person picked the company on this page, so a record in the address belongs to the company before.
 * Otherwise it may well be the open one's, such as an inspection that was just started from a QR code.
 */
export const leaveForOpenCompany = async ({ picked = false } = {}) => {
  leaving = true

  const { pathname, search } = window.location
  const path = pathname.slice(appPath('').length)
  const start = appPath(path === '/field' || path.startsWith('/field/') ? '/field' : '/dashboard')

  const same = pathname + (picked && RECORD_ID.test(search) ? '' : search)

  for (const address of picked && RECORD_ID.test(pathname) ? [start] : [same, start]) {
    const found = await fetch(address, { cache: 'no-store', signal: AbortSignal.timeout(CHANGE_TIMEOUT_MS) })
      .then(async response => ({ ok: response.ok, text: await response.text() }))
      .catch(() => null)

    if (!found) break

    if ((found.ok && !found.text.includes(NOT_FOUND)) || address === start) {
      window.location.replace(address)

      return true
    }
  }

  stay()

  return false
}

/** The browser brought this page back from its memory. True when it had been left for another company. */
export const pageBroughtBack = () => {
  const left = leaving

  leaving = false

  return left
}
