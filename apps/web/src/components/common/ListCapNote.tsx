/**
 * Says when a list stopped at its limit, so a real company's older records aren't silently missing. Lists that read
 * "the newest N" pass how many rows came back; at the limit the note asks the reader to filter.
 */
const ListCapNote = ({ count, limit, what, hint = 'Use the filters to see older ones.' }: { count: number; limit: number; what: string; hint?: string }) =>
  count >= limit ? (
    <p className='text-textSecondary text-sm' data-list-cap-note>
      Showing the newest {limit.toLocaleString('en-US')} {what}. {hint}
    </p>
  ) : null

export default ListCapNote
