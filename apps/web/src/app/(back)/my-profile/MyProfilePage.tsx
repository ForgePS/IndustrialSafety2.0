// Third-party Imports
import { TbExclamationCircle } from 'react-icons/tb'
import { Alert, AlertDescription } from '@repo/ui/components/ui/alert'
import Trans from '@repo/i18n/Trans'

// Lib Imports
import { currentUser } from '@/lib/platform/identity'
import { isCognitoMode } from '@/lib/platform/cognito'

// Component Imports
import { getUserProfile } from './server'
import PersonalInformation from './PersonalInformation'
import Password from './Password'
import MySignature from './MySignature'

type UserData = {
  id: string
  email: string
  name: string
  avatarUrl: string
  user_avatar: string
  provider: string
}

// Inside 1.0 the person's name, email and password belong to 1.0's sign-in, and 2.0 has no Supabase session to
// edit, so the page shows them read-only and points to 1.0.
const ManagedIn1x = async () => {
  const user = await currentUser()
  const platformOrigin = process.env.FORGE_PLATFORM_ORIGIN?.replace(/\/+$/, '')
  const name = user?.user_metadata?.name || user?.user_metadata?.full_name || ''

  return (
    <div className='flex flex-col gap-y-8'>
      <div>
        <h1 className='mbe-2 text-textPrimary text-2xl font-bold sm:text-3xl'>
          <Trans i18nKey='packages-profile:myProfileTitle' />
        </h1>
        <p className='text-textSecondary text-lg'>
          <Trans i18nKey='packages-profile:managedIn1x' />
        </p>
      </div>
      <dl className='grid gap-4 sm:grid-cols-[max-content_1fr]'>
        {name ? (
          <>
            <dt className='font-medium'>
              <Trans i18nKey='packages-profile:nameLabel' />
            </dt>
            <dd data-testid='profile-name'>{name}</dd>
          </>
        ) : null}
        <dt className='font-medium'>
          <Trans i18nKey='packages-profile:emailLabel' />
        </dt>
        <dd data-testid='profile-email'>{user?.email || ''}</dd>
      </dl>
      <MySignature />
      {platformOrigin ? (
        <a className='text-primary underline' href={platformOrigin}>
          <Trans i18nKey='packages-profile:open1x' />
        </a>
      ) : null}
    </div>
  )
}

const MyProfile = async () => {
  if (isCognitoMode()) return <ManagedIn1x />

  const { data, error } = await getUserProfile()

  if (error) {
    return (
      <Alert variant='destructive'>
        <TbExclamationCircle className='bs-5 is-5' />
        <AlertDescription>
          <Trans i18nKey='packages-profile:errorFetchingProfile' values={{ message: error.message }} />
        </AlertDescription>
      </Alert>
    )
  }

  const userData: UserData = {
    id: data?.user?.id || '',
    email: data?.user?.email || '',
    name: data?.user?.user_metadata?.name || '',
    avatarUrl: data?.user?.user_metadata?.avatar_url || '',
    user_avatar: data?.user?.user_metadata?.user_avatar || '',
    provider: data?.user?.app_metadata?.provider || ''
  }

  return (
    <div className='flex flex-col gap-y-8'>
      <div>
        <h1 className='mbe-2 text-textPrimary text-2xl font-bold sm:text-3xl'>
          <Trans i18nKey='packages-profile:myProfileTitle' />
        </h1>
        <p className='text-textSecondary text-lg'>
          <Trans i18nKey='packages-profile:myProfileDescription' />
        </p>
      </div>
      <section className='space-b-6 divide-b divide-border'>
        <PersonalInformation userData={userData} />
        <Password />
      </section>
      <MySignature />
    </div>
  )
}

export default MyProfile
