import { createServiceRoleClient } from '@repo/supabase/server'

import { COMPANY_LOGO_BUCKET, isCompanyLogoPath, sniffCompanyLogo } from './forgeCompanyLogoRules'
import type { CompanyLogo } from './forgeCompanyLogoRules'
import { storage } from './platform/storage'

/** The stored path of a company's logo, or null. Callers have already checked the viewer belongs to the company. */
export const companyLogoPathFor = async (organizationId: string): Promise<string | null> => {
  const { data } = await (createServiceRoleClient() as any)
    .from('organizations')
    .select('logo_path')
    .eq('id', organizationId)
    .maybeSingle()

  return isCompanyLogoPath(organizationId, data?.logo_path) ? data.logo_path : null
}

/** The company's logo bytes, or null when it has none or the file can't be read (a printout then goes without it). */
export const loadCompanyLogo = async (organizationId: string): Promise<CompanyLogo | null> => {
  const path = await companyLogoPathFor(organizationId)

  if (!path) return null
  const { bytes } = await storage().download(COMPANY_LOGO_BUCKET, path)
  const type = bytes ? sniffCompanyLogo(bytes) : null

  return bytes && type ? { bytes, type } : null
}
