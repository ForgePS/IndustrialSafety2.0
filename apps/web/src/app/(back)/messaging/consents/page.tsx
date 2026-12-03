import type { Metadata } from 'next'
import Link from 'next/link'
import { Button } from '@repo/ui/components/ui/button'

import { count } from '@/components/messaging/format'
import MsgTabs from '@/components/messaging/MsgTabs'
import { msgPage } from '@/lib/forgeMessagingAccess'
import type { SmsPurpose } from '@/lib/forgeMessagingRules'
import { maskPhone, SMS_CONSENTS, SMS_REASON_LABELS } from '@/lib/forgeMessagingRules'
import { consentPeople, locationNameMap } from '@/lib/forgeMessagingServer'

export const metadata: Metadata = { title: 'Text message consents' }

const PER_PAGE = 50
const PURPOSES = Object.keys(SMS_CONSENTS) as SmsPurpose[]
const field = 'bg-background w-full rounded-md border px-3 py-2 text-sm'

/** Port slice 26: every employee's text message consents (messaging.manage). All in one query, with numbers masked. */
const ConsentsPage = async ({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) => {
  const [who, params] = await Promise.all([msgPage('manage'), searchParams])
  const value = (key: string) => (typeof params[key] === 'string' ? (params[key] as string).trim().slice(0, 100) : '')
  const filters = { q: value('q'), location: value('location'), purpose: value('purpose'), status: value('status'), people: value('people') }
  const [people, locations] = await Promise.all([consentPeople(who.organizationId), locationNameMap(who.organizationId)])
  const purposes = PURPOSES.filter(purpose => !filters.purpose || purpose === filters.purpose)
  const query = filters.q.toLowerCase()

  const matches = people.filter(person => {
    if (filters.people !== 'all' && !person.active) return false
    if (filters.location && person.location_id !== filters.location) return false
    if (query && !`${person.name} ${person.employee_number || ''} ${person.job_title || ''}`.toLowerCase().includes(query)) return false

    return !filters.status || purposes.some(purpose => (filters.status === 'on' ? person.purposes[purpose].reason === null : person.purposes[purpose].reason === filters.status))
  })

  const pages = Math.max(1, Math.ceil(matches.length / PER_PAGE))
  const page = Math.min(Math.max(1, Math.trunc(Number(value('page'))) || 1), pages)
  const link = (to: number) => '/messaging/consents?' + new URLSearchParams(Object.entries({ ...filters, page: String(to) }).filter(([, item]) => item)).toString()

  return (
    <div className='flex min-w-0 flex-col gap-6'>
      <div>
        <h1 className='text-textPrimary text-3xl font-bold'>Text message consents</h1>
        <p className='text-textSecondary mt-2'>Who has agreed to texts. People can sign for themselves in their preferences, or you can record a signed paper form.</p>
      </div>
      <MsgTabs active='consents' rights={who.rights} />
      <form className='grid items-end gap-3 sm:grid-cols-2 lg:grid-cols-3'>
        <label className='flex flex-col gap-1 text-sm font-medium'>
          Search
          <input type='search' name='q' placeholder='Name, number or job title' defaultValue={filters.q} className={field} />
        </label>
        <label className='flex flex-col gap-1 text-sm font-medium'>
          Location
          <select name='location' defaultValue={filters.location} className={field}>
            <option value=''>All locations</option>
            {[...locations].map(([id, name]) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </select>
        </label>
        <label className='flex flex-col gap-1 text-sm font-medium'>
          Kind of text
          <select name='purpose' defaultValue={filters.purpose} className={field}>
            <option value=''>Either</option>
            {PURPOSES.map(purpose => (
              <option key={purpose} value={purpose}>
                {SMS_CONSENTS[purpose].label}
              </option>
            ))}
          </select>
        </label>
        <label className='flex flex-col gap-1 text-sm font-medium'>
          Status
          <select name='status' defaultValue={filters.status} className={field}>
            <option value=''>Any status</option>
            <option value='on'>Can be texted</option>
            {Object.entries(SMS_REASON_LABELS).map(([reason, label]) => (
              <option key={reason} value={reason}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <label className='flex flex-col gap-1 text-sm font-medium'>
          People
          <select name='people' defaultValue={filters.people} className={field}>
            <option value=''>Active employees</option>
            <option value='all'>Everyone</option>
          </select>
        </label>
        <div>
          <Button type='submit' variant='outline'>
            Filter
          </Button>
        </div>
      </form>
      <p className='text-textSecondary text-sm'>{count(matches.length, 'employee')}</p>
      {matches.length ? (
        <ul className='divide-y rounded-md border' data-consent-people={matches.length}>
          {matches.slice((page - 1) * PER_PAGE, page * PER_PAGE).map(person => (
            <li key={person.id}>
              <Link href={'/messaging/consents/' + person.id} prefetch={false} className='hover:bg-muted/50 flex flex-wrap items-start justify-between gap-3 p-3' data-consent-person={person.name}>
                <div className='min-w-0'>
                  <div className='font-medium break-words'>{person.name}</div>
                  <div className='text-textSecondary text-xs'>
                    {[person.job_title, person.location_id && locations.get(person.location_id), maskPhone(person.last4), person.active ? '' : 'Not active'].filter(Boolean).join(' · ')}
                  </div>
                </div>
                <div className='text-xs'>
                  {PURPOSES.map(purpose => {
                    const { reason } = person.purposes[purpose]

                    return (
                      <div key={purpose} data-consent-state={purpose} data-consent-on={reason === null}>
                        {SMS_CONSENTS[purpose].label}: <strong>{reason === null ? 'On' : SMS_REASON_LABELS[reason] || 'Off'}</strong>
                      </div>
                    )
                  })}
                </div>
              </Link>
            </li>
          ))}
        </ul>
      ) : (
        <p className='text-textSecondary text-sm'>No employees match.</p>
      )}
      {pages > 1 ? (
        <div className='flex items-center gap-3 text-sm'>
          {page > 1 ? <Link href={link(page - 1)}>Previous</Link> : null}
          <span>
            Page {page} of {pages}
          </span>
          {page < pages ? <Link href={link(page + 1)}>Next</Link> : null}
        </div>
      ) : null}
    </div>
  )
}

export default ConsentsPage
