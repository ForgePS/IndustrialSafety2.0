import Link from 'next/link'

/** Field slice F5: a Field screen whose module the company doesn't have, or the person can't use. */
const FieldUnavailable = ({ title, message }: { title: string; message?: string }) => (
  <div className='flex flex-col gap-4' data-testid='field-unavailable'>
    <h1 className='text-textPrimary text-2xl font-extrabold'>{title}</h1>
    <p className='bg-backgroundPaper border-divider text-textSecondary rounded-lg border p-4'>{message || 'This isn’t available to you. Ask your administrator if you think it should be.'}</p>
    <Link href='/field' className='text-primary min-h-11 py-2 font-semibold'>
      Back to Home
    </Link>
  </div>
)

export default FieldUnavailable
