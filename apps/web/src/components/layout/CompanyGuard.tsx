'use client'

import { useEffect, useRef, useState } from 'react'

import { useRouter } from 'next/navigation'

import CompanyChangedDialog from '@/components/layout/CompanyChangedDialog'
import { COMPANY_CHANNEL, announceCompany, installCompanyHeader, onRefusedWrite, openCompany, reopenCompany, type Company, type HeldWrite } from '@/lib/companyWriteClient'

if (typeof window !== 'undefined') installCompanyHeader()

/**
 * A form sent before React has taken it over goes to the server as a plain page load, without the header. This keeps it
 * until then and sends it again. It is inline so that it is there before the first form.
 */
const HOLD_EARLY_FORMS = `(function(){
var w=window;if(w.forgeEarlyForms)return;w.forgeEarlyForms=1
var ready=function(f){return Object.keys(f).some(function(k){return k.indexOf('__reactProps$')===0})}
w.addEventListener('submit',function(e){
var f=e.target,b=e.submitter
if(!f||String(f.method).toLowerCase()!=='post'||ready(f)||!document.querySelector('[data-page-company]'))return
e.preventDefault();e.stopImmediatePropagation()
if(f.forgeWaiting)return
f.forgeWaiting=1
var seen=0,t=setInterval(function(){
if(!f.isConnected)return clearInterval(t)
if(!ready(f)||++seen<3)return
clearInterval(t);f.forgeWaiting=0;f.requestSubmit(b&&b.isConnected?b:undefined)
},50)
},true)
})()`

/**
 * The company write guard on the page (docs/COMPANY_WRITE_GUARD.md): marks which company the page shows, for the header
 * every write carries, and asks the person what to do when the server refuses one. It also hears from other tabs that
 * the company was changed there. That is a courtesy; the server's check is what protects.
 */
const CompanyGuard = ({ id, name }: { id: string | null; name: string | null }) => {
  const router = useRouter()
  const [held, setHeld] = useState<HeldWrite[]>([])
  const [elsewhere, setElsewhere] = useState<Company | null>(null)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState('')
  const shown = useRef(id)

  useEffect(() => onRefusedWrite(write => setHeld(writes => [...writes, write])), [])

  useEffect(() => {
    shown.current = id
    setElsewhere(null)

    if (typeof BroadcastChannel === 'undefined') return

    const channel = new BroadcastChannel(COMPANY_CHANNEL)

    channel.postMessage(id)

    channel.onmessage = async event => {
      if (event.data === id) return

      // The other tab may itself be out of date, so ask the server.
      const open = await openCompany()

      if (typeof open === 'object' && shown.current === id) setElsewhere(open.id === id ? null : open)
    }

    return () => channel.close()
  }, [id])

  const write = held[held.length - 1]
  const page = write?.page || { id, name }
  const open = write?.open || elsewhere
  const pageName = page.name || 'the company before'
  const openName = open?.name || 'Another company'

  const goBack = async () => {
    setBusy(true)
    setProblem('')

    const result = await reopenCompany(page.id || '')

    setBusy(false)

    if (result !== 'open') {
      return setProblem(result === 'refused' ? `You can’t open ${pageName} any more.` : 'That didn’t work. Check your connection and try again.')
    }

    // This page's company didn't change, so nothing else tells the other tabs.
    announceCompany(page.id || '')
    setHeld([])
    setElsewhere(null)
    held.forEach(item => item.sendAgain())
    router.refresh()
  }

  const goToOpen = async () => {
    setBusy(true)
    setProblem('')

    // Without a connection this would leave the page for the browser's own error page.
    if ((await openCompany()) !== 'unreachable') return window.location.reload()
    setBusy(false)
    setProblem('That didn’t work. Check your connection and try again.')
  }

  return (
    <>
      <span hidden data-page-company={id || ''} data-page-company-name={name || ''} />
      <script dangerouslySetInnerHTML={{ __html: HOLD_EARLY_FORMS }} />
      <CompanyChangedDialog
        open={Boolean(open)}
        openName={openName}
        backLabel={write ? `Go back to ${pageName} and save` : `Go back to ${pageName}`}
        onBack={page.id ? goBack : undefined}
        onGo={goToOpen}
        busy={busy}
      >
        {write
          ? `What you just saved was entered for ${pageName}, so it has not been saved anywhere yet. If you go to ${openName}, what you typed here will be lost.`
          : `The company was changed somewhere else, such as another tab. This page still shows ${pageName}. If you go to ${openName}, what you typed here will be lost.`}
        {problem ? (
          <span role='alert' className='mt-2 block font-semibold text-red-600'>
            {problem}
          </span>
        ) : null}
      </CompanyChangedDialog>
    </>
  )
}

export default CompanyGuard
