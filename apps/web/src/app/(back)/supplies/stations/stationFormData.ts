import { covers, listCategories, listItems } from '@/lib/forgeSupplyAccess'
import { companyMembers, requestRooms } from '@/lib/forgeSupplyRequests'
import type { SupplyPage } from '@/lib/forgeSupplyServer'

/** Port slice 28b: the choices on the station form (rooms the person manages, requestable items, members). */
export const stationFormData = async (page: SupplyPage) => {
  const [rooms, categories, items, members] = await Promise.all([
    requestRooms(page.organizationId),
    listCategories(page.organizationId),
    listItems(page.organizationId),
    companyMembers(page.organizationId)
  ])

  return {
    rooms: rooms.filter(room => covers(page.rights.manage, room.location_id)),
    categories: categories.map(category => ({ id: category.id, name: category.name })),
    items: items
      .filter(item => item.allow_requests)
      .map(item => ({ id: item.id, name: `${item.name} (${item.item_number})` })),
    members
  }
}
