import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { Button } from '@repo/ui/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@repo/ui/components/ui/card'

import { ActivityCard } from '@/components/supplies/ActivityCard'
import { RecallButtons, RecallMatches } from '@/components/supplies/RecallForms'
import { Fact, RecallStatusBadge, SupplyHeader, SupplyTabs } from '@/components/supplies/SupplyBadges'
import { companyTimeZone, covers, nameMaps, supplyActivity, unitAndLotLabels, userNames } from '@/lib/forgeSupplyAccess'
import { heldStatus, liveMatchLocations, loadRecall, recallMatches } from '@/lib/forgeSupplyPurchasing'
import { formatDate, isUuid } from '@/lib/forgeSupplyRules'
import { supplyPage } from '@/lib/forgeSupplyServer'

import { itemLabel } from '../../purchasingData'

export const metadata: Metadata = { title: 'Recall' }

/** Quarantined is settled: the recall can close with units held for the vendor. */
const UNRESOLVED = ['open']

/** Port slice 28c: one recall: the notice, everything it found at the person's locations, and what was done with each. */
const RecallPage = async ({ params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params
  const page = await supplyPage()

  if (!isUuid(id)) notFound()
  const recall = await loadRecall(page.organizationId, id)

  if (!recall) notFound()

  const [matchMap, names, activity, timeZone] = await Promise.all([
    recallMatches([recall.id], page.grant),
    nameMaps(page.organizationId),
    supplyActivity(page.organizationId, 'recall', recall.id),
    companyTimeZone(page.organizationId)
  ])

  const matches = matchMap.get(recall.id) || []

  const [held, labels, users, live] = await Promise.all([
    heldStatus(page.organizationId, matches),
    unitAndLotLabels(page.organizationId, [], matches.map(match => match.lot_id || '').filter(Boolean)),
    userNames(activity.map(row => row.actor_user_id || '')),
    liveMatchLocations(page.organizationId, matches)
  ])

  const open = recall.status === 'open'
  const canManage = Boolean(page.rights.manage)
  const item = itemLabel(names, recall.item_id, null)

  const rows = matches.map(match => {
    const name = itemLabel(names, match.item_id, match.variant_id)

    return {
      id: match.id,
      match_kind: match.match_kind,
      label:
        match.match_kind === 'serial' && match.serial_id
          ? `${held.serialLabels.get(match.serial_id) || 'Unit'} · ${name}`
          : match.match_kind === 'lot' && match.lot_id
            ? `${labels.lots.get(match.lot_id) || 'Lot'} · ${name}`
            : name,
      where: match.supply_location_id
        ? names.rooms.get(match.supply_location_id) || ''
        : match.location_id
          ? names.locations.get(match.location_id) || ''
          : '',
      person: match.personnel_id ? names.people.get(match.personnel_id) || 'Someone' : null,
      person_href: match.personnel_id ? '/personnel/' + match.personnel_id : null,
      quantity: match.quantity,
      status: match.status,
      note: match.note,
      held: held.held(match),
      can_act: covers(page.rights.stock, live.get(match.id)) || covers(page.rights.manage, live.get(match.id))
    }
  })

  const openMatches = matches.filter(match => UNRESOLVED.includes(match.status)).length

  return (
    <div className='flex flex-col gap-6'>
      <SupplyHeader title={recall.title} description={`${recall.recall_number} · ${item}`}>
        <RecallStatusBadge status={recall.status} />
        {open && canManage ? <RecallButtons recallId={recall.id} openMatches={openMatches} /> : null}
        {open && canManage ? (
          <Button asChild variant='outline'>
            <Link href={'/supplies/recalls/' + recall.id + '/edit'}>Edit</Link>
          </Button>
        ) : null}
      </SupplyHeader>
      <SupplyTabs active='recalls' canManage={page.canCatalog} />
      <Card>
        <CardContent className='pt-6'>
          <dl className='grid gap-4 sm:grid-cols-4' data-recall-details>
            <Fact label='Item'>
              <Link href={'/supplies/items/' + recall.item_id} className='text-primary hover:underline'>
                {item}
              </Link>
            </Fact>
            <Fact label='Manufacturer'>{recall.manufacturer}</Fact>
            <Fact label='Model'>{recall.model}</Fact>
            <Fact label='Reference'>{recall.reference}</Fact>
            <Fact label='Notice date'>{formatDate(recall.notice_date)}</Fact>
            <Fact label='Lots'>{recall.lot_numbers.length ? recall.lot_numbers.join(', ') : null}</Fact>
            <Fact label='Serial numbers'>{recall.serial_numbers.length ? recall.serial_numbers.join(', ') : null}</Fact>
            <Fact label='Covers'>
              {!recall.lot_numbers.length && !recall.serial_numbers.length ? 'Every one of the item' : null}
            </Fact>
            <Fact label='Closed'>
              {recall.closed_at
                ? `${formatDate(recall.closed_at)}${recall.close_note ? ': ' + recall.close_note : ''}`
                : null}
            </Fact>
          </dl>
          {recall.description ? <p className='mt-4 whitespace-pre-wrap text-sm'>{recall.description}</p> : null}
          {recall.action_required ? (
            <div className='mt-4'>
              <p className='text-textSecondary text-xs uppercase'>What to do</p>
              <p className='whitespace-pre-wrap text-sm'>{recall.action_required}</p>
            </div>
          ) : null}
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle className='text-lg'>
            Found ({matches.length}){openMatches ? ` · ${openMatches} still to deal with` : ''}
          </CardTitle>
        </CardHeader>
        <CardContent className='overflow-x-auto p-0'>
          <RecallMatches recallId={recall.id} rows={rows} open={open} />
        </CardContent>
      </Card>
      <ActivityCard rows={activity} users={users} timeZone={timeZone} />
    </div>
  )
}

export default RecallPage
