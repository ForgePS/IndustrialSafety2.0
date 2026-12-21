'use client'

import { useState, useTransition } from 'react'

import { useRouter } from 'next/navigation'
import { Button } from '@repo/ui/components/ui/button'
import { Input } from '@repo/ui/components/ui/input'
import { Textarea } from '@repo/ui/components/ui/textarea'
import { toast } from '@repo/ui/utils/toast'

import { callJsaApi } from './jsaApi'

const useRun = () => {
  const router = useRouter()
  const [pending, start] = useTransition()

  const run = (path: string, body: unknown, ok: string, after?: () => void) =>
    start(async () => {
      const result = await callJsaApi(path, 'POST', body)

      if (!result.ok) return void toast('error', result.error)
      toast('success', ok)
      after?.()
      router.refresh()
    })

  
return { pending, run }
}

export const StopWorkForm = ({ jsas, locations }: { jsas: { id: string; label: string }[]; locations: { id: string; label: string }[] }) => {
  const { pending, run } = useRun()
  const [v, setV] = useState({ jsaId: '', locationId: '', description: '', immediateAction: '', requiresJsaRevision: false })

  
return (
    <div className='grid gap-2 md:grid-cols-2'>
      <select className='h-9 rounded-md border px-2 text-sm' value={v.jsaId} onChange={e => setV(p => ({ ...p, jsaId: e.target.value }))}>
        <option value=''>JSA in use (optional)</option>
        {jsas.map(j => (
          <option key={j.id} value={j.id}>
            {j.label}
          </option>
        ))}
      </select>
      <select className='h-9 rounded-md border px-2 text-sm' value={v.locationId} onChange={e => setV(p => ({ ...p, locationId: e.target.value }))}>
        <option value=''>Facility (optional)</option>
        {locations.map(l => (
          <option key={l.id} value={l.id}>
            {l.label}
          </option>
        ))}
      </select>
      <Textarea className='md:col-span-2' rows={3} placeholder='Why was work stopped?' value={v.description} onChange={e => setV(p => ({ ...p, description: e.target.value }))} />
      <Textarea className='md:col-span-2' rows={2} placeholder='Immediate action taken' value={v.immediateAction} onChange={e => setV(p => ({ ...p, immediateAction: e.target.value }))} />
      <label className='flex items-center gap-2 text-sm'>
        <input type='checkbox' checked={v.requiresJsaRevision} onChange={e => setV(p => ({ ...p, requiresJsaRevision: e.target.checked }))} />
        The JSA must be revised before restart
      </label>
      <Button
        variant='destructive'
        disabled={pending || !v.description.trim()}
        onClick={() =>
          run('/api/jsa/stop-work', { ...v, jsaId: v.jsaId || null, locationId: v.locationId || null }, 'Stop-work reported.', () =>
            setV({ jsaId: '', locationId: '', description: '', immediateAction: '', requiresJsaRevision: false })
          )
        }
      >
        Report stop-work
      </Button>
    </div>
  )
}

export const StopWorkResolve = ({ report, canResolve, canCreateCapa }: { report: any; canResolve: boolean; canCreateCapa: boolean }) => {
  const { pending, run } = useRun()
  const [resolution, setResolution] = useState('')
  const [capaTitle, setCapaTitle] = useState('')

  
return (
    <div className='flex flex-col gap-2'>
      {canResolve && report.status === 'open' ? (
        <div className='flex flex-col gap-2 sm:flex-row'>
          <Input placeholder='How the condition was corrected' value={resolution} onChange={e => setResolution(e.target.value)} />
          <Button size='sm' disabled={pending || !resolution.trim()} onClick={() => run('/api/jsa/stop-work/' + report.id + '/resolve', { action: 'resolve', resolution }, 'Resolved.')}>
            Resolve
          </Button>
        </div>
      ) : null}
      {canResolve && report.status === 'resolved' ? (
        <Button size='sm' disabled={pending} onClick={() => run('/api/jsa/stop-work/' + report.id + '/resolve', { action: 'authorize_restart' }, 'Restart authorized.')}>
          Authorize restart
        </Button>
      ) : null}
      {canCreateCapa && report.jsa_id ? (
        <div className='flex flex-col gap-2 sm:flex-row'>
          <Input placeholder='Corrective action' value={capaTitle} onChange={e => setCapaTitle(e.target.value)} />
          <Button
            size='sm'
            variant='outline'
            disabled={pending || !capaTitle.trim()}
            onClick={() => run('/api/jsa/corrective-actions', { jsaId: report.jsa_id, stopWorkReportId: report.id, title: capaTitle, description: report.description }, 'Corrective action created.', () => setCapaTitle(''))}
          >
            Create corrective action
          </Button>
        </div>
      ) : null}
    </div>
  )
}
