import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'

import { DisciplineForm } from '@/components/personnel/DisciplineForms'
import { disciplineAccess, disciplineToday, loadDisciplinePerson } from '@/lib/forgeDiscipline'
import { disciplineCategory, disciplineType } from '@/lib/forgeDisciplineRules'
import { personnelDisplayName } from '@/lib/forgePersonnelStructure'
import { requireTenantPermission } from '@/lib/forgeTenantAuth'

export const metadata: Metadata = { title: 'Record Disciplinary Action' }

/** Port slice 29: record a disciplinary action on a personnel file. */
const NewDisciplinePage = async ({
  params,
  searchParams
}: {
  params: Promise<{ id: string }>
  searchParams: Promise<{ action?: string; category?: string }>
}) => {
  const context = await requireTenantPermission('personnel.discipline.manage')
  const [{ id }, start] = await Promise.all([params, searchParams])
  const organizationId = context.activeOrganization.id
  const person = await loadDisciplinePerson(organizationId, id)

  if (!person || person.archived_at) notFound()

  const { canManage } = await disciplineAccess({
    organizationId,
    userId: context.user.id,
    access: context.access,
    person
  })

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
        initial={{
          // HR's attendance page opens this with the step that is due (slice 49).
          action_type: disciplineType(start.action)?.key || '',
          category: disciplineCategory(start.category)?.key || 'safety',
          action_date: today,
          reason: '',
          details: '',
          issued_by_name: ''
        }}
      />
    </div>
  )
}

export default NewDisciplinePage
