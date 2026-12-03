// React Imports
import type { ReactNode } from 'react'

// Third-party Imports
import type { InitOptions, i18n } from 'i18next'

// Util Imports
import { initializeI18nClient } from './i18n-client'

export type Resolver = (lang: string, namespace: string) => Promise<Record<string, string>>

let i18nInstance: i18n | undefined
let pendingLoad: Promise<void> | undefined

/**
 * Function to load i18n instance asynchronously.
 * Renders that happen while a load is in flight share it instead of starting another: a second
 * init() replaces i18next's resource store while i18next still reports itself initialised, so
 * components rendered in that window are treated as ready and show raw keys such as
 * "auth:loginText", sometimes until the page is reloaded.
 */
function loadI18nInstance(settings: InitOptions, resolver: Resolver) {
  pendingLoad ??= initializeI18nClient(settings, resolver)
    .then(instance => {
      i18nInstance = instance
    })
    .finally(() => {
      pendingLoad = undefined
    })

  return pendingLoad
}

/**
 * Function to handle i18n client initialization
 */
function useI18nClient(settings: InitOptions, resolver: Resolver) {
  if (
    !i18nInstance ||
    i18nInstance.language !== settings.lng ||
    i18nInstance.options.ns?.length !== settings.ns?.length
  ) {
    throw loadI18nInstance(settings, resolver)
  }

  return i18nInstance
}

/**
 * Provider Component for initializing and passing i18n settings and resolver
 */
const I18nProvider = ({
  children,
  settings,
  resolver
}: {
  children: ReactNode
  settings: InitOptions
  resolver: Resolver
}) => {
  useI18nClient(settings, resolver)

  return <>{children}</>
}

export default I18nProvider
