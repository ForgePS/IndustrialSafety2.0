'use client'

import { useState, useTransition } from 'react'

import { useRouter } from 'next/navigation'
import { Button } from '@repo/ui/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@repo/ui/components/ui/card'
import { Input } from '@repo/ui/components/ui/input'
import { Textarea } from '@repo/ui/components/ui/textarea'
import { toast } from '@repo/ui/utils/toast'

import { BRIEFING_VERIFICATION_ITEMS } from '@/lib/forgeJsaWorkflowRules'
import { callJsaApi } from './jsaApi'

type Option = { id: string; label: string }

export const CreateBriefingForm = ({ jsas, personnel, assets }: { jsas: Option[]; personnel: Option[]; assets: Option[] }) => {
  const router = useRouter()
  const [pending, start] = useTransition()
  const [v, setV] = useState({ jsaId: '', workLocation: '', scheduledAt: '', equipmentId: '', leadPersonnelId: '', participantPersonnelIds: [] as string[] })

  
return (
    <div className='grid gap-2 md:grid-cols-2'>
      <select className='h-9 rounded-md border px-2 text-sm' value={v.jsaId} onChange={e => setV(p => ({ ...p, jsaId: e.target.value }))}>
        <option value=''>Active JSA...</option>
        {jsas.map(j => (
          <option key={j.id} value={j.id}>
            {j.label}
          </option>
        ))}
      </select>
      <Input placeholder='Work location' value={v.workLocation} onChange={e => setV(p => ({ ...p, workLocation: e.target.value }))} />
      <Input type='datetime-local' value={v.scheduledAt} onChange={e => setV(p => ({ ...p, scheduledAt: e.target.value }))} />
      <select className='h-9 rounded-md border px-2 text-sm' value={v.equipmentId} onChange={e => setV(p => ({ ...p, equipmentId: e.target.value }))}>
        <option value=''>Equipment (optional)</option>
        {assets.map(a => (
          <option key={a.id} value={a.id}>
            {a.label}
          </option>
        ))}
      </select>
      <select className='h-9 rounded-md border px-2 text-sm' value={v.leadPersonnelId} onChange={e => setV(p => ({ ...p, leadPersonnelId: e.target.value }))}>
        <option value=''>Briefing leader...</option>
        {personnel.map(p => (
          <option key={p.id} value={p.id}>
            {p.label}
          </option>
        ))}
      </select>
      <select
        multiple
        className='h-32 rounded-md border p-2 text-sm md:row-span-2'
        value={v.participantPersonnelIds}
        onChange={e => setV(p => ({ ...p, participantPersonnelIds: Array.from(e.target.selectedOptions).map(o => o.value) }))}
        aria-label='Crew'
      >
        {personnel.map(p => (
          <option key={p.id} value={p.id}>
            {p.label}
          </option>
        ))}
      </select>
      <Button
        className='self-start'
        disabled={pending || !v.jsaId}
        onClick={() =>
          start(async () => {
            const result = await callJsaApi('/api/jsa/briefings', 'POST', {
              ...v,
              scheduledAt: v.scheduledAt ? new Date(v.scheduledAt).toISOString() : null,
              equipmentId: v.equipmentId || null,
              leadPersonnelId: v.leadPersonnelId || null
            })

            if (!result.ok) return void toast('error', result.error)
            router.push('/jsas/briefings/' + result.data.executionId)
          })
        }
      >
        Plan briefing
      </Button>
    </div>
  )
}

export const BriefingPanel = ({ briefing, permitLabels, canExecute, canReview, currentUserId }: { briefing: any; permitLabels: Record<string, string>; canExecute: boolean; canReview: boolean; currentUserId: string }) => {
  const router = useRouter()
  const [pending, start] = useTransition()
  const e = briefing.execution
  const open = !['completed', 'canceled'].includes(e.status)
  const editable = canExecute && open && e.status !== 'active'
  const [checks, setChecks] = useState<Record<string, boolean>>(e.verification_checklist || {})

  const [permits, setPermits] = useState<Record<string, { verified: boolean; permit_reference: string }>>(
    Object.fromEntries(briefing.permits.map((p: any) => {
      const v = (e.permit_verification || []).find((x: any) => x.permit_type_key === p.permit_type_key)

      
return [p.permit_type_key, { verified: Boolean(v?.verified), permit_reference: v?.permit_reference || '' }]
    }))
  )

  const [hazards, setHazards] = useState<string>(e.additional_hazards || '')
  const [controls, setControls] = useState<string>(e.additional_controls || '')
  const [names, setNames] = useState<Record<string, string>>({})
  const [reviewNotes, setReviewNotes] = useState<Record<string, string>>({})
  const [notes, setNotes] = useState('')
  const base = '/api/jsa/briefings/' + e.id

  const call = (path: string, method: 'POST' | 'PATCH', body: unknown, ok: string) =>
    start(async () => {
      const result = await callJsaApi(path, method, body)

      if (!result.ok) return void toast('error', result.error)
      toast('success', ok)
      router.refresh()
    })

  return (
    <div className='flex flex-col gap-3'>
      <Card>
        <CardHeader>
          <CardTitle>Pre-job verification</CardTitle>
          <CardDescription>Confirm each item at the work location before work is authorized.</CardDescription>
        </CardHeader>
        <CardContent className='flex flex-col gap-2'>
          {BRIEFING_VERIFICATION_ITEMS.map(item => (
            <label key={item.key} className='flex items-start gap-3 text-base'>
              <input type='checkbox' className='mt-1 h-6 w-6' disabled={!editable} checked={Boolean(checks[item.key])} onChange={ev => setChecks(p => ({ ...p, [item.key]: ev.target.checked }))} />
              {item.label}
            </label>
          ))}
          {briefing.permits.filter((p: any) => p.required).length ? <p className='mt-2 font-medium'>Permits</p> : null}
          {briefing.permits
            .filter((p: any) => p.required)
            .map((p: any) => (
              <div key={p.id} className='flex flex-col gap-2 sm:flex-row sm:items-center'>
                <label className='flex items-center gap-3'>
                  <input
                    type='checkbox'
                    className='h-6 w-6'
                    disabled={!editable}
                    checked={permits[p.permit_type_key]?.verified || false}
                    onChange={ev => setPermits(prev => ({ ...prev, [p.permit_type_key]: { ...prev[p.permit_type_key], verified: ev.target.checked } }))}
                  />
                  {permitLabels[p.permit_type_key] || p.permit_type_key} issued and verified
                </label>
                <Input
                  className='sm:max-w-xs'
                  placeholder='Permit number'
                  disabled={!editable}
                  value={permits[p.permit_type_key]?.permit_reference || ''}
                  onChange={ev => setPermits(prev => ({ ...prev, [p.permit_type_key]: { ...prev[p.permit_type_key], permit_reference: ev.target.value } }))}
                />
              </div>
            ))}
          <Textarea rows={2} disabled={!editable} placeholder='Additional hazards at the site today (reported hazards block work until reassessed)' value={hazards} onChange={ev => setHazards(ev.target.value)} />
          <Textarea rows={2} disabled={!editable} placeholder='Additional controls' value={controls} onChange={ev => setControls(ev.target.value)} />
          {editable ? (
            <Button
              className='self-start'
              disabled={pending}
              onClick={() =>
                call(
                  base,
                  'PATCH',
                  {
                    verification: checks,
                    permits: Object.entries(permits).map(([permit_type_key, v]) => ({ permit_type_key, ...v })),
                    additionalHazards: hazards,
                    additionalControls: controls
                  },
                  'Verification saved.'
                )
              }
            >
              Save verification
            </Button>
          ) : null}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Crew acknowledgment</CardTitle>
          <CardDescription>Each crew member signs that they attended the briefing. This does not replace required training or permits.</CardDescription>
        </CardHeader>
        <CardContent className='flex flex-col gap-2'>
          {briefing.participants.map((p: any) => {
            const name = [p.forge_personnel?.first_name, p.forge_personnel?.last_name].filter(Boolean).join(' ')
            const self = p.user_id === currentUserId

            
return (
              <div key={p.id} className='flex flex-col gap-2 border-b pb-2 sm:flex-row sm:items-center'>
                <span className='min-w-48 font-medium'>
                  {name} <span className='text-xs text-slate-500'>({p.role})</span>
                </span>
                {p.acknowledged_at ? (
                  <span className='text-sm text-emerald-700'>
                    Signed {p.signature_name ? 'as ' + p.signature_name + ' ' : ''}at {new Date(p.acknowledged_at).toLocaleTimeString()}
                  </span>
                ) : open && (self || canExecute) ? (
                  <>
                    <Input className='sm:max-w-xs' placeholder='Full name to sign' value={names[p.id] || ''} onChange={ev => setNames(prev => ({ ...prev, [p.id]: ev.target.value }))} />
                    <Button
                      size='sm'
                      disabled={pending || (names[p.id] || '').trim().length < 2}
                      onClick={() => call(base + '/acknowledge', 'POST', { participantId: p.id, signatureName: names[p.id], inPerson: !self }, 'Acknowledged.')}
                    >
                      {self ? 'Sign' : 'Record in-person signature'}
                    </Button>
                  </>
                ) : (
                  <span className='text-sm text-amber-700'>Not signed</span>
                )}
              </div>
            )
          })}
        </CardContent>
      </Card>

      {briefing.fieldReports.length ? (
        <Card>
          <CardHeader>
            <CardTitle>Additional hazards reported</CardTitle>
          </CardHeader>
          <CardContent className='flex flex-col gap-2 text-sm'>
            {briefing.fieldReports.map((r: any) => (
              <div key={r.id} className='border-b pb-2'>
                <p>
                  <span className={r.status === 'open' ? 'font-semibold text-red-700' : 'text-slate-600'}>{r.status.replace(/_/g, ' ')}</span> · {r.description}
                </p>
                {r.suggested_control ? <p className='text-slate-600'>Suggested control: {r.suggested_control}</p> : null}
                {r.review_notes ? <p className='text-slate-600'>Review: {r.review_notes}</p> : null}
                {r.status === 'open' && canReview ? (
                  <div className='mt-1 flex flex-col gap-2 sm:flex-row'>
                    <Input placeholder='Assessment and controls applied' value={reviewNotes[r.id] || ''} onChange={ev => setReviewNotes(prev => ({ ...prev, [r.id]: ev.target.value }))} />
                    {!r.invalidates_jsa ? (
                      <Button size='sm' disabled={pending} onClick={() => call(base + '/hazards', 'POST', { reportId: r.id, status: 'addressed', notes: reviewNotes[r.id] }, 'Hazard addressed.')}>
                        Addressed
                      </Button>
                    ) : null}
                    <Button size='sm' variant='outline' disabled={pending} onClick={() => call(base + '/hazards', 'POST', { reportId: r.id, status: 'requires_revision', notes: reviewNotes[r.id] }, 'Sent for JSA revision.')}>
                      Needs JSA revision
                    </Button>
                    <Button size='sm' variant='ghost' disabled={pending} onClick={() => call(base + '/hazards', 'POST', { reportId: r.id, status: 'dismissed', notes: reviewNotes[r.id] }, 'Dismissed.')}>
                      Dismiss
                    </Button>
                  </div>
                ) : null}
              </div>
            ))}
          </CardContent>
        </Card>
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle>Authorization</CardTitle>
          <CardDescription>
            {e.authorization_status === 'authorized' ? 'Work is authorized.' : briefing.blockers.length ? 'Work cannot be authorized yet:' : 'Ready to authorize.'}
          </CardDescription>
        </CardHeader>
        <CardContent className='flex flex-col gap-2'>
          {e.authorization_status !== 'authorized' ? (
            <ul className='list-disc pl-5 text-sm text-red-700'>
              {briefing.blockers.map((b: string) => (
                <li key={b}>{b}</li>
              ))}
            </ul>
          ) : null}
          {canExecute && open ? (
            <div className='flex flex-wrap gap-2'>
              {['planned', 'stopped'].includes(e.status) ? (
                <Button size='lg' disabled={pending} onClick={() => call(base, 'POST', { to: 'briefing' }, 'Briefing started.')}>
                  Start briefing
                </Button>
              ) : null}
              {e.status === 'briefing' && e.authorization_status !== 'authorized' ? (
                <Button size='lg' disabled={pending || briefing.blockers.length > 0} onClick={() => call(base + '/authorize', 'POST', {}, 'Work authorized.')}>
                  Authorize work
                </Button>
              ) : null}
              {e.status === 'briefing' && e.authorization_status === 'authorized' ? (
                <Button size='lg' disabled={pending} onClick={() => call(base, 'POST', { to: 'active' }, 'Work started.')}>
                  Start work
                </Button>
              ) : null}
              {e.status === 'active' ? (
                <div className='flex w-full flex-col gap-2 sm:flex-row'>
                  <Input placeholder='Close-out notes' value={notes} onChange={ev => setNotes(ev.target.value)} />
                  <Button size='lg' disabled={pending} onClick={() => call(base + '/complete', 'POST', { notes }, 'Work completed.')}>
                    Complete work
                  </Button>
                </div>
              ) : null}
            </div>
          ) : null}
        </CardContent>
      </Card>
    </div>
  )
}
