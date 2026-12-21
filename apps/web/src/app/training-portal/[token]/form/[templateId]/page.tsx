import Link from 'next/link'
import { notFound, redirect } from 'next/navigation'
import type { Metadata } from 'next'
import { Button } from '@repo/ui/components/ui/button'

import { portalSubmitForm } from '../../../actions'
import { PortalSignOut } from '../../../PortalControls'
import { loadPortal } from '../../../portalContext'
import KioskFormFill from '@/components/forms/KioskFormFill'
import { kioskDisplaySchema, loadKioskForm } from '@/lib/forgeFormKiosk'

export const metadata: Metadata = { title: 'Employee Kiosk', robots: { index: false, follow: false } }
export const dynamic = 'force-dynamic'

/** A kiosk form (policy acknowledgment) for the employee signed in with their employee number. */
const PortalFormPage = async ({ params }: { params: Promise<{ token: string; templateId: string }> }) => {
  const { token, templateId } = await params
  const { link, session } = await loadPortal(token)

  if (!link || !session) redirect(`/training-portal/${token}`)

  const person = session.forge_personnel
  const loaded = await loadKioskForm(link.organization_id, person, templateId)

  if (!loaded) notFound()

  const name = `${person.first_name || ''} ${person.last_name || ''}`.trim()

  return (
    <main className='bg-background mx-auto flex min-h-screen w-full max-w-3xl flex-col gap-6 px-4 py-10'>
      <div className='flex flex-wrap items-center justify-between gap-3'>
        <Button variant='tonalDefault' asChild><Link href={`/training-portal/${token}`}>Back</Link></Button>
        <PortalSignOut token={token} />
      </div>
      <div>
        <div className='text-primary text-sm font-semibold uppercase tracking-wide'>{link.organizations?.name || ''}</div>
        <h1 className='text-textPrimary mt-1 text-3xl font-bold'>{loaded.version.title}</h1>
        <p className='text-textSecondary mt-1 text-sm' data-testid='kiosk-form-employee'>
          {name}
          {person.employee_number ? ` · Employee ${person.employee_number}` : ''}
        </p>
        {loaded.template.description ? <p className='text-textSecondary mt-3 whitespace-pre-line'>{loaded.template.description}</p> : null}
      </div>
      <KioskFormFill
        doneHref={`/training-portal/${token}`}
        schema={kioskDisplaySchema(loaded.version.schema)}
        employeeName={name}
        submit={portalSubmitForm.bind(null, token, templateId)}
      />
    </main>
  )
}

export default PortalFormPage
