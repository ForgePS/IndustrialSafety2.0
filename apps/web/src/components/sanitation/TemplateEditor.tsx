'use client'

import { useState, useTransition } from 'react'

import { useRouter } from 'next/navigation'
import { Button } from '@repo/ui/components/ui/button'
import { toast } from '@repo/ui/utils/toast'

import { saveTemplate } from '@/app/(back)/sanitation/actions'
import type { Question, Section } from '@/lib/forgeSanitationRules'
import { questionId, sectionsProblem, TEMPLATE_CATEGORIES } from '@/lib/forgeSanitationRules'

import { field } from './SanitationBits'

/**
 * Port slice 30a: write a company checklist, or a copy of a built-in one. Saving a change to the questions makes a
 * new version; inspections already started keep the questions they started with.
 */

type Values = { code: string; name: string; category: string; description: string; sections: Section[]; copied_from_id?: string }

const allIds = (sections: Section[]) => sections.flatMap(section => section.questions.map(question => question.id))

const newQuestion = (sections: Section[]): Question => ({ id: questionId('question', allIds(sections)), label: '', riskLevel: 'minor' })

const InspectionTemplateEditor = ({ templateId, initial }: { templateId?: string; initial: Values }) => {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [values, setValues] = useState<Values>(initial)

  const setSections = (change: (sections: Section[]) => Section[]) => setValues(current => ({ ...current, sections: change(current.sections) }))

  const setSection = (index: number, change: Partial<Section>) =>
    setSections(sections => sections.map((section, i) => (i === index ? { ...section, ...change } : section)))

  const setQuestion = (sectionIndex: number, questionIndex: number, change: Partial<Question>) =>
    setSections(sections =>
      sections.map((section, i) =>
        i === sectionIndex ? { ...section, questions: section.questions.map((question, j) => (j === questionIndex ? { ...question, ...change } : question)) } : section
      )
    )

  const move = <T,>(list: T[], from: number, to: number) => {
    if (to < 0 || to >= list.length) return list
    const next = [...list]
    const [item] = next.splice(from, 1)

    next.splice(to, 0, item)

    return next
  }

  // A new question's id follows its label until it is saved; saved ids never change, so answers keep their question.
  const saved = new Set(allIds(initial.sections))

  return (
    <form
      className='flex flex-col gap-6'
      data-template-editor={templateId ? 'edit' : 'new'}
      onSubmit={event => {
        event.preventDefault()
        if (!values.name.trim()) return void toast('error', 'Give the checklist a name.')
        const problem = sectionsProblem(values.sections)

        if (problem) return void toast('error', problem)
        startTransition(async () => {
          const result = await saveTemplate(templateId || null, values)

          if (result.error) return void toast('error', result.error)
          toast('success', result.message || 'Saved.')
          router.push('/sanitation/templates/' + (result.id || templateId))
          router.refresh()
        })
      }}
    >
      <div className='grid max-w-3xl gap-4 md:grid-cols-2'>
        <label className='flex flex-col gap-1 text-sm font-medium'>
          Name
          <input name='name' value={values.name} onChange={event => setValues(current => ({ ...current, name: event.target.value }))} className={field} maxLength={200} required />
        </label>
        <label className='flex flex-col gap-1 text-sm font-medium'>
          Code
          <input name='code' value={values.code} onChange={event => setValues(current => ({ ...current, code: event.target.value }))} className={field} maxLength={40} />
        </label>
        <label className='flex flex-col gap-1 text-sm font-medium'>
          Category
          <select name='category' value={values.category} onChange={event => setValues(current => ({ ...current, category: event.target.value }))} className={field}>
            {Object.entries(TEMPLATE_CATEGORIES).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <p className='text-textSecondary self-end pb-2 text-xs'>Pre-operational checklists release or hold production.</p>
        <label className='flex flex-col gap-1 text-sm font-medium md:col-span-2'>
          Description
          <textarea
            name='description'
            value={values.description}
            onChange={event => setValues(current => ({ ...current, description: event.target.value }))}
            className={field}
            rows={2}
            maxLength={2000}
          />
        </label>
      </div>

      {values.sections.map((section, sectionIndex) => (
        <fieldset key={sectionIndex} className='flex flex-col gap-3 rounded-md border p-4' data-section={sectionIndex}>
          <div className='flex flex-wrap items-end gap-2'>
            <label className='flex flex-1 flex-col gap-1 text-sm font-medium'>
              Section {sectionIndex + 1}
              <input value={section.title} onChange={event => setSection(sectionIndex, { title: event.target.value })} className={field} maxLength={200} placeholder='Section title' />
            </label>
            <Button type='button' variant='outline' size='sm' onClick={() => setSections(sections => move(sections, sectionIndex, sectionIndex - 1))} aria-label='Move section up'>
              ↑
            </Button>
            <Button type='button' variant='outline' size='sm' onClick={() => setSections(sections => move(sections, sectionIndex, sectionIndex + 1))} aria-label='Move section down'>
              ↓
            </Button>
            <Button type='button' variant='outline' size='sm' onClick={() => setSections(sections => sections.filter((_, i) => i !== sectionIndex))}>
              Remove section
            </Button>
          </div>
          {section.questions.map((question, questionIndex) => (
            <div key={questionIndex} className='grid gap-2 rounded-md border p-3 md:grid-cols-6' data-question-editor={question.id}>
              <label className='flex flex-col gap-1 text-sm font-medium md:col-span-4'>
                Question
                <input
                  value={question.label}
                  data-question-label
                  onChange={event => {
                    const label = event.target.value

                    setQuestion(sectionIndex, questionIndex, {
                      label,
                      ...(saved.has(question.id)
                        ? {}
                        : { id: questionId(label, allIds(values.sections).filter(id => id !== question.id)) })
                    })
                  }}
                  className={field}
                  maxLength={300}
                />
              </label>
              <label className='flex flex-col gap-1 text-sm font-medium md:col-span-2'>
                Risk if it fails
                <select
                  value={question.riskLevel}
                  onChange={event => setQuestion(sectionIndex, questionIndex, { riskLevel: event.target.value as Question['riskLevel'] })}
                  className={field}
                >
                  <option value='critical'>Critical (score 0)</option>
                  <option value='major'>Major (−10)</option>
                  <option value='minor'>Minor (−2)</option>
                </select>
              </label>
              <label className='flex flex-col gap-1 text-sm font-medium md:col-span-4'>
                What to check
                <textarea
                  value={question.description || ''}
                  onChange={event => setQuestion(sectionIndex, questionIndex, { description: event.target.value })}
                  className={field}
                  rows={2}
                  maxLength={2000}
                />
              </label>
              <label className='flex flex-col gap-1 text-sm font-medium md:col-span-2'>
                Regulation or standard
                <input
                  value={question.regulationRef || ''}
                  onChange={event => setQuestion(sectionIndex, questionIndex, { regulationRef: event.target.value })}
                  className={field}
                  maxLength={200}
                />
              </label>
              <div className='flex flex-wrap items-center gap-4 text-sm md:col-span-6'>
                {(
                  [
                    ['autoFail', 'Auto-fail (a failure is critical)'],
                    ['photoRequired', 'Photo expected'],
                    ['measurementRequired', 'Dust measurement']
                  ] as const
                ).map(([key, label]) => (
                  <label key={key} className='flex items-center gap-2'>
                    <input type='checkbox' checked={Boolean(question[key])} onChange={event => setQuestion(sectionIndex, questionIndex, { [key]: event.target.checked || undefined })} />
                    {label}
                  </label>
                ))}
                <span className='text-textSecondary text-xs'>Id: {question.id}</span>
                <span className='ml-auto flex gap-1'>
                  <Button
                    type='button'
                    variant='outline'
                    size='sm'
                    aria-label='Move question up'
                    onClick={() => setSection(sectionIndex, { questions: move(section.questions, questionIndex, questionIndex - 1) })}
                  >
                    ↑
                  </Button>
                  <Button
                    type='button'
                    variant='outline'
                    size='sm'
                    aria-label='Move question down'
                    onClick={() => setSection(sectionIndex, { questions: move(section.questions, questionIndex, questionIndex + 1) })}
                  >
                    ↓
                  </Button>
                  <Button type='button' variant='outline' size='sm' onClick={() => setSection(sectionIndex, { questions: section.questions.filter((_, j) => j !== questionIndex) })}>
                    Remove
                  </Button>
                </span>
              </div>
            </div>
          ))}
          <div>
            <Button
              type='button'
              variant='outline'
              size='sm'
              data-add-question
              onClick={() => setSection(sectionIndex, { questions: [...section.questions, newQuestion(values.sections)] })}
            >
              Add question
            </Button>
          </div>
        </fieldset>
      ))}

      <div className='flex flex-wrap gap-2'>
        <Button
          type='button'
          variant='outline'
          data-add-section
          onClick={() =>
            setSections(sections => [
              ...sections,
              { id: questionId('section-' + (sections.length + 1), sections.map(item => item.id)), title: '', questions: [newQuestion(sections)] }
            ])
          }
        >
          Add section
        </Button>
        <Button type='submit' disabled={pending} data-save-template>
          {pending ? 'Saving…' : 'Save checklist'}
        </Button>
        <Button type='button' variant='outline' onClick={() => router.back()}>
          Cancel
        </Button>
      </div>
    </form>
  )
}

export default InspectionTemplateEditor
