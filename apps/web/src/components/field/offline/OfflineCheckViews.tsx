'use client'

import { useMemo } from 'react'

import FieldDvirRunner from '@/components/field/FieldDvirRunner'
import FieldForkliftRunner from '@/components/field/FieldForkliftRunner'
import FieldProblemPicker from '@/components/field/FieldProblemPicker'
import FieldProblemRunner from '@/components/field/FieldProblemRunner'
import FieldSupplyRunner from '@/components/field/FieldSupplyRunner'
import { List, NotSaved, SavedAt, today, type ViewProps } from '@/components/field/offline/OfflineViews'
import { OnlineOnlyNote } from '@/components/field/offline/OnlineOnly'
import { FieldAction, FieldEmpty, FieldListLink, FieldListRow, FieldScreenHeader, FieldSection } from '@/components/field/ops/FieldBits'
import QrCameraScanner from '@/components/scan/QrCameraScanner'
import { appPath } from '@/lib/appPath'
import type { OfflineVehicle } from '@/lib/fieldOffline/types'
import { applicableItems } from '@/lib/forgeForkliftRules'
import { fieldProblemPath } from '@/lib/forgeFieldRules'

/** Field slice F7b: vehicle inspections, forklift checks, supply requests and equipment problems without a connection. */

const home = { href: '/field', label: 'Home' }

const Blocked = ({ children }: { children: string }) => <p className='rounded-lg border-2 border-red-600 bg-red-50 p-3 text-sm font-semibold text-red-800 dark:bg-red-950/30 dark:text-red-200'>{children}</p>

const vehicleRow = (vehicle: OfflineVehicle) => (
  <li key={vehicle.id}>
    <FieldListLink
      href={`/field/dvir/${vehicle.id}`}
      title={vehicle.name}
      tone={vehicle.status === 'out_of_service' ? 'danger' : 'default'}
      detail={[vehicle.status === 'out_of_service' ? 'Out of service' : null, vehicle.dotRegulated ? null : 'Not DOT-regulated', 'Start a DVIR'].filter(Boolean).join(' · ')}
      data-field-vehicle={vehicle.number}
    />
  </li>
)

export const OfflineFleet = ({ saved }: ViewProps) => {
  const fleet = saved.fleet

  if (!fleet) return <NotSaved title='Fleet' domain='fleet' />
  const mine = fleet.data.vehicles.filter(vehicle => vehicle.mine)
  const others = fleet.data.vehicles.filter(vehicle => !vehicle.mine)

  return (
    <div className='flex flex-col gap-6'>
      <FieldScreenHeader title='Fleet' back={home} description="Pick the vehicle you're driving to fill out its DVIR. It is sent when you’re back online.">
        <SavedAt at={fleet.savedAt} omitted={fleet.data.omitted} />
      </FieldScreenHeader>
      {mine.length ? (
        <FieldSection title='Your vehicles'>
          <List>{mine.map(vehicleRow)}</List>
        </FieldSection>
      ) : null}
      <FieldSection title={mine.length ? 'Other vehicles' : 'Vehicles'}>{others.length ? <List>{others.map(vehicleRow)}</List> : <FieldEmpty>No other vehicles are available to you.</FieldEmpty>}</FieldSection>
    </div>
  )
}

export const OfflineDvir = ({ person, saved, id }: ViewProps & { id: string }) => {
  const vehicle = saved.fleet?.data.vehicles.find(entry => entry.id === id)

  if (!saved.fleet || !vehicle) return <NotSaved title='DVIR' domain='fleet' />

  return (
    <div className='flex flex-col gap-4'>
      <FieldScreenHeader title='DVIR' back={{ href: '/field/fleet', label: 'Fleet' }} description='Answer every item, describe each defect and sign.'>
        <SavedAt at={saved.fleet.savedAt} />
      </FieldScreenHeader>
      {vehicle.status === 'out_of_service' ? <Blocked>{`This vehicle was out of service${vehicle.outOfServiceReason ? `: ${vehicle.outOfServiceReason}` : ''}. Do not drive it unless you know it has been returned to service.`}</Blocked> : null}
      <FieldDvirRunner organizationId={person.organizationId} userId={person.userId} vehicle={vehicle} today={today()} defaultDriverName={saved.fleet.data.driverName} />
    </div>
  )
}

export const OfflineForklifts = ({ saved, refreshed }: ViewProps) => {
  const forklifts = saved.forklifts

  if (!forklifts) return <NotSaved title='Forklifts' domain='forklifts' />
  const trucks = forklifts.data.trucks.filter(truck => !refreshed?.locationId || truck.locationId === refreshed.locationId)

  return (
    <div className='flex flex-col gap-4'>
      <FieldScreenHeader title='Forklifts' back={home} description='Do the pre-shift check before you use a truck. It is sent when you’re back online.'>
        <SavedAt at={forklifts.savedAt} omitted={forklifts.data.omitted} />
      </FieldScreenHeader>
      {trucks.length ? (
        <List>
          {trucks.map(truck => {
            const detail = [truck.number, truck.summary, truck.outOfService ? 'OUT OF SERVICE' : null].filter(Boolean).join(' · ')

            return (
              <li key={truck.id}>
                {truck.canCheck && !truck.outOfService ? (
                  <FieldListLink href={`/field/forklifts/${truck.id}`} title={truck.name} detail={detail} data-field-forklift={truck.number} />
                ) : (
                  <FieldListRow title={truck.name} detail={detail} data-field-forklift={truck.number} data-out-of-service={truck.outOfService} />
                )}
              </li>
            )
          })}
        </List>
      ) : (
        <FieldEmpty>No forklifts are saved for this location.</FieldEmpty>
      )}
    </div>
  )
}

export const OfflineForklift = ({ person, saved, id }: ViewProps & { id: string }) => {
  const forklifts = saved.forklifts
  const truck = forklifts?.data.trucks.find(entry => entry.id === id)
  const items = useMemo(() => (forklifts && truck ? applicableItems(forklifts.data.items, truck.powerSource) : []), [forklifts, truck])

  if (!forklifts || !truck) return <NotSaved title='Pre-shift check' domain='forklifts' />

  return (
    <div className='flex flex-col gap-4'>
      <FieldScreenHeader title={`Pre-shift check: ${truck.name}`} back={{ href: '/field/forklifts', label: 'Forklifts' }} description={`${truck.number} · ${truck.summary}`}>
        <SavedAt at={forklifts.savedAt} />
      </FieldScreenHeader>
      {truck.outOfService ? (
        <Blocked>This forklift was OUT OF SERVICE when this copy was saved. Do not use it. Connect to see whether it has been returned to service.</Blocked>
      ) : !truck.canCheck ? (
        <FieldEmpty>You don’t have permission to check forklifts at this location.</FieldEmpty>
      ) : (
        <FieldForkliftRunner
          organizationId={person.organizationId}
          userId={person.userId}
          truckName={truck.name}
          forkliftId={truck.id}
          items={items}
          canPick={false}
          own={forklifts.data.own}
          operators={[]}
          initialProblem={truck.problem}
          criticalOutOfService={forklifts.data.criticalOutOfService}
          lastHours={truck.lastHours}
        />
      )}
    </div>
  )
}

export const OfflineSupplies = ({ saved }: ViewProps) => (
  <div className='flex flex-col gap-4'>
    <FieldScreenHeader title='Safety supplies' back={home} />
    {saved.supplies ? <FieldAction href='/field/supplies/request' label='Request supplies' description='Kept on this phone and sent later' primary data-field-supplies-action='request' /> : null}
    <OnlineOnlyNote reason='supplies' />
  </div>
)

export const OfflineSupplyRequest = ({ person, saved }: ViewProps) => {
  const supplies = saved.supplies
  const itemsByRoom = useMemo(() => Object.fromEntries((supplies?.data.rooms || []).map(room => [room.id, room.items])), [supplies])

  if (!supplies) return <NotSaved title='Request supplies' domain='supplies' />

  return (
    <div className='flex flex-col gap-4'>
      <FieldScreenHeader title='Request supplies' back={{ href: '/field/supplies', label: 'Safety supplies' }} description='Your request is sent when you’re back online. Stock isn’t shown without a connection.'>
        <SavedAt at={supplies.savedAt} omitted={supplies.data.omitted} />
      </FieldScreenHeader>
      {supplies.data.forName ? (
        <FieldSupplyRunner organizationId={person.organizationId} userId={person.userId} rooms={supplies.data.rooms} itemsByRoom={itemsByRoom} stockDisplay='hidden' forName={supplies.data.forName} initialRoomId={supplies.data.homeRoomId || undefined} />
      ) : (
        <FieldEmpty>Your login isn’t linked to a personnel record. Ask your administrator to link it.</FieldEmpty>
      )}
    </div>
  )
}

export const OfflineProblem = ({ person, saved }: ViewProps) => {
  const params = new URLSearchParams(window.location.search)
  const code = params.get('code')
  const assetId = params.get('asset')
  const equipment = saved.equipment
  const asset = equipment?.data.equipment.find(item => item.id === assetId)

  if (!code && !assetId) {
    return (
      <div className='flex flex-col gap-4'>
        <FieldScreenHeader title='Equipment problem' back={{ href: '/field/report', label: 'Report' }} description='Which equipment has the problem? Your report is sent when you’re back online.'>
          {equipment ? <SavedAt at={equipment.savedAt} omitted={equipment.data.omitted} /> : null}
        </FieldScreenHeader>
        <FieldProblemPicker equipment={equipment?.data.equipment || null} />
      </div>
    )
  }

  if (!code && !asset) return <NotSaved title='Equipment problem' domain='equipment' />

  return (
    <div className='flex flex-col gap-4'>
      <FieldScreenHeader title='Report a problem' back={{ href: '/field/report/equipment', label: 'Equipment problem' }} description={asset ? asset.name : 'The equipment you scanned'} />
      {asset ? null : <p className='text-textSecondary text-sm'>Without a connection this phone can’t look the code up, so say in your report which equipment it is.</p>}
      <FieldProblemRunner organizationId={person.organizationId} userId={person.userId} assetId={code ? null : assetId} code={code} name={asset?.name || null} canMarkOutOfService={false} />
    </div>
  )
}

const openProblem = (code: string) => window.location.assign(appPath(fieldProblemPath({ code })))

export const OfflineScan = () => (
  <div className='flex flex-col gap-4'>
    <FieldScreenHeader title='Scan a QR code' back={home} description='Without a connection, a scan can only be used to report a problem with the equipment. Everything else on the code needs a connection.' />
    <QrCameraScanner onFound={openProblem} />
  </div>
)
