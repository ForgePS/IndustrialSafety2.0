'use client'

import { useEffect, useState } from 'react'

import Link from 'next/link'

import { useConnected, useUnsent, useSavedVersion } from '@/components/field/offline/hooks'
import { NotOutYet } from '@/components/field/offline/SafetyNotice'
import { appPath } from '@/lib/appPath'
import { discard, flush, readSaved, refreshSaved, retry } from '@/lib/fieldOffline/client'
import { enteredLines, fixHref, isBlocked, OFFLINE_DOMAIN_KEYS, OFFLINE_DOMAINS, overrideConflicts, scopeKey, unsafeThing, type OfflineDomain, type OfflineScope, type QueueItem } from '@/lib/fieldOffline/rules'
import { localDraftKey } from '@/lib/forgeFieldFormsRules'
import { fieldReportDraftKey, fieldReportFixKey, localDateTime } from '@/lib/forgeFieldRules'

const KIND: Record<QueueItem['kind'], string> = {
  'form.submit': 'Form',
  'inspection.answers': 'Inspection answers',
  'inspection.complete': 'Completed inspection',
  'observation.report': 'Report',
  photo: 'Photo',
  'dvir.submit': 'Vehicle inspection',
  'forklift.check': 'Forklift check',
  'supply.request': 'Supply request',
  'equipment.problem': 'Equipment problem'
}

const when = (time: number) => new Date(time).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
const ISO = /^\d{4}-\d\d-\d\dT[\d:.]+Z$/

/** Puts a refused form or report back into the draft its screen opens with. False when the person keeps the draft there. */
const backToDraft = (item: QueueItem) => {
  const { payload, organizationId, userId } = item

  if (item.kind === 'form.submit') {
    const submissionId = payload.newSubmissionId || payload.submissionId
    const key = localDraftKey({ organizationId, userId, templateId: payload.newSubmissionId ? payload.templateId : null, submissionId: payload.newSubmissionId ? null : submissionId })
    const existing = JSON.parse(window.localStorage.getItem(key) || 'null')

    if (existing && existing.submissionId !== submissionId && !window.confirm('You have started this form again on this phone. Replace those answers with the ones that were not accepted?')) return false
    window.localStorage.setItem(key, JSON.stringify({ v: 1, submissionId, answers: payload.answers, locationId: payload.locationId, divisionId: payload.divisionId, savedAt: new Date().toISOString() }))

    return true
  }

  const key = fieldReportDraftKey(organizationId, userId, payload.slug)

  if (window.localStorage.getItem(key) && window.localStorage.getItem(fieldReportFixKey(key)) !== item.group && !window.confirm('You have started another report like this on this phone. Replace it with the one that was not accepted?')) return false

  const values = Object.fromEntries(Object.entries(payload.values).map(([name, value]) => [name, typeof value === 'string' && ISO.test(value) ? localDateTime(new Date(value)) : value]))

  window.localStorage.setItem(key, JSON.stringify(values))
  window.localStorage.setItem(fieldReportFixKey(key), item.group)

  return true
}

const button = 'min-h-11 rounded-lg border px-3 text-sm font-semibold disabled:opacity-60'

const Item = ({ item, all, current }: { item: QueueItem; all: QueueItem[]; current: boolean }) => {
  const [busy, setBusy] = useState(false)
  const rejected = item.state === 'rejected'
  const conflicts = item.detail?.conflicts?.length ? item.detail.conflicts : null
  const problems = [...(item.detail?.fieldErrors || []).map((entry: { message: string }) => entry.message), ...Object.values(item.detail?.itemErrors || {}), ...Object.values(item.detail?.errors || {})].filter((text, index, list) => text !== item.error && list.indexOf(text) === index) as string[]

  const unsafe = unsafeThing(item)
  const entered = enteredLines(item)
  const opens = fixHref(item)

  const act = async (run: () => Promise<unknown>) => {
    setBusy(true)

    try {
      await run()
    } finally {
      setBusy(false)
    }
  }

  const fix = () => {
    try {
      if (opens) return window.location.assign(appPath(opens))

      const screen = item.href || '/field'

      if (backToDraft(item)) window.location.assign(appPath(screen))
    } catch {
      window.alert('This phone’s storage is full, so the answers can’t be opened. Try again after sending what is waiting.')
    }
  }

  return (
    <li className={'bg-backgroundPaper flex flex-col gap-2 rounded-lg border p-4 ' + (rejected ? 'border-red-600' : 'border-divider')} data-unsent={item.kind} data-state={item.state}>
      <div>
        <p className='text-textPrimary font-bold'>{item.label}</p>
        <p className='text-textSecondary text-sm'>
          {KIND[item.kind]} · {when(item.createdAt)}
          {!current && item.organizationName ? ` · ${item.organizationName}` : ''}
        </p>
      </div>

      {unsafe ? <NotOutYet state={rejected ? 'rejected' : 'waiting'} what={unsafe} /> : null}
      {entered.length ? (
        <ul className='text-textPrimary list-disc ps-5 text-sm' data-testid='field-unsent-entered'>
          {entered.map((line, index) => (
            <li key={index} className='break-words'>
              {line}
            </li>
          ))}
        </ul>
      ) : null}

      {rejected ? (
        <div role='alert' className='text-sm font-semibold text-red-700'>
          <p>Not accepted: {item.error}</p>
          {problems.length ? (
            <ul className='mt-1 list-disc ps-5 font-normal'>
              {problems.map(text => (
                <li key={text}>{text}</li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : (
        <p className='text-textSecondary text-sm'>
          {!current ? `Sent when you open ${item.organizationName || 'that company'} again.` : isBlocked(item, all) ? 'Waiting for the refused item before it.' : item.attempts ? 'Sent, but no answer came back. It is sent again, and counted once.' : 'Waiting to send.'}
        </p>
      )}

      {rejected && current ? (
        <div className='flex flex-wrap gap-2'>
          {opens || item.kind === 'form.submit' || item.kind === 'observation.report' ? (
            <button type='button' className={button + ' bg-primary border-transparent text-white'} disabled={busy} onClick={fix} data-testid='field-unsent-fix'>
              Open and fix
            </button>
          ) : null}
          {conflicts ? (
            <button
              type='button'
              className={button + ' bg-primary border-transparent text-white'}
              disabled={busy}
              onClick={() => void act(() => retry(item.scope, item.id, payload => ({ ...payload, answers: overrideConflicts(payload.answers, conflicts) })))}
              data-testid='field-unsent-override'
            >
              Use my answers
            </button>
          ) : null}
          {item.kind.startsWith('inspection') && item.href ? (
            <Link href={item.href} className={button + ' border-divider text-textPrimary inline-flex items-center'}>
              Open the inspection
            </Link>
          ) : null}
          {conflicts ? null : (
            <button type='button' className={button + ' border-divider text-textPrimary'} disabled={busy} onClick={() => void act(() => retry(item.scope, item.id))}>
              Try again
            </button>
          )}
          <button
            type='button'
            className={button + ' border-red-600 text-red-700'}
            disabled={busy}
            onClick={() => {
              if (window.confirm(`Delete “${item.label}” from this phone? It has not been sent, and it can’t be brought back.${unsafe ? ` The ${unsafe} is not out of service because of this. Tell your supervisor what you found first.` : ''}`)) void act(() => discard(item.scope, entry => entry.id === item.id))
            }}
            data-testid='field-unsent-discard'
          >
            Delete
          </button>
        </div>
      ) : null}
    </li>
  )
}

const count = (domain: OfflineDomain, data: any): number | null => (domain === 'reports' ? null : (data.forms || data.inspections || data.procedures || data.chemicals || data.vehicles || data.trucks || data.rooms || data.equipment || []).length)

const SavedCopies = ({ person }: { person: OfflineScope }) => {
  const connected = useConnected()
  const [rows, setRows] = useState<Array<{ domain: OfflineDomain; savedAt: number; count: number | null; omitted: number }>>()
  const [state, setState] = useState<'idle' | 'busy' | 'failed'>('idle')
  const { organizationId, userId } = person
  const version = useSavedVersion()

  useEffect(() => {
    let gone = false

    void Promise.all(OFFLINE_DOMAIN_KEYS.map(async domain => ({ domain, saved: await readSaved({ organizationId, userId }, domain) })))
      .then(list => list.flatMap(({ domain, saved }) => (saved ? [{ domain, savedAt: saved.savedAt, count: count(domain, saved.data), omitted: (saved.data as any).omitted || 0 }] : [])))
      .catch(() => [])
      .then(found => {
        if (!gone) setRows(found)
      })

    return () => {
      gone = true
    }
  }, [organizationId, userId, version])

  const update = async () => {
    setState('busy')
    setState((await refreshSaved(person).catch(() => false)) ? 'idle' : 'failed')
  }

  return (
    <section className='flex flex-col gap-3' data-testid='field-saved-copies'>
      <h2 className='text-textPrimary text-lg font-bold'>Saved on this phone</h2>
      <p className='text-textSecondary text-sm'>These open without a connection. They are updated when you use the app online, and removed when you sign out.</p>
      {rows?.length ? (
        <ul className='bg-backgroundPaper divide-divider border-divider divide-y overflow-hidden rounded-lg border'>
          {rows.map(row => (
            <li key={row.domain} className='flex flex-wrap items-center justify-between gap-x-3 px-4 py-3 text-sm' data-saved={row.domain}>
              <span className='text-textPrimary font-semibold'>
                {OFFLINE_DOMAINS[row.domain].label}
                {row.count === null ? '' : ` (${row.count})`}
              </span>
              <span className='text-textSecondary'>{when(row.savedAt)}</span>
              {row.omitted ? <span className='text-textSecondary w-full text-xs'>{row.omitted} more don’t fit here and need a connection.</span> : null}
            </li>
          ))}
        </ul>
      ) : rows ? (
        <p className='text-textSecondary text-sm'>Nothing is saved yet.</p>
      ) : null}
      {state === 'failed' ? (
        <p role='alert' className='text-sm font-semibold text-red-700'>
          The copies could not be updated. Check your connection and try again.
        </p>
      ) : null}
      <button type='button' className='border-divider text-textPrimary min-h-12 rounded-lg border font-semibold disabled:opacity-60' disabled={!connected || state === 'busy'} onClick={() => void update()} data-testid='field-saved-update'>
        {state === 'busy' ? 'Updating…' : connected ? 'Update now' : 'Update when you’re online'}
      </button>
    </section>
  )
}

/** Field slice F7a: everything of this person's that is still on this phone, why, and what they can do about it. */
const UnsentList = ({ person }: { person: OfflineScope }) => {
  const items = useUnsent(person.userId)
  const connected = useConnected()
  const [busy, setBusy] = useState(false)
  const scope = scopeKey(person)

  return (
    <div className='flex flex-col gap-6'>
      <section className='flex flex-col gap-3' data-testid='field-unsent' data-count={items?.length}>
        {items?.length ? (
          <>
            <ul className='flex flex-col gap-3'>
              {items.map(item => (
                <Item key={item.seq} item={item} all={items} current={item.scope === scope} />
              ))}
            </ul>
            <button
              type='button'
              className='bg-primary min-h-12 rounded-lg px-4 font-bold text-white disabled:opacity-60'
              disabled={!connected || busy}
              onClick={() => {
                setBusy(true)
                void flush(scope).finally(() => setBusy(false))
              }}
            >
              {busy ? 'Sending…' : connected ? 'Send now' : 'Sent when you’re back online'}
            </button>
          </>
        ) : items ? (
          <p className='bg-backgroundPaper border-divider text-textSecondary rounded-lg border p-4 text-sm'>Everything has been sent.</p>
        ) : null}
      </section>
      <SavedCopies person={person} />
    </div>
  )
}

export default UnsentList
