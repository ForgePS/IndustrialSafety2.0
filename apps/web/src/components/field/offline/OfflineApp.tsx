'use client'

import { useEffect, useState } from 'react'

import { TbCloudOff } from 'react-icons/tb'

import FieldTabs from '@/components/field/FieldTabs'
import FieldSyncBanner from '@/components/field/offline/FieldSyncBanner'
import { useConnected } from '@/components/field/offline/hooks'
import { OnlineOnlyNote } from '@/components/field/offline/OnlineOnly'
import { OfflineDvir, OfflineFleet, OfflineForklift, OfflineForklifts, OfflineProblem, OfflineScan, OfflineSupplies, OfflineSupplyRequest } from '@/components/field/offline/OfflineCheckViews'
import {
  OfflineChemical,
  OfflineEmergency,
  OfflineForm,
  OfflineForms,
  OfflineHome,
  OfflineInspection,
  OfflineInspections,
  OfflineLoto,
  OfflineLotoProcedure,
  OfflineProcedure,
  OfflineReport,
  OfflineReports,
  OfflineSds,
  type Saved,
  type ViewProps
} from '@/components/field/offline/OfflineViews'
import UnsentList from '@/components/field/offline/UnsentList'
import { FieldAction, FieldScreenHeader } from '@/components/field/ops/FieldBits'
import { appPath } from '@/lib/appPath'
import { lastRefresh, readSaved, setConnected } from '@/lib/fieldOffline/client'
import { getActivePerson } from '@/lib/fieldOffline/db'
import { activePersonValid, OFFLINE_DOMAIN_KEYS, offlineView, type OfflineView } from '@/lib/fieldOffline/rules'

type Loaded = { view: OfflineView; props: ViewProps | null }

const load = async (): Promise<Loaded> => {
  // The address bar, not the router: the service worker shows this page at the address that couldn't be reached.
  const view = offlineView(window.location.pathname.slice(appPath('').length))

  try {
    const person = await getActivePerson()

    if (!activePersonValid(person, Date.now())) return { view, props: null }

    const parts = await Promise.all(OFFLINE_DOMAIN_KEYS.map(async domain => [domain, (await readSaved(person, domain)) || undefined]))

    return { view, props: { person, saved: Object.fromEntries(parts) as Saved, refreshed: await lastRefresh(person) } }
  } catch (error) {
    console.error('[field] the saved copies could not be read', error)

    return { view, props: null }
  }
}

const Screen = ({ view, props }: { view: OfflineView; props: ViewProps }) => {
  switch (view.view) {
    case 'home':
      return <OfflineHome {...props} />
    case 'forms':
      return <OfflineForms {...props} />
    case 'form':
      return <OfflineForm {...props} id={view.id} />
    case 'inspections':
      return <OfflineInspections {...props} />
    case 'inspection':
      return <OfflineInspection {...props} id={view.id} />
    case 'report':
      return <OfflineReports {...props} />
    case 'report_kind':
      return <OfflineReport {...props} slug={view.slug} />
    case 'emergency':
      return <OfflineEmergency {...props} />
    case 'procedure':
      return <OfflineProcedure {...props} id={view.id} />
    case 'sds':
      return <OfflineSds {...props} />
    case 'chemical':
      return <OfflineChemical {...props} id={view.id} />
    case 'loto':
      return <OfflineLoto {...props} />
    case 'loto_procedure':
      return <OfflineLotoProcedure {...props} id={view.id} />
    case 'fleet':
      return <OfflineFleet {...props} />
    case 'dvir':
      return <OfflineDvir {...props} id={view.id} />
    case 'forklifts':
      return <OfflineForklifts {...props} />
    case 'forklift':
      return <OfflineForklift {...props} id={view.id} />
    case 'supplies':
      return <OfflineSupplies {...props} />
    case 'supply_request':
      return <OfflineSupplyRequest {...props} />
    case 'problem':
      return <OfflineProblem {...props} />
    case 'scan':
      return <OfflineScan />
    case 'unsent':
      return (
        <div className='flex flex-col gap-4'>
          <FieldScreenHeader title='Unsent work' back={{ href: '/field', label: 'Home' }} description='Work you did on this phone that has not reached the server.' />
          <UnsentList person={props.person} />
        </div>
      )
    case 'online_only':
      return (
        <div className='flex flex-col gap-4'>
          <FieldScreenHeader title='No connection' back={{ href: '/field', label: 'Home' }} />
          <OnlineOnlyNote reason={view.reason} />
          {view.reason === 'service_status' ? <FieldAction href='/field/report/equipment' label='Report an equipment problem' description='Kept on this phone and sent later' primary /> : null}
        </div>
      )
  }
}

/** The strip that says these are saved copies, and the way back once the connection returns. */
const OfflineStrip = () => {
  const connected = useConnected()

  return (
    <div className='bg-slate-200 text-slate-900' role='status' data-testid='field-offline-strip'>
      <div className='mx-auto flex min-h-12 max-w-3xl items-center gap-3 px-4 py-2 text-sm font-semibold'>
        <TbCloudOff className='shrink-0 text-xl' aria-hidden />
        <span className='flex-1'>{connected ? 'You’re back online. This is still the saved copy.' : 'No connection. You’re using what this phone saved.'}</span>
        <button type='button' className='min-h-11 underline' onClick={() => window.location.reload()}>
          {connected ? 'Go live' : 'Try again'}
        </button>
      </div>
    </div>
  )
}

/** Field slice F7a: the Field app without a connection. Renders nothing until it runs in the browser. */
const OfflineApp = () => {
  const [loaded, setLoaded] = useState<Loaded | null>(null)

  useEffect(() => {
    // This page is shown because the server could not be reached, whatever the phone says. The first answer corrects it.
    setConnected(false)
    void load().then(setLoaded)
  }, [])

  if (!loaded) return <div className='bg-background min-h-dvh' />

  const { view, props } = loaded

  return (
    <div className='bg-background min-h-dvh pb-[calc(4.5rem+env(safe-area-inset-bottom))] md:pb-0 md:pl-24' data-field-app data-field-offline={view.view}>
      <header className='sticky top-0 z-40 bg-slate-800 pt-[env(safe-area-inset-top)] text-white'>
        <div className='mx-auto max-w-3xl px-4 py-3'>
          <p className='truncate text-[11px] font-semibold uppercase tracking-wide opacity-80'>{props?.person.organizationName || 'Forge Field'}</p>
          <p className='truncate text-sm font-semibold'>{props?.person.personName || 'Offline'}</p>
        </div>
      </header>
      <OfflineStrip />
      {props ? <FieldSyncBanner organizationId={props.person.organizationId} userId={props.person.userId} offlinePage /> : null}
      <main id='field-main' className='mx-auto w-full max-w-3xl px-4 py-5'>
        {props ? (
          <Screen view={view} props={props} />
        ) : (
          <div className='flex flex-col gap-4' data-testid='field-offline-locked'>
            <h1 className='text-textPrimary text-2xl font-extrabold'>Connect to sign in</h1>
            <p className='text-textSecondary'>Nobody is signed in to the Field app on this phone, or it has been offline for more than 7 days. Signing in needs a connection. In a life-threatening emergency, call 911.</p>
          </div>
        )}
      </main>
      {props ? <FieldTabs workCount={0} /> : null}
    </div>
  )
}

export default OfflineApp
