'use client'

import { useEffect } from 'react'

import { announceCompany, companyDrawn, installCompanyHeader, pageCompany } from '@/lib/companyWriteClient'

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
 * The company write guard's mark on a page (docs/COMPANY_WRITE_GUARD.md): which company it is drawn for. The page keeps
 * the first one for the header every write carries. CompanyGuardDialog, in the root layout, asks when that isn't the
 * open one.
 */
const CompanyGuard = ({ id, name }: { id: string | null; name: string | null }) => {
  useEffect(() => {
    companyDrawn({ id, name })

    // Tells the other tabs. Redrawn for another company, this page is itself out of date.
    if (pageCompany()?.id === id) announceCompany(id || '')
  }, [id, name])

  return (
    <>
      <span hidden data-page-company={id || ''} data-page-company-name={name || ''} />
      <script dangerouslySetInnerHTML={{ __html: HOLD_EARLY_FORMS }} />
    </>
  )
}

export default CompanyGuard
