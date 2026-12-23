-- The home dashboard loaded every training assignment and completion in the company to show a few counts. A real
-- company has tens of thousands of completions, so that was most of the time the dashboard took. This function counts
-- them in the database.
--
-- The rules are the ones the server code applied (assignmentOverdue and trainingRenewals in src/lib): only live
-- completions of people who are not archived; for renewals, only the newest approved passing record per person and
-- course. Days are UTC days of completed_at, as before. The server checks training.view and decides whose records the
-- viewer may see before calling it.

create or replace function public.forge_training_dashboard_counts(
  p_organization_id uuid,
  p_personnel_ids uuid[],
  p_today date,
  p_renew_by date,
  p_since date[] default '{}'
)
returns jsonb
language sql
stable
set search_path = public
as $$
  with people as (
    select p.id
    from public.forge_personnel p
    where p.organization_id = p_organization_id
      and p.archived_at is null
      and (p_personnel_ids is null or p.id = any (p_personnel_ids))
  ),
  completions as (
    select c.id, c.personnel_id, c.course_id, c.completed_at, c.expires_at, c.result, c.approval_status,
      (c.completed_at at time zone 'UTC')::date as completed_on
    from public.forge_training_completions c
    join people on people.id = c.personnel_id
    where c.organization_id = p_organization_id
      and c.archived_at is null
  ),
  newest as (
    select distinct on (personnel_id, course_id) expires_at
    from completions
    where approval_status = 'approved'
      and result in ('passed', 'completed', '')
    order by personnel_id, course_id, completed_at desc, id
  )
  select jsonb_build_object(
    'overdue', (
      select count(*)
      from public.forge_training_assignments a
      join people on people.id = a.personnel_id
      where a.organization_id = p_organization_id
        and a.status in ('assigned', 'in_progress', 'overdue')
        and a.due_date < p_today
    ),
    'expiring', (select count(*) from newest where expires_at between p_today and p_renew_by),
    'expired', (select count(*) from newest where expires_at < p_today),
    'completed', coalesce((
      select jsonb_agg((
        select count(*) from completions where completed_on between since.day and p_today
      ) order by since.position)
      from unnest(p_since) with ordinality as since(day, position)
    ), '[]'::jsonb)
  )
$$;

comment on function public.forge_training_dashboard_counts(uuid, uuid[], date, date, date[]) is
  'Training counts for the home dashboard: overdue assignments, certifications expiring by p_renew_by or already expired, and completions from each day in p_since to p_today. p_personnel_ids null means everyone in the company; an empty array means no one.';

revoke all on function public.forge_training_dashboard_counts(uuid, uuid[], date, date, date[]) from public, anon, authenticated;
grant execute on function public.forge_training_dashboard_counts(uuid, uuid[], date, date, date[]) to service_role;
