-- Port slice 30d (Sanitation): CSV exports, the audit package and emailed inspection PDFs.
--
-- Exports and the audit package only read, through the service role with the person's sanitation locations applied
-- in the app, and are written to the audit log there. Emailing a completed inspection's PDF is recorded on the
-- inspection's activity, which (like every sanitation table) only takes writes from the workflow functions; this
-- adds that function.

-- Records an emailed (or failed) inspection PDF on the inspection's activity. p_sent and p_failed are the recipients'
-- names; p_metadata carries the delivery details (addresses, provider, file name, size, checksum).
create or replace function public.forge_sanitation_inspection_emailed(
  p_organization_id uuid,
  p_actor_user_id uuid,
  p_inspection_id uuid,
  p_sent text[],
  p_failed text[],
  p_metadata jsonb default '{}'::jsonb
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_inspection public.forge_sanitation_inspections;
  v_sent text[] := coalesce(p_sent, '{}');
  v_failed text[] := coalesce(p_failed, '{}');
  v_message text;
begin
  perform set_config('forge.sanitation_workflow', 'on', true);
  select * into v_inspection from public.forge_sanitation_inspections where id = p_inspection_id and organization_id = p_organization_id;
  if not found then
    raise exception 'Inspection not found.' using errcode = 'P0002';
  end if;
  if v_inspection.status <> 'completed' then
    raise exception 'Only a completed inspection can be emailed.' using errcode = '22023';
  end if;
  if cardinality(v_sent) = 0 and cardinality(v_failed) = 0 then
    raise exception 'Nobody to record.' using errcode = '22023';
  end if;

  v_message := concat_ws(' ',
    case when cardinality(v_sent) > 0 then 'PDF emailed to ' || array_to_string(v_sent, ', ') || '.' end,
    case when cardinality(v_failed) > 0 then 'Could not be sent to ' || array_to_string(v_failed, ', ') || '.' end);

  perform public.forge_sanitation_log(
    p_organization_id, 'inspection', v_inspection.id,
    case when cardinality(v_sent) > 0 then 'emailed' else 'email_failed' end,
    v_message, p_actor_user_id,
    coalesce(p_metadata, '{}'::jsonb) || jsonb_build_object('sent', to_jsonb(v_sent), 'failed', to_jsonb(v_failed)));
end;
$$;

revoke all on function public.forge_sanitation_inspection_emailed(uuid, uuid, uuid, text[], text[], jsonb) from public, anon, authenticated;
grant execute on function public.forge_sanitation_inspection_emailed(uuid, uuid, uuid, text[], text[], jsonb) to service_role;

comment on function public.forge_sanitation_inspection_emailed(uuid, uuid, uuid, text[], text[], jsonb) is
  'Port slice 30d: records an emailed sanitation inspection PDF on the inspection''s activity (completed inspections only).';
