'use client'

import { useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { TbUserPlus } from 'react-icons/tb'
import { Button } from '@repo/ui/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@repo/ui/components/ui/card'
import { Input } from '@repo/ui/components/ui/input'
import { Label } from '@repo/ui/components/ui/label'
import { addTenantUser } from './actions'

type Outcome = { error?: string; message?: string; needsLogin?: boolean }

/** Adds a person to the company by email, with one role. */
const AddUser = ({ organizationId, roles }: { organizationId: string; roles: { id: string; name: string }[] }) => {
  const router = useRouter()
  const [open, setOpen] = useState(false)
  const [pending, startTransition] = useTransition()
  const [outcome, setOutcome] = useState<Outcome | null>(null)

  const submit = (form: HTMLFormElement) => {
    const values = new FormData(form)

    setOutcome(null)
    startTransition(async () => {
      try {
        const result = await addTenantUser({
          organizationId,
          email: String(values.get('email') || ''),
          name: String(values.get('name') || ''),
          roleId: String(values.get('role') || '')
        })

        setOutcome(result)
        if (result.error) return
        form.reset()
        router.refresh()
      } catch {
        setOutcome({ error: 'No answer came back. Check the list below before trying again.' })
        router.refresh()
      }
    })
  }

  if (!open) {
    return (
      <div className='flex justify-end'>
        <Button onClick={() => setOpen(true)}>
          <TbUserPlus />
          Add User
        </Button>
      </div>
    )
  }

  return (
    <Card data-add-user>
      <CardHeader>
        <CardTitle>Add User</CardTitle>
        <CardDescription>They join this company with the role you choose. You can add more roles, exceptions and locations under Manage Access.</CardDescription>
      </CardHeader>
      <CardContent>
        <form
          className='flex flex-col gap-4'
          onSubmit={event => {
            event.preventDefault()
            submit(event.currentTarget)
          }}
        >
          <div className='grid gap-4 md:grid-cols-3'>
            <div className='flex flex-col gap-2'>
              <Label htmlFor='add-user-email'>Email</Label>
              <Input id='add-user-email' name='email' type='email' required maxLength={254} autoComplete='off' />
              <p className='text-textSecondary text-xs'>The one they sign in to Forge with.</p>
            </div>
            <div className='flex flex-col gap-2'>
              <Label htmlFor='add-user-name'>Name</Label>
              <Input id='add-user-name' name='name' required maxLength={200} autoComplete='off' />
              <p className='text-textSecondary text-xs'>Someone already in Forge keeps the name they have.</p>
            </div>
            <div className='flex flex-col gap-2'>
              <Label htmlFor='add-user-role'>Role</Label>
              <select id='add-user-role' name='role' required defaultValue='' className='border-input bg-card text-textSecondary h-[38px] rounded-md border px-3'>
                <option value='' disabled>
                  Choose a role
                </option>
                {roles.map(role => (
                  <option key={role.id} value={role.id}>
                    {role.name}
                  </option>
                ))}
              </select>
              {roles.length ? null : <p className='text-textSecondary text-xs'>This company has no active roles. Add one in the Role Builder first.</p>}
            </div>
          </div>
          {outcome?.error ? (
            <p role='alert' className='text-destructive text-sm'>
              {outcome.error}
            </p>
          ) : null}
          {outcome?.message ? (
            <p role='status' className='text-textPrimary text-sm'>
              {outcome.message}
              {outcome.needsLogin ? ' They haven’t opened Forge 2.0 yet. If they have no Forge login, create one with this email in Forge 1.0 under Settings, Users. They can then sign in.' : ''}
            </p>
          ) : null}
          <div className='flex gap-2'>
            <Button type='submit' disabled={pending || !roles.length}>
              {pending ? 'Adding…' : 'Add User'}
            </Button>
            <Button
              type='button'
              variant='outline'
              disabled={pending}
              onClick={() => {
                setOpen(false)
                setOutcome(null)
              }}
            >
              Close
            </Button>
          </div>
        </form>
      </CardContent>
    </Card>
  )
}

export default AddUser
