'use client'

import { useEffect, useState } from 'react'

import { usePathname, useRouter } from 'next/navigation'

import { INCIDENT_PRINT_FORMS, incidentPrintFormsParam, type IncidentPrintFormKey } from '@/lib/forgeIncidentPrintRules'

/** Ticks which recorded forms the printout carries; the choice lives in the URL, so the page prints what's ticked. */
const IncidentPrintFormChoice = ({
  recorded,
  chosen
}: {
  recorded: Record<IncidentPrintFormKey, boolean>
  chosen: Record<IncidentPrintFormKey, boolean>
}) => {
  const router = useRouter()
  const pathname = usePathname()

  // The box ticks at once; the printout below follows when the page comes back with the new choice.
  const [ticked, setTicked] = useState(chosen)

  useEffect(() => setTicked(chosen), [chosen])

  const available = INCIDENT_PRINT_FORMS.filter(({ key }) => recorded[key])

  if (!available.length) return null

  const toggle = (key: IncidentPrintFormKey, checked: boolean) => {
    const next = { ...ticked, [key]: checked }

    setTicked(next)
    const param = incidentPrintFormsParam(next, recorded)

    router.replace(param === null ? pathname : `${pathname}?forms=${encodeURIComponent(param)}`, { scroll: false })
  }

  return (
    <fieldset className='flex flex-wrap items-center gap-4' data-testid='incident-print-form-choice'>
      <legend className='sr-only'>Forms to print</legend>
      <span className='font-medium'>Forms to print:</span>
      {available.map(({ key, label }) => (
        <label key={key} className='flex items-center gap-2'>
          <input
            type='checkbox'
            checked={ticked[key]}
            onChange={event => toggle(key, event.target.checked)}
            data-testid={`incident-print-form-${key}`}
          />
          {label}
        </label>
      ))}
    </fieldset>
  )
}

export default IncidentPrintFormChoice
