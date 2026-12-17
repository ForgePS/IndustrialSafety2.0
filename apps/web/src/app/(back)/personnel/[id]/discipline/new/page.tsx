import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'

import { DisciplineForm } from '@/components/personnel/DisciplineForms'
import { disciplineAccess, disciplineToday, loadDisciplinePerson } from '@/lib/forgeDiscipline'
import { personnelDisplayName } from '@/lib/forgePersonnelStructure'
import { requireTenantPermission } from '@/lib/forgeTenantAuth'

export const metadata: Metadata = { title: 'Record Disciplinary Action' }

/** Port slice 29: record a disciplinary action on a personnel file. */
const NewDisciplinePage = async ({ params }: { params: Promise<{ id: string }> }) => {
  const context = await requireTenantPermission('personnel.discipline.manage')
  const { id } = await params
  const organizationId = context.activeOrganization.id
  const person = await loadDisciplinePerson(organizationId, id)

  if (!person || person.archived_at) notFound()
  const { canManage } = await disciplineAccess({ organizationId, userId: context.user.id, access: context.access, person })

  if (!canManage) notFound()
  const today = await disciplineToday(organizationId)

  return (
    <div className='flex flex-col gap-6'>
      <div>
        <Link href={'/personnel/' + id} className='text-textSecondary text-sm hover:underline'>
          ← {personnelDisplayName(person as any)}
        </Link>
        <h1 className='text-2xl font-semibold'>Record disciplinary action</h1>
      </div>
      <DisciplineForm
        personnelId={id}
        initial={{ action_type: '', category: 'safety', action_date: today, reason: '', details: '', issued_by_name: '' }}
      />
    </div>
  )
}

export default NewDisciplinePage
