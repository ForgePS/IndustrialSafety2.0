import type { CraneRights } from '@/lib/forgeCraneAccess'
import { companyPersonnel, companyTimeZone, covers, loadCraneSettings, qualificationIndex } from '@/lib/forgeCraneAccess'
import { todayIn } from '@/lib/forgeCraneRules'

/** Port slice 20: what the qualify / renew form needs. People are the active personnel the viewer qualifies for. */
export const qualifyFormData = async (organizationId: string, rights: CraneRights) => {
  const [personnel, settings, timeZone, index] = await Promise.all([
    companyPersonnel(organizationId),
    loadCraneSettings(organizationId),
    companyTimeZone(organizationId),
    qualificationIndex(organizationId)
  ])

  return {
    people: personnel
      .filter(person => covers(rights.qualify, person.locationId))
      .map(person => ({
        id: person.id,
        name: person.name,
        employeeNumber: person.employeeNumber,
        qualifications: Object.fromEntries([...(index.get(person.id)?.entries() || [])].map(([role, row]) => [role, row.id]))
      })),
    evaluators: personnel.map(person => ({ id: person.id, name: person.name })),
    settings,
    timeZone,
    today: todayIn(timeZone)
  }
}
