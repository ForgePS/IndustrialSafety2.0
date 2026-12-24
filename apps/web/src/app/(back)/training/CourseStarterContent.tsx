'use client'

import { useRef, useState, useTransition } from 'react'
import type { Dispatch, SetStateAction } from 'react'

import { Button } from '@repo/ui/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@repo/ui/components/ui/card'
import { Input } from '@repo/ui/components/ui/input'
import { Label } from '@repo/ui/components/ui/label'
import { Textarea } from '@repo/ui/components/ui/textarea'
import { toast } from '@repo/ui/utils/toast'

import { previewQuestionImport } from './courses/[id]/content/libraryActions'
import { materialFileError, QUESTION_IMPORT_MAX, QUESTION_MAX_CHOICES, starterQuestionBlank } from '@/lib/forgeTrainingReportRules'
import type { StarterQuestion } from '@/lib/forgeTrainingReportRules'

/** A chosen file. materialId is set once it has been uploaded, so a retry does not upload it twice. */
export type StarterFile = { key: string; file: File; title: string; materialId?: string }

const LETTERS = 'ABCDEF'

// The file goes through a server action, and Next.js refuses those over 1 MB.
const QUESTION_FILE_MAX_BYTES = 900 * 1024

const SAMPLE = `1. What is lockout/tagout for?
A) Speed up repairs
B) Control hazardous energy
Answer: B`

const sizeLabel = (bytes: number) => (bytes < 1_048_576 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1_048_576).toFixed(1)} MB`)

/** Study materials and test questions on the New Course page. Nothing is sent until the course is saved. */
const CourseStarterContent = ({
  files,
  onFiles,
  questions,
  onQuestions,
  disabled
}: {
  files: StarterFile[]
  onFiles: Dispatch<SetStateAction<StarterFile[]>>
  questions: StarterQuestion[]
  onQuestions: Dispatch<SetStateAction<StarterQuestion[]>>
  disabled: boolean
}) => {
  const materialRef = useRef<HTMLInputElement>(null)
  const importRef = useRef<HTMLInputElement>(null)
  const [reading, startReading] = useTransition()
  const [pasting, setPasting] = useState(false)
  const [pasted, setPasted] = useState('')
  const [importErrors, setImportErrors] = useState<string[]>([])

  const addFiles = (chosen: File[]) => {
    for (const error of chosen.map(materialFileError)) if (error) toast('error', error)

    const added = chosen
      .filter(file => !materialFileError(file))
      .map(file => ({ key: crypto.randomUUID(), file, title: file.name.replace(/\.[^.]+$/, '') }))

    onFiles(current => [...current, ...added])
  }

  const setQuestion = (index: number, change: Partial<StarterQuestion>) =>
    onQuestions(current => current.map((question, position) => (position === index ? { ...question, ...change } : question)))

  const readQuestions = (source: { file?: File; text?: string }) => {
    if (source.file && source.file.size > QUESTION_FILE_MAX_BYTES) {
      setImportErrors([`${source.file.name} is over 900 KB. Paste the questions instead, or split the file.`])

      return
    }

    startReading(async () => {
      const form = new FormData()

      form.set('text', source.text || '')
      if (source.file) form.set('file', source.file)

      const result = await previewQuestionImport(form).catch(() => ({ questions: [], errors: ['Unable to read the questions. Try again.'] }))

      setImportErrors(result.errors)
      if (result.errors.length) return

      const kept = questions.filter(question => !starterQuestionBlank(question))

      if (kept.length + result.questions.length > QUESTION_IMPORT_MAX) {
        setImportErrors([`A new course can start with up to ${QUESTION_IMPORT_MAX} questions.`])

        return
      }

      onQuestions([
        ...kept,
        ...result.questions.map(question => ({ stem: question.stem, choices: question.choices, correct_index: question.correctIndex, explanation: question.explanation || '' }))
      ])
      setPasted('')
      setPasting(false)
      toast('success', `${result.questions.length} question${result.questions.length === 1 ? '' : 's'} read. Check them below, then save the course.`)
    })
  }

  const locked = disabled || reading

  return (
    <>
      <Card data-testid='starter-materials'>
        <CardHeader>
          <CardTitle>Study Materials</CardTitle>
          <CardDescription>Files learners review before the test. PDF, image, MP4 video or text, up to 50 MB each. Save PowerPoint and Word files as PDF first.</CardDescription>
        </CardHeader>
        <CardContent className='flex flex-col gap-4'>
          {files.map(item => (
            <div key={item.key} className='flex flex-wrap items-center gap-3 rounded-lg border p-3'>
              <div className='min-w-0 flex-1'>
                <Input
                  aria-label={`Title for ${item.file.name}`}
                  value={item.title}
                  maxLength={300}
                  disabled={locked || Boolean(item.materialId)}
                  onChange={event => onFiles(current => current.map(row => (row.key === item.key ? { ...row, title: event.target.value } : row)))}
                />
                <div className='text-textSecondary mt-1 text-xs'>{item.file.name} · {sizeLabel(item.file.size)}</div>
              </div>
              {item.materialId ? (
                <span className='text-success text-sm'>Uploaded</span>
              ) : (
                <Button type='button' size='sm' variant='outline' disabled={locked} onClick={() => onFiles(current => current.filter(row => row.key !== item.key))}>Remove</Button>
              )}
            </div>
          ))}
          <div>
            <input
              ref={materialRef}
              type='file'
              multiple
              className='hidden'
              aria-label='Study material files'
              accept='.pdf,.png,.jpg,.jpeg,.webp,.mp4,.txt'
              onChange={event => {
                addFiles(Array.from(event.target.files || []))
                event.target.value = ''
              }}
            />
            <Button type='button' variant='outline' disabled={locked} onClick={() => materialRef.current?.click()}>Choose Files</Button>
          </div>
        </CardContent>
      </Card>

      <Card data-testid='starter-questions'>
        <CardHeader>
          <CardTitle>Test Questions{questions.length ? ` (${questions.length})` : ''}</CardTitle>
          <CardDescription>Type questions and answers, or import them from a .txt, .csv or .pdf file. Select the circle next to the correct answer.</CardDescription>
        </CardHeader>
        <CardContent className='flex flex-col gap-4'>
          {questions.map((question, index) => (
            <fieldset key={index} className='flex flex-col gap-3 rounded-lg border p-4' disabled={locked} data-starter-question={index + 1}>
              <div className='flex items-center justify-between gap-3'>
                <Label htmlFor={`starter-stem-${index}`}>Question {index + 1}</Label>
                <Button type='button' size='sm' variant='outline' onClick={() => onQuestions(current => current.filter((_, position) => position !== index))}>Remove</Button>
              </div>
              <Textarea id={`starter-stem-${index}`} rows={2} maxLength={2000} value={question.stem} onChange={event => setQuestion(index, { stem: event.target.value })} />
              <div className='grid grid-cols-1 gap-3 md:grid-cols-2'>
                {question.choices.map((choice, choiceIndex) => (
                  <div key={choiceIndex} className='flex items-center gap-3'>
                    <input
                      type='radio'
                      name={`starter-correct-${index}`}
                      aria-label={`Answer ${LETTERS[choiceIndex]} is correct`}
                      checked={question.correct_index === choiceIndex}
                      onChange={() => setQuestion(index, { correct_index: choiceIndex })}
                    />
                    <Input
                      aria-label={`Answer ${LETTERS[choiceIndex]}`}
                      placeholder={`Answer ${LETTERS[choiceIndex]}`}
                      maxLength={500}
                      value={choice}
                      onChange={event => setQuestion(index, { choices: question.choices.map((value, position) => (position === choiceIndex ? event.target.value : value)) })}
                    />
                  </div>
                ))}
              </div>
              {question.choices.length < QUESTION_MAX_CHOICES ? (
                <div><Button type='button' size='sm' variant='outline' onClick={() => setQuestion(index, { choices: [...question.choices, ''] })}>Add Answer</Button></div>
              ) : null}
              <Input aria-label='Explanation' placeholder='Explanation, shown after a pass (optional)' maxLength={2000} value={question.explanation} onChange={event => setQuestion(index, { explanation: event.target.value })} />
            </fieldset>
          ))}

          {pasting ? (
            <div className='flex flex-col gap-3'>
              <Textarea aria-label='Questions to import' rows={8} placeholder={SAMPLE} value={pasted} disabled={locked} onChange={event => setPasted(event.target.value)} />
              <div className='flex gap-3'>
                <Button type='button' size='sm' disabled={locked || !pasted.trim()} onClick={() => readQuestions({ text: pasted })}>{reading ? 'Reading...' : 'Read Questions'}</Button>
                <Button type='button' size='sm' variant='outline' disabled={locked} onClick={() => setPasting(false)}>Close</Button>
              </div>
            </div>
          ) : null}

          {importErrors.length ? (
            <ul className='text-destructive list-disc pl-5 text-sm' data-import-errors>
              {importErrors.map(error => <li key={error}>{error}</li>)}
            </ul>
          ) : null}

          <div className='flex flex-wrap gap-3'>
            <input
              ref={importRef}
              type='file'
              className='hidden'
              aria-label='Question file'
              accept='.txt,.csv,.pdf'
              onChange={event => {
                const file = event.target.files?.[0]

                event.target.value = ''
                if (file) readQuestions({ file })
              }}
            />
            <Button type='button' variant='outline' disabled={locked || questions.length >= QUESTION_IMPORT_MAX} onClick={() => onQuestions(current => [...current, { stem: '', choices: ['', '', '', ''], correct_index: 0, explanation: '' }])}>Add Question</Button>
            <Button type='button' variant='outline' disabled={locked} onClick={() => importRef.current?.click()}>{reading ? 'Reading...' : 'Import from File'}</Button>
            {pasting ? null : <Button type='button' variant='outline' disabled={locked} onClick={() => setPasting(true)}>Paste Questions</Button>}
          </div>
        </CardContent>
      </Card>
    </>
  )
}

export default CourseStarterContent
