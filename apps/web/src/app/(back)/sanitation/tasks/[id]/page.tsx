import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'

import { TaskWork } from '@/components/sanitation/CleaningForms'
import { PrintButton } from '@/components/sanitation/SanitationButtons'
import { formatDateTime, PhotoStrip, SanitationHeader, SanitationTabs, TaskStatusBadge } from '@/components/sanitation/SanitationBits'
import { activityFor, companyTimeZone, loadArea, locationNames, profilesFor, rightsAt, userNameMap } from '@/lib/forgeSanitation'
import { listSanitationChemicals, loadTask, namesFor, personnelChoices, verificationsFor } from '@/lib/forgeSanitationCleaning'
import { isUuid, VERIFICATION_METHODS } from '@/lib/forgeSanitationRules'
import { sanitationPage } from '@/lib/forgeSanitationServer'

export const metadata: Metadata = { title: 'Cleaning task' }

/** Port slice 30b: one cleaning task: what to clean and how, then start, finish, verify, with its history. */
const TaskPage = async ({ params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params
  const page = await sanitationPage()
  const task = isUuid(id) ? await loadTask(page.organizationId, id) : null

  if (!task || !rightsAt(page.rights, task.location_id).view) notFound()
  const can = rightsAt(page.rights, task.location_id)

  const [locations, area, verifications, activity, chemicals, people, profiles, timeZone, assets, procedures, persons] = await Promise.all([
    locationNames(page.organizationId),
    task.area_id ? loadArea(page.organizationId, task.area_id) : null,
    verificationsFor(task.id),
    activityFor(task.id),
    listSanitationChemicals(page.organizationId),
    personnelChoices(page.organizationId),
    profilesFor(page.organizationId, [task.location_id]),
    companyTimeZone(page.organizationId),
    namesFor('forge_assets', page.organizationId, [task.asset_id]),
    namesFor('forge_loto_procedures', page.organizationId, [task.loto_procedure_id]),
    namesFor('forge_personnel', page.organizationId, [task.assigned_personnel_id])
  ])

  const users = await userNameMap([page.userId, task.started_by, task.completed_by, ...verifications.map(row => row.verified_by), ...activity.map(row => row.actor_user_id)])

  return (
    <div className='flex flex-col gap-6'>
      <SanitationHeader title={`${task.task_number}: ${task.title}`} description={`${locations.get(task.location_id) || ''}${area ? ' · ' + area.name : ''}`}>
        <PrintButton />
      </SanitationHeader>
      <SanitationTabs active='tasks' />
      <div className='flex flex-wrap items-center gap-3 text-sm'>
        <TaskStatusBadge status={task.status} dueAt={task.due_at} />
        <span>Due {formatDateTime(task.due_at, timeZone)}</span>
        <span>Assigned to {task.assigned_personnel_id ? persons.get(task.assigned_personnel_id) : 'anyone'}</span>
        {task.schedule_id ? (
          <Link href={'/sanitation/schedule/' + task.schedule_id + '/edit'} className='text-primary hover:underline'>
            Schedule entry
          </Link>
        ) : (
          <span className='text-textSecondary'>One-off task</span>
        )}
      </div>
      <section className='grid gap-3 rounded-md border p-4 text-sm md:grid-cols-2' data-task-details>
        {task.asset_id ? <p>Equipment: {assets.get(task.asset_id)}</p> : null}
        {task.requires_loto ? (
          <p className='text-destructive'>
            Lockout required{task.loto_procedure_id ? `: ${procedures.get(task.loto_procedure_id)}` : ''}
            {task.loto_confirmed_at ? ` (confirmed ${formatDateTime(task.loto_confirmed_at, timeZone)})` : ''}
          </p>
        ) : null}
        {task.food_contact ? <p>Food-contact surface: food-contact approved chemicals only.</p> : null}
        <p>Verification: {task.verification_required ? VERIFICATION_METHODS[task.verification_method as keyof typeof VERIFICATION_METHODS] || task.verification_method : 'not needed'}</p>
        {task.procedure ? <p className='whitespace-pre-wrap md:col-span-2'>{task.procedure}</p> : null}
      </section>

      {task.completed_at ? (
        <section className='flex flex-col gap-2 rounded-md border p-4 text-sm' data-task-completion>
          <h2 className='text-lg font-semibold'>Cleaning record</h2>
          <p>
            Done {formatDateTime(task.completed_at, timeZone)} by {task.signature?.name || users.get(task.completed_by || '') || ''}
            {task.signature?.kind === 'drawn' ? ' (signed)' : ' (typed name)'}
          </p>
          {task.chemicals_used?.length ? <p>Chemicals: {task.chemicals_used.map(item => `${item.name}${item.concentration ? ' at ' + item.concentration : ''}`).join(', ')}</p> : null}
          {task.issues_found ? <p>Issues found: {task.issues_found}</p> : null}
          {task.notes ? <p>Notes: {task.notes}</p> : null}
          {task.before_photos.length ? (
            <div>
              <p className='font-medium'>Before</p>
              <PhotoStrip photos={task.before_photos} />
            </div>
          ) : null}
          {task.after_photos.length ? (
            <div>
              <p className='font-medium'>After</p>
              <PhotoStrip photos={task.after_photos} />
            </div>
          ) : null}
        </section>
      ) : null}

      {task.cancel_reason ? <p className='text-sm'>Cancelled: {task.cancel_reason}</p> : null}

      <TaskWork
        task={{ ...task, loto_name: task.loto_procedure_id ? procedures.get(task.loto_procedure_id) || null : null }}
        can={{ clean: can.clean, verify: can.verify, manage: can.manage }}
        chemicals={chemicals.map(chemical => ({ id: chemical.id, name: chemical.product_name, food_contact_approved: chemical.food_contact_approved, concentration: chemical.concentration, restricted_area_ids: chemical.restricted_area_ids }))}
        people={people}
        userName={users.get(page.userId) || ''}
        isCleaner={task.completed_by === page.userId}
        independent={profiles.get(task.location_id)?.independent_verification ?? true}
      />

      {verifications.length ? (
        <section className='flex flex-col gap-2' data-verifications>
          <h2 className='text-lg font-semibold'>Verifications</h2>
          {verifications.map(row => (
            <div key={row.id} className='rounded-md border p-3 text-sm' data-verification={row.result}>
              <p className={row.result === 'pass' ? 'text-success font-medium' : 'text-destructive font-medium'}>
                {row.result === 'pass' ? 'Passed' : 'Failed'} · {VERIFICATION_METHODS[row.method as keyof typeof VERIFICATION_METHODS] || row.method}
                {row.atp_rlu !== null ? ` · ${row.atp_rlu} RLU` : ''}
              </p>
              <p>
                {formatDateTime(row.verified_at, timeZone)} by {row.signature?.name || users.get(row.verified_by || '')}
              </p>
              {row.notes ? <p>{row.notes}</p> : null}
              {row.finding_id ? (
                <Link href={'/sanitation/findings/' + row.finding_id} className='text-primary hover:underline'>
                  Finding
                </Link>
              ) : null}
              <PhotoStrip photos={row.photos} />
            </div>
          ))}
        </section>
      ) : null}

      <section className='flex flex-col gap-2 print:hidden'>
        <h2 className='text-lg font-semibold'>Activity</h2>
        <ul className='flex flex-col gap-1 text-sm'>
          {activity.map(row => (
            <li key={row.id}>
              <span className='text-textSecondary'>{formatDateTime(row.created_at, timeZone)}</span> · {row.message}
              {row.actor_user_id ? <span className='text-textSecondary'> · {users.get(row.actor_user_id)}</span> : null}
            </li>
          ))}
        </ul>
      </section>
    </div>
  )
}

export default TaskPage
