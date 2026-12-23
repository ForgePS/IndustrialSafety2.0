'use client'

import { useState } from 'react'

import { TbChevronDown } from 'react-icons/tb'

import { Popover, PopoverContent, PopoverTrigger } from '@repo/ui/components/ui/popover'

type Course = { id: string; title: string; is_active: boolean }

/** Several courses for a report's search form: each chosen one is sent as its own `course` value; none means any. */
const CoursePicker = ({ courses, chosen, max }: { courses: Course[]; chosen: string[]; max: number }) => {
  const [selected, setSelected] = useState(() => chosen.filter(id => courses.some(course => course.id === id)))
  const [search, setSearch] = useState('')

  const needle = search.trim().toLowerCase()
  const shown = needle ? courses.filter(course => course.title.toLowerCase().includes(needle)) : courses
  const titles = courses.filter(course => selected.includes(course.id)).map(course => course.title)
  const full = selected.length >= max

  const toggle = (id: string) => setSelected(now => (now.includes(id) ? now.filter(item => item !== id) : [...now, id]))

  return (
    <>
      {selected.map(id => (
        <input key={id} type='hidden' name='course' value={id} />
      ))}
      <Popover onOpenChange={open => (open ? setSearch('') : undefined)}>
        <PopoverTrigger asChild>
          <button
            type='button'
            data-course-picker
            title={titles.join('\n') || undefined}
            className='border-input bg-card flex h-[38px] w-64 max-w-full items-center justify-between gap-2 rounded-md border px-3 text-sm'
          >
            <span className='truncate'>
              <span className='sr-only'>Courses: </span>
              {titles.length === 0 ? 'Any course' : titles.length === 1 ? titles[0] : `${titles.length} courses`}
            </span>
            <TbChevronDown aria-hidden className='shrink-0' />
          </button>
        </PopoverTrigger>
        <PopoverContent align='start' aria-label='Choose courses' className='w-80 max-w-[calc(100vw-2rem)] p-3'>
          <input
            aria-label='Find a course'
            value={search}
            onChange={event => setSearch(event.target.value)}
            placeholder='Find a course'
            className='border-input bg-card h-[38px] w-full rounded-md border px-3 text-sm'
          />
          <div className='mt-2 max-h-72 overflow-y-auto'>
            {shown.map(course => (
              <label key={course.id} className='hover:bg-accent flex cursor-pointer items-start gap-2 rounded-md px-2 py-1.5 text-sm'>
                <input
                  type='checkbox'
                  className='accent-primary mt-0.5 size-4 shrink-0'
                  checked={selected.includes(course.id)}
                  disabled={full && !selected.includes(course.id)}
                  onChange={() => toggle(course.id)}
                />
                <span>
                  {course.title}
                  {course.is_active ? '' : ' (inactive)'}
                </span>
              </label>
            ))}
            {shown.length ? null : <p className='text-textSecondary px-2 py-3 text-sm'>No courses match.</p>}
          </div>
          <div className='text-textSecondary mt-2 flex items-center justify-between text-xs'>
            <span>{full ? `${max} chosen, the most at once` : selected.length ? `${selected.length} chosen` : 'None chosen: any course'}</span>
            {selected.length ? (
              <button type='button' className='text-primary hover:underline' onClick={() => setSelected([])}>
                Clear courses
              </button>
            ) : null}
          </div>
        </PopoverContent>
      </Popover>
    </>
  )
}

export default CoursePicker
