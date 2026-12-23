'use client'

import { useCallback, useEffect, useRef, useState, useTransition } from 'react'

import { unstable_rethrow, useRouter } from 'next/navigation'

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle
} from '@repo/ui/components/ui/alert-dialog'

import { setActiveOrganization } from '@/app/(back)/actions/tenantContext'
import { appPath } from '@/lib/appPath'

const DID_NOT_CHANGE = 'The company didn’t change. Check your connection and try again.'
const NOT_CONFIRMED = 'We couldn’t confirm whether the company changed. We’ll check again when the connection is back.'
const SIGNED_OUT = 'You’re signed out, so the company can’t be changed. Sign in again.'

const CHECK_EVERY_MS = 5000
const CHECK_TIMEOUT_MS = 10000

type Company = { id: string | null; name: string | null }

/** The company the server would use for a page or a save now. */
const openCompany = async (): Promise<Company | 'signed out' | 'unreachable'> => {
  const stop = new AbortController()
  const timer = setTimeout(() => stop.abort(), CHECK_TIMEOUT_MS)

  try {
    const response = await fetch(appPath('/api/active-company'), { cache: 'no-store', signal: stop.signal })

    if (response.status === 401) return 'signed out'
    if (!response.ok) return 'unreachable'

    const company = await response.json()

    return company && 'id' in company ? company : 'unreachable'
  } catch {
    return 'unreachable'
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Changing company, for the header and the Field app's Me page. The open company is a cookie that arrives with the
 * answer, so an answer cut partway can change it while the page still shows the old one, and a save would go to the
 * new one. So after every change the server is asked which company is open before the page says anything.
 *
 * `holdPage` covers the page until that is known. The Field app doesn't use it: its work goes on without a connection,
 * and what waits on the phone names its own company.
 */
export const useCompanySwitch = ({
  organizations,
  activeId,
  say,
  holdPage = false
}: {
  organizations: Array<{ id: string; name: string }>
  activeId: string
  say: (message: string) => void
  holdPage?: boolean
}) => {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [ready, setReady] = useState(false)
  const [asking, setAsking] = useState<{ wanted: string; missed: boolean } | null>(null)
  const [changed, setChanged] = useState<Company | null>(null)
  const latest = useRef({ activeId, say })
  const attempt = useRef(0)

  // Until the page is interactive a pick would be lost, and the box would name a company that isn't the open one.
  useEffect(() => {
    setReady(true)

    return () => {
      attempt.current += 1
    }
  }, [])

  useEffect(() => {
    latest.current = { activeId, say }
  })

  /** Asks the server and acts on it. `answered`: the change was answered in full, so there is nothing to warn about. */
  const settle = useCallback(
    async (wanted: string, answered: boolean) => {
      const mine = attempt.current
      const open = await openCompany()

      if (mine !== attempt.current) return

      if (open === 'unreachable') {
        setAsking({ wanted, missed: true })
        if (!holdPage) latest.current.say(NOT_CONFIRMED)

        return
      }

      setAsking(null)
      latest.current.say('')

      // Refreshing without a connection leaves the page for the browser's own error page, so it only follows an answer.
      if (open === 'signed out') {
        if (answered) router.refresh()
        else latest.current.say(SIGNED_OUT)
      } else if (open.id === latest.current.activeId) {
        if (open.id === wanted) router.refresh()
        else latest.current.say(DID_NOT_CHANGE)
      } else if (answered) router.refresh()
      else setChanged(open)
    },
    [router, holdPage]
  )

  const change = (organizationId: string) => {
    attempt.current++
    setAsking(null)
    setChanged(null)
    say('')

    startTransition(async () => {
      try {
        const result = await setActiveOrganization(organizationId)

        if (result && 'error' in result) return say(result.error || 'Unable to change company.')
      } catch (error) {
        // A redirect is thrown too, and has to go on.
        unstable_rethrow(error)
        setAsking({ wanted: organizationId, missed: false })

        return settle(organizationId, false)
      }

      await settle(organizationId, true)
    })
  }

  const goToOpen = (company: Company) => {
    setChanged(null)
    startTransition(() => settle(company.id || '', true))
  }

  // The browser's "online" event doesn't come for every lost connection, so it also asks now and then.
  const missed = asking?.missed ? asking.wanted : null

  useEffect(() => {
    if (missed === null) return

    let busy = false

    const check = async () => {
      if (busy) return
      busy = true
      await settle(missed, false)
      busy = false
    }

    const timer = setInterval(check, CHECK_EVERY_MS)

    window.addEventListener('online', check)

    return () => {
      clearInterval(timer)
      window.removeEventListener('online', check)
    }
  }, [missed, settle])

  const shown = organizations.find(organization => organization.id === activeId)
  const name = changed?.name || 'Another company'

  const dialog = (
    <AlertDialog open={Boolean(changed || (holdPage && asking))}>
      <AlertDialogContent>
        {changed ? (
          <>
            <AlertDialogHeader>
              <AlertDialogTitle>{name} is open now</AlertDialogTitle>
              <AlertDialogDescription>
                The connection dropped while the company was changing, but it did change. This page still shows {shown?.name || 'the company before'}, and
                anything you save would go to {name}. If you go to {name}, what you typed here may be lost.
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              {shown ? <AlertDialogCancel onClick={() => change(shown.id)}>Go back to {shown.name}</AlertDialogCancel> : null}
              <AlertDialogAction onClick={() => goToOpen(changed)}>Go to {name}</AlertDialogAction>
            </AlertDialogFooter>
          </>
        ) : (
          <>
            <AlertDialogHeader>
              <AlertDialogTitle>Checking which company is open</AlertDialogTitle>
              <AlertDialogDescription>
                {asking?.missed ? NOT_CONFIRMED : 'The connection dropped while the company was changing.'} You can’t save here until we know, so
                nothing goes to the wrong company. What you typed is still on the page.
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              {/* A cancel button, because that is what the dialog moves the focus to. Without it the page can still be reached by keyboard. */}
              <AlertDialogCancel onClick={() => asking && void settle(asking.wanted, false)}>Check now</AlertDialogCancel>
            </AlertDialogFooter>
          </>
        )}
      </AlertDialogContent>
    </AlertDialog>
  )

  return { ready, pending, change, dialog }
}
