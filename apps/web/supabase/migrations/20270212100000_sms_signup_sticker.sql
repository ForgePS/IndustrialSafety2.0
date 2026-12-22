-- Emergency text alert sign-up from a QR sticker (Forge 1.0's Emergency SMS Alerts signup), and 1.0's signed consents.
--
-- * QR target 'sms_signup': the company's sign-up sticker. target_id is the company itself (there is nothing else for it
--   to point at). The sticker opens /scan/<token>/sms, where an employee gives their employee number and last name,
--   their mobile number, checks the consent and types their name to sign it, without a Forge sign-in, as in 1.0
--   (industrial-public-qr.service.ts submitSmsSignup).
-- * Consent method 'qr_self': signed by the person on that page. Like 'self' it is the person's own signature, so it
--   also turns texts back on for a number that replied STOP.
-- * Consent method 'forge_1x': a consent or revocation copied from 1.0 (scripts/legacy-migration). 1.0 kept the wording
--   and signature it was given, which an administrator's 1.0 record may not have, so those two may be empty here;
--   evidence_note says how it was recorded in 1.0.

alter table public.forge_qr_codes drop constraint if exists forge_qr_codes_target_type_check;
alter table public.forge_qr_codes
  add constraint forge_qr_codes_target_type_check check (target_type in ('asset','location','form','vehicle','area','warehouse_rack','warehouse_dock','mfg_line','supply_station','sanitation_area','pest_device','loto_procedure','unassigned','sms_signup'));

create or replace function public.forge_guard_qr_sms_signup()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if new.target_type = 'sms_signup' and new.target_id is distinct from new.organization_id then
    raise exception 'An SMS sign-up QR points at its own company.' using errcode = '23503';
  end if;

  return new;
end;
$$;

drop trigger if exists forge_qr_codes_sms_signup_guard on public.forge_qr_codes;
create trigger forge_qr_codes_sms_signup_guard
  before insert or update of target_type, target_id, organization_id on public.forge_qr_codes
  for each row when (new.target_type = 'sms_signup')
  execute function public.forge_guard_qr_sms_signup();

alter table public.forge_sms_consents drop constraint if exists forge_sms_consents_method_check;
alter table public.forge_sms_consents
  add constraint forge_sms_consents_method_check check (method in ('self','admin','carrier_stop','qr_self','forge_1x'));

alter table public.forge_sms_consents drop constraint if exists forge_sms_consents_check;
alter table public.forge_sms_consents
  add constraint forge_sms_consents_check check (
    action = 'revoked'
    or method = 'forge_1x'
    or (consent_text is not null and consent_version is not null and signature_name is not null)
  );

-- Signs the emergency consent from a sign-up sticker for a person the caller has already matched by employee number
-- and last name. The mobile number they typed replaces the one on their record when it differs (1.0 did the same).
-- Returns whether the number changed and whether they were already signed up with it.
create or replace function public.forge_sms_qr_signup(p_qr_code_id uuid, p_personnel_id uuid, p_data jsonb)
returns table (consent_id uuid, phone_changed boolean, already_enrolled boolean)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_qr public.forge_qr_codes;
  v_person public.forge_personnel;
  v_phone text := public.forge_sms_e164(p_data->>'phone');
  v_before text;
  v_last public.forge_sms_consents;
  v_signature text := nullif(btrim(coalesce(p_data->>'signature_name', '')), '');
  v_id uuid;
begin
  perform set_config('forge.msg_workflow', 'on', true);

  select * into v_qr from public.forge_qr_codes
  where id = p_qr_code_id and target_type = 'sms_signup' and status = 'active' and archived_at is null and (expires_at is null or expires_at > now());
  if not found then
    raise exception 'This QR code is no longer active.' using errcode = 'P0002';
  end if;

  select * into v_person from public.forge_personnel
  where id = p_personnel_id and organization_id = v_qr.organization_id and archived_at is null
  for update;
  if not found or v_person.employment_status = 'terminated' then
    raise exception 'Employee not found.' using errcode = 'P0002';
  end if;

  if v_phone is null or v_phone !~ '^\+1[2-9][0-9]{9}$' then
    raise exception 'Enter a valid 10-digit US mobile number.' using errcode = '22023';
  end if;
  if v_signature is null or char_length(v_signature) < 2 or char_length(v_signature) > 200 then
    raise exception 'Type your full name to sign the form.' using errcode = '22023';
  end if;
  if nullif(btrim(coalesce(p_data->>'consent_text', '')), '') is null or nullif(btrim(coalesce(p_data->>'consent_version', '')), '') is null then
    raise exception 'A consent needs the signed wording and its version.' using errcode = '22023';
  end if;

  -- Waits for a STOP from this number that is being recorded (forge_sms_finish takes the same lock).
  perform pg_advisory_xact_lock(hashtext('forge_sms_phone:' || v_phone));

  v_before := public.forge_sms_e164(v_person.phone);
  select c.* into v_last from public.forge_sms_consents c
  where c.organization_id = v_qr.organization_id and c.personnel_id = p_personnel_id and c.purpose = 'emergency'
  order by c.seq desc limit 1;

  if v_before is distinct from v_phone then
    update public.forge_personnel
    set phone = '(' || substr(v_phone, 3, 3) || ') ' || substr(v_phone, 6, 3) || '-' || substr(v_phone, 9, 4), updated_at = now()
    where id = p_personnel_id;
  end if;

  insert into public.forge_sms_consents (organization_id, personnel_id, purpose, action, method, phone, consent_text, consent_version, signature_name, evidence_note)
  values (
    v_qr.organization_id, p_personnel_id, 'emergency', 'authorized', 'qr_self', v_phone, p_data->>'consent_text', p_data->>'consent_version', v_signature,
    left('Signed on the sign-up QR code ' || v_qr.qr_number || coalesce(' from ' || nullif(btrim(p_data->>'client'), ''), '') || '.', 1000)
  )
  returning id into v_id;

  return query select v_id, v_before is distinct from v_phone, coalesce(v_last.action = 'authorized' and v_last.phone = v_phone, false);
end;
$$;

revoke all on function public.forge_sms_qr_signup(uuid, uuid, jsonb) from public, anon, authenticated;
grant execute on function public.forge_sms_qr_signup(uuid, uuid, jsonb) to service_role;

-- As in 20261205110000_s26b_messaging_ui.sql, except that a consent signed on a sign-up sticker counts as the person's own
-- signature too: after a STOP, an administrator can record a consent again once the person has signed for themself.
create or replace function public.forge_sms_record_consent(p_organization_id uuid, p_actor_user_id uuid, p_personnel_id uuid, p_data jsonb)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_person public.forge_personnel;
  v_last public.forge_sms_consents;
  v_purpose text := coalesce(p_data->>'purpose', '');
  v_action text := coalesce(p_data->>'action', '');
  v_method text := coalesce(p_data->>'method', '');
  v_phone text;
  v_signature text := nullif(btrim(coalesce(p_data->>'signature_name', '')), '');
  v_evidence text := nullif(btrim(coalesce(p_data->>'evidence_note', '')), '');
  v_id uuid;
begin
  perform set_config('forge.msg_workflow', 'on', true);
  if v_purpose not in ('emergency','announcements') or v_action not in ('authorized','revoked') or v_method not in ('self','admin') then
    raise exception 'Invalid consent.' using errcode = '22023';
  end if;
  -- Locked so a consent and a STOP can't cross.
  select * into v_person from public.forge_personnel where id = p_personnel_id and organization_id = p_organization_id and archived_at is null for update;
  if not found or p_actor_user_id is null or not public.forge_msg_is_member(p_organization_id, p_actor_user_id) then
    raise exception 'Employee not found.' using errcode = 'P0002';
  end if;
  if v_method = 'self' and v_person.auth_user_id is distinct from p_actor_user_id then
    raise exception 'You can only sign for yourself.' using errcode = '42501';
  end if;
  select c.* into v_last from public.forge_sms_consents c
  where c.organization_id = p_organization_id and c.personnel_id = p_personnel_id and c.purpose = v_purpose order by c.seq desc limit 1;
  v_phone := public.forge_sms_e164(v_person.phone);

  if v_action = 'authorized' then
    if v_phone is null then
      raise exception 'The employee record has no valid mobile number.' using errcode = '22023';
    end if;
    if right(v_phone, length(coalesce(p_data->>'phone_shown', ''))) <> coalesce(p_data->>'phone_shown', '') then
      raise exception 'The mobile number on the record changed. Check the number, then sign again.' using errcode = '22023';
    end if;
    if v_signature is null or nullif(btrim(coalesce(p_data->>'consent_text', '')), '') is null or nullif(btrim(coalesce(p_data->>'consent_version', '')), '') is null then
      raise exception 'A consent needs the signed wording, its version and a signature.' using errcode = '22023';
    end if;
    if v_method = 'admin' then
      if v_person.auth_user_id is not distinct from p_actor_user_id then
        raise exception 'Sign your own consent in your preferences.' using errcode = '22023';
      end if;
      if v_evidence is null then
        raise exception 'Say where the signed form is kept.' using errcode = '22023';
      end if;
      -- Waits for a STOP from this number that is being recorded (forge_sms_finish takes the same lock).
      perform pg_advisory_xact_lock(hashtext('forge_sms_phone:' || v_phone));
      -- A STOP from this number, for any purpose and in any company, since the person last signed for themself.
      if exists (
        select 1 from public.forge_sms_consents c
        where c.phone = v_phone and c.method = 'carrier_stop'
          and not exists (
            select 1 from public.forge_sms_consents s
            where s.personnel_id = p_personnel_id and s.purpose = v_purpose and s.phone = v_phone and s.action = 'authorized' and s.method in ('self','qr_self') and s.seq > c.seq
          )
      ) then
        raise exception 'This number replied STOP. Only the person can turn texts back on.' using errcode = '42501';
      end if;
    end if;
  else
    -- Revoking always works, even after the number on the record was cleared.
    if v_last.id is null or v_last.action = 'revoked' then
      return v_last.id;
    end if;
    v_phone := v_last.phone;
  end if;

  insert into public.forge_sms_consents (organization_id, personnel_id, purpose, action, method, phone, consent_text, consent_version, signature_name, evidence_note, actor_user_id)
  values (p_organization_id, p_personnel_id, v_purpose, v_action, v_method, v_phone,
    case when v_action = 'authorized' then p_data->>'consent_text' end, case when v_action = 'authorized' then p_data->>'consent_version' end,
    v_signature, v_evidence, p_actor_user_id)
  returning id into v_id;
  return v_id;
end;
$$;

revoke all on function public.forge_sms_record_consent(uuid, uuid, uuid, jsonb) from public, anon, authenticated;
grant execute on function public.forge_sms_record_consent(uuid, uuid, uuid, jsonb) to service_role;
