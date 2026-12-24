/**
 * Matching rules for the Personnel directory search box.
 *
 * Every word typed must start a word on the record, in any order, so "powe" finds POWELL and "powell kent" finds
 * POWELL, KENTRALL D. People found by name or employee number come ahead of people found by job title, department,
 * location, division or email.
 */
export type SearchablePerson = {
  first_name: string
  last_name: string
  employee_number: string | null
  job_title: string | null
  jobTitleText: string | null
  positionName: string | null
  email: string | null
  locationName: string | null
  divisionName: string | null
  departmentName: string | null
}

export const RANK_IDENTITY = 0
export const RANK_DETAILS = 1

// Any run of this many characters in an employee number is specific enough to match anywhere in it.
const NUMBER_FRAGMENT_LENGTH = 3

/** Lowercase words without accents or apostrophes; any other punctuation separates words. */
export const searchWords = (value: string | null | undefined): string[] =>
  (value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f'\u2018\u2019]/g, '')
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)

const startsAWord = (words: string[], term: string) => words.some(word => word.startsWith(term))

const isNumberFragment = (term: string) => term.length >= NUMBER_FRAGMENT_LENGTH && /\d/.test(term)

/** How well a person matches the search terms (lower is better), or null when they do not match. */
export const rankPerson = (person: SearchablePerson, terms: string[]): number | null => {
  if (!terms.length) return RANK_IDENTITY

  const name = searchWords(`${person.first_name} ${person.last_name}`)
  const number = searchWords(person.employee_number)
  const compactNumber = number.join('')

  const matchesFragment = (term: string) => isNumberFragment(term) && compactNumber.includes(term)

  if (terms.every(term => startsAWord(name, term) || startsAWord(number, term) || matchesFragment(term))) {
    return RANK_IDENTITY
  }

  const details = [
    person.job_title,
    person.jobTitleText,
    person.positionName,
    person.departmentName,
    person.locationName,
    person.divisionName,
    person.email
  ].flatMap(searchWords)

  // Short numbers are left out of the employee number here: in "stuttgart 1" the 1 is part of the location.
  return terms.every(term => startsAWord(name, term) || matchesFragment(term) || startsAWord(details, term))
    ? RANK_DETAILS
    : null
}
