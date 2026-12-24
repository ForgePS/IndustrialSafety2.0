'use client'

import { useCallback, useEffect, useRef, useState, useTransition } from 'react'

import { useRouter } from 'next/navigation'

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

import CompanyChangedDialog from '@/components/layout/CompanyChangedDialog'
import { announceCompany, changeCompany, hasHeldWrites, leaveForOpenCompany, openCompany, pageCompany, unfinished, type Company } from '@/lib/companyWriteClient'

const DID_NOT_CHANGE = 'The company didn’t change. Check your connection and try again.'
const NOT_CONFIRMED = 'We couldn’t confirm whether the company changed. We’ll check again when the connection is back.'
const NOT_YOURS = 'You can’t open that company any more.'
const SIGNED_OUT = 'You’re signed out, so the company can’t be changed. Sign in again.'

const CHECK_EVERY_MS = 5000

/**
 * Changing company, for the header and the Field app's Me page. This page belongs to the company it was opened for, so
 * the other company gets a new page (`leaveForOpenCompany`). If something was typed or is still being saved, the person
 * is warned before anything changes.
 *
 * The open company is a cookie that arrives with the answer, so an answer cut partway can change it unnoticed. So after
 * every change the server is asked which company is open before the page says anything. A save in between is refused
 * (CompanyGuardDialog).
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
  const [warning, setWarning] = useState<{ wanted: string; typed: boolean; saving: boolean } | null>(null)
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

  /**
   * Asks the server and acts on it. `answered`: the change was answered in full, so the person knows what is coming.
   * `cut`: they were told that a save would be cut off.
   */
  const settle = useCallback(
    async (wanted: string, { answered = false, cut = false, refused = false } = {}) => {
      const mine = attempt.current
      const open = await openCompany()

      if (mine !== attempt.current) return

      const unknown = () => {
        setAsking({ wanted, missed: true })
        if (!holdPage) latest.current.say(NOT_CONFIRMED)
      }

      if (open === 'unreachable') return unknown()

      setAsking(null)
      latest.current.say('')

      if (open === 'signed out') return latest.current.say(SIGNED_OUT)

      if (open.id === pageCompany()?.id) {
        if (open.id !== wanted) return latest.current.say(refused ? NOT_YOURS : DID_NOT_CHANGE)
        announceCompany(wanted)

        // In case it was drawn for the other one in the meantime.
        return router.refresh()
      }

      if (!answered) return setChanged(open)

      // Refused after the warning, so the person doesn't know about it. CompanyGuardDialog is asking.
      if (hasHeldWrites() && !cut) return
      if (!(await leaveForOpenCompany())) return unknown()

      // Covers the page until the new one is there.
      await new Promise(() => {})
    },
    [router, holdPage]
  )

  const start = (organizationId: string, cut = false) => {
    attempt.current++
    setAsking(null)
    setChanged(null)
    setWarning(null)
    say('')

    startTransition(async () => {
      const result = await changeCompany(organizationId)

      if (result === 'unreachable') setAsking({ wanted: organizationId, missed: false })
      await settle(organizationId, { answered: result === 'open', cut, refused: result === 'refused' })
    })
  }

  const change = (organizationId: string) => {
    const { typed, saving } = unfinished()

    if (organizationId !== pageCompany()?.id && (typed || saving)) setWarning({ wanted: organizationId, typed, saving })
    else start(organizationId)
  }

  const goToOpen = (company: Company) => {
    setChanged(null)
    startTransition(() => settle(company.id || '', { answered: true, cut: true }))
  }

  // The browser's "online" event doesn't come for every lost connection, so it also asks now and then.
  const missed = asking?.missed ? asking.wanted : null

  useEffect(() => {
    if (missed === null) return

    let busy = false

    const check = async () => {
      if (busy) return
      busy = true
      await settle(missed)
      busy = false
    }

    const timer = setInterval(check, CHECK_EVERY_MS)

    window.addEventListener('online', check)

    return () => {
      clearInterval(timer)
      window.removeEventListener('online', check)
    }
  }, [missed, settle])

  const nameOf = (id?: string | null) => organizations.find(organization => organization.id === id)?.name
  const pageId = ready ? pageCompany()?.id || activeId : activeId
  const pageName = nameOf(pageId) || 'the company before'
  const name = changed?.name || 'Another company'
  const wantedName = nameOf(warning?.wanted) || 'the other company'

  const dialog = warning ? (
    <AlertDialog open>
      <AlertDialogContent data-company-warning>
        <AlertDialogHeader>
          <AlertDialogTitle>Change to {wantedName}?</AlertDialogTitle>
          <AlertDialogDescription>
            {warning.saving
              ? `Something from this page is still being saved in ${pageName}. If you change now, what has already gone through stays in ${pageName} and the rest won’t be saved. Check it there afterwards. `
              : ''}
            {warning.typed ? 'Anything you typed or chose here and haven’t saved will be lost.' : ''}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel onClick={() => setWarning(null)}>Stay in {pageName}</AlertDialogCancel>
          <AlertDialogAction onClick={() => start(warning.wanted, warning.saving)}>Change to {wantedName}</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  ) : changed ? (
    <CompanyChangedDialog
      open
      openName={name}
      backLabel={`Go back to ${pageName}`}
      onBack={nameOf(pageId) ? () => change(pageId) : undefined}
      onGo={() => goToOpen(changed)}
    >
      The connection dropped while the company was changing, but it did change. This page was opened for {pageName}. If you go to {name}, what you typed
      here may be lost.
    </CompanyChangedDialog>
  ) : asking && holdPage ? (
    <AlertDialog open>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Checking which company is open</AlertDialogTitle>
          <AlertDialogDescription>
            {asking.missed ? NOT_CONFIRMED : 'The connection dropped while the company was changing.'} You can’t save here until we know, so nothing goes to
            the wrong company. What you typed is still on the page.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          {/* A cancel button, because that is what the dialog moves the focus to. Without it the page can still be reached by keyboard. */}
          <AlertDialogCancel onClick={() => void settle(asking.wanted)}>Check now</AlertDialogCancel>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  ) : pending && !asking ? (
    <AlertDialog open>
      <AlertDialogContent data-company-changing>
        <AlertDialogHeader>
          <AlertDialogTitle>Changing company…</AlertDialogTitle>
          <AlertDialogDescription>This page can’t be used until the other company has opened.</AlertDialogDescription>
        </AlertDialogHeader>
      </AlertDialogContent>
    </AlertDialog>
  ) : null

  return { ready, pending, change, dialog }
}
