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
 * Forge mark and app name. The logo has no background. In dark mode the company's dark mode logo is
 * shown instead; without one, the main logo sits on white there so dark lettering stays readable.
 */
const Logo = ({
  logoId,
  companyLogoSrc,
  companyLogoDarkSrc,
  companyName
}: {
  logoId?: string
  companyLogoSrc?: string | null
  companyLogoDarkSrc?: string | null
  companyName?: string | null
}) => {
  // Hooks
  const { isMobile, state } = useSidebar()
  const [failed, setFailed] = useState<string[]>([])
  const collapsed = !isMobile && state === 'collapsed'

  if (companyLogoSrc && !failed.includes(companyLogoSrc)) {
    const alt = companyName ? `${companyName} logo` : 'Company logo'
    const darkSrc = companyLogoDarkSrc && !failed.includes(companyLogoDarkSrc) ? companyLogoDarkSrc : null
    const fail = (src: string) => setFailed(current => [...current, src])

    return (
      <div
        className={cn('flex items-center overflow-hidden rounded-md', {
          'dark:bg-white': !darkSrc,
          'bs-8 is-8 p-0.5': collapsed,
          'bs-16 is-full px-2 py-1': !collapsed
        })}
      >
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={appPath(companyLogoSrc)}
          alt={alt}
          className={cn('bs-full is-full object-contain object-left', { 'dark:hidden': darkSrc })}
          onError={() => fail(companyLogoSrc)}
          data-testid='sidebar-company-logo'
        />
        {darkSrc ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={appPath(darkSrc)}
            alt={alt}
            className='bs-full is-full hidden object-contain object-left dark:block'
            onError={() => fail(darkSrc)}
            data-testid='sidebar-company-logo-dark'
          />
        ) : null}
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
