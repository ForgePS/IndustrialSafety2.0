'use client'

import { useEffect, useState, useTransition } from 'react'

import { useRouter } from 'next/navigation'
import { TbSearch, TbUserPlus, TbX } from 'react-icons/tb'
import { Button } from '@repo/ui/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@repo/ui/components/ui/card'
import { Input } from '@repo/ui/components/ui/input'
import { Label } from '@repo/ui/components/ui/label'
import { Textarea } from '@repo/ui/components/ui/textarea'
import { toast } from '@repo/ui/utils/toast'

import { assignFormToPeople, cancelFormAssignment, previewFormAssignment, searchPeopleToAssign } from '@/app/(back)/forms/assignmentActions'
import type { AssigneeResolution } from '@/lib/forgeFormAssignmentRules'
import { MAX_ASSIGNMENT_NOTE, parseEmployeeNumbers, unassignedCount } from '@/lib/forgeFormAssignmentRules'
import type { AssignablePersonOption } from '@/lib/forgeFormAssignments'

const selectClass = 'border-input bg-background h-10 w-full rounded-md border px-3 text-sm'

const plural = (count: number, one: string, many = `${one}s`) => `${count.toLocaleString('en-US')} ${count === 1 ? one : many}`

/** What the employee numbers resolved to: who gets the form and why the others don't. */
export const AssignmentReport = ({ resolution, done }: { resolution: AssigneeResolution; done: boolean }) => {
  const groups: { key: string; title: string; items: string[] }[] = [
    { key: 'unknown', title: 'No one has these employee numbers', items: resolution.unknown },
    {
      key: 'ambiguous',
      title: 'These numbers match more than one person; nobody was picked',
      items: resolution.ambiguous.map(item => `${item.raw}: ${item.matches.map(match => `${match.name} (${match.employeeNumber})`).join(', ')}`)
    },
    { key: 'inactive', title: 'Not active employees', items: resolution.inactive.map(item => `${item.raw}: ${item.name} (${item.status.replace(/_/g, ' ')})`) },
    { key: 'outOfScope', title: 'Outside your locations or divisions', items: resolution.outOfScope.map(item => `${item.raw}: ${item.name}`) },
    { key: 'alreadyAssigned', title: 'Already owe this form', items: resolution.alreadyAssigned.map(item => `${item.raw}: ${item.name}`) },
    { key: 'repeated', title: 'Entered more than once (counted once)', items: resolution.repeated }
  ].filter(group => group.items.length)

  return (
    <div className='flex flex-col gap-3 text-sm' data-testid='assignment-report'>
      <div data-testid='assignment-report-summary' className='text-textPrimary font-semibold'>
        {done ? `Assigned to ${plural(resolution.assignable.length, 'person', 'people')}.` : `Will assign to ${plural(resolution.assignable.length, 'person', 'people')}.`}
        {unassignedCount(resolution) ? ` ${plural(unassignedCount(resolution), 'number')} not assigned.` : ''}
      </div>
      {resolution.assignable.length ? (
        <details open={resolution.assignable.length <= 20}>
          <summary className='text-textSecondary cursor-pointer'>{done ? 'Assigned' : 'To assign'} ({resolution.assignable.length.toLocaleString('en-US')})</summary>
          <ul className='mt-1 max-h-48 list-inside list-disc overflow-auto' data-testid='assignment-report-assignable'>
            {resolution.assignable.map(person => (
              <li key={person.personnelId}>
                {person.name} ({person.employeeNumber})
              </li>
            ))}
          </ul>
        </details>
      ) : null}
      {groups.map(group => (
        <div key={group.key} className='text-warning' data-testid={`assignment-report-${group.key}`}>
          <div className='font-semibold'>
            {group.title} ({group.items.length.toLocaleString('en-US')})
          </div>
          <ul className='max-h-40 list-inside list-disc overflow-auto'>
            {group.items.map(item => (
              <li key={item}>{item}</li>
            ))}
          </ul>
        </div>
      ))}
    </div>
  )
}

/** Assign a published form to people by employee number: type or paste numbers, or pick people by name. */
const FormAssignPanel = ({ templates, initialTemplateId }: { templates: { id: string; title: string }[]; initialTemplateId: string }) => {
  const router = useRouter()
  const [chosenId, setTemplateId] = useState(initialTemplateId || templates[0]?.id || '')

  // The select always shows a listed form, so act on one: a chosen id that isn't listed (no longer published, or from
  // the URL) falls back to the first form, as the select displays it.
  const templateId = templates.some(template => template.id === chosenId) ? chosenId : templates[0]?.id || ''
  const [numbers, setNumbers] = useState('')
  const [dueDate, setDueDate] = useState('')
  const [note, setNote] = useState('')
  const [search, setSearch] = useState('')
  const [matches, setMatches] = useState<AssignablePersonOption[]>([])
  const [report, setReport] = useState<{ resolution: AssigneeResolution; done: boolean } | null>(null)
  const [pending, startTransition] = useTransition()
  const entered = parseEmployeeNumbers(numbers).entries.length

  // Name / number search for the picker, a moment after typing stops.
  useEffect(() => {
    const term = search.trim()

    if (term.length < 2) {
      setMatches([])

      return
    }

    let stale = false

    const timer = setTimeout(async () => {
      const result = await searchPeopleToAssign(term)

      if (!stale) setMatches(result.ok ? result.people : [])
    }, 250)

    return () => {
      stale = true
      clearTimeout(timer)
    }
  }, [search])

  const pick = (person: AssignablePersonOption) => {
    const current = parseEmployeeNumbers(numbers).entries.map(entry => entry.raw)

    setNumbers([...current, person.employeeNumber].join('\n'))
    setReport(null)
  }

  const check = () =>
    startTransition(async () => {
      const result = await previewFormAssignment({ templateId, employeeNumbers: numbers })

      if (!result.ok) {
        toast('error', result.error)

        return
      }

      setReport({ resolution: result.resolution, done: false })
    })

  const assign = () =>
    startTransition(async () => {
      const result = await assignFormToPeople({ templateId, employeeNumbers: numbers, dueDate, note })

      if (!result.ok) {
        toast('error', result.error)

        return
      }

      setReport({ resolution: result.resolution, done: true })

      if (result.created) {
        toast('success', `${result.templateTitle} assigned to ${plural(result.created, 'person', 'people')}.`)
        setNumbers('')
        router.refresh()
      } else {
        toast('error', 'Nobody was assigned. See the list below.')
      }
    })

  if (!templates.length) {
    return (
      <Card>
        <CardHeader>
          <CardTitle>Assign a form</CardTitle>
          <CardDescription>There are no published forms to assign yet. A form manager publishes forms under Manage templates.</CardDescription>
        </CardHeader>
      </Card>
    )
  }

  return (
    <Card data-testid='form-assign-panel'>
      <CardHeader>
        <CardTitle>Assign a form</CardTitle>
        <CardDescription>
          Enter employee numbers (one per line, or separated by commas or spaces), or find people by name. Each person then sees the form under Assigned to me, and on the employee kiosk.
        </CardDescription>
      </CardHeader>
      <CardContent className='flex flex-col gap-4'>
        <div className='grid gap-4 md:grid-cols-[1fr_200px]'>
          <div className='flex flex-col gap-2'>
            <Label htmlFor='assign-form'>Form</Label>
            <select
              id='assign-form'
              className={selectClass}
              value={templateId}
              onChange={event => {
                setTemplateId(event.target.value)
                setReport(null)
              }}
            >
              {templates.map(template => (
                <option key={template.id} value={template.id}>
                  {template.title}
                </option>
              ))}
            </select>
          </div>
          <div className='flex flex-col gap-2'>
            <Label htmlFor='assign-due'>Due date (optional)</Label>
            <Input id='assign-due' type='date' value={dueDate} onChange={event => setDueDate(event.target.value)} />
          </div>
        </div>

        <div className='grid gap-4 md:grid-cols-2'>
          <div className='flex flex-col gap-2'>
            <Label htmlFor='assign-numbers'>Employee numbers</Label>
            <Textarea
              id='assign-numbers'
              rows={6}
              value={numbers}
              onChange={event => {
                setNumbers(event.target.value)
                setReport(null)
              }}
              placeholder={'1001\n1002\nEMP-0042'}
            />
            <div className='text-textSecondary text-xs'>{plural(entered, 'employee number')} entered</div>
          </div>
          <div className='flex flex-col gap-2'>
            <Label htmlFor='assign-search'>Find people</Label>
            <div className='relative'>
              <TbSearch className='text-textSecondary absolute left-3 top-1/2 -translate-y-1/2' />
              <Input id='assign-search' className='pl-10' value={search} onChange={event => setSearch(event.target.value)} placeholder='Name or employee number' />
            </div>
            <ul className='flex max-h-44 flex-col gap-1 overflow-auto' data-testid='assign-search-results'>
              {matches.map(person => (
                <li key={person.id}>
                  <button
                    type='button'
                    onClick={() => pick(person)}
                    className='hover:bg-muted flex w-full items-center justify-between gap-2 rounded-md px-2 py-1 text-left text-sm'
                  >
                    <span>
                      {person.name} <span className='text-textSecondary'>({person.employeeNumber})</span>
                      {person.locationName ? <span className='text-textSecondary'> · {person.locationName}</span> : null}
                    </span>
                    <TbUserPlus />
                  </button>
                </li>
              ))}
              {search.trim().length >= 2 && !matches.length ? <li className='text-textSecondary text-sm'>No matching active employees.</li> : null}
            </ul>
          </div>
        </div>

        <div className='flex flex-col gap-2'>
          <Label htmlFor='assign-note'>Note to the employees (optional)</Label>
          <Textarea id='assign-note' rows={2} maxLength={MAX_ASSIGNMENT_NOTE} value={note} onChange={event => setNote(event.target.value)} />
        </div>

        <div className='flex flex-wrap gap-2'>
          <Button type='button' variant='outline' disabled={pending || !entered || !templateId} onClick={check}>
            Check numbers
          </Button>
          <Button type='button' disabled={pending || !entered || !templateId} onClick={assign}>
            Assign
          </Button>
        </div>

        {report ? <AssignmentReport resolution={report.resolution} done={report.done} /> : null}
      </CardContent>
    </Card>
  )
}

/** Cancels one open assignment. */
export const CancelAssignmentButton = ({ assignmentId }: { assignmentId: string }) => {
  const router = useRouter()
  const [pending, startTransition] = useTransition()

  return (
    <Button
      type='button'
      size='sm'
      variant='ghost'
      disabled={pending}
      onClick={() => {
        if (!window.confirm('Cancel this assignment? The person will no longer owe this form.')) return

        startTransition(async () => {
          const result = await cancelFormAssignment(assignmentId)

          if (!result.ok) toast('error', result.error)
          else {
            toast('success', 'Assignment cancelled.')
            router.refresh()
          }
        })
      }}
    >
      <TbX />
      Cancel
    </Button>
  )
}

export default FormAssignPanel
