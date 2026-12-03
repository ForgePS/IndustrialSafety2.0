-- Port slice 23e: take over a running import (or rollback) whose person can no longer continue it.
--
-- The background worker always acts as the person recorded on the job: run_by for a run, rollback_requested_by for a
-- rollback. When that person leaves the company or loses the rights, the worker stops the job (slice 23d) and nothing
-- could make it continue as anyone else. forge_import_take_over records a new person, with a note, in the journal.
-- The server checks that the recorded person really can't continue and that the new person can; the database checks
-- the status, that it is someone else, and the note.

create or replace function public.forge_import_take_over(p_organization_id uuid, p_actor_user_id uuid, p_job_id uuid, p_note text)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_job public.forge_import_jobs;
  v_note text := left(btrim(coalesce(p_note, '')), 1000);
  v_previous uuid;
begin
  perform set_config('forge.import_workflow', 'on', true);
  if p_actor_user_id is null then
    raise exception 'Someone must take over the run.' using errcode = '22023';
  end if;
  select * into v_job from public.forge_import_jobs where id = p_job_id and organization_id = p_organization_id for update;
  if not found then
    raise exception 'Import not found.' using errcode = 'P0002';
  end if;
  if v_job.status not in ('running', 'rolling_back') then
    raise exception 'Only a running import or rollback can be taken over.' using errcode = '22023';
  end if;
  if length(v_note) < 3 then
    raise exception 'Say why you are taking over the run.' using errcode = '22023';
  end if;
  if v_job.background_lease_until is not null and v_job.background_lease_until > now() then
    raise exception 'The scheduled worker is working on it right now. Try again in a few minutes.' using errcode = '55P03';
  end if;

  if v_job.status = 'rolling_back' then
    v_previous := v_job.rollback_requested_by;
    if v_previous = p_actor_user_id then
      raise exception 'You already are the person this rollback runs as.' using errcode = '22023';
    end if;
    update public.forge_import_jobs set rollback_requested_by = p_actor_user_id, updated_at = now() where id = v_job.id;
  else
    v_previous := coalesce(v_job.run_by, v_job.created_by);
    if v_previous = p_actor_user_id then
      raise exception 'You already are the person this import runs as.' using errcode = '22023';
    end if;
    update public.forge_import_jobs set run_by = p_actor_user_id, updated_at = now() where id = v_job.id;
  end if;

  perform public.forge_import_log(p_organization_id, v_job.id, 'taken_over',
    case when v_job.status = 'rolling_back' then 'Rollback taken over: ' else 'Run taken over: ' end || v_note,
    p_actor_user_id,
    jsonb_build_object('previous', v_previous, 'status', v_job.status, 'note', v_note));
  return v_job.status;
end;
$$;

revoke all on function public.forge_import_take_over(uuid, uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.forge_import_take_over(uuid, uuid, uuid, text) to service_role;
