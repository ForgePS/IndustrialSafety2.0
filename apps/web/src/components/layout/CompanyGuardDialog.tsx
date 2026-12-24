'use client'

import { useCallback, useEffect, useState } from 'react'

import { usePathname, useRouter } from 'next/navigation'

import CompanyChangedDialog from '@/components/layout/CompanyChangedDialog'
import CompanyOpeningDialog from '@/components/layout/CompanyOpeningDialog'
import {
  COMPANY_CHANNEL,
  announceCompany,
  changeCompany,
  forgetTyped,
  leaveForOpenCompany,
  onOtherCompanyDrawn,
  onRefusedWrite,
  openCompany,
  pageBroughtBack,
  pageCompany,
  savedBefore,
  unfinished,
  type Company,
  type HeldWrite
} from '@/lib/companyWriteClient'

/**
 * Asks the person what to do when the page was opened for another company than the open one: the server refused a write,
 * another tab changed the company, or the page was redrawn for it. In the root layout, so that it is still there when
 * the page itself is replaced by "Page not found". Other tabs are a courtesy; the server's check is what protects.
 */
const CompanyGuardDialog = () => {
  const router = useRouter()
  const pathname = usePathname()
  const [held, setHeld] = useState<HeldWrite[]>([])
  const [elsewhere, setElsewhere] = useState<Company | null>(null)
  const [opening, setOpening] = useState(false)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState('')

  /** This page isn't for the open company. With nothing to lose it is replaced; otherwise the person is asked. */
  const outOfDate = useCallback(async (open: Company) => {
    const { typed, saving } = unfinished()

    if (typed || saving) return setElsewhere(open)
    setOpening(true)
    if (await leaveForOpenCompany()) return
    setOpening(false)
    setElsewhere(open)
  }, [])

  useEffect(forgetTyped, [pathname])
  useEffect(() => onRefusedWrite(write => setHeld(writes => [...writes, write])), [])
  useEffect(() => onOtherCompanyDrawn(open => void outOfDate(open)), [outOfDate])

  useEffect(() => {
    const broughtBack = async (event: PageTransitionEvent) => {
      if (!event.persisted) return
      if (pageBroughtBack()) return void leaveForOpenCompany()

      const page = pageCompany()
      const open = page && (await openCompany())

      if (open && typeof open === 'object' && open.id !== page.id) void outOfDate(open)
    }

    window.addEventListener('pageshow', broughtBack)

    return () => window.removeEventListener('pageshow', broughtBack)
  }, [outOfDate])

  useEffect(() => {
    if (typeof BroadcastChannel === 'undefined') return

    const channel = new BroadcastChannel(COMPANY_CHANNEL)

    channel.onmessage = async event => {
      const page = pageCompany()

      if (!page || event.data === (page.id || '')) return

      // The other tab may itself be out of date, so ask the server.
      const open = await openCompany()

      if (typeof open === 'object') setElsewhere(open.id === page.id ? null : open)
    }

    return () => channel.close()
  }, [])

  const write = held[held.length - 1]
  const page = write?.page || (elsewhere ? pageCompany() : null)
  const open = write?.open || elsewhere
  const pageName = page?.name || 'the company before'
  const openName = open?.name || 'Another company'

  const goBack = async () => {
    setBusy(true)
    setProblem('')

    const result = await changeCompany(page?.id || '')

    setBusy(false)

    if (result !== 'open') {
      return setProblem(result === 'refused' ? `You can’t open ${pageName} any more.` : 'That didn’t work. Check your connection and try again.')
    }

    // This page's company didn't change, so nothing else tells the other tabs.
    announceCompany(page?.id || '')
    setHeld([])
    setElsewhere(null)
    held.forEach(item => item.sendAgain())
    router.refresh()
  }

  const goToOpen = async () => {
    setBusy(true)
    setProblem('')
    if (await leaveForOpenCompany()) return
    setBusy(false)
    setProblem('That didn’t work. Check your connection and try again.')
  }

  const refused = savedBefore()
    ? `This was entered for ${pageName}, and this part has not been saved. Anything this page saved before it, such as the first of several files, is in ${pageName}. If you go to ${openName}, this part and what you typed here will be lost.`
    : `What you just saved was entered for ${pageName}, so it has not been saved anywhere yet. If you go to ${openName}, what you typed here will be lost.`

  if (opening && !write) return <CompanyOpeningDialog />

  return (
    <CompanyChangedDialog
      open={Boolean(open)}
      openName={openName}
      backLabel={write ? `Go back to ${pageName} and save` : `Go back to ${pageName}`}
      onBack={page?.id ? goBack : undefined}
      onGo={goToOpen}
      busy={busy}
    >
      {write
        ? refused
        : `The company was changed somewhere else, such as another tab. This page was opened for ${pageName}. If you go to ${openName}, what you typed here will be lost.`}
      {problem ? (
        <span role='alert' className='mt-2 block font-semibold text-red-600'>
          {problem}
        </span>
      ) : null}
    </CompanyChangedDialog>
  )
}

export default CompanyGuardDialog
