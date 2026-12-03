/** Port slice 24: the red notice on the warehouse QR pages. */
const ScanWarehouseNotice = ({ children }: { children: React.ReactNode }) => (
  <div className='rounded-lg border border-red-300 bg-red-50 p-4 text-sm text-red-800' data-testid='scan-warehouse-notice'>
    {children}
  </div>
)

export default ScanWarehouseNotice
