import { createServiceRoleClient } from '@repo/supabase/server'

import { COMPANY_LOGO_BUCKET, COMPANY_LOGO_COLUMN, isCompanyLogoPath, sniffCompanyLogo } from './forgeCompanyLogoRules'
import type { CompanyLogo, CompanyLogoVariant } from './forgeCompanyLogoRules'
import { storage } from './platform/storage'

/** The stored paths of a company's logos, or null. Callers have already checked the viewer belongs to the company. */
export const companyLogoPathsFor = async (organizationId: string): Promise<Record<CompanyLogoVariant, string | null>> => {
  const { data } = await (createServiceRoleClient() as any)
    .from('organizations')
    .select('logo_path, logo_dark_path')
    .eq('id', organizationId)
    .maybeSingle()

  const stored = (variant: CompanyLogoVariant): string | null => {
    const path = data?.[COMPANY_LOGO_COLUMN[variant]]

    return isCompanyLogoPath(organizationId, path) ? path : null
  }

  return { main: stored('main'), dark: stored('dark') }
}

/** The stored path of one of a company's logos, or null. */
export const companyLogoPathFor = async (organizationId: string, variant: CompanyLogoVariant = 'main'): Promise<string | null> =>
  (await companyLogoPathsFor(organizationId))[variant]

/** The company's logo bytes, or null when it has none or the file can't be read (a printout then goes without it). */
export const loadCompanyLogo = async (organizationId: string, variant: CompanyLogoVariant = 'main'): Promise<CompanyLogo | null> => {
  const path = await companyLogoPathFor(organizationId, variant)

  if (!path) return null
  const { bytes } = await storage().download(COMPANY_LOGO_BUCKET, path)
  const type = bytes ? sniffCompanyLogo(bytes) : null

  return bytes && type ? { bytes, type } : null
}
