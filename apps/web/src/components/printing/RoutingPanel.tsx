'use client'

import { useState, useTransition } from 'react'

import { useRouter } from 'next/navigation'
import { Button } from '@repo/ui/components/ui/button'
import { toast } from '@repo/ui/utils/toast'

import type { RoutePreview } from '@/app/(back)/printing/record-label-actions'
import { previewRoute } from '@/app/(back)/printing/record-label-actions'
import { deletePrinterGroup, deleteRoutingRule, savePrinterGroup, saveRoutingRule } from '@/app/(back)/printing/routing-actions'
import type { PrinterGroup } from '@/lib/forgePrintRouting'
import type { RoutingRule } from '@/lib/forgePrintRoutingRules'

import { field } from './PrintingBits'

/** Port slice 32d: printer groups, routing rules, and a check of where a label would go. */

type Option = { id: string; name: string }
type Mine = Option & { mine: boolean }
type Options = { printers: Mine[]; locations: Mine[]; divisions: Option[]; modules: Option[]; needsLocation: boolean }

const nameOf = (list: Option[], id: string | null) => list.find(item => item.id === id)?.name || 'Unknown'

const useRun = (done: () => void) => {
  const router = useRouter()
  const [pending, startTransition] = useTransition()

  const run = (work: () => Promise<{ error?: string; message?: string }>) =>
    startTransition(async () => {
      const result = await work()

      if (result.error) return void toast('error', result.error)
      toast('success', result.message || 'Saved.')
      done()
      router.refresh()
    })

  return { pending, run }
}

const Pick = ({ label, value, onChange, options, empty, name }: { label: string; value: string; onChange: (value: string) => void; options: Option[]; empty: string; name: string }) => (
  <label className='flex flex-col gap-1 text-sm'>
    {label}
    <select className={field} value={value} onChange={event => onChange(event.target.value)} name={name}>
      <option value=''>{empty}</option>
      {options.map(option => (
        <option key={option.id} value={option.id}>
          {option.name}
        </option>
      ))}
    </select>
  </label>
)

/** The ones a person may choose, and any already chosen. */
const choices = (list: Mine[], ...chosen: string[]) => list.filter(item => item.mine || chosen.includes(item.id))

// ---------------------------------------------------------------------------
// Rules
// ---------------------------------------------------------------------------

const RuleForm = ({ rule, groups, options, onDone }: { rule: RoutingRule | null; groups: PrinterGroup[]; options: Options; onDone: () => void }) => {
  const { pending, run } = useRun(onDone)

  const [form, setForm] = useState({
    name: rule?.name || '',
    priority: String(rule?.priority ?? 100),
    module: rule?.source_module || '',
    recordType: rule?.record_type || '',
    locationId: rule?.location_id || '',
    divisionId: rule?.division_id || '',
    target: rule?.group_id ? 'group:' + rule.group_id : rule?.printer_id || '',
    enabled: rule?.enabled ?? true
  })

  const set = (change: Partial<typeof form>) => setForm(current => ({ ...current, ...change }))

  return (
    <form
      className='grid gap-3 rounded-md border p-4 sm:grid-cols-3'
      data-rule-form
      onSubmit={event => {
        event.preventDefault()
        run(() => saveRoutingRule(rule?.id || null, form))
      }}
    >
      <label className='flex flex-col gap-1 text-sm sm:col-span-2'>
        Name
        <input className={field} name='name' required maxLength={200} value={form.name} placeholder='Shop equipment labels' onChange={event => set({ name: event.target.value })} />
      </label>
      <label className='flex flex-col gap-1 text-sm'>
        Priority (highest first)
        <input className={field} name='priority' type='number' min={0} max={1000} required value={form.priority} onChange={event => set({ priority: event.target.value })} />
      </label>
      <Pick label='Labels from' name='module' value={form.module} onChange={module => set({ module })} options={options.modules} empty='Any module' />
      <Pick
        label='For records at'
        name='locationId'
        value={form.locationId}
        onChange={locationId => set({ locationId })}
        options={choices(options.locations, form.locationId)}
        empty={options.needsLocation ? 'Choose a location' : 'Any location'}
      />
      <Pick label='In division' name='divisionId' value={form.divisionId} onChange={divisionId => set({ divisionId })} options={options.divisions} empty='Any division' />
      <label className='flex flex-col gap-1 text-sm'>
        Kind of record (optional)
        <input className={field} name='recordType' maxLength={64} value={form.recordType} placeholder='supply_station' onChange={event => set({ recordType: event.target.value })} />
      </label>
      <label className='flex flex-col gap-1 text-sm'>
        Go to
        <select className={field} name='target' required value={form.target} onChange={event => set({ target: event.target.value })}>
          <option value=''>Choose a printer or group</option>
          {groups.length ? (
            <optgroup label='Groups'>
              {groups.map(group => (
                <option key={group.id} value={'group:' + group.id}>
                  {group.name}
                </option>
              ))}
            </optgroup>
          ) : null}
          <optgroup label='Printers'>
            {choices(options.printers, form.target).map(printer => (
              <option key={printer.id} value={printer.id}>
                {printer.name}
              </option>
            ))}
          </optgroup>
        </select>
      </label>
      <label className='flex items-center gap-2 self-end pb-2 text-sm'>
        <input type='checkbox' checked={form.enabled} onChange={event => set({ enabled: event.target.checked })} />
        On
      </label>
      <div className='flex gap-2 sm:col-span-3'>
        <Button type='submit' size='sm' disabled={pending} data-save-rule>
          Save rule
        </Button>
        <Button type='button' size='sm' variant='outline' onClick={onDone}>
          Cancel
        </Button>
      </div>
    </form>
  )
}

export const RuleList = ({ rules, groups, options }: { rules: (RoutingRule & { mine: boolean })[]; groups: PrinterGroup[]; options: Options }) => {
  const [editing, setEditing] = useState<string | null>(null)
  const { pending, run } = useRun(() => setEditing(null))

  const when = (rule: RoutingRule) =>
    [
      rule.source_module ? nameOf(options.modules, rule.source_module) : null,
      rule.record_type ? 'records of kind ' + rule.record_type : null,
      rule.location_id ? 'at ' + nameOf(options.locations, rule.location_id) : null,
      rule.division_id ? 'in ' + nameOf(options.divisions, rule.division_id) : null
    ]
      .filter(Boolean)
      .join(', ') || 'Every label'

  return (
    <section className='flex flex-col gap-3' data-rules>
      <div className='flex flex-wrap items-center justify-between gap-2'>
        <h2 className='text-lg font-semibold'>Rules</h2>
        <Button type='button' size='sm' onClick={() => setEditing('new')} data-add-rule>
          Add rule
        </Button>
      </div>
      <p className='text-textSecondary text-sm'>
        The highest priority rule that fits a label picks its printer. With no rule that fits, the default printer for the record’s location is used, then the company’s.
      </p>
      {editing === 'new' ? <RuleForm rule={null} groups={groups} options={options} onDone={() => setEditing(null)} /> : null}
      {rules.map(rule =>
        editing === rule.id ? (
          <RuleForm key={rule.id} rule={rule} groups={groups} options={options} onDone={() => setEditing(null)} />
        ) : (
          <article key={rule.id} className='flex flex-wrap items-start justify-between gap-3 rounded-md border p-4' data-rule={rule.name}>
            <div className='flex flex-col gap-1'>
              <h3 className='font-semibold'>
                {rule.name}
                {rule.enabled ? null : <span className='text-textSecondary ml-2 text-xs font-medium'>Off</span>}
              </h3>
              <p className='text-textSecondary text-sm'>
                {when(rule)} → {rule.group_id ? nameOf(groups, rule.group_id) + ' (group)' : nameOf(options.printers, rule.printer_id)} · priority {rule.priority}
              </p>
            </div>
            {rule.mine ? (
              <div className='flex gap-2'>
                <Button type='button' size='sm' variant='outline' disabled={pending} onClick={() => setEditing(rule.id)}>
                  Edit
                </Button>
                <Button type='button' size='sm' variant='destructive' disabled={pending} onClick={() => window.confirm('Delete this rule?') && run(() => deleteRoutingRule(rule.id))}>
                  Delete
                </Button>
              </div>
            ) : null}
          </article>
        )
      )}
      {rules.length || editing ? null : <p className='text-textSecondary text-sm'>No rules yet.</p>}
    </section>
  )
}

// ---------------------------------------------------------------------------
// Groups
// ---------------------------------------------------------------------------

const GroupForm = ({ group, options, onDone }: { group: PrinterGroup | null; options: Options; onDone: () => void }) => {
  const { pending, run } = useRun(onDone)
  const [name, setName] = useState(group?.name || '')
  const [locationId, setLocationId] = useState(group?.location_id || '')
  const [enabled, setEnabled] = useState(group?.enabled ?? true)
  const [printerIds, setPrinterIds] = useState<string[]>(group?.printerIds || [])
  const left = options.printers.filter(printer => printer.mine && !printerIds.includes(printer.id))

  const move = (index: number, by: number) => {
    const next = [...printerIds]
    const [id] = next.splice(index, 1)

    next.splice(index + by, 0, id)
    setPrinterIds(next)
  }

  return (
    <form
      className='grid gap-3 rounded-md border p-4 sm:grid-cols-2'
      data-group-form
      onSubmit={event => {
        event.preventDefault()
        run(() => savePrinterGroup(group?.id || null, { name, locationId, enabled, printerIds }))
      }}
    >
      <label className='flex flex-col gap-1 text-sm'>
        Name
        <input className={field} name='name' required maxLength={200} value={name} placeholder='Shop floor printers' onChange={event => setName(event.target.value)} />
      </label>
      <Pick
        label='Location'
        name='locationId'
        value={locationId}
        onChange={setLocationId}
        options={choices(options.locations, locationId)}
        empty={options.needsLocation ? 'Choose a location' : 'Whole company'}
      />
      <fieldset className='flex flex-col gap-2 sm:col-span-2'>
        <legend className='mb-1 text-sm'>Printers, first choice at the top</legend>
        <ol className='flex flex-col gap-1'>
          {printerIds.map((id, index) => (
            <li key={id} className='flex flex-wrap items-center gap-2 text-sm' data-group-member={index + 1}>
              <span className='min-w-0 flex-1'>
                {index + 1}. {nameOf(options.printers, id)}
              </span>
              <Button type='button' size='sm' variant='outline' disabled={index === 0} onClick={() => move(index, -1)} aria-label={'Move ' + nameOf(options.printers, id) + ' up'}>
                Up
              </Button>
              <Button
                type='button'
                size='sm'
                variant='outline'
                disabled={index === printerIds.length - 1}
                onClick={() => move(index, 1)}
                aria-label={'Move ' + nameOf(options.printers, id) + ' down'}
              >
                Down
              </Button>
              <Button type='button' size='sm' variant='outline' onClick={() => setPrinterIds(printerIds.filter(item => item !== id))} aria-label={'Take ' + nameOf(options.printers, id) + ' out'}>
                Remove
              </Button>
            </li>
          ))}
        </ol>
        {left.length ? <Pick label='Add a printer' name='addPrinter' value='' onChange={id => id && setPrinterIds([...printerIds, id])} options={left} empty='Choose a printer' /> : null}
      </fieldset>
      <label className='flex items-center gap-2 text-sm'>
        <input type='checkbox' checked={enabled} onChange={event => setEnabled(event.target.checked)} />
        On
      </label>
      <div className='flex gap-2 sm:col-span-2'>
        <Button type='submit' size='sm' disabled={pending || !printerIds.length} data-save-group>
          Save group
        </Button>
        <Button type='button' size='sm' variant='outline' onClick={onDone}>
          Cancel
        </Button>
      </div>
    </form>
  )
}

export const GroupList = ({ groups, options }: { groups: (PrinterGroup & { mine: boolean })[]; options: Options }) => {
  const [editing, setEditing] = useState<string | null>(null)
  const { pending, run } = useRun(() => setEditing(null))

  return (
    <section className='flex flex-col gap-3' data-groups>
      <div className='flex flex-wrap items-center justify-between gap-2'>
        <h2 className='text-lg font-semibold'>Printer groups</h2>
        <Button type='button' size='sm' onClick={() => setEditing('new')} data-add-group>
          Add group
        </Button>
      </div>
      <p className='text-textSecondary text-sm'>A label sent to a group goes to its first printer that can print now. If none can, it waits at the first.</p>
      {editing === 'new' ? <GroupForm group={null} options={options} onDone={() => setEditing(null)} /> : null}
      {groups.map(group =>
        editing === group.id ? (
          <GroupForm key={group.id} group={group} options={options} onDone={() => setEditing(null)} />
        ) : (
          <article key={group.id} className='flex flex-wrap items-start justify-between gap-3 rounded-md border p-4' data-group={group.name}>
            <div className='flex flex-col gap-1'>
              <h3 className='font-semibold'>
                {group.name}
                {group.enabled ? null : <span className='text-textSecondary ml-2 text-xs font-medium'>Off</span>}
              </h3>
              <p className='text-textSecondary text-sm'>
                {group.printerIds.map(id => nameOf(options.printers, id)).join(', then ') || 'No printers'} · {group.location_id ? nameOf(options.locations, group.location_id) : 'Whole company'}
              </p>
            </div>
            {group.mine ? (
              <div className='flex gap-2'>
                <Button type='button' size='sm' variant='outline' disabled={pending} onClick={() => setEditing(group.id)}>
                  Edit
                </Button>
                <Button type='button' size='sm' variant='destructive' disabled={pending} onClick={() => window.confirm('Delete this group?') && run(() => deletePrinterGroup(group.id))}>
                  Delete
                </Button>
              </div>
            ) : null}
          </article>
        )
      )}
      {groups.length || editing ? null : <p className='text-textSecondary text-sm'>No groups yet.</p>}
    </section>
  )
}

// ---------------------------------------------------------------------------
// Check
// ---------------------------------------------------------------------------

/** 1.0's route preview: where a label would go, for the person asking. */
export const RouteCheck = ({ options }: { options: Options }) => {
  const [pending, startTransition] = useTransition()
  const [form, setForm] = useState({ module: '', locationId: '', recordType: '' })
  const [result, setResult] = useState<RoutePreview | null>(null)

  const set = (change: Partial<typeof form>) => {
    setForm(current => ({ ...current, ...change }))
    setResult(null)
  }

  return (
    <section className='flex flex-col gap-3 rounded-md border p-4' data-route-check>
      <h2 className='text-lg font-semibold'>Check where a label goes</h2>
      <form
        className='flex flex-wrap items-end gap-3'
        onSubmit={event => {
          event.preventDefault()
          startTransition(async () => setResult(await previewRoute({ target: 'auto', ...form })))
        }}
      >
        <Pick label='Label from' name='checkModule' value={form.module} onChange={module => set({ module })} options={options.modules} empty='Any module' />
        <Pick label='Record at' name='checkLocation' value={form.locationId} onChange={locationId => set({ locationId })} options={options.locations} empty='No location' />
        <label className='flex flex-col gap-1 text-sm'>
          Kind of record
          <input className={field} name='checkRecordType' maxLength={64} value={form.recordType} onChange={event => set({ recordType: event.target.value })} />
        </label>
        <Button type='submit' size='sm' variant='outline' disabled={pending} data-check-route>
          Check
        </Button>
      </form>
      {result ? (
        <p className={result.ok ? 'text-sm' : 'text-destructive text-sm'} role='status' data-check-result>
          {result.ok ? `${result.printerName}. ${result.reason || ''}${result.note ? ' ' + result.note : ''}${result.offer ? ` People are offered ${result.offer.name} instead.` : ''}` : result.error}
        </p>
      ) : null}
    </section>
  )
}
