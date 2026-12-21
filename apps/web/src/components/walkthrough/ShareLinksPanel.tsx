'use client'

import { useState, useTransition } from 'react'

import { useRouter } from 'next/navigation'
import { Button } from '@repo/ui/components/ui/button'
import { toast } from '@repo/ui/utils/toast'

import { createShareLink, revokeShareLink } from '@/app/(back)/presentation/actions'
import type { ShareLinkRow } from '@/lib/forgeWalkthrough'
import { SHARE_DEFAULT_DAYS, SHARE_EXPIRY_DAYS, SHARE_LABEL_MAX, shareStatus } from '@/lib/forgeWalkthroughScript'

/**
 * Port slice 33: public links to the walkthrough (1.0 walkthrough share links). A link plays the presentation to anyone
 * who has it, without an account, until it expires or is revoked. Its address is shown once, when it is made.
 */

const field = 'bg-background w-full rounded-md border px-3 py-2 text-sm'

const when = (value: string | null) => (value ? new Date(value).toLocaleString() : '—')

const ShareLinksPanel = ({ links }: { links: ShareLinkRow[] }) => {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [values, setValues] = useState({ label: '', days: String(SHARE_DEFAULT_DAYS), pin: '', chapters: true })
  const [made, setMade] = useState<string | null>(null)
  const set = (change: Partial<typeof values>) => setValues(current => ({ ...current, ...change }))

  return (
    <section className='flex flex-col gap-4 rounded-lg border p-5' data-walkthrough-share>
      <div>
        <h2 className='text-lg font-semibold'>Share links</h2>
        <p className='text-textSecondary text-sm'>
          A share link plays the walkthrough to anyone who has it, without signing in. It shows the script, the company name and logo, and nothing
          else from the company. Every link expires, and you can revoke it at any time.
        </p>
      </div>

      <form
        className='grid gap-3 md:grid-cols-5'
        data-walkthrough-share-form
        onSubmit={event => {
          event.preventDefault()
          startTransition(async () => {
            const result = await createShareLink(values)

            if (result.error) return void toast('error', result.error)
            setMade(result.path ? window.location.origin + result.path : null)
            set({ label: '', pin: '' })
            toast('success', result.message || 'Link made.')
            router.refresh()
          })
        }}
      >
        <label className='flex flex-col gap-1 text-xs font-medium md:col-span-2'>
          Name (who it is for)
          <input className={field} name='label' required maxLength={SHARE_LABEL_MAX} value={values.label} onChange={event => set({ label: event.target.value })} />
        </label>
        <label className='flex flex-col gap-1 text-xs font-medium'>
          Expires after
          <select className={field} name='days' value={values.days} onChange={event => set({ days: event.target.value })}>
            {SHARE_EXPIRY_DAYS.map(days => (
              <option key={days} value={days}>
                {days === 1 ? '1 day' : `${days} days`}
              </option>
            ))}
          </select>
        </label>
        <label className='flex flex-col gap-1 text-xs font-medium'>
          PIN (optional, 4–12 digits)
          <input
            className={field}
            name='pin'
            inputMode='numeric'
            autoComplete='off'
            pattern='\d{4,12}'
            value={values.pin}
            onChange={event => set({ pin: event.target.value })}
          />
        </label>
        <div className='flex flex-col justify-end gap-2'>
          <label className='flex items-center gap-2 text-sm'>
            <input type='checkbox' checked={values.chapters} onChange={event => set({ chapters: event.target.checked })} />
            Chapter list
          </label>
          <Button type='submit' disabled={pending} data-walkthrough-share-create>
            Make link
          </Button>
        </div>
      </form>

      {made ? (
        <div className='flex flex-col gap-2 rounded-md border border-emerald-300 bg-emerald-50 p-3 text-sm text-emerald-950'>
          <span className='font-medium'>Copy this link now. It is shown only once.</span>
          <div className='flex gap-2'>
            <input className={field + ' font-mono'} readOnly value={made} onFocus={event => event.target.select()} data-walkthrough-share-url />
            <Button
              type='button'
              variant='outline'
              onClick={() => {
                void navigator.clipboard?.writeText(made).then(() => toast('success', 'Link copied.'))
              }}
            >
              Copy
            </Button>
          </div>
        </div>
      ) : null}

      <div className='overflow-x-auto rounded-md border'>
        <table className='w-full text-sm' data-walkthrough-share-links>
          <thead className='bg-muted/50 text-left'>
            <tr>
              <th className='p-2'>Name</th>
              <th className='p-2'>Status</th>
              <th className='p-2'>Expires</th>
              <th className='p-2'>Views</th>
              <th className='p-2'>Last viewed</th>
              <th className='p-2' />
            </tr>
          </thead>
          <tbody>
            {links.length ? (
              links.map(link => {
                const status = shareStatus(link)

                return (
                  <tr key={link.id} className='border-t' data-walkthrough-share-row={link.label} data-status={status}>
                    <td className='p-2'>
                      {link.label}
                      {link.pin ? <span className='text-textSecondary ml-2 text-xs'>PIN</span> : null}
                    </td>
                    <td className='p-2'>{status === 'open' ? 'Open' : status === 'expired' ? 'Expired' : 'Revoked'}</td>
                    <td className='p-2'>{when(link.expires_at)}</td>
                    <td className='p-2'>{link.view_count}</td>
                    <td className='p-2'>{when(link.last_viewed_at)}</td>
                    <td className='p-2 text-right'>
                      {status === 'open' ? (
                        <Button
                          type='button'
                          size='sm'
                          variant='outline'
                          disabled={pending}
                          data-walkthrough-share-revoke={link.label}
                          onClick={() => {
                            if (!window.confirm(`Revoke "${link.label}"? The link stops working at once.`)) return
                            startTransition(async () => {
                              const result = await revokeShareLink(link.id)

                              if (result.error) return void toast('error', result.error)
                              toast('success', result.message || 'Revoked.')
                              router.refresh()
                            })
                          }}
                        >
                          Revoke
                        </Button>
                      ) : null}
                    </td>
                  </tr>
                )
              })
            ) : (
              <tr>
                <td className='text-textSecondary p-3' colSpan={6}>
                  No share links yet.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </section>
  )
}

export default ShareLinksPanel
