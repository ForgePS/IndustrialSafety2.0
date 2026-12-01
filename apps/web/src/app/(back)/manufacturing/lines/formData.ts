import type { Grant } from '@/lib/forgeManufacturingAccess'
import { locationsIn } from '@/lib/forgeManufacturingAccess'
import { companyAssets, companyCourses, companyDepartments, companyJsas, companyLocations, companyMembers, lotoForAssets, machineProfiles } from '@/lib/forgeManufacturingServer'

/** Port slice 25: what the line form offers: the locations the person manages and their machines, courses and JSAs. */
export const lineFormData = async (organizationId: string, manage: Grant | null) => {
  const [locations, departments, members, courses, jsas] = await Promise.all([
    companyLocations(organizationId),
    companyDepartments(organizationId),
    companyMembers(organizationId),
    companyCourses(organizationId),
    companyJsas(organizationId)
  ])

  const managed = locationsIn(manage, locations)

  const assets = await companyAssets(
    organizationId,
    managed.map(location => location.id)
  )

  const assetIds = assets.map(asset => asset.id)
  const [loto, profiles] = await Promise.all([lotoForAssets(organizationId, assetIds), machineProfiles(organizationId, assetIds)])

  return {
    locations: managed,
    departments,
    members,
    assets: assets.map(asset => ({ id: asset.id, asset_number: asset.asset_number, name: asset.name, location_id: asset.location_id })),
    loto: loto.map(item => ({ id: item.id, procedure_number: item.procedure_number, title: item.title, status: item.status, asset_id: item.asset_id })),
    profiles: Object.fromEntries(profiles),
    courses: courses.filter(course => course.is_active).map(course => ({ id: course.id, title: course.title, course_code: course.course_code })),
    jsas: jsas.map(jsa => ({ id: jsa.id, jsa_number: jsa.jsa_number, title: jsa.title, location_id: jsa.location_id }))
  }
}
