/**
 * The company logo printed on Forge records (Company Settings -> Company logo). PNG or JPEG only, because the emailed
 * PDFs (pdf-lib) can embed only those. The type is read from the file's first bytes, not its name. No "@/" imports,
 * so the unit tests can load it.
 */

export const COMPANY_LOGO_BUCKET = 'forge-branding'

export const COMPANY_LOGO_MAX_BYTES = 1024 * 1024

export const COMPANY_LOGO_SIZE_MESSAGE = 'The logo must be 1 MB or smaller.'

export const COMPANY_LOGO_TYPE_MESSAGE = 'Choose a PNG or JPEG image for the logo.'

export type CompanyLogoType = 'image/png' | 'image/jpeg'

/** The main logo, or the optional one shown instead of it in dark mode. */
export type CompanyLogoVariant = 'main' | 'dark'

export const companyLogoVariant = (value: unknown): CompanyLogoVariant => (value === 'dark' ? 'dark' : 'main')

export const COMPANY_LOGO_COLUMN = { main: 'logo_path', dark: 'logo_dark_path' } as const satisfies Record<CompanyLogoVariant, string>

export type CompanyLogo = { bytes: Uint8Array; type: CompanyLogoType }

/** PNG or JPEG from the first bytes, or null. */
export const sniffCompanyLogo = (bytes: Uint8Array): CompanyLogoType | null => {
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return 'image/png'
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg'

  return null
}

/** Where a new logo is stored: a fresh name each time, so a replaced logo is never served from a stale cache. */
export const companyLogoPath = (organizationId: string, id: string, type: CompanyLogoType) =>
  `${organizationId}/logo-${id}.${type === 'image/png' ? 'png' : 'jpg'}`

/** A stored logo_path belongs to this company (guards against a path written for another one). */
export const isCompanyLogoPath = (organizationId: string, path: unknown): path is string =>
  typeof path === 'string' && path.startsWith(`${organizationId}/logo-`) && !path.includes('..')

export const companyLogoDataUrl = (logo: CompanyLogo) => `data:${logo.type};base64,${Buffer.from(logo.bytes).toString('base64')}`
