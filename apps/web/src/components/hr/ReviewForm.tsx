'use client'

import { useState } from 'react'

import { Button } from '@repo/ui/components/ui/button'

import { saveManagerReview, saveSelfReview } from '@/app/(back)/hr/actions/reviews'
import { RATINGS, type ReviewAnswers, type ReviewQuestion, unanswered } from '@/lib/forgeHrRules'

import { useHrAction } from './HrForm'

/** Slice 49: fill in a review, by the employee about themselves or by the supervisor. Drafts can be saved. */
const ReviewForm = ({
  reviewId,
  mode,
  questions,
  answers: saved,
  selfAnswers,
  summary: savedSummary,
  employee
}: {
  reviewId: string
  mode: 'self' | 'manager'
  questions: ReviewQuestion[]
  answers: ReviewAnswers

  /** What the employee wrote, shown beside each question to the supervisor. */
  selfAnswers?: ReviewAnswers
  summary?: string
  employee: string
}) => {
  const [answers, setAnswers] = useState<ReviewAnswers>(saved)
  const [summary, setSummary] = useState(savedSummary || '')
  const { pending, send } = useHrAction()
  const left = unanswered(questions, answers).length

  const set = (key: string, change: { rating?: number; text?: string }) =>
    setAnswers(current => ({ ...current, [key]: { ...current[key], ...change } }))

  const save = (submit: boolean) => {
    if (
      submit &&
      !window.confirm(
        mode === 'self'
          ? 'Send this to your supervisor? You can’t change it after.'
          : `Share this with ${employee}? You can’t change it after.`
      )
    )
      return
    send(mode === 'self' ? saveSelfReview : saveManagerReview, {
      id: reviewId,
      answers: JSON.stringify(answers),
      summary,
      submit: submit ? '1' : ''
    })
  }

  return (
    <div className='flex flex-col gap-6' data-review-form={mode}>
      {questions.map((question, index) => {
        const theirs = selfAnswers?.[question.key]

        return (
          <fieldset key={question.key} className='border-b pb-6 last:border-0'>
            <legend className='font-semibold'>
              {index + 1}. {question.prompt}
            </legend>
            {question.help ? <p className='text-textSecondary mt-1 text-sm'>{question.help}</p> : null}
            {theirs?.rating || theirs?.text ? (
              <div className='bg-muted/60 mt-3 rounded-lg px-4 py-3 text-sm'>
                <span className='text-textSecondary text-xs'>{employee} said</span>
                {theirs.rating ? (
                  <p className='font-medium'>{`${theirs.rating}: ${RATINGS[theirs.rating - 1]?.label}`}</p>
                ) : null}
                {theirs.text ? <p className='whitespace-pre-wrap'>{theirs.text}</p> : null}
              </div>
            ) : null}
            {question.kind === 'rating' ? (
              <div className='mt-3 grid gap-2 sm:grid-cols-5'>
                {RATINGS.map(rating => {
                  const value = Number(rating.key)
                  const picked = answers[question.key]?.rating === value

                  return (
                    <label
                      key={rating.key}
                      className={
                        'has-[:focus-visible]:outline-primary flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-2 text-sm has-[:focus-visible]:outline sm:flex-col sm:text-center ' +
                        (picked ? 'border-primary bg-primary/10 font-medium' : 'hover:bg-muted/50')
                      }
                    >
                      <input
                        type='radio'
                        name={question.key}
                        className='sr-only'
                        checked={picked}
                        onChange={() => set(question.key, { rating: value })}
                      />
                      <span className={'text-lg font-bold ' + (picked ? 'text-primary' : '')}>{rating.key}</span>
                      <span className='text-xs'>{rating.label}</span>
                    </label>
                  )
                })}
              </div>
            ) : null}
            <textarea
              aria-label={question.kind === 'rating' ? `Comments on ${question.prompt}` : question.prompt}
              placeholder={question.kind === 'rating' ? 'Comments (optional): give an example' : 'Write your answer'}
              value={answers[question.key]?.text || ''}
              onChange={event => set(question.key, { text: event.target.value })}
              rows={question.kind === 'rating' ? 2 : 4}
              maxLength={4000}
              className='border-input bg-card mt-3 w-full rounded-md border px-3 py-2 text-sm'
            />
          </fieldset>
        )
      })}
      {mode === 'manager' ? (
        <label className='flex flex-col gap-1 text-sm font-medium'>
          Overall summary
          <textarea
            value={summary}
            onChange={event => setSummary(event.target.value)}
            rows={4}
            maxLength={6000}
            className='border-input bg-card rounded-md border px-3 py-2 font-normal'
          />
        </label>
      ) : null}
      <div className='flex flex-wrap items-center gap-3'>
        <Button type='button' disabled={pending || left > 0} onClick={() => save(true)}>
          {mode === 'self' ? 'Send to my supervisor' : `Share with ${employee}`}
        </Button>
        <Button type='button' variant='outline' disabled={pending} onClick={() => save(false)}>
          {pending ? 'Saving…' : 'Save draft'}
        </Button>
        <span className='text-textSecondary text-sm'>{left ? `${left} left to answer` : 'Everything is answered'}</span>
      </div>
    </div>
  )
}

export default ReviewForm
