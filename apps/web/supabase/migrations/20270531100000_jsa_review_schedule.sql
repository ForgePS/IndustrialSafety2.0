-- JSA review dates: publishing a revision schedules its next review.
--
-- The module computed "expired" and "upcoming" reviews from forge_jsas.review_due_at, but nothing ever set that
-- column when a revision was published, and forge_create_jsa_revision copies the previous revision's date. So a new
-- JSA had no review date, and a revised one kept the date the revision was made to meet.
--
-- On a revision's first activation:
--   * no date, a date already past, or the date copied from another revision of the same JSA
--       -> effective date + the revision's review_frequency_days (else the company setting, else 365 days);
--   * a later date somebody set on this revision -> kept.
-- Re-publishing a revision that was in effect before (after a suspension) keeps its date: lifting a suspension is
-- not a review. JSAs already in effect are not changed.

create or replace function public.forge_jsas_schedule_review()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_effective timestamptz := coalesce(new.effective_at, now());
  v_root uuid := coalesce(new.parent_jsa_id, new.id);
  v_days integer;
begin
  if new.is_template or public.forge_jsa_lifecycle_bypassed() then
    return new;
  end if;

  if old.effective_at is not null and new.review_due_at is not null then
    return new;
  end if;

  if new.review_due_at is not null and new.review_due_at > v_effective and not exists (
    select 1 from public.forge_jsas j
    where j.organization_id = new.organization_id
      and j.id <> new.id
      and (j.id = v_root or j.parent_jsa_id = v_root)
      and j.review_due_at = new.review_due_at
  ) then
    return new;
  end if;

  select s.default_review_frequency_days into v_days
  from public.forge_jsa_settings s
  where s.organization_id = new.organization_id;

  new.review_due_at := v_effective + make_interval(days => coalesce(new.review_frequency_days, v_days, 365));
  return new;
end;
$$;

revoke all on function public.forge_jsas_schedule_review() from public;

-- BEFORE triggers run in name order: this one follows forge_jsas_lifecycle_guard, so a refused activation stops first.
drop trigger if exists forge_jsas_schedule_review on public.forge_jsas;
create trigger forge_jsas_schedule_review
  before update of status on public.forge_jsas
  for each row
  when (new.status = 'active' and old.status is distinct from 'active')
  execute function public.forge_jsas_schedule_review();
