'use client'

import { useCallback, useEffect, useRef, useState } from 'react'

import { appPath } from '@/lib/appPath'
import type { ThreadMessage, ThreadView } from '@/lib/forgeMessagingServer'

const POLL_MS = 5000

/** A removed message keeps nothing but its place. */
const cleared = (message: ThreadMessage): ThreadMessage => ({ ...message, removed: true, body: '', links: [], files: [], reply: null })

/** Adds messages by id, in order. One known to be removed never comes back, even from a slow earlier answer. */
const merge = (current: ThreadMessage[], incoming: ThreadMessage[], removed: Set<string>) => {
  const byId = new Map(current.map(message => [message.id, message]))

  for (const message of incoming) byId.set(message.id, message)

  return [...byId.values()]
    .map(message => {
      if (message.removed || removed.has(message.id)) return cleared(message)

      return message.reply && !message.reply.removed && removed.has(message.reply.id) ? { ...message, reply: { ...message.reply, removed: true, body: '', links: 0, files: 0 } } : message
    })
    .sort((a, b) => a.seq - b.seq)
}

/**
 * Port slice 26: one conversation, kept up to date while its tab is visible. Each poll asks for newer messages and for
 * removals of the ones already loaded. When the person can no longer open the conversation, polling stops and
 * everything loaded is cleared. A network or server problem just waits for the next poll.
 */
export const useThread = (initial: ThreadView) => {
  const [view, setView] = useState(initial)
  const [messages, setMessages] = useState(() => merge([], initial.messages, new Set()))
  const [earlier, setEarlier] = useState(initial.more)
  const [loadingEarlier, setLoadingEarlier] = useState(false)
  const [lost, setLost] = useState(false)

  // Counts polls, so things that failed can be tried again.
  const [polls, setPolls] = useState(0)

  // The latest values, for work that outlives a render.
  const state = useRef({ messages, removed: new Set<string>(), lost: false, polling: false, again: false })
  const url = appPath(`/messaging/t/${initial.id}/messages`)

  const lose = useCallback(() => {
    state.current.lost = true
    state.current.messages = []
    setMessages([])
    setView(current => ({ ...current, title: null, description: null, members: [], messages: [] }))
    setEarlier(false)
    setLost(true)
  }, [])

  const absorb = useCallback((data: ThreadView) => {
    for (const id of data.removed_ids) state.current.removed.add(id)
    for (const message of data.messages) if (message.removed) state.current.removed.add(message.id)
    state.current.messages = merge(state.current.messages, data.messages, state.current.removed)
    setMessages(state.current.messages)
  }, [])

  /** The answer, or null when the conversation is gone or the request didn't work. */
  const load = useCallback(
    async (query: string): Promise<ThreadView | null> => {
      const response = await fetch(`${url}?${query}`, { cache: 'no-store' })

      if (state.current.lost) return null

      // Signed out, or no longer in the conversation.
      if (response.redirected || [401, 403, 404].includes(response.status)) {
        lose()

        return null
      }

      const data = response.ok ? ((await response.json()) as ThreadView) : null

      return state.current.lost ? null : data
    },
    [lose, url]
  )

  const poll = useCallback(async () => {
    if (state.current.lost) return

    if (state.current.polling) {
      state.current.again = true

      return
    }

    state.current.polling = true

    try {
      do {
        state.current.again = false
        const loaded = state.current.messages
        const data = await load(`after=${loaded[loaded.length - 1]?.seq ?? 0}&from=${loaded[0]?.seq ?? 0}`)

        if (!data) break
        absorb(data)
        setView(data)

        // More than one page arrived since the last poll.
        if (data.more) state.current.again = true
      } while (state.current.again)
    } catch {
      // Offline or restarting: the next poll tries again.
    } finally {
      state.current.polling = false
      setPolls(value => value + 1)
    }
  }, [absorb, load])

  const loadEarlier = useCallback(async () => {
    const first = state.current.messages[0]

    if (!first || state.current.lost) return true
    setLoadingEarlier(true)

    try {
      const data = await load('before=' + first.seq)

      if (data) {
        absorb(data)
        setEarlier(data.more)
      }

      return Boolean(data) || state.current.lost
    } catch {
      return false
    } finally {
      setLoadingEarlier(false)
    }
  }, [absorb, load])

  useEffect(() => {
    if (lost) return

    const whenVisible = () => {
      if (document.visibilityState === 'visible') void poll()
    }

    // At once too: the page may have come from the browser's cache.
    whenVisible()
    const timer = setInterval(whenVisible, POLL_MS)

    document.addEventListener('visibilitychange', whenVisible)

    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', whenVisible)
    }
  }, [lost, poll])

  return { view, messages, earlier, loadingEarlier, lost, polls, lose, poll, loadEarlier }
}
