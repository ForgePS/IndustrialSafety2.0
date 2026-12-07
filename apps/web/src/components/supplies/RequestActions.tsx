'use client'

import { useState } from 'react'

import Link from 'next/link'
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

import {
  approveRequest,
  archiveStation,
  assignRequest,
  backorderRequest,
  cancelMyRequest,
  cancelRequest,
  createStationQr,
  denyRequest,
  noteRequest,
  readyRequest,
  reviewRequest
} from '@/app/(back)/supplies/requestActions'
import { formatQuantity, requestAllows } from '@/lib/forgeSupplyRules'

import { field } from './ItemForm'
import { useRun } from './SupplyActionButtons'

/** Port slice 28b: what the supplies team does to a request, the requester's cancel, and the station buttons. */

export type ActionLine = {
  id: string
  line_number: number
  label: string
  quantity_requested: number
  status: string
}

const label = 'flex flex-col gap-1 text-sm font-medium'

/** A dialog with a form; `onSave` returns whether it worked, so the dialog stays open on an error. */
const FormDialog = ({
  trigger,
  title,
  description,
  saveLabel,
  pending,
  onSave,
  destructive = false,
  testId,
  children
}: {
  trigger: string
  title: string
  description?: string
  saveLabel: string
  pending: boolean
  onSave: () => void
  destructive?: boolean
  testId: string
  children: React.ReactNode
}) => {
  const [open, setOpen] = useState(false)

  return (
    <>
      <Button
        variant={destructive ? 'destructive' : 'outline'}
        onClick={() => setOpen(true)}
        data-request-action={testId}
      >
        {trigger}
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className='max-w-2xl'>
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
            {description ? <DialogDescription>{description}</DialogDescription> : null}
          </DialogHeader>
          <div className='flex flex-col gap-3'>{children}</div>
          <DialogFooter>
            <Button variant='ghost' onClick={() => setOpen(false)}>
              Close
            </Button>
            <Button
              variant={destructive ? 'destructive' : 'default'}
              disabled={pending}
              onClick={onSave}
              data-request-confirm={testId}
            >
              {pending ? 'Saving…' : saveLabel}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}

const MessageField = ({ value, onChange }: { value: string; onChange: (value: string) => void }) => (
  <label className={label}>
    Message to the requester
    <textarea
      value={value}
      onChange={event => onChange(event.target.value)}
      className={field}
      rows={2}
      maxLength={1000}
      data-field='message'
    />
    <span className='text-textSecondary text-xs font-normal'>
      Shown on their request, and sent to them when they have a login.
    </span>
  </label>
)

export const RequestTeamActions = ({
  requestId,
  status,
  lines,
  team,
  assignedUserId
}: {
  requestId: string
  status: string
  lines: ActionLine[]
  team: { id: string; name: string }[]
  assignedUserId: string | null
}) => {
  const { pending, run } = useRun()
  const [message, setMessage] = useState('')
  const [reason, setReason] = useState('')
  const [note, setNote] = useState('')

  const [quantities, setQuantities] = useState<Record<string, string>>(() =>
    Object.fromEntries(lines.map(line => [line.id, String(line.quantity_requested)]))
  )

  const [lineNotes, setLineNotes] = useState<Record<string, string>>({})
  const [backordered, setBackordered] = useState<Record<string, string | null>>({})

  const open = lines.filter(line => ['pending', 'backordered'].includes(line.status))

  return (
    <div className='flex flex-wrap gap-2 print:hidden' data-request-actions>
      {requestAllows(status, 'review') ? (
        <Button
          variant='outline'
          disabled={pending}
          onClick={() => run(() => reviewRequest(requestId))}
          data-request-action='review'
        >
          Start review
        </Button>
      ) : null}

      {requestAllows(status, 'approve') ? (
        <FormDialog
          trigger='Approve'
          title='Approve the request'
          description='Approve each item, or less than asked. 0 turns an item down. Stock items are reserved in the supply room.'
          saveLabel='Approve'
          pending={pending}
          testId='approve'
          onSave={() =>
            run(() =>
              approveRequest(requestId, {
                message,
                lines: lines.map(line => ({
                  line_id: line.id,
                  quantity: quantities[line.id],
                  note: lineNotes[line.id]
                }))
              })
            )
          }
        >
          {lines.map(line => (
            <div key={line.id} className='grid gap-2 sm:grid-cols-[2fr_6rem_2fr]' data-approve-line={line.line_number}>
              <span className='self-center text-sm'>
                {line.label}
                <span className='text-textSecondary block text-xs'>
                  Asked for {formatQuantity(line.quantity_requested)}
                </span>
              </span>
              <input
                value={quantities[line.id] || ''}
                onChange={event => setQuantities(current => ({ ...current, [line.id]: event.target.value }))}
                className={field}
                inputMode='decimal'
                aria-label={`Quantity approved for ${line.label}`}
                data-field='quantity_approved'
              />
              <input
                value={lineNotes[line.id] || ''}
                onChange={event => setLineNotes(current => ({ ...current, [line.id]: event.target.value }))}
                className={field}
                placeholder='Note (optional)'
                maxLength={500}
                aria-label={`Note for ${line.label}`}
              />
            </div>
          ))}
          <MessageField value={message} onChange={setMessage} />
        </FormDialog>
      ) : null}

      {requestAllows(status, 'backorder') && open.length ? (
        <FormDialog
          trigger='Backorder'
          title='Items on backorder'
          description='Tick what can’t be filled yet, with the date it is expected. Approve the request when it comes in.'
          saveLabel='Backorder'
          pending={pending}
          testId='backorder'
          onSave={() =>
            run(() =>
              backorderRequest(requestId, {
                message,
                lines: Object.entries(backordered)
                  .filter(([, value]) => value !== null)
                  .map(([lineId, expected]) => ({
                    line_id: lineId,
                    expected_on: expected || '',
                    note: lineNotes[lineId]
                  }))
              })
            )
          }
        >
          {open.map(line => (
            <div
              key={line.id}
              className='grid items-center gap-2 sm:grid-cols-[auto_2fr_10rem]'
              data-backorder-line={line.line_number}
            >
              <input
                type='checkbox'
                checked={backordered[line.id] !== undefined && backordered[line.id] !== null}
                onChange={event =>
                  setBackordered(current => ({ ...current, [line.id]: event.target.checked ? '' : null }))
                }
                aria-label={`Backorder ${line.label}`}
              />
              <span className='text-sm'>{line.label}</span>
              <input
                type='date'
                value={backordered[line.id] || ''}
                disabled={backordered[line.id] === undefined || backordered[line.id] === null}
                onChange={event => setBackordered(current => ({ ...current, [line.id]: event.target.value }))}
                className={field}
                aria-label={`Expected date for ${line.label}`}
              />
            </div>
          ))}
          <MessageField value={message} onChange={setMessage} />
        </FormDialog>
      ) : null}

      {requestAllows(status, 'ready') ? (
        <FormDialog
          trigger='Ready for pickup'
          title='Ready for pickup'
          saveLabel='Mark ready'
          pending={pending}
          testId='ready'
          onSave={() => run(() => readyRequest(requestId, { message }))}
        >
          <MessageField value={message} onChange={setMessage} />
        </FormDialog>
      ) : null}

      {requestAllows(status, 'fulfil') ? (
        <Button asChild data-request-action='fulfil'>
          <Link href={`/supplies/requests/${requestId}/fulfil`}>Hand over</Link>
        </Button>
      ) : null}

      <FormDialog
        trigger='Add a note'
        title='Add a note'
        description='A note goes on the timeline. A message is shown to the requester.'
        saveLabel='Save'
        pending={pending}
        testId='note'
        onSave={() => run(() => noteRequest(requestId, { note, message }))}
      >
        <label className={label}>
          Note
          <textarea
            value={note}
            onChange={event => setNote(event.target.value)}
            className={field}
            rows={2}
            maxLength={1000}
            data-field='note'
          />
        </label>
        <MessageField value={message} onChange={setMessage} />
      </FormDialog>

      {requestAllows(status, 'cancel') && team.length ? (
        <select
          value={assignedUserId || ''}
          disabled={pending}
          onChange={event => run(() => assignRequest(requestId, event.target.value || null))}
          className={field + ' w-auto'}
          aria-label='Handled by'
          data-field='assigned_user_id'
        >
          <option value=''>Nobody assigned</option>
          {team.map(member => (
            <option key={member.id} value={member.id}>
              {member.name}
            </option>
          ))}
        </select>
      ) : null}

      {requestAllows(status, 'deny') ? (
        <FormDialog
          trigger='Deny'
          title='Deny the request'
          saveLabel='Deny'
          destructive
          pending={pending}
          testId='deny'
          onSave={() => run(() => denyRequest(requestId, { reason, message }))}
        >
          <label className={label}>
            Reason
            <textarea
              value={reason}
              onChange={event => setReason(event.target.value)}
              className={field}
              rows={2}
              maxLength={1000}
              data-field='reason'
            />
          </label>
          <MessageField value={message} onChange={setMessage} />
        </FormDialog>
      ) : requestAllows(status, 'cancel') ? (
        <FormDialog
          trigger='Cancel request'
          title='Cancel the request'
          description='Anything reserved goes back to available stock.'
          saveLabel='Cancel request'
          destructive
          pending={pending}
          testId='cancel'
          onSave={() => run(() => cancelRequest(requestId, { reason }))}
        >
          <label className={label}>
            Reason
            <textarea
              value={reason}
              onChange={event => setReason(event.target.value)}
              className={field}
              rows={2}
              maxLength={1000}
              data-field='reason'
            />
          </label>
        </FormDialog>
      ) : null}
    </div>
  )
}

/** The requester cancels their own open request. */
export const CancelMyRequestButton = ({ requestId }: { requestId: string }) => {
  const { pending, run } = useRun()
  const [reason, setReason] = useState('')

  return (
    <FormDialog
      trigger='Cancel request'
      title='Cancel your request'
      saveLabel='Cancel request'
      destructive
      pending={pending}
      testId='cancel-mine'
      onSave={() => run(() => cancelMyRequest(requestId, { reason }))}
    >
      <label className={label}>
        Why (optional)
        <input
          value={reason}
          onChange={event => setReason(event.target.value)}
          className={field}
          maxLength={1000}
          placeholder='No longer needed'
        />
      </label>
    </FormDialog>
  )
}

/** Archive a station (its QR stops working) or make it a new QR sticker. */
export const StationButtons = ({ stationId, hasQr }: { stationId: string; hasQr: boolean }) => {
  const router = useRouter()
  const { pending, run } = useRun()
  const archive = useRun(() => router.push('/supplies/stations'))

  return (
    <div className='flex flex-wrap gap-2'>
      <Button asChild variant='outline'>
        <Link href={`/supplies/stations/${stationId}/edit`}>Edit</Link>
      </Button>
      <Button
        variant={hasQr ? 'outline' : 'default'}
        disabled={pending}
        onClick={() => run(() => createStationQr(stationId))}
        data-station-new-qr
      >
        {hasQr ? 'Another QR code' : 'Make a QR code'}
      </Button>
      <Button
        variant='destructive'
        disabled={archive.pending}
        data-station-archive
        onClick={() => {
          if (window.confirm('Archive this station? Its QR code stops working. Requests already made stay.'))
            archive.run(() => archiveStation(stationId))
        }}
      >
        Archive
      </Button>
    </div>
  )
}
