'use client'

import { useState, useTransition } from 'react'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { Button } from '@repo/ui/components/ui/button'
import { toast } from '@repo/ui/utils/toast'

import { saveWalkthroughSettings } from '@/app/(back)/presentation/actions'
import type { WalkthroughSettings } from '@/lib/forgeWalkthroughScript'
import { CLOSING_TEXT_MAX, NARRATION_MAX, SPEED_MAX, SPEED_MIN, VOICE_PROFILES } from '@/lib/forgeWalkthroughScript'

/** Port slice 33: the walkthrough's settings and scene narration (1.0 /settings/presentation and the studio's scene editor). */

type Scene = { id: string; name: string; route: string; narration: string; durationMs: number; card: string | null }

type SceneValues = { narrationText: string; durationSeconds: string; hidden: boolean }

const field = 'bg-background w-full rounded-md border px-3 py-2 text-sm'

const WalkthroughSettingsForm = ({ settings, scenes }: { settings: WalkthroughSettings; scenes: Scene[] }) => {
  const router = useRouter()
  const [pending, startTransition] = useTransition()

  const [values, setValues] = useState({
    enabled: settings.enabled,
    voiceProfile: settings.voiceProfile as string,
    narrationSpeed: String(settings.narrationSpeed),
    captionsDefault: settings.captionsDefault,
    includeIntro: settings.includeIntro,
    includeOutro: settings.includeOutro,
    closingText: settings.closingText || ''
  })

  const [sceneValues, setSceneValues] = useState<Record<string, SceneValues>>(() =>
    Object.fromEntries(
      scenes.map(item => {
        const change = settings.sceneOverrides[item.id] || {}

        return [
          item.id,
          {
            narrationText: change.narrationText || item.narration,
            durationSeconds: String((change.durationMs || item.durationMs) / 1000),
            hidden: !!change.hidden
          }
        ]
      })
    )
  )

  const set = (change: Partial<typeof values>) => setValues(current => ({ ...current, ...change }))
  const setScene = (id: string, change: Partial<SceneValues>) => setSceneValues(current => ({ ...current, [id]: { ...current[id], ...change } }))

  const check = (key: 'enabled' | 'captionsDefault' | 'includeIntro' | 'includeOutro', label: string) => (
    <label className='flex items-center gap-2 text-sm'>
      <input type='checkbox' name={key} checked={values[key]} onChange={event => set({ [key]: event.target.checked })} />
      {label}
    </label>
  )

  return (
    <form
      className='flex flex-col gap-6'
      data-walkthrough-settings
      onSubmit={event => {
        event.preventDefault()
        startTransition(async () => {
          const result = await saveWalkthroughSettings({ ...values, scenes: sceneValues })

          if (result.error) return void toast('error', result.error)
          toast('success', result.message || 'Saved.')
          router.refresh()
        })
      }}
    >
      <section className='flex flex-col gap-4 rounded-lg border p-5'>
        <h2 className='text-lg font-semibold'>Presentation settings</h2>
        <div className='grid gap-4 md:grid-cols-2'>
          <div className='flex flex-col gap-2'>
            {check('enabled', 'Walkthrough is on for the company')}
            {check('captionsDefault', 'Captions on when the walkthrough starts')}
            {check('includeIntro', 'Opening title card')}
            {check('includeOutro', 'Closing title card')}
          </div>
          <div className='grid gap-3'>
            <label className='flex flex-col gap-1 text-xs font-medium'>
              Narration voice
              <select className={field} name='voiceProfile' value={values.voiceProfile} onChange={event => set({ voiceProfile: event.target.value })}>
                {VOICE_PROFILES.map(voice => (
                  <option key={voice.id} value={voice.id}>
                    {voice.label}
                  </option>
                ))}
              </select>
            </label>
            <label className='flex flex-col gap-1 text-xs font-medium'>
              Narration speed (%)
              <input
                className={field}
                name='narrationSpeed'
                type='number'
                min={SPEED_MIN}
                max={SPEED_MAX}
                step={1}
                value={values.narrationSpeed}
                onChange={event => set({ narrationSpeed: event.target.value })}
              />
            </label>
          </div>
        </div>
        <label className='flex flex-col gap-1 text-xs font-medium'>
          Closing text (on the closing card)
          <textarea className={field} name='closingText' rows={2} maxLength={CLOSING_TEXT_MAX} value={values.closingText} onChange={event => set({ closingText: event.target.value })} />
        </label>
        <p className='text-textSecondary text-xs'>
          The browser reads the narration in the voice closest to the one chosen. The opening and closing cards show the company logo from{' '}
          <Link href='/company/settings' className='text-primary hover:underline'>
            company settings
          </Link>
          .
        </p>
      </section>

      <section className='flex flex-col gap-3 rounded-lg border p-5'>
        <h2 className='text-lg font-semibold'>Scenes and narration</h2>
        <p className='text-textSecondary text-sm'>Change what a scene says or how long it stays. Narration left as written follows future updates to the script.</p>
        <ol className='flex flex-col gap-3'>
          {scenes.map((item, position) => {
            const current = sceneValues[item.id]
            const changed = current.narrationText.trim() !== item.narration || Number(current.durationSeconds) * 1000 !== item.durationMs

            return (
              <li key={item.id} className={'flex flex-col gap-2 rounded-md border p-3 ' + (current.hidden ? 'opacity-60' : '')} data-walkthrough-scene-editor={item.id}>
                <div className='flex flex-wrap items-center gap-3'>
                  <span className='font-medium'>
                    {position + 1}. {item.name}
                  </span>
                  <span className='text-textSecondary font-mono text-xs'>{item.route}</span>
                  {changed ? <span className='rounded bg-blue-100 px-2 py-0.5 text-xs text-blue-900'>Changed</span> : null}
                  <label className='ml-auto flex items-center gap-1 text-xs'>
                    Seconds
                    <input
                      className='bg-background w-20 rounded-md border px-2 py-1 text-sm'
                      type='number'
                      min={5}
                      max={120}
                      value={current.durationSeconds}
                      onChange={event => setScene(item.id, { durationSeconds: event.target.value })}
                      data-scene-seconds={item.id}
                    />
                  </label>
                  {item.card ? null : (
                    <label className='flex items-center gap-1 text-xs'>
                      <input type='checkbox' checked={current.hidden} onChange={event => setScene(item.id, { hidden: event.target.checked })} data-scene-hidden={item.id} />
                      Leave out
                    </label>
                  )}
                  {changed ? (
                    <button
                      type='button'
                      className='text-primary text-xs hover:underline'
                      onClick={() => setScene(item.id, { narrationText: item.narration, durationSeconds: String(item.durationMs / 1000) })}
                    >
                      Back to the script
                    </button>
                  ) : null}
                </div>
                <textarea
                  className={field}
                  rows={3}
                  maxLength={NARRATION_MAX}
                  value={current.narrationText}
                  onChange={event => setScene(item.id, { narrationText: event.target.value })}
                  aria-label={item.name + ' narration'}
                  data-scene-narration={item.id}
                />
              </li>
            )
          })}
        </ol>
      </section>

      <div>
        <Button type='submit' disabled={pending} data-walkthrough-save>
          {pending ? 'Saving…' : 'Save walkthrough settings'}
        </Button>
      </div>
    </form>
  )
}

export default WalkthroughSettingsForm
