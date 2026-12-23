'use client'

import type BradySdk from '@bradycorporation/brady-web-sdk'

import type { PrinterState } from './directBatch'

/**
 * Port slice 32d: Brady printers over Web Bluetooth, from 1.0's direct-brady-bluetooth.ts. Uses Brady's Web SDK only,
 * loaded when it is first needed, with its analytics off (they would look up the person's IP address and call Google).
 * The Bluetooth chooser opens only from a click, so connect before waiting for anything else.
 */

type Sdk = BradySdk

const OWNERSHIP_KEY = 'ownershipID'

export const UNSUPPORTED = 'This browser can’t use Bluetooth. Use Chrome or Edge on a computer or Android; on an iPad or iPhone, open Forge in the Bluefy browser.'

let loading: Promise<Sdk> | null = null

const getSdk = () => {
  loading =
    loading ||
    import('@bradycorporation/brady-web-sdk')
      .then(module => new module.default(() => undefined, false))
      .catch(error => {
        loading = null
        throw error
      })

  return loading
}

export const bluetoothPossible = () => typeof navigator !== 'undefined' && 'bluetooth' in navigator

/** Loads the SDK ahead of the click, so the chooser opens at once. */
export const warmBrady = () => {
  if (bluetoothPossible()) getSdk().catch(() => undefined)
}

const ownership = {
  get: () => {
    try {
      return window.localStorage.getItem(OWNERSHIP_KEY)?.trim() || null
    } catch {
      return null
    }
  },
  set: (id: string | null) => {
    try {
      if (id) window.localStorage.setItem(OWNERSHIP_KEY, id)
      else window.localStorage.removeItem(OWNERSHIP_KEY)
    } catch {
      // Private windows may refuse; the chooser still works.
    }
  }
}

/** Brady reports text as keys such as "PrinterStatus_CutError_Title". */
const readable = (raw: unknown) => {
  const value = String(raw ?? '').trim()

  if (!value.startsWith('PrinterStatus_')) return value
  if (value.startsWith('PrinterStatus_Initialized')) return ''

  return value
    .replace(/^PrinterStatus_/, '')
    .replace(/_(Title|Remedy)$/, '')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/_/g, ' ')
    .trim()
}

const statusText = (sdk: Sdk) => [...new Set([sdk.messageTitle, sdk.message, sdk.messageRemedy].map(readable).filter(Boolean))].join(' ')

const percent = (raw: unknown) => {
  const n = raw == null ? NaN : Number(raw)

  return n >= 0 && n <= 100 ? n : null
}

export const printerState = async (): Promise<PrinterState> => {
  const sdk = await getSdk()
  const supplies = { labelsLeft: percent(sdk.supplyRemainingPercentage), ribbonLeft: percent(sdk.ribbonRemainingPercent), directThermal: sdk.supplyIsDirectThermal ?? null }

  if (!sdk.isConnected()) return { fault: { key: 'disconnected', text: 'Bluetooth to the printer dropped.' }, ...supplies }
  const text = statusText(sdk)
  const levels = [sdk.status, sdk.errorSeverity].map(value => String(value ?? '').trim())

  // The i-series' severity words aren't documented, so anything not plainly harmless counts as a fault.
  const harmless = levels.every(value => /^(|connected|none|unknown|info|information|informational|ok|0|warn|warning)$/i.test(value))

  return { fault: text && !harmless ? { key: [...levels, text].join('|'), text: text + '.' } : null, ...supplies }
}

const choose = async (sdk: Sdk, savedId: string | null) => {
  if (savedId) ownership.set(savedId)
  const ok = await sdk.showDiscoveredBleDevices()

  if (!ok || !sdk.isConnected()) throw new Error(sdk.getConnectionErrorMessage() || 'No printer was chosen.')
}

/** The printer this page is connected to, so printing to another one asks again. */
let connectedTo: string | null = null

/** Connects from a click. An already connected printer is kept when it is the one wanted. */
export const connectBrady = async (savedId: string | null) => {
  if (!bluetoothPossible()) throw new Error(UNSUPPORTED)
  const sdk = await getSdk()

  if (!(await sdk.isSupportedBrowser())) throw new Error(UNSUPPORTED)
  if (sdk.isConnected() && (!savedId || connectedTo === savedId)) return
  await choose(sdk, savedId)
  const id = ownership.get()

  if (savedId && id && id !== savedId) {
    connectedTo = id
    throw new Error('That is a different printer from the one chosen here. Choose the right one, or pair this one on the Printers page.')
  }

  connectedTo = savedId || id
}

/** Pairs a printer from a click, for the Printers page. */
export const pairBrady = async () => {
  if (!bluetoothPossible()) throw new Error(UNSUPPORTED)
  const sdk = await getSdk()

  if (!(await sdk.isSupportedBrowser())) throw new Error(UNSUPPORTED)
  ownership.set(null)
  await choose(sdk, null)
  const id = ownership.get()

  if (!id) throw new Error('The printer connected but didn’t give its id. Turn it off and on, then pair again.')
  connectedTo = id

  return { savedId: id, name: sdk.printerName?.trim() || '', model: sdk.printerModel?.trim() || '' }
}

const image = (url: string) =>
  new Promise<HTMLImageElement>((resolve, reject) => {
    const element = document.createElement('img')

    element.onload = () => resolve(element)
    element.onerror = () => reject(new Error('The label image didn’t load.'))
    element.src = url
  })

/** Sends labels as one print job, cut between each. */
export const sendLabels = async (labels: Uint8Array[], copies: number) => {
  const sdk = await getSdk()

  if (!sdk.isConnected()) throw new Error('Bluetooth to the printer dropped.')

  // Brady reads the images again while printing, so their URLs last until it is done.
  const urls: string[] = []

  try {
    const images: HTMLImageElement[] = []

    for (const bytes of labels) {
      const url = URL.createObjectURL(new Blob([Uint8Array.from(bytes)], { type: 'image/png' }))

      urls.push(url)
      images.push(await image(url))
    }

    sdk.setCopies(Math.max(1, Math.floor(copies) || 1))
    sdk.setCutOption?.(1)
    if (!(await sdk.printBitmaps(images))) throw new Error((statusText(sdk) || 'The printer didn’t accept the labels') + '.')
  } finally {
    for (const url of urls) URL.revokeObjectURL(url)
  }
}
