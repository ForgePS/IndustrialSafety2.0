import 'server-only'

import { revalidatePath } from 'next/cache'

import { HrError, type HrSession, hrSession, type Person, type StaffRight } from '@/lib/forgeHr'
import { isDay } from '@/lib/forgeHrRules'

/**
 * Slice 49: the shape every HR server action shares. A form sends plain text values; `hrAction` loads the signed-in
 * person, reads the values with checks written for people, and turns a failure into a message instead of a crash.
 */

export type HrValues = Record<string, string>
export type HrResult = { error?: string; message?: string; href?: string }

export const fail = (message: string): never => {
  throw new HrError(message)
}

export const reader = (values: HrValues) => {
  const raw = (name: string) => String(values?.[name] ?? '').trim()

  const text = (name: string, label: string, max = 2000) => {
    const value = raw(name)

    if (value.length > max) fail(`Keep "${label}" under ${max.toLocaleString('en-US')} characters.`)

    return value || null
  }

  const number = (
    name: string,
    label: string,
    { min = 0, max = 1_000_000_000 }: { min?: number; max?: number } = {}
  ) => {
    const value = raw(name).replace(/[$,]/g, '')

    if (!value) return null
    const parsed = Number(value)

    if (!Number.isFinite(parsed)) fail(`"${label}" must be a number.`)
    if (parsed < min || parsed > max) fail(`"${label}" must be between ${min} and ${max.toLocaleString('en-US')}.`)

    return parsed
  }

  const day = (name: string, label: string) => {
    const value = raw(name)

    if (value && !isDay(value)) fail(`Enter a date for "${label}".`)

    return value || null
  }

  const id = (name: string, label: string) => {
    const value = raw(name)

    if (value && !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value)) fail(`Choose "${label}" from the list.`)

    return value || null
  }

  const pick = <T extends string>(name: string, label: string, options: readonly { key: T }[]) => {
    const value = raw(name)

    if (value && !options.some(option => option.key === value)) fail(`Choose "${label}" from the list.`)

    return (value || null) as T | null
  }

  const need = <T>(value: T | null, label: string): T => (value === null ? fail(`Fill in "${label}".`) : value)

  return {
    raw,
    text,
    number,
    day,
    id,
    pick,
    need,
    yes: (name: string) => ['1', 'true', 'on', 'yes'].includes(raw(name).toLowerCase())
  }
}

export type Reader = ReturnType<typeof reader>

export const hrAction = async (
  values: HrValues,
  run: (session: HrSession, form: Reader) => Promise<HrResult>
): Promise<HrResult> => {
  const session = await hrSession()

  if (!session) return { error: "You don't have access to Human Resources." }

  try {
    const result = await run(session, reader(values))

    for (const path of ['/hr', '/my-hr', '/my-team']) revalidatePath(path, 'layout')

    return result
  } catch (error) {
    if (error instanceof HrError) return { error: error.message }
    console.error('[hr] action', (error as Error).message)

    return { error: 'Something went wrong. Try again.' }
  }
}

/** The person named in the form, when a staff right reaches them. */
export const reachablePerson = (session: HrSession, personnelId: string | null, right: StaffRight): Person => {
  const person = session.person(personnelId)

  return person && session.can(right, person) ? person : fail("You can't do that for this person.")
}

/** Staff with the right, or the person's supervisor (any level up). */
export const staffOrSupervisor = (session: HrSession, personnelId: string | null, right: StaffRight): Person => {
  const person = session.person(personnelId)

  return person && (session.can(right, person) || session.team.has(person.id))
    ? person
    : fail("You can't do that for this person.")
}
