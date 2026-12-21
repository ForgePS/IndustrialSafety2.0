'use client'

import { useState, useTransition } from 'react'

import { useRouter } from 'next/navigation'
import { Badge } from '@repo/ui/components/ui/badge'
import { Button } from '@repo/ui/components/ui/button'
import { toast } from '@repo/ui/utils/toast'

import { correctPrintSupply, deletePrintSupply, replacePrintSupply, savePrintSupply } from '@/app/(back)/printing/routing-actions'
import { COUNTED_TYPES, SUPPLY_LEVELS, SUPPLY_TYPES, supplyPercent } from '@/lib/forgePrintRoutingRules'

import { field } from './PrintingBits'

/** Port slice 32d: print supplies: how much is left, a new roll or ribbon, and who hears when it is low. */

type Supply = {
  id: string
  name: string
  supply_type: string
  sku: string | null
  unit: string
  starting_quantity: number
  estimated_remaining: number
  units_consumed: number
  warning_threshold: number
  critical_threshold: number
  alert_level: string
  alert_user_ids: string[]
  enabled: boolean
  all_printers: boolean
  printer_id: string | null
  last_replaced_at: string | null
  printerName: string | null
  mine: boolean
}

type Option = { id: string; name: string }

const LEVEL_CLASSES: Record<string, string> = {
  NONE: 'bg-success/20 text-success',
  LOW: 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-200',
  CRITICAL: 'bg-destructive/15 text-destructive',
  EMPTY: 'bg-destructive text-destructive-foreground'
}

const SupplyForm = ({ supply, printers, members, wholeCompany, onDone }: { supply: Supply | null; printers: Option[]; members: Option[]; wholeCompany: boolean; onDone: () => void }) => {
  const router = useRouter()
  const [pending, startTransition] = useTransition()

  const [form, setForm] = useState({
    name: supply?.name || '',
    supplyType: supply?.supply_type || 'LABELS',
    sku: supply?.sku || '',
    unit: supply?.unit || 'labels',
    printer: supply?.all_printers ? 'all' : supply?.printer_id || '',
    quantity: '',
    warningThreshold: String(supply?.warning_threshold ?? 50),
    criticalThreshold: String(supply?.critical_threshold ?? 15),
    alertUserIds: supply?.alert_user_ids || [],
    enabled: supply?.enabled ?? true
  })

  const set = (change: Partial<typeof form>) => setForm(current => ({ ...current, ...change }))

  const input = (key: 'name' | 'sku' | 'unit' | 'quantity' | 'warningThreshold' | 'criticalThreshold', label: string, extra: React.InputHTMLAttributes<HTMLInputElement> = {}) => (
    <label className='flex flex-col gap-1 text-sm'>
      {label}
      <input className={field} name={key} value={form[key]} onChange={event => set({ [key]: event.target.value })} {...extra} />
    </label>
  )

  return (
    <form
      className='grid gap-3 rounded-md border p-4 sm:grid-cols-3'
      data-supply-form
      onSubmit={event => {
        event.preventDefault()
        startTransition(async () => {
          const result = await savePrintSupply(supply?.id || null, form)

          if (result.error) return void toast('error', result.error)
          toast('success', result.message || 'Saved.')
          onDone()
          router.refresh()
        })
      }}
    >
      {input('name', 'Name', { required: true, maxLength: 200, placeholder: 'B-595 vinyl, 4 in' })}
      <label className='flex flex-col gap-1 text-sm'>
        Kind
        <select className={field} name='supplyType' value={form.supplyType} onChange={event => set({ supplyType: event.target.value })}>
          {Object.entries(SUPPLY_TYPES).map(([key, name]) => (
            <option key={key} value={key}>
              {name}
            </option>
          ))}
        </select>
      </label>
      <label className='flex flex-col gap-1 text-sm'>
        Used by
        <select className={field} name='printer' required value={form.printer} onChange={event => set({ printer: event.target.value })}>
          <option value=''>Choose a printer</option>
          {wholeCompany ? <option value='all'>All printers together</option> : null}
          {printers.map(printer => (
            <option key={printer.id} value={printer.id}>
              {printer.name}
            </option>
          ))}
        </select>
      </label>
      {supply ? null : input('quantity', 'How many it holds now', { type: 'number', min: 1, required: true })}
      {input('unit', 'Counted in', { maxLength: 64, required: true })}
      {input('sku', 'Part number', { maxLength: 120 })}
      {input('warningThreshold', 'Low at', { type: 'number', min: 0, required: true })}
      {input('criticalThreshold', 'Critically low at', { type: 'number', min: 0, required: true })}
      <label className='flex items-center gap-2 self-end pb-2 text-sm'>
        <input type='checkbox' checked={form.enabled} onChange={event => set({ enabled: event.target.checked })} />
        Count it
      </label>
      <fieldset className='sm:col-span-3'>
        <legend className='mb-1 text-sm'>Tell when it gets low</legend>
        <div className='flex max-h-40 flex-wrap gap-x-4 gap-y-1 overflow-y-auto'>
          {members.map(member => (
            <label key={member.id} className='flex items-center gap-2 text-sm'>
              <input
                type='checkbox'
                checked={form.alertUserIds.includes(member.id)}
                onChange={event => set({ alertUserIds: event.target.checked ? [...form.alertUserIds, member.id] : form.alertUserIds.filter(id => id !== member.id) })}
              />
              {member.name}
            </label>
          ))}
        </div>
      </fieldset>
      {COUNTED_TYPES.includes(form.supplyType) ? null : (
        <p className='text-textSecondary text-xs sm:col-span-3'>{SUPPLY_TYPES[form.supplyType]} isn’t used label by label, so correct its count by hand.</p>
      )}
      <div className='flex gap-2 sm:col-span-3'>
        <Button type='submit' size='sm' disabled={pending} data-save-supply>
          Save supply
        </Button>
        <Button type='button' size='sm' variant='outline' onClick={onDone}>
          Cancel
        </Button>
      </div>
    </form>
  )
}

const SupplyPanel = ({ supplies, printers, members, canManage, wholeCompany }: { supplies: Supply[]; printers: Option[]; members: Option[]; canManage: boolean; wholeCompany: boolean }) => {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [editing, setEditing] = useState<string | null>(null)

  const run = (work: () => Promise<{ error?: string; message?: string }>) =>
    startTransition(async () => {
      const result = await work()

      if (result.error) return void toast('error', result.error)
      toast('success', result.message || 'Saved.')
      router.refresh()
    })

  const ask = (question: string, start: number, work: (answer: string) => Promise<{ error?: string; message?: string }>) => {
    const answer = window.prompt(question, String(start))

    if (answer !== null) run(() => work(answer.trim()))
  }

  return (
    <div className='flex flex-col gap-3' data-supplies>
      {canManage ? (
        <div>
          <Button type='button' size='sm' onClick={() => setEditing('new')} data-add-supply>
            Add supply
          </Button>
        </div>
      ) : null}
      {editing === 'new' ? <SupplyForm supply={null} printers={printers} members={members} wholeCompany={wholeCompany} onDone={() => setEditing(null)} /> : null}
      {supplies.map(supply => {
        if (editing === supply.id) return <SupplyForm key={supply.id} supply={supply} printers={printers} members={members} wholeCompany={wholeCompany} onDone={() => setEditing(null)} />
        const percent = supplyPercent(supply.starting_quantity, supply.estimated_remaining)

        return (
          <article key={supply.id} className='flex flex-wrap items-start justify-between gap-3 rounded-md border p-4' data-supply={supply.name}>
            <div className='flex min-w-0 flex-1 flex-col gap-1'>
              <div className='flex flex-wrap items-center gap-2'>
                <h3 className='font-semibold'>{supply.name}</h3>
                <Badge size='sm' className={LEVEL_CLASSES[supply.alert_level]} data-supply-level={supply.alert_level}>
                  {SUPPLY_LEVELS[supply.alert_level]}
                </Badge>
                {supply.enabled ? null : <span className='text-textSecondary text-xs font-medium'>Not counted</span>}
              </div>
              <p className='text-sm' data-supply-left>
                About {supply.estimated_remaining.toLocaleString('en-US')} of {supply.starting_quantity.toLocaleString('en-US')} {supply.unit} left{percent === null ? '' : ` (${percent}%)`}
              </p>
              <p className='text-textSecondary text-xs'>
                {SUPPLY_TYPES[supply.supply_type]}
                {supply.sku ? ' · ' + supply.sku : ''} · {supply.all_printers ? 'All printers' : supply.printerName || 'No printer: choose one to count it'} ·{' '}
                {Number(supply.units_consumed).toLocaleString('en-US')} used
                {supply.last_replaced_at ? ' since ' + new Date(supply.last_replaced_at).toLocaleDateString('en-US', { dateStyle: 'medium' }) : ''}
                {supply.alert_user_ids.length ? ` · ${supply.alert_user_ids.length} told when low` : ''}
              </p>
            </div>
            {supply.mine ? (
              <div className='flex flex-wrap gap-2'>
                <Button
                  type='button'
                  size='sm'
                  variant='outline'
                  disabled={pending}
                  onClick={() => ask(`How many ${supply.unit} does the new one hold?`, supply.starting_quantity, answer => replacePrintSupply(supply.id, answer))}
                  data-replace-supply
                >
                  Replaced
                </Button>
                <Button
                  type='button'
                  size='sm'
                  variant='outline'
                  disabled={pending}
                  onClick={() => ask(`How many ${supply.unit} are really left?`, supply.estimated_remaining, answer => correctPrintSupply(supply.id, answer))}
                  data-correct-supply
                >
                  Correct
                </Button>
                <Button type='button' size='sm' variant='outline' disabled={pending} onClick={() => setEditing(supply.id)}>
                  Edit
                </Button>
                <Button type='button' size='sm' variant='destructive' disabled={pending} onClick={() => window.confirm('Delete this supply and its count?') && run(() => deletePrintSupply(supply.id))}>
                  Delete
                </Button>
              </div>
            ) : null}
          </article>
        )
      })}
      {supplies.length || editing ? null : (
        <p className='text-textSecondary text-sm'>{canManage ? 'No supplies yet. Add the labels and ribbon in a printer to know when they run low.' : 'You don’t get alerts for any print supplies.'}</p>
      )}
    </div>
  )
}

export default SupplyPanel
