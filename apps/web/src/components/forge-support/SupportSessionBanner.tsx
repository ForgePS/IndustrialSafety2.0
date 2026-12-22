'use client'

import { useEffect, useRef, useState } from 'react'

import { usePathname, useRouter } from 'next/navigation'
import { Button } from '@repo/ui/components/ui/button'

import { appPath } from '@/lib/appPath'
import { timeLeft } from '@/lib/forgeSupportAccessRules'

/**
 * Shown on every page while Forge staff are inside a company through a support session. It can't be dismissed,
 * reports each page opened to the company's support log, and sends the person back to the console when the session
 * ends (time limit, revoked, or replaced).
 */
const SupportSessionBanner = ({
  organizationName,
  viewAsName,
  expiresAt
}: {
  organizationName: string
  viewAsName: string | null
  expiresAt: string
}) => {
  const pathname = usePathname()
  const router = useRouter()
  const [now, setNow] = useState(() => Date.now())
  const lastLogged = useRef('')
  const endForm = useRef<HTMLFormElement>(null)

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30 * 1000)

    return () => window.clearInterval(timer)
  }, [])

  useEffect(() => {
    if (!pathname || lastLogged.current === pathname) return
    lastLogged.current = pathname
    fetch(appPath('/api/forge-support/view'), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ page: pathname })
    })
      .then(response => {
        // 409: the session ended elsewhere; the route cleared the cookie, so reload into normal access.
        if (response.status === 409) router.refresh()
      })
      .catch(() => {})
  }, [pathname, router])

  const ended = Date.parse(expiresAt) <= now

  useEffect(() => {
    if (ended) endForm.current?.requestSubmit()
  }, [ended])

  return (
    <div
      role='status'
      data-testid='support-session-banner'
      className='mb-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-500 bg-amber-50 px-4 py-3 text-amber-900 dark:bg-amber-950 dark:text-amber-100'
    >
      <div className='text-sm'>
        <p className='font-semibold'>Forge Support session · read-only</p>
        <p>
          {organizationName}
          {viewAsName ? ` · viewing as ${viewAsName}` : ''} · {ended ? 'ended' : `ends in ${timeLeft(expiresAt, now)}`} · every page you
          open is logged for the company. Saving, uploading and switching companies are turned off.
        </p>
      </div>
      <form ref={endForm} method='post' action={appPath('/api/forge-support/session/end')}>
        <Button type='submit' variant='outline' size='sm'>
          End session
        </Button>
      </form>
    </div>
  )
}

export default SupportSessionBanner
