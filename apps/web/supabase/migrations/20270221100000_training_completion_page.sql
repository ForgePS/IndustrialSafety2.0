-- The Training page loaded every completion in the company to show the newest 100. A real company has well over ten
-- thousand, so the page took many seconds and tens of megabytes. This function searches and pages them in the database.
--
-- It returns the same completions the page listed before: live (not archived) records of people who are not archived,
-- newest first. The server checks training.view and decides whose records the viewer may see before calling it.

create index if not exists forge_training_completions_newest_idx
  on public.forge_training_completions (organization_id, completed_at desc, id)
  where archived_at is null;

create or replace function public.forge_training_completion_page(
  p_organization_id uuid,
  p_personnel_ids uuid[],
  p_search text default '',
  p_results text[] default '{}',
  p_limit integer default 100,
  p_offset integer default 0
)
returns jsonb
language sql
stable
set search_path = public
as $$
  with search as (
    select lower(btrim(coalesce(p_search, ''))) as q
  ),
  matched as (
    select c.id, c.completed_at, c.result, c.approval_status, c.hours,
      t.title, t.course_code, p.first_name, p.last_name, p.employee_number
    from public.forge_training_completions c
    join public.forge_personnel p
      on p.id = c.personnel_id and p.organization_id = c.organization_id and p.archived_at is null
    join public.forge_training_courses t on t.id = c.course_id
    cross join search s
    where c.organization_id = p_organization_id
      and c.archived_at is null
      and (p_personnel_ids is null or c.personnel_id = any (p_personnel_ids))
      and (
        s.q = ''
        or position(s.q in lower(p.first_name || ' ' || p.last_name)) > 0
        or position(s.q in lower(t.title)) > 0
        or position(s.q in lower(c.result)) > 0
        or c.result = any (coalesce(p_results, '{}'))
      )
  ),
  page as (
    select * from matched
    order by completed_at desc, id
    limit least(greatest(coalesce(p_limit, 100), 1), 500)
    offset greatest(coalesce(p_offset, 0), 0)
  )
  select jsonb_build_object(
    'total', (select count(*) from matched),
    'rows', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', id,
        'completed_at', completed_at,
        'result', result,
        'approval_status', approval_status,
        'hours', hours,
        'forge_training_courses', jsonb_build_object('title', title, 'course_code', course_code),
        'forge_personnel', jsonb_build_object('first_name', first_name, 'last_name', last_name, 'employee_number', employee_number)
      ) order by completed_at desc, id)
      from page
    ), '[]'::jsonb)
  )
$$;

comment on function public.forge_training_completion_page(uuid, uuid[], text, text[], integer, integer) is
  'One page of a company''s training completions, newest first, with the total that match. p_personnel_ids null means everyone in the company; an empty array means no one. p_results are result keys whose label matches the search.';

revoke all on function public.forge_training_completion_page(uuid, uuid[], text, text[], integer, integer) from public, anon, authenticated;
grant execute on function public.forge_training_completion_page(uuid, uuid[], text, text[], integer, integer) to service_role;
