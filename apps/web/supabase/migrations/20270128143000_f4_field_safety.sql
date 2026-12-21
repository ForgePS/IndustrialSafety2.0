-- Field slice F4 (docs/PORT_F4_FIELD_SAFETY.md): LOTO, JSAs and permits in the Field app.
--
-- The field screens reuse the desktop modules' functions (S4 lockouts, the JSA run transitions, S18 permit
-- workflow). What is new is a drawn signature kept as record evidence:
--   - reading and signing an approved LOTO procedure (once per revision);
--   - signing a JSA run you are on the crew of (the crew acknowledgment, now with a drawn signature);
--   - signing a permit you are named on.
-- All three are rows in forge_record_acknowledgements with signature_method = 'drawn' and the PNG in
-- signature_metadata.image. The functions below are the only way the Field app writes them; each checks the record's
-- state and that the signer is the right person, and raises a plain-language error otherwise.

-- ---------------------------------------------------------------------------------------------------------------------
-- Drawn signatures
-- ---------------------------------------------------------------------------------------------------------------------

-- A signature image: a PNG data URL from the signature pad, not empty and not huge.
create or replace function public.forge_signature_image_ok(p_image text)
returns boolean
language sql
immutable
set search_path = public
as $$
  select p_image is not null
    and length(p_image) between 200 and 400000
    and p_image ~ '^data:image/png;base64,[A-Za-z0-9+/]+={0,2}$'
$$;

-- New rows only: older drawn rows, if any, are left as they are.
alter table public.forge_record_acknowledgements drop constraint if exists forge_record_acknowledgements_drawn_image;
alter table public.forge_record_acknowledgements
  add constraint forge_record_acknowledgements_drawn_image
  check (signature_method <> 'drawn' or public.forge_signature_image_ok(signature_metadata ->> 'image')) not valid;

-- A signed acknowledgment is evidence: who signed, what, when and the image can't be changed afterwards.
create or replace function public.forge_record_ack_signature_guard()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if old.signature_method = 'drawn' and (
    new.signature_method is distinct from old.signature_method
    or new.signature_metadata is distinct from old.signature_metadata
    or new.user_id is distinct from old.user_id
    or new.personnel_id is distinct from old.personnel_id
    or new.resource_type is distinct from old.resource_type
    or new.resource_id is distinct from old.resource_id
    or new.resource_version is distinct from old.resource_version
    or new.acknowledgement_type is distinct from old.acknowledgement_type
    or new.acknowledged_at is distinct from old.acknowledged_at
    or new.organization_id is distinct from old.organization_id
  ) then
    raise exception 'A signed acknowledgment can''t be changed.' using errcode = 'P0001';
  end if;
  return new;
end;
$$;

drop trigger if exists forge_record_ack_signature_guard on public.forge_record_acknowledgements;
create trigger forge_record_ack_signature_guard
  before update on public.forge_record_acknowledgements
  for each row execute function public.forge_record_ack_signature_guard();

-- The signer's personnel record in the company (null when they have none).
create or replace function public.forge_field_signer(p_organization_id uuid, p_user_id uuid)
returns public.forge_personnel
language sql
stable
security definer
set search_path = public
as $$
  select * from public.forge_personnel
  where organization_id = p_organization_id and auth_user_id = p_user_id and archived_at is null
  order by created_at
  limit 1
$$;

-- ---------------------------------------------------------------------------------------------------------------------
-- LOTO: read and sign an approved procedure
-- ---------------------------------------------------------------------------------------------------------------------

create or replace function public.forge_field_acknowledge_loto(p_organization_id uuid, p_procedure_id uuid, p_actor_user_id uuid, p_signature text)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_procedure public.forge_loto_procedures;
  v_signer public.forge_personnel := public.forge_field_signer(p_organization_id, p_actor_user_id);
  v_version text;
  v_id uuid;
begin
  select * into v_procedure from public.forge_loto_procedures where id = p_procedure_id and organization_id = p_organization_id;
  if not found then
    raise exception 'Procedure not found.' using errcode = 'P0002';
  end if;
  if v_procedure.status <> 'approved' then
    raise exception 'Only an approved procedure can be signed.' using errcode = 'P0001';
  end if;
  if not public.forge_signature_image_ok(p_signature) then
    raise exception 'Sign in the box to acknowledge.' using errcode = 'P0001';
  end if;

  v_version := 'rev ' || coalesce(v_procedure.revision_number, 1)::text;

  if exists (
    select 1 from public.forge_record_acknowledgements
    where organization_id = p_organization_id and resource_type = 'loto_procedure' and resource_id = v_procedure.id
      and acknowledgement_type = 'procedure_read' and user_id = p_actor_user_id and coalesce(resource_version, '') = v_version
  ) then
    raise exception 'You have already signed this revision of the procedure.' using errcode = 'P0001';
  end if;

  insert into public.forge_record_acknowledgements (
    organization_id, resource_type, resource_id, resource_version, acknowledgement_type, user_id, personnel_id,
    statement_version, signature_method, signature_metadata
  ) values (
    p_organization_id, 'loto_procedure', v_procedure.id, v_version, 'procedure_read', p_actor_user_id, v_signer.id,
    'field-f4-loto-read-v1', 'drawn',
    jsonb_build_object(
      'image', p_signature,
      'signer_name', nullif(btrim(coalesce(v_signer.first_name, '') || ' ' || coalesce(v_signer.last_name, '')), ''),
      'procedure_number', v_procedure.procedure_number,
      'revision', v_procedure.revision_number,
      'source', 'field'
    )
  )
  returning id into v_id;

  return v_id;
end;
$$;

-- ---------------------------------------------------------------------------------------------------------------------
-- JSA: sign a run you are on the crew of
-- ---------------------------------------------------------------------------------------------------------------------

create or replace function public.forge_field_acknowledge_jsa(p_organization_id uuid, p_execution_id uuid, p_actor_user_id uuid, p_signature text)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_execution public.forge_jsa_executions;
  v_participant public.forge_jsa_execution_participants;
  v_signer public.forge_personnel := public.forge_field_signer(p_organization_id, p_actor_user_id);
  v_id uuid;
begin
  select * into v_execution from public.forge_jsa_executions where id = p_execution_id and organization_id = p_organization_id for update;
  if not found then
    raise exception 'JSA run not found.' using errcode = 'P0002';
  end if;
  if v_execution.status in ('completed', 'canceled') then
    raise exception 'This JSA run is closed. It can no longer be signed.' using errcode = 'P0001';
  end if;

  -- Your own crew row: linked to your login, or to your personnel record when it has no login on it.
  select * into v_participant from public.forge_jsa_execution_participants
  where execution_id = v_execution.id and organization_id = p_organization_id
    and (user_id = p_actor_user_id or (user_id is null and v_signer.id is not null and personnel_id = v_signer.id))
  order by (user_id = p_actor_user_id) desc nulls last, created_at
  limit 1
  for update;
  if not found then
    raise exception 'You are not on the crew for this JSA.' using errcode = 'P0001';
  end if;
  if v_participant.acknowledged_at is not null then
    raise exception 'You have already signed this JSA.' using errcode = 'P0001';
  end if;
  if not public.forge_signature_image_ok(p_signature) then
    raise exception 'Sign in the box to acknowledge.' using errcode = 'P0001';
  end if;

  begin
    insert into public.forge_record_acknowledgements (
      organization_id, resource_type, resource_id, resource_version, acknowledgement_type, user_id, personnel_id,
      statement_version, signature_method, signature_metadata
    ) values (
      p_organization_id, 'jsa', v_execution.jsa_id, v_execution.id::text, 'execution_briefing', p_actor_user_id, v_participant.personnel_id,
      'field-f4-jsa-briefing-v1', 'drawn',
      jsonb_build_object(
        'image', p_signature,
        'signer_name', nullif(btrim(coalesce(v_signer.first_name, '') || ' ' || coalesce(v_signer.last_name, '')), ''),
        'execution_id', v_execution.id,
        'execution_number', v_execution.execution_number,
        'participant_id', v_participant.id,
        'source', 'field'
      )
    )
    returning id into v_id;
  exception when unique_violation then
    raise exception 'You have already signed this JSA.' using errcode = 'P0001';
  end;

  update public.forge_jsa_execution_participants
  set acknowledged_at = now(), acknowledgment_id = v_id
  where id = v_participant.id;

  insert into public.forge_jsa_activity (organization_id, jsa_id, activity_type, message, actor_user_id, metadata)
  values (
    p_organization_id, v_execution.jsa_id, 'participant_acknowledged', 'Crew member signed the JSA in the Field app.', p_actor_user_id,
    jsonb_build_object('execution_id', v_execution.id, 'participant_id', v_participant.id, 'acknowledgment_id', v_id, 'signature', 'drawn')
  );

  return v_id;
end;
$$;

-- ---------------------------------------------------------------------------------------------------------------------
-- Permits: sign a permit you are named on
-- ---------------------------------------------------------------------------------------------------------------------

create or replace function public.forge_permit_acknowledge(p_organization_id uuid, p_permit_id uuid, p_actor_user_id uuid, p_signature text)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  p public.forge_permits := public.forge_permit_lock(p_organization_id, p_permit_id);
  v_signer public.forge_personnel := public.forge_field_signer(p_organization_id, p_actor_user_id);
  v_roles text[];
  v_name text;
  v_id uuid;
begin
  if p.status not in ('approved', 'active', 'suspended') then
    raise exception 'A permit can be signed once it is approved, until it is closed.' using errcode = 'P0001';
  end if;
  if now() >= p.valid_until then
    raise exception 'This permit has expired.' using errcode = 'P0001';
  end if;

  select array_agg(role order by role) into v_roles
  from public.forge_permit_people
  where permit_id = p.id and removed_at is null and v_signer.id is not null and personnel_id = v_signer.id;
  if v_roles is null then
    raise exception 'Only people named on the permit can sign it.' using errcode = 'P0001';
  end if;

  if exists (
    select 1 from public.forge_record_acknowledgements
    where organization_id = p_organization_id and resource_type = 'permit' and resource_id = p.id
      and acknowledgement_type = 'permit_briefing' and user_id = p_actor_user_id
  ) then
    raise exception 'You have already signed this permit.' using errcode = 'P0001';
  end if;
  if not public.forge_signature_image_ok(p_signature) then
    raise exception 'Sign in the box to acknowledge.' using errcode = 'P0001';
  end if;

  v_name := nullif(btrim(coalesce(v_signer.first_name, '') || ' ' || coalesce(v_signer.last_name, '')), '');

  insert into public.forge_record_acknowledgements (
    organization_id, resource_type, resource_id, resource_version, acknowledgement_type, user_id, personnel_id,
    statement_version, signature_method, signature_metadata
  ) values (
    p_organization_id, 'permit', p.id, null, 'permit_briefing', p_actor_user_id, v_signer.id,
    'field-f4-permit-briefing-v1', 'drawn',
    jsonb_build_object('image', p_signature, 'signer_name', v_name, 'permit_number', p.permit_number, 'roles', to_jsonb(v_roles), 'status', p.status, 'source', 'field')
  )
  returning id into v_id;

  perform public.forge_permit_log(p, 'signed', coalesce(v_name, 'A person on the permit') || ' signed the permit.', p_actor_user_id);

  return v_id;
end;
$$;

-- ---------------------------------------------------------------------------------------------------------------------
-- Access: service role only, like the modules' own workflow functions.
-- ---------------------------------------------------------------------------------------------------------------------

revoke all on function public.forge_field_signer(uuid, uuid) from public, anon, authenticated;
revoke all on function public.forge_field_acknowledge_loto(uuid, uuid, uuid, text) from public, anon, authenticated;
revoke all on function public.forge_field_acknowledge_jsa(uuid, uuid, uuid, text) from public, anon, authenticated;
revoke all on function public.forge_permit_acknowledge(uuid, uuid, uuid, text) from public, anon, authenticated;
revoke all on function public.forge_record_ack_signature_guard() from public, anon, authenticated;

grant execute on function public.forge_field_signer(uuid, uuid) to service_role;
grant execute on function public.forge_field_acknowledge_loto(uuid, uuid, uuid, text) to service_role;
grant execute on function public.forge_field_acknowledge_jsa(uuid, uuid, uuid, text) to service_role;
grant execute on function public.forge_permit_acknowledge(uuid, uuid, uuid, text) to service_role;
grant execute on function public.forge_signature_image_ok(text) to service_role;
