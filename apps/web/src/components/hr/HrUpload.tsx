'use client'

import { useRef, useState } from 'react'

import { useRouter } from 'next/navigation'
import { TbUpload } from 'react-icons/tb'
import { Button, type ButtonProps } from '@repo/ui/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger
} from '@repo/ui/components/ui/dialog'
import { toast } from '@repo/ui/utils/toast'

import { appPath } from '@/lib/appPath'

import { type Choice, FieldInput } from './HrForm'

/** Slice 49: adds a file to an employee, applicant, case or onboarding step. */
const HrUpload = ({
  owner,
  categories,
  category: only,
  canShare = false,
  label = 'Add file',
  size = 'default',
  variant = 'outline'
}: {
  owner: Record<string, string>
  categories: Choice[]
  category?: string

  /** Offers "the employee can see it". */
  canShare?: boolean
  label?: string
  size?: ButtonProps['size']
  variant?: ButtonProps['variant']
}) => {
  const router = useRouter()
  const input = useRef<HTMLInputElement>(null)
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [category, setCategory] = useState(only || '')
  const [expires, setExpires] = useState('')
  const [shared, setShared] = useState('')

  const upload = async () => {
    const file = input.current?.files?.[0]

    if (!file) return void toast('error', 'Choose a file.')
    if (!category) return void toast('error', 'Choose what kind of file it is.')
    if (file.size > 15 * 1024 * 1024) return void toast('error', 'Files must be under 15 MB.')
    const form = new FormData()

    form.set('file', file)
    form.set('category', category)
    form.set('expires_on', expires)
    form.set('employee_can_see', shared)
    Object.entries(owner).forEach(([key, value]) => form.set(key, value))
    setBusy(true)

    try {
      const response = await fetch(appPath('/hr/files'), { method: 'POST', body: form })
      const result = await response.json().catch(() => ({}))

      if (!response.ok) return void toast('error', result.error || 'The file could not be uploaded.')
      toast('success', 'File added.')
      setOpen(false)
      router.refresh()
    } catch {
      toast('error', 'The file could not be uploaded. Check your connection and try again.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button type='button' variant={variant} size={size}>
          <TbUpload />
          {label}
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle className='text-xl'>{label}</DialogTitle>
          <DialogDescription className='text-textSecondary text-sm'>
            PDF, Word document or photo, up to 15 MB.
          </DialogDescription>
        </DialogHeader>
        <div className='grid gap-4 sm:grid-cols-2'>
          <label className='flex flex-col gap-1 text-sm font-medium sm:col-span-2'>
            File
            <input
              ref={input}
              type='file'
              accept='.pdf,.docx,image/jpeg,image/png,image/webp'
              className='border-input bg-card rounded-md border px-3 py-2 text-sm font-normal'
            />
          </label>
          {only ? null : (
            <FieldInput
              field={{
                name: 'category',
                label: 'Kind',
                type: 'select',
                options: categories,
                half: true,
                required: true
              }}
              value={category}
              onChange={setCategory}
              idPrefix='upload'
            />
          )}
          <FieldInput
            field={{
              name: 'expires',
              label: 'Expires on',
              type: 'date',
              half: true,
              help: 'HR is told 30 days before.'
            }}
            value={expires}
            onChange={setExpires}
            idPrefix='upload'
          />
          {canShare ? (
            <FieldInput
              field={{ name: 'shared', label: 'The employee can see this under My HR', type: 'check' }}
              value={shared}
              onChange={setShared}
              idPrefix='upload'
            />
          ) : null}
        </div>
        <div className='flex justify-end gap-2'>
          <Button type='button' variant='ghost' onClick={() => setOpen(false)}>
            Cancel
          </Button>
          <Button type='button' disabled={busy} onClick={upload}>
            {busy ? 'Uploading…' : 'Add file'}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}

export default HrUpload
