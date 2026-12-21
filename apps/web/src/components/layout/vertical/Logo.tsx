// React Imports
import { useState } from 'react'

// Third-party Imports
import { useSidebar } from '@repo/ui/components/ui/sidebar'
import { cn } from '@repo/ui/lib/utils'

// SVG Imports
import AppLogo from '@/assets/svg/Logo'

// Util Imports
import { appPath } from '@/lib/appPath'

// Config Imports
import appConfig from '@configs/appConfig'

/**
 * Sidebar brand. Shows the active company's logo when it has one (Company Settings -> Company logo), otherwise the
 * Forge mark and app name. The logo sits on white so a dark logo stays readable in dark mode.
 */
const Logo = ({
  logoId,
  companyLogoSrc,
  companyName
}: {
  logoId?: string
  companyLogoSrc?: string | null
  companyName?: string | null
}) => {
  // Hooks
  const { isMobile, state } = useSidebar()
  const [failed, setFailed] = useState<string | null>(null)
  const collapsed = !isMobile && state === 'collapsed'

  if (companyLogoSrc && failed !== companyLogoSrc) {
    return (
      <div
        className={cn('flex items-center overflow-hidden rounded-md bg-white', {
          'bs-8 is-8 p-0.5': collapsed,
          'bs-11 is-full px-2 py-1': !collapsed
        })}
      >
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={appPath(companyLogoSrc)}
          alt={companyName ? `${companyName} logo` : 'Company logo'}
          className='bs-full is-full object-contain object-left'
          onError={() => setFailed(companyLogoSrc)}
          data-testid='sidebar-company-logo'
        />
      </div>
    )
  }

  return (
    <div className='flex items-center'>
      <AppLogo className='text-primary text-[2rem]' linearGradientId={logoId} />
      <span
        className={cn('text-textPrimary hover:text-foreground mis-2 text-nowrap text-xl font-extrabold', {
          hidden: collapsed
        })}
      >
        {appConfig.appName}
      </span>
    </div>
  )
}

export default Logo
