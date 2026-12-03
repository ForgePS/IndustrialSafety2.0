import { Card, CardContent, CardHeader, CardTitle } from '@repo/ui/components/ui/card'

import type { IncidentSubject } from '@/app/(back)/cranes/linkActions'
import CraneIncidentLinksEditor from '@/components/cranes/CraneIncidentLinksEditor'
import { getEffectiveTenantAccess } from '@/lib/forgeEffectiveAccess'
import { companyTimeZone, covers, craneRights, loadIncidentLinks, recentIncidents } from '@/lib/forgeCraneAccess'
import { getTenantContext } from '@/lib/forgeTenantContext'

const FILTER_KEYS = { crane_id: 'craneId', rigging_item_id: 'riggingItemId', lift_plan_id: 'liftPlanId', qualification_id: 'qualificationId' } as const

/**
 * Port slice 20: incidents linked to a crane, rigging item, lift plan or qualification, with link and remove for people
 * who may change the subject. Drop it on a page as
 *   <CraneIncidentLinks organizationId={id} subject={{ column: 'crane_id', id: crane.id }} canEdit={here.manage} />
 * (lift plans and qualifications: canEdit={here.manage || here.approve || here.qualify}). The actions in
 * app/(back)/cranes/linkActions.ts re-check every right; the incidents offered are those at the viewer's locations.
 */
const CraneIncidentLinks = async ({ organizationId, subject, canEdit, title = 'Linked incidents' }: { organizationId: string; subject: IncidentSubject; canEdit: boolean; title?: string }) => {
  const [links, timeZone] = await Promise.all([loadIncidentLinks(organizationId, { [FILTER_KEYS[subject.column]]: subject.id }), companyTimeZone(organizationId)])

  let options: { id: string; label: string }[] = []

  if (canEdit) {
    const context = await getTenantContext()
    const userId = context.user?.id

    if (userId) {
      const rights = await craneRights(organizationId, userId, await getEffectiveTenantAccess({ organizationId, userId }))
      const grants = (subject.column === 'crane_id' || subject.column === 'rigging_item_id' ? [rights.manage] : [rights.manage, rights.approve, rights.qualify]).filter(Boolean)
      const linked = new Set(links.map(link => link.incident_id))

      options = (await recentIncidents(organizationId))
        .filter(incident => !linked.has(incident.id) && grants.some(grant => covers(grant, incident.location_id)))
        .map(incident => ({ id: incident.id, label: `${incident.incident_number} · ${incident.summary}`.slice(0, 160) }))
    }
  }

  return (
    <Card data-crane-incident-links={subject.column}>
      <CardHeader>
        <CardTitle>{title}</CardTitle>
      </CardHeader>
      <CardContent>
        <CraneIncidentLinksEditor
          subject={subject}
          links={links.map(link => ({
            id: link.id,
            incidentId: link.incident_id,
            number: link.forge_incidents?.incident_number || 'Incident',
            summary: link.forge_incidents?.summary || '',
            occurredAt: link.forge_incidents?.occurred_at || null,
            note: link.note || null
          }))}
          incidents={options}
          canEdit={canEdit}
          timeZone={timeZone}
        />
      </CardContent>
    </Card>
  )
}

export default CraneIncidentLinks
