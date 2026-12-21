import type { Metadata } from 'next'
import Link from 'next/link'
import { TbChevronRight, TbSearch } from 'react-icons/tb'

import FieldUnavailable from '@/components/field/FieldUnavailable'
import { appPath } from '@/lib/appPath'
import { fieldPage } from '@/lib/forgeField'
import { fieldFormsAvailable, loadFieldForms } from '@/lib/forgeFieldForms'
import { fieldFormPath, formMatchesFieldLocation, groupFormsByCategory, matchesFormSearch } from '@/lib/forgeFieldFormsRules'
import { FORM_SUBMISSION_STATUS_LABELS, type FormSubmissionStatus } from '@/lib/forgeFormRules'

export const metadata: Metadata = { title: 'Forms' }

const formatDay = (iso: string) => new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })

const row = 'hover:bg-actionHover flex min-h-16 items-center gap-3 px-4 py-3'
const list = 'bg-backgroundPaper divide-divider border-divider divide-y overflow-hidden rounded-lg border'

/**
 * Field slice F5: Forms. What's assigned to me, drafts I haven't sent, every form I may fill out (search and
 * categories), and what I sent lately. The same forms as the full site's library, for people with forms.submit.
 */
const FieldForms = async ({ searchParams }: { searchParams: Promise<{ q?: string }> }) => {
  const session = await fieldPage()

  if (!fieldFormsAvailable(session)) return <FieldUnavailable title='Forms' />

  const { q } = await searchParams
  const query = String(q || '').slice(0, 100)
  const { forms, assigned, linked, drafts, sent } = await loadFieldForms(session)
  const here = forms.filter(form => formMatchesFieldLocation(form, session.locationId))
  const groups = groupFormsByCategory(here.filter(form => matchesFormSearch(form, query)))

  return (
    <div className='flex flex-col gap-6'>
      <div>
        <h1 className='text-textPrimary text-2xl font-extrabold'>Forms</h1>
        <p className='text-textSecondary text-sm'>Fill out a form, or finish one you started.</p>
      </div>

      {assigned.length ? (
        <section aria-labelledby='forms-assigned' data-testid='field-forms-assigned'>
          <h2 id='forms-assigned' className='text-textSecondary mb-2 text-sm font-bold uppercase tracking-wide'>
            Assigned to me ({assigned.length})
          </h2>
          <ul className={list}>
            {assigned.map(item => {
              const overdue = item.dueDate && item.dueDate < session.todayIso

              const body = (
                <div className='min-w-0 flex-1'>
                  <p className='text-textPrimary truncate font-semibold'>{item.templateTitle}</p>
                  <p className='text-textSecondary truncate text-sm'>
                    {item.dueDate ? <span className={'font-semibold ' + (overdue ? 'text-red-600' : '')}>{overdue ? 'Overdue · ' : 'Due '}{item.dueDate}</span> : 'No due date'}
                    {item.draftSubmissionId ? ' · Draft started' : ''}
                    {item.assignedByName ? ` · from ${item.assignedByName}` : ''}
                  </p>
                </div>
              )

              return (
                <li key={item.id} data-field-assigned-form={item.templateTitle}>
                  {item.href ? (
                    <Link href={item.href} className={row}>
                      {body}
                      <TbChevronRight className='text-textSecondary shrink-0 text-xl' aria-hidden />
                    </Link>
                  ) : (
                    <div className={row}>
                      {body}
                      <span className='text-textSecondary text-xs'>Not available right now</span>
                    </div>
                  )}
                </li>
              )
            })}
          </ul>
        </section>
      ) : null}

      {drafts.length ? (
        <section aria-labelledby='forms-drafts' data-testid='field-forms-drafts'>
          <h2 id='forms-drafts' className='text-textSecondary mb-2 text-sm font-bold uppercase tracking-wide'>
            My drafts ({drafts.length})
          </h2>
          <ul className={list}>
            {drafts.map(draft => (
              <li key={draft.id} data-field-draft={draft.number}>
                <Link href={draft.href} className={row}>
                  <div className='min-w-0 flex-1'>
                    <p className='text-textPrimary truncate font-semibold'>{draft.title}</p>
                    <p className='text-textSecondary truncate text-sm'>
                      {draft.number} · saved {formatDay(draft.updatedAt)}
                    </p>
                  </div>
                  <TbChevronRight className='text-textSecondary shrink-0 text-xl' aria-hidden />
                </Link>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <section aria-labelledby='forms-all' className='flex flex-col gap-3'>
        <h2 id='forms-all' className='text-textSecondary text-sm font-bold uppercase tracking-wide'>
          {session.locationId ? 'Forms for this location' : 'All forms'} ({here.length})
        </h2>
        <form role='search' action={appPath('/field/forms')} className='relative'>
          <TbSearch className='text-textSecondary pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-xl' aria-hidden />
          <input
            type='search'
            name='q'
            defaultValue={query}
            placeholder='Search forms'
            aria-label='Search forms'
            className='border-divider bg-backgroundPaper h-12 w-full rounded-lg border pl-10 pr-3 text-base'
          />
        </form>
        {groups.length ? (
          groups.map(group => (
            <div key={group.category} data-field-form-category={group.category}>
              <h3 className='text-textPrimary mb-1 text-sm font-bold'>{group.category}</h3>
              <ul className={list}>
                {group.forms.map(form => (
                  <li key={form.id} data-field-form={form.title}>
                    <Link href={fieldFormPath(form.id)} className={row}>
                      <div className='min-w-0 flex-1'>
                        <p className='text-textPrimary truncate font-semibold'>{form.title}</p>
                        <p className='text-textSecondary truncate text-sm'>
                          {form.fieldCount} question{form.fieldCount === 1 ? '' : 's'}
                          {form.description ? ` · ${form.description}` : ''}
                        </p>
                      </div>
                      <TbChevronRight className='text-textSecondary shrink-0 text-xl' aria-hidden />
                    </Link>
                  </li>
                ))}
              </ul>
            </div>
          ))
        ) : (
          <p className='bg-backgroundPaper border-divider text-textSecondary rounded-lg border p-4 text-sm' data-testid='field-forms-none'>
            {query ? `No forms match “${query}”.` : 'No forms have been published yet.'}
          </p>
        )}
      </section>

      {sent.length ? (
        <section aria-labelledby='forms-sent' data-testid='field-forms-sent'>
          <h2 id='forms-sent' className='text-textSecondary mb-2 text-sm font-bold uppercase tracking-wide'>
            Sent lately
          </h2>
          <ul className={list}>
            {sent.map(item => (
              <li key={item.id}>
                <Link href={item.href} className={row}>
                  <div className='min-w-0 flex-1'>
                    <p className='text-textPrimary truncate font-semibold'>{item.title}</p>
                    <p className='text-textSecondary truncate text-sm'>
                      {item.number} · {FORM_SUBMISSION_STATUS_LABELS[item.status as FormSubmissionStatus] || item.status} · {formatDay(item.updatedAt)}
                    </p>
                  </div>
                  <TbChevronRight className='text-textSecondary shrink-0 text-xl' aria-hidden />
                </Link>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {!linked ? (
        <p className='text-textSecondary text-xs' data-testid='field-forms-not-linked'>
          Forms assigned by employee number don&apos;t show here because your sign-in isn&apos;t linked to an employee record. Ask an administrator to link it.
        </p>
      ) : null}
    </div>
  )
}

export default FieldForms
