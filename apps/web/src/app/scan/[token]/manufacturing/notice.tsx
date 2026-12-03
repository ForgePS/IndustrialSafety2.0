/** Port slice 25: the red notice on the production line QR pages. */
const ScanMfgNotice = ({ children }: { children: React.ReactNode }) => (
  <div className='rounded-lg border border-red-300 bg-red-50 p-4 text-sm text-red-800' data-testid='scan-mfg-notice'>
    {children}
  </div>
)

export default ScanMfgNotice
