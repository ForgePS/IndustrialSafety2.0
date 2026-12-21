'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

import { appPath } from '@/lib/appPath'

/**
 * Port slice 33: the Executive Walkthrough player (1.0 WalkthroughController, overlay, captions and controls).
 *
 * - In the app, each scene shows its real 2.0 page in a frame behind the narration; the page can't be clicked while
 *   the walkthrough plays, as in 1.0's presentation mode. Opening and closing scenes are title cards with the company
 *   logo.
 * - On a public link no page is shown: each scene is a slide with its chapter and narration.
 * - Narration is spoken by the browser (Web Speech) in the voice closest to the company's choice, at its speed;
 *   1.0's recorded Polly narration comes in 33b. A scene moves on when its time is up and its narration has ended.
 * - Keys: space plays and pauses, the arrows move between scenes, C turns captions on and off, Escape leaves.
 */

export type PlayerScene = {
  id: string
  name: string
  route: string
  narration: string
  holdMs: number
  card?: 'opening' | 'closing'
}

type Props = {
  mode: 'app' | 'public'
  scenes: PlayerScene[]
  title: string
  tagline: string
  closingTagline: string
  closingText: string | null
  companyName: string
  logoSrc: string | null
  captionsDefault: boolean
  speed: number
  voiceGender: 'female' | 'male'
  allowChapters: boolean
  exitHref?: string
  onEvent?: (kind: 'started' | 'completed', sceneCount: number) => void
}

const FEMALE = /female|samantha|zira|aria|jenny|susan|karen|victoria|allison|ava|joanna|salli|kendra|kimberly|ruth|danielle|libby|sonia|hazel|google us english/i
const MALE = /\bmale|david|mark|guy|daniel|alex|fred|tom|matthew|joey|justin|stephen|gregory|ryan|george|christopher|eric/i

const pickVoice = (gender: 'female' | 'male') => {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) return null
  const english = window.speechSynthesis.getVoices().filter(voice => /^en(-|_|$)/i.test(voice.lang))
  const match = english.filter(voice => (gender === 'female' ? FEMALE.test(voice.name) && !/\bmale\b/i.test(voice.name) : MALE.test(voice.name)))
  const us = (list: SpeechSynthesisVoice[]) => list.find(voice => /en[-_]US/i.test(voice.lang))

  return us(match) || match[0] || us(english) || english[0] || null
}

const WalkthroughPlayer = (props: Props) => {
  const { scenes, mode } = props
  const [index, setIndex] = useState(0)
  const [started, setStarted] = useState(false)
  const [playing, setPlaying] = useState(false)
  const [captions, setCaptions] = useState(props.captionsDefault)
  const [voice, setVoice] = useState(true)
  const [chaptersOpen, setChaptersOpen] = useState(false)
  const [finished, setFinished] = useState(false)
  const [timeUp, setTimeUp] = useState(false)
  const [spoken, setSpoken] = useState(true)
  const [blockedFrames, setBlockedFrames] = useState<string[]>([])
  const reported = useRef({ started: false, completed: false })
  const scene = scenes[index]
  const last = index >= scenes.length - 1
  const onEvent = props.onEvent

  const remainingMs = useMemo(() => scenes.slice(index).reduce((sum, item) => sum + item.holdMs, 0), [scenes, index])

  const stopSpeech = () => {
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) window.speechSynthesis.cancel()
  }

  const go = useCallback(
    (next: number) => {
      stopSpeech()
      setTimeUp(false)
      setSpoken(true)
      setFinished(false)
      setIndex(Math.max(0, Math.min(scenes.length - 1, next)))
    },
    [scenes.length]
  )

  const start = () => {
    setStarted(true)
    setPlaying(true)

    if (!reported.current.started) {
      reported.current.started = true
      onEvent?.('started', scenes.length)
    }
  }

  // Speak the scene's narration while playing.
  useEffect(() => {
    if (!started || !playing || !scene) return

    if (!voice || typeof window === 'undefined' || !('speechSynthesis' in window)) {
      setSpoken(true)

      return
    }

    const utterance = new SpeechSynthesisUtterance(scene.narration)
    const chosen = pickVoice(props.voiceGender)

    if (chosen) utterance.voice = chosen
    utterance.lang = chosen?.lang || 'en-US'
    utterance.rate = props.speed / 100
    utterance.onend = () => setSpoken(true)
    utterance.onerror = () => setSpoken(true)
    setSpoken(false)
    window.speechSynthesis.cancel()
    window.speechSynthesis.speak(utterance)

    return () => {
      utterance.onend = null
      utterance.onerror = null
      window.speechSynthesis.cancel()
    }
  }, [started, playing, scene, voice, props.voiceGender, props.speed])

  // The scene's own time.
  useEffect(() => {
    if (!started || !playing || !scene) return
    setTimeUp(false)
    const timer = window.setTimeout(() => setTimeUp(true), scene.holdMs)

    // A browser that never reports the end of speech doesn't hold the walkthrough up.
    const fallback = window.setTimeout(() => setSpoken(true), scene.holdMs * 2)

    return () => {
      window.clearTimeout(timer)
      window.clearTimeout(fallback)
    }
  }, [started, playing, scene])

  // Move on when both are done.
  useEffect(() => {
    if (!started || !playing || !timeUp || !spoken) return

    if (last) {
      setPlaying(false)
      setFinished(true)

      if (!reported.current.completed) {
        reported.current.completed = true
        onEvent?.('completed', scenes.length)
      }

      return
    }

    const timer = window.setTimeout(() => go(index + 1), 350)

    return () => window.clearTimeout(timer)
  }, [started, playing, timeUp, spoken, last, index, go, onEvent, scenes.length])

  useEffect(() => () => stopSpeech(), [])

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!started || (event.target as HTMLElement)?.closest?.('input, textarea, select')) return
      if (event.key === ' ') {
        event.preventDefault()
        setPlaying(value => !value)
      } else if (event.key === 'ArrowRight') go(index + 1)
      else if (event.key === 'ArrowLeft') go(index - 1)
      else if (event.key.toLowerCase() === 'c') setCaptions(value => !value)
      else if (event.key === 'Escape' && props.exitHref) window.location.assign(appPath(props.exitHref))
    }

    window.addEventListener('keydown', onKey)

    return () => window.removeEventListener('keydown', onKey)
  }, [started, index, go, props.exitHref])

  useEffect(() => {
    if (!playing) stopSpeech()
  }, [playing])

  if (!scene) return <p className='text-textSecondary p-6'>There are no scenes to show.</p>

  const minutes = (ms: number) => `${Math.floor(ms / 60000)}:${String(Math.round((ms % 60000) / 1000)).padStart(2, '0')}`

  const card = (variant: 'opening' | 'closing') => (
    <div className='flex h-full flex-col items-center justify-center gap-6 bg-gradient-to-br from-slate-900 to-slate-700 p-10 text-center text-white' data-walkthrough-card={variant}>
      {props.logoSrc ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={props.logoSrc} alt={props.companyName + ' logo'} className='max-h-28 max-w-xs rounded bg-white p-3 object-contain' data-walkthrough-logo />
      ) : null}
      <div className='text-sm font-semibold uppercase tracking-widest text-white/70'>{props.companyName}</div>
      <h2 className='max-w-3xl text-3xl font-bold md:text-5xl'>{variant === 'opening' ? props.title : props.closingTagline}</h2>
      <p className='max-w-2xl text-lg text-white/80'>{variant === 'opening' ? props.tagline : props.closingText || props.tagline}</p>
    </div>
  )

  const slide = (
    <div className='flex h-full flex-col justify-center gap-4 bg-gradient-to-br from-slate-50 to-slate-200 p-10 md:p-16' data-walkthrough-slide={scene.id}>
      <div className='text-primary text-sm font-semibold uppercase tracking-widest'>
        Chapter {index + 1} of {scenes.length}
      </div>
      <h2 className='text-4xl font-bold text-slate-900 md:text-6xl'>{scene.name}</h2>
      <p className='max-w-4xl text-lg leading-relaxed text-slate-700 md:text-2xl'>{scene.narration}</p>
    </div>
  )

  return (
    <div
      className='fixed inset-0 z-[100] flex flex-col bg-black text-white'
      data-walkthrough-player={mode}
      data-scene-id={scene.id}
      data-state={finished ? 'finished' : playing ? 'playing' : started ? 'paused' : 'ready'}
    >
      <div className='relative flex-1 overflow-hidden'>
        {scene.card ? (
          card(scene.card)
        ) : mode === 'app' && !blockedFrames.includes(scene.route) ? (
          <iframe
            key={scene.id}
            src={scene.route}
            title={scene.name}
            className='pointer-events-none h-full w-full border-0 bg-white'
            tabIndex={-1}
            data-walkthrough-frame={scene.route}
            onLoad={event => {
              // A page the server or CDN won't let us frame (X-Frame-Options) shows as the scene's slide instead.
              let blocked = false

              try {
                blocked = !event.currentTarget.contentDocument?.body
              } catch {
                blocked = true
              }

              if (blocked) setBlockedFrames(current => [...current, scene.route])
            }}
          />
        ) : (
          slide
        )}

        {captions && started ? (
          <div className='pointer-events-none absolute inset-x-0 bottom-6 flex justify-center px-6'>
            <p className='max-w-4xl rounded-lg bg-black/80 px-5 py-3 text-center text-base leading-relaxed md:text-lg' data-walkthrough-caption>
              {scene.narration}
            </p>
          </div>
        ) : null}

        {!started ? (
          <div className='absolute inset-0 flex items-center justify-center bg-black/60'>
            <div className='flex max-w-lg flex-col items-center gap-4 rounded-xl bg-white p-8 text-center text-slate-900 shadow-xl'>
              <h1 className='text-2xl font-bold'>{props.title}</h1>
              <p className='text-slate-600'>
                {scenes.length} scenes · about {minutes(remainingMs)}
              </p>
              <button type='button' className='bg-primary rounded-md px-6 py-3 font-semibold text-white' onClick={start} data-walkthrough-start autoFocus>
                Start walkthrough
              </button>
              <p className='text-xs text-slate-500'>Space plays and pauses · arrows move between scenes · C turns captions on and off</p>
            </div>
          </div>
        ) : null}

        {chaptersOpen ? (
          <nav className='absolute bottom-0 right-0 top-0 w-72 overflow-y-auto bg-slate-900/95 p-4' aria-label='Chapters' data-walkthrough-chapters>
            <ol className='flex flex-col gap-1 text-sm'>
              {scenes.map((item, position) => (
                <li key={item.id}>
                  <button
                    type='button'
                    className={'w-full rounded px-2 py-1 text-left hover:bg-white/10 ' + (position === index ? 'bg-white/20 font-semibold' : '')}
                    onClick={() => {
                      go(position)
                      setChaptersOpen(false)
                    }}
                    data-walkthrough-chapter={item.id}
                  >
                    {position + 1}. {item.name}
                  </button>
                </li>
              ))}
            </ol>
          </nav>
        ) : null}
      </div>

      <div className='h-1 bg-white/20'>
        <div className='bg-primary h-1 transition-all' style={{ width: `${((index + (finished ? 1 : 0)) / scenes.length) * 100}%` }} />
      </div>
      <div className='flex flex-wrap items-center gap-2 bg-slate-900 px-4 py-2 text-sm'>
        <button type='button' className='rounded px-3 py-1 hover:bg-white/10 disabled:opacity-40' onClick={() => go(index - 1)} disabled={!started || index === 0} data-walkthrough-prev>
          ◀ Back
        </button>
        <button
          type='button'
          className='rounded bg-white/10 px-3 py-1 font-semibold hover:bg-white/20 disabled:opacity-40'
          onClick={() => (finished ? (go(0), setPlaying(true)) : setPlaying(value => !value))}
          disabled={!started}
          data-walkthrough-toggle
        >
          {finished ? 'Replay' : playing ? 'Pause' : 'Play'}
        </button>
        <button type='button' className='rounded px-3 py-1 hover:bg-white/10 disabled:opacity-40' onClick={() => go(index + 1)} disabled={!started || last} data-walkthrough-next>
          Next ▶
        </button>
        <span className='ml-2 text-white/80' data-walkthrough-position>
          {index + 1} / {scenes.length} · {scene.name}
        </span>
        <span className='text-white/50'>· {minutes(remainingMs)} left</span>
        <div className='ml-auto flex items-center gap-2'>
          <label className='flex items-center gap-1'>
            <input type='checkbox' checked={captions} onChange={event => setCaptions(event.target.checked)} data-walkthrough-captions />
            Captions
          </label>
          <label className='flex items-center gap-1'>
            <input type='checkbox' checked={voice} onChange={event => setVoice(event.target.checked)} data-walkthrough-voice />
            Narration
          </label>
          {props.allowChapters ? (
            <button type='button' className='rounded px-3 py-1 hover:bg-white/10' onClick={() => setChaptersOpen(value => !value)} data-walkthrough-chapters-toggle>
              Chapters
            </button>
          ) : null}
          {props.exitHref ? (
            <a href={appPath(props.exitHref)} className='rounded px-3 py-1 hover:bg-white/10' data-walkthrough-exit>
              Exit
            </a>
          ) : null}
        </div>
      </div>
    </div>
  )
}

export default WalkthroughPlayer
