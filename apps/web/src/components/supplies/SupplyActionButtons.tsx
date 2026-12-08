'use client'

import { useState, useTransition } from 'react'

import { useRouter } from 'next/navigation'
import { Button } from '@repo/ui/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@repo/ui/components/ui/dialog'
import { toast } from '@repo/ui/utils/toast'

import {
  archiveItem,
  archiveRoom,
  quarantineLot,
  returnAssignment,
  saveCategory,
  saveSupplySettings,
  saveVariant,
  setStockLevels,
  setUnitStatus
} from '@/app/(back)/supplies/actions'
import type { ReturnCondition, SupplySettings } from '@/lib/forgeSupplyRules'
import {
  DISPOSITION_LABELS,
  RETURN_CONDITION_LABELS,
  RETURN_CONDITIONS,
  returnDisposition
} from '@/lib/forgeSupplyRules'

import { field } from './ItemForm'

type Result = { error?: string; message?: string; id?: string }

/** Port slice 28: the small actions on the Safety Supplies pages. Each runs a server action and refreshes the page. */
export const useRun = (after: (result: Result) => void = () => {}) => {
  const router = useRouter()
  const [pending, startTransition] = useTransition()

  const run = (work: () => Promise<Result>) =>
    startTransition(async () => {
      const result = await work()

      if (result.error) return void toast('error', result.error)
      toast('success', result.message || 'Done.')
      after(result)
      router.refresh()
    })

  return { pending, run }
}

/** A button that opens a dialog asking for a note, then runs the action. */
const NoteAction = ({
  label,
  title,
  description,
  noteLabel,
  required,
  variant = 'outline',
  name,
  action
}: {
  label: string
  title: string
  description: string
  noteLabel: string
  required: boolean
  variant?: 'outline' | 'destructive' | 'default'
  name: string
  action: (note: string) => Promise<Result>
}) => {
  const [open, setOpen] = useState(false)
  const [note, setNote] = useState('')
  const { pending, run } = useRun(() => setOpen(false))

  return (
    <>
      <Button type='button' size='sm' variant={variant} onClick={() => setOpen(true)} data-action={name}>
        {label}
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
            <DialogDescription>{description}</DialogDescription>
          </DialogHeader>
          <label className='flex flex-col gap-1 text-sm font-medium'>
            {noteLabel}
            <textarea
              value={note}
              onChange={event => setNote(event.target.value)}
              className={field}
              rows={3}
              maxLength={300}
              data-action-note={name}
            />
          </label>
          <DialogFooter>
            <Button type='button' variant='outline' onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button
              type='button'
              variant={variant === 'destructive' ? 'destructive' : 'default'}
              disabled={pending || (required && !note.trim())}
              onClick={() => run(() => action(note))}
              data-action-confirm={name}
            >
              {pending ? 'Saving…' : label}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}

const ConfirmAction = ({
  label,
  question,
  name,
  variant = 'outline',
  action
}: {
  label: string
  question: string
  name: string
  variant?: 'outline' | 'destructive'
  action: () => Promise<Result>
}) => {
  const { pending, run } = useRun()

  return (
    <Button
      type='button'
      size='sm'
      variant={variant}
      disabled={pending}
      data-action={name}
      onClick={() => {
        if (window.confirm(question)) run(action)
      }}
    >
      {label}
    </Button>
  )
}

export const ArchiveItemButton = ({ itemId, name, archived }: { itemId: string; name: string; archived: boolean }) => (
  <ConfirmAction
    label={archived ? 'Restore' : 'Archive'}
    name={archived ? 'restore-item' : 'archive-item'}
    variant={archived ? 'outline' : 'destructive'}
    question={
      archived ? `Restore ${name} to the catalog?` : `Archive ${name}? It must have no stock left and nothing assigned.`
    }
    action={() => archiveItem(itemId, archived)}
  />
)

export const ArchiveRoomButton = ({ roomId, name }: { roomId: string; name: string }) => (
  <ConfirmAction
    label='Archive'
    name='archive-room'
    variant='destructive'
    question={`Archive ${name}? Its stock must be moved or used up first.`}
    action={() => archiveRoom(roomId)}
  />
)

export const QuarantineLotButton = ({
  lotId,
  lotNumber,
  quarantined
}: {
  lotId: string
  lotNumber: string
  quarantined: boolean
}) =>
  quarantined ? (
    <ConfirmAction
      label='Release'
      name='release-lot'
      question={`Release lot ${lotNumber} from quarantine so it can be issued again?`}
      action={() => quarantineLot(lotId, false)}
    />
  ) : (
    <NoteAction
      label='Quarantine'
      name='quarantine-lot'
      variant='destructive'
      title={`Quarantine lot ${lotNumber}`}
      description='A quarantined lot is never issued or moved until it is released.'
      noteLabel='Reason'
      required
      action={note => quarantineLot(lotId, true, note)}
    />
  )

export const UnitStatusButtons = ({
  unitId,
  assetNumber,
  status
}: {
  unitId: string
  assetNumber: string
  status: string
}) => {
  if (status === 'issued' || status === 'assigned') return null

  return (
    <span className='flex flex-wrap gap-1'>
      {status !== 'available' ? (
        <NoteAction
          label='Back in service'
          name='unit-available'
          title={`Put ${assetNumber} back in service`}
          description='The unit becomes available to issue in its supply room.'
          noteLabel='What was done (optional)'
          required={false}
          action={note => setUnitStatus(unitId, 'available', note)}
        />
      ) : null}
      {status === 'available' ? (
        <NoteAction
          label='Out of service'
          name='unit-out-of-service'
          variant='destructive'
          title={`Take ${assetNumber} out of service`}
          description='The unit stays in its supply room but is not issued until it is put back in service.'
          noteLabel='Reason'
          required
          action={note => setUnitStatus(unitId, 'out_of_service', note)}
        />
      ) : null}
      {status === 'available' || status === 'out_of_service' ? (
        <>
          <NoteAction
            label='Lost'
            name='unit-lost'
            title={`Mark ${assetNumber} lost`}
            description='The unit leaves stock.'
            noteLabel='What happened'
            required
            action={note => setUnitStatus(unitId, 'lost', note)}
          />
          <NoteAction
            label='Retire'
            name='unit-retired'
            title={`Retire ${assetNumber}`}
            description='The unit leaves stock for good (end of service life, failed inspection).'
            noteLabel='Reason'
            required
            action={note => setUnitStatus(unitId, 'retired', note)}
          />
        </>
      ) : null}
    </span>
  )
}

/** Record PPE coming back: condition, and for good or fair PPE whether it goes back to stock. */
export const ReturnAssignmentButton = ({
  assignmentId,
  label,
  rooms,
  defaultRoomId
}: {
  assignmentId: string
  label: string
  rooms: { id: string; name: string }[]
  defaultRoomId: string | null
}) => {
  const [open, setOpen] = useState(false)
  const [condition, setCondition] = useState<ReturnCondition>('good')
  const [scrap, setScrap] = useState(false)
  const [roomId, setRoomId] = useState(defaultRoomId || rooms[0]?.id || '')
  const [note, setNote] = useState('')
  const { pending, run } = useRun(() => setOpen(false))
  const disposition = returnDisposition(condition, scrap ? 'scrap' : 'return_to_stock')

  return (
    <>
      <Button type='button' size='sm' variant='outline' onClick={() => setOpen(true)} data-action='return-assignment'>
        Return
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Return {label}</DialogTitle>
            <DialogDescription>
              Only PPE in good or fair condition goes back to stock. Damaged or unsafe PPE is taken out of service.
            </DialogDescription>
          </DialogHeader>
          <div className='flex flex-col gap-3'>
            <label className='flex flex-col gap-1 text-sm font-medium'>
              Condition
              <select
                value={condition}
                onChange={event => setCondition(event.target.value as ReturnCondition)}
                className={field}
                data-return-condition
              >
                {RETURN_CONDITIONS.map(value => (
                  <option key={value} value={value}>
                    {RETURN_CONDITION_LABELS[value]}
                  </option>
                ))}
              </select>
            </label>
            {condition === 'good' || condition === 'fair' ? (
              <>
                <label className='flex items-center gap-2 text-sm'>
                  <input type='checkbox' checked={scrap} onChange={event => setScrap(event.target.checked)} />
                  Scrap it instead of returning it to stock
                </label>
                {!scrap ? (
                  <label className='flex flex-col gap-1 text-sm font-medium'>
                    Back to
                    <select
                      value={roomId}
                      onChange={event => setRoomId(event.target.value)}
                      className={field}
                      data-return-room
                    >
                      {rooms.map(room => (
                        <option key={room.id} value={room.id}>
                          {room.name}
                        </option>
                      ))}
                    </select>
                  </label>
                ) : null}
              </>
            ) : null}
            <p className='text-textSecondary text-sm' data-return-disposition={disposition}>
              Result: {DISPOSITION_LABELS[disposition]}
            </p>
            <label className='flex flex-col gap-1 text-sm font-medium'>
              Note
              <textarea
                value={note}
                onChange={event => setNote(event.target.value)}
                className={field}
                rows={2}
                maxLength={500}
              />
            </label>
          </div>
          <DialogFooter>
            <Button type='button' variant='outline' onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button
              type='button'
              disabled={pending || (disposition === 'return_to_stock' && !roomId)}
              data-action-confirm='return-assignment'
              onClick={() =>
                run(() =>
                  returnAssignment(assignmentId, {
                    condition,
                    disposition: scrap ? 'scrap' : 'return_to_stock',
                    supply_location_id: disposition === 'return_to_stock' ? roomId : undefined,
                    note
                  })
                )
              }
            >
              {pending ? 'Saving…' : 'Record return'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}

/** A supply room's own minimum, maximum and reorder point for one item (and size). */
export const StockLevelsButton = ({
  itemId,
  variantId,
  roomId,
  label,
  initial
}: {
  itemId: string
  variantId: string | null
  roomId: string
  label: string
  initial: { min_quantity: string; max_quantity: string; reorder_point: string }
}) => {
  const [open, setOpen] = useState(false)
  const [values, setValues] = useState(initial)
  const { pending, run } = useRun(() => setOpen(false))

  const input = (key: keyof typeof values, text: string) => (
    <label className='flex flex-col gap-1 text-sm font-medium'>
      {text}
      <input
        value={values[key]}
        onChange={event => setValues(current => ({ ...current, [key]: event.target.value }))}
        className={field}
        inputMode='decimal'
      />
    </label>
  )

  return (
    <>
      <Button type='button' size='sm' variant='ghost' onClick={() => setOpen(true)} data-action='stock-levels'>
        Levels
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Stocking levels: {label}</DialogTitle>
            <DialogDescription>Leave blank to use the item&apos;s own levels.</DialogDescription>
          </DialogHeader>
          <div className='grid gap-3 md:grid-cols-3'>
            {input('min_quantity', 'Minimum')}
            {input('reorder_point', 'Reorder at')}
            {input('max_quantity', 'Maximum')}
          </div>
          <DialogFooter>
            <Button type='button' variant='outline' onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button
              type='button'
              disabled={pending}
              onClick={() => run(() => setStockLevels(itemId, variantId, roomId, values))}
            >
              {pending ? 'Saving…' : 'Save'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}

/** Sizes of an item: add, rename or remove (only without stock). */
export const VariantsEditor = ({
  itemId,
  variants
}: {
  itemId: string
  variants: { id: string; code: string; name: string }[]
}) => {
  const [name, setName] = useState('')
  const [code, setCode] = useState('')

  const { pending, run } = useRun(() => {
    setName('')
    setCode('')
  })

  return (
    <div className='flex flex-col gap-3' data-variants-editor>
      {variants.length ? (
        <ul className='flex flex-wrap gap-2'>
          {variants.map(variant => (
            <li
              key={variant.id}
              className='flex items-center gap-2 rounded-md border px-2 py-1 text-sm'
              data-variant={variant.code}
            >
              {variant.name} <span className='text-textSecondary text-xs'>{variant.code}</span>
              <button
                type='button'
                className='text-destructive text-xs hover:underline'
                disabled={pending}
                onClick={() => {
                  if (window.confirm(`Remove size ${variant.name}? It must have no stock.`))
                    run(() => saveVariant(itemId, variant.id, { name: variant.name, archived: true }))
                }}
              >
                Remove
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className='text-textSecondary text-sm'>No sizes: stock is kept for the item as a whole.</p>
      )}
      <form
        className='flex flex-wrap items-end gap-2'
        onSubmit={event => {
          event.preventDefault()
          if (!name.trim() && !code.trim()) return void toast('error', 'Give the size a name.')
          run(() => saveVariant(itemId, null, { name, code }))
        }}
      >
        <label className='flex flex-col gap-1 text-sm font-medium'>
          Size
          <input
            value={name}
            onChange={event => setName(event.target.value)}
            className={field}
            maxLength={60}
            placeholder='Large'
            data-variant-name
          />
        </label>
        <label className='flex flex-col gap-1 text-sm font-medium'>
          Code
          <input
            value={code}
            onChange={event => setCode(event.target.value)}
            className={field}
            maxLength={20}
            placeholder='L'
            data-variant-code
          />
        </label>
        <Button type='submit' size='sm' disabled={pending} data-add-variant>
          Add size
        </Button>
      </form>
      <p className='text-textSecondary text-xs'>Once an item has sizes, every receipt and issue names one.</p>
    </div>
  )
}

export const CategoriesEditor = ({
  categories
}: {
  categories: { id: string; name: string; is_system: boolean }[]
}) => {
  const [name, setName] = useState('')
  const { pending, run } = useRun(() => setName(''))

  return (
    <div className='flex flex-col gap-3' data-categories-editor>
      <ul className='flex flex-wrap gap-2'>
        {categories.map(category => (
          <li
            key={category.id}
            className='flex items-center gap-2 rounded-md border px-2 py-1 text-sm'
            data-category={category.name}
          >
            {category.name}
            {!category.is_system ? (
              <button
                type='button'
                className='text-destructive text-xs hover:underline'
                disabled={pending}
                onClick={() => {
                  if (window.confirm(`Archive the category ${category.name}?`))
                    run(() => saveCategory(category.id, { name: category.name, archived: true }))
                }}
              >
                Archive
              </button>
            ) : null}
          </li>
        ))}
      </ul>
      <form
        className='flex flex-wrap items-end gap-2'
        onSubmit={event => {
          event.preventDefault()
          if (!name.trim()) return void toast('error', 'Give the category a name.')
          run(() => saveCategory(null, { name }))
        }}
      >
        <label className='flex flex-col gap-1 text-sm font-medium'>
          New category
          <input
            value={name}
            onChange={event => setName(event.target.value)}
            className={field}
            maxLength={80}
            data-category-name
          />
        </label>
        <Button type='submit' size='sm' disabled={pending}>
          Add category
        </Button>
      </form>
    </div>
  )
}

export const SupplySettingsForm = ({ initial }: { initial: SupplySettings }) => {
  const [values, setValues] = useState(initial)
  const { pending, run } = useRun()

  const box = (
    key:
      | 'allow_negative_stock'
      | 'require_signature'
      | 'allow_training_override'
      | 'require_count_approval'
      | 'blind_counts'
      | 'require_po_approval'
      | 'enable_purchase_requests'
      | 'reminders_enabled'
      | 'monthly_department_report',
    label: string,
    hint: string
  ) => (
    <label className='flex items-start gap-2 text-sm'>
      <input
        type='checkbox'
        checked={values[key]}
        onChange={event => setValues(current => ({ ...current, [key]: event.target.checked }))}
        className='mt-1'
        data-setting={key}
      />
      <span>
        <span className='font-medium'>{label}</span>
        <span className='text-textSecondary block text-xs'>{hint}</span>
      </span>
    </label>
  )

  return (
    <form
      className='flex max-w-2xl flex-col gap-4'
      data-supply-settings
      onSubmit={event => {
        event.preventDefault()
        run(() => saveSupplySettings(values))
      }}
    >
      {box('require_signature', 'The person receiving supplies signs', 'Every issue records their signature.')}
      {box(
        'allow_training_override',
        'Managers may issue without the required training',
        'They must give a reason, which is kept on the issue.'
      )}
      {box(
        'allow_negative_stock',
        'Allow stock to go below zero',
        'For companies that issue before receiving is recorded. Otherwise an issue past what is on the shelf is refused.'
      )}
      <label className='flex max-w-xs flex-col gap-1 text-sm font-medium'>
        Warn about lots expiring within (days)
        <input
          type='number'
          min={1}
          max={365}
          value={values.expiry_warning_days}
          onChange={event => setValues(current => ({ ...current, expiry_warning_days: Number(event.target.value) }))}
          className={field}
          data-setting='expiry_warning_days'
        />
      </label>
      <h3 className='mt-2 text-sm font-semibold'>Purchasing</h3>
      {box(
        'require_po_approval',
        'Purchase orders need approval',
        'An order is approved before it is marked ordered, and not by the person who wrote it.'
      )}
      {box(
        'enable_purchase_requests',
        'People may raise purchase requests',
        'Stock keepers ask purchasing to buy something; approved requests go on an order.'
      )}
      <h3 className='mt-2 text-sm font-semibold'>Counts and inspections</h3>
      {box(
        'require_count_approval',
        'Counts need approval before stock is adjusted',
        'A manager reviews the differences; otherwise a submitted count adjusts stock at once.'
      )}
      {box('blind_counts', 'Blind counts by default', 'Counters do not see the expected quantity while counting.')}
      <label className='flex max-w-xs flex-col gap-1 text-sm font-medium'>
        Warn about inspections and kit checks due within (days)
        <input
          type='number'
          min={1}
          max={365}
          value={values.inspection_warning_days}
          onChange={event =>
            setValues(current => ({ ...current, inspection_warning_days: Number(event.target.value) }))
          }
          className={field}
          data-setting='inspection_warning_days'
        />
      </label>
      <h3 className='mt-2 text-sm font-semibold'>Reminders and reports</h3>
      {box(
        'reminders_enabled',
        'Send daily reminders',
        'One message a day, with only what is new: low stock and expiring lots to stock keepers, PPE due for replacement to those who issue, unit inspections and kit checks to inspectors.'
      )}
      <label className='flex max-w-xs flex-col gap-1 text-sm font-medium'>
        Remind about PPE replacement within (days)
        <input
          type='number'
          min={1}
          max={365}
          value={values.ppe_replacement_warning_days}
          onChange={event =>
            setValues(current => ({ ...current, ppe_replacement_warning_days: Number(event.target.value) }))
          }
          className={field}
          data-setting='ppe_replacement_warning_days'
        />
      </label>
      {box(
        'monthly_department_report',
        'Email the monthly supplies-by-department report',
        'On the 1st of each month, last month’s supplies by department go to everyone who manages supplies. Change who gets it under Reporting, Saved reports.'
      )}
      <Button type='submit' disabled={pending} className='self-start'>
        {pending ? 'Saving…' : 'Save settings'}
      </Button>
    </form>
  )
}
