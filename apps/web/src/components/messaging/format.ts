/** Port slice 26: dates, times and sizes for the messaging pages. Times show in the company's time zone. */

// Node and browsers put different spaces before AM and PM, which would make the server's and the page's text differ.
const plain = (value: string) => value.replace(/[  ]/g, ' ')

export const formatWhen = (iso: string | null, timeZone: string) =>
  iso ? plain(new Date(iso).toLocaleString('en-US', { timeZone, month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' })) : ''

export const formatTime = (iso: string, timeZone: string) => plain(new Date(iso).toLocaleTimeString('en-US', { timeZone, hour: 'numeric', minute: '2-digit' }))

export const formatDay = (iso: string, timeZone: string) => plain(new Date(iso).toLocaleDateString('en-US', { timeZone, weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' }))

export const formatSize = (bytes: number) => (bytes >= 1048576 ? (bytes / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(bytes / 1024)) + ' KB')

export const count = (value: number, one: string, many = one + 's') => `${value.toLocaleString('en-US')} ${value === 1 ? one : many}`

export const field = 'bg-background w-full rounded-md border px-3 py-2 text-sm'
