'use client'

import { useState, useTransition } from 'react'

import { useRouter } from 'next/navigation'
import { Button } from '@repo/ui/components/ui/button'
import { Input } from '@repo/ui/components/ui/input'
import { Label } from '@repo/ui/components/ui/label'
import { Textarea } from '@repo/ui/components/ui/textarea'
import { toast } from '@repo/ui/utils/toast'

import { callJsaApi } from './jsaApi'

const JsaSettingsForm = ({ settings }: { settings: any }) => {
  const router = useRouter()
  const [pending, start] = useTransition()
  const [v, setV] = useState({ ...settings, additional_approval_stages: settings.additional_approval_stages.join(', ') })

  
return (
    <div className='grid gap-3 md:grid-cols-2'>
      <label className='flex items-center gap-2 text-sm'>
        <input type='checkbox' checked={v.block_high_residual} onChange={e => setV((p: any) => ({ ...p, block_high_residual: e.target.checked, block_critical_residual: e.target.checked || p.block_critical_residual }))} />
        High residual risk blocks approval
      </label>
      <label className='flex items-center gap-2 text-sm'>
        <input type='checkbox' checked={v.block_critical_residual} disabled={v.block_high_residual} onChange={e => setV((p: any) => ({ ...p, block_critical_residual: e.target.checked }))} />
        Critical residual risk blocks approval
      </label>
      <div className='flex flex-col gap-1'>
        <Label>Default review frequency (days)</Label>
        <Input type='number' min={30} max={1825} value={v.default_review_frequency_days} onChange={e => setV((p: any) => ({ ...p, default_review_frequency_days: e.target.value }))} />
      </div>
      <div className='flex flex-col gap-1'>
        <Label>Review due-soon window (days)</Label>
        <Input type='number' min={1} max={180} value={v.review_due_soon_days} onChange={e => setV((p: any) => ({ ...p, review_due_soon_days: e.target.value }))} />
      </div>
      <div className='flex flex-col gap-1 md:col-span-2'>
        <Label>Additional approval stages (comma-separated keys, e.g. plant_manager, union_safety_rep)</Label>
        <Input value={v.additional_approval_stages} onChange={e => setV((p: any) => ({ ...p, additional_approval_stages: e.target.value }))} />
      </div>
      <div className='flex flex-col gap-1 md:col-span-2'>
        <Label>Employee acknowledgment statement</Label>
        <Textarea rows={4} value={v.acknowledgment_statement} onChange={e => setV((p: any) => ({ ...p, acknowledgment_statement: e.target.value }))} />
      </div>
      <Button
        className='self-start'
        disabled={pending}
        onClick={() =>
          start(async () => {
            const result = await callJsaApi('/api/jsa/settings', 'PUT', {
              ...v,
              default_review_frequency_days: Number(v.default_review_frequency_days),
              review_due_soon_days: Number(v.review_due_soon_days),
              additional_approval_stages: String(v.additional_approval_stages).split(',').map((s: string) => s.trim()).filter(Boolean)
            })

            if (!result.ok) return void toast('error', result.error)
            toast('success', 'Settings saved.')
            router.refresh()
          })
        }
      >
        Save settings
      </Button>
    </div>
  )
}

export default JsaSettingsForm
