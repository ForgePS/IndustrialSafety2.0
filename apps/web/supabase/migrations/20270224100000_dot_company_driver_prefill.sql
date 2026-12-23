-- Company-driver roster rows pull what is already known about the driver.
--
-- A roster row used to start with only the name and employee number, even when the person already had a
-- driver qualification file (license number, state, expiry, MVR dates, MVR consent) and a date of birth in
-- personnel (forge_personnel_sensitive). Now blank roster fields are filled from those sources:
--   * when the roster row is created or linked to a person,
--   * when the person's open DQF (or its MVR consent document) is saved,
--   * once, below, for every roster row that exists today.
-- Only blank fields are filled: a value someone typed on the roster is never overwritten.

create or replace function public.forge_dot_company_driver_fill_values(
  p_row public.forge_dot_company_drivers
)
returns public.forge_dot_company_drivers
language plpgsql
stable
set search_path = public
as $$
declare
  v_file public.forge_dot_driver_files%rowtype;
  v_person public.forge_personnel%rowtype;
  v_birth date;
  v_consent date;
begin
  if p_row.personnel_id is null then
    return p_row;
  end if;

  select * into v_person from public.forge_personnel where id = p_row.personnel_id;
  select date_of_birth into v_birth from public.forge_personnel_sensitive where personnel_id = p_row.personnel_id;

  select * into v_file
  from public.forge_dot_driver_files
  where personnel_id = p_row.personnel_id and organization_id = p_row.organization_id
  order by (archived_at is null) desc, updated_at desc
  limit 1;

  if v_file.id is not null then
    select placed_on into v_consent
    from public.forge_dot_dqf_documents
    where driver_file_id = v_file.id and document_type = 'mvr_consent'
      and placed_on is not null and coalesce(on_file, 'yes') <> 'no';
  end if;

  p_row.employee_number := coalesce(nullif(btrim(p_row.employee_number), ''), v_person.employee_number);
  p_row.date_of_birth := coalesce(p_row.date_of_birth, v_birth);
  p_row.license_number := coalesce(nullif(btrim(p_row.license_number), ''), v_file.license_number);
  p_row.license_state := coalesce(nullif(btrim(p_row.license_state), ''), v_file.license_state);
  p_row.license_expires_on := coalesce(p_row.license_expires_on, v_file.license_expires_on);
  p_row.mvr_consent_on := coalesce(p_row.mvr_consent_on, v_consent);
  p_row.initial_mvr_on := coalesce(p_row.initial_mvr_on, p_row.last_mvr_on, v_file.mvr_completed_on);
  p_row.last_mvr_on := coalesce(p_row.last_mvr_on, v_file.mvr_completed_on);
  p_row.next_mvr_due_on := coalesce(p_row.next_mvr_due_on, v_file.mvr_expires_on);

  return p_row;
end;
$$;

-- Before insert / link: fill the new row. Named so it runs before forge_dot_company_drivers_guard.
create or replace function public.forge_dot_company_drivers_fill()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if new.personnel_id is not null and (tg_op = 'INSERT' or new.personnel_id is distinct from old.personnel_id) then
    new := public.forge_dot_company_driver_fill_values(new);
  end if;

  return new;
end;
$$;

drop trigger if exists forge_dot_company_drivers_fill on public.forge_dot_company_drivers;
create trigger forge_dot_company_drivers_fill
before insert or update of personnel_id on public.forge_dot_company_drivers
for each row execute function public.forge_dot_company_drivers_fill();

-- Fill the blanks on one person's roster row from their current sources.
create or replace function public.forge_dot_company_driver_refill(p_personnel_id uuid)
returns void
language plpgsql
set search_path = public
as $$
declare
  v_row public.forge_dot_company_drivers%rowtype;
  v_new public.forge_dot_company_drivers%rowtype;
begin
  select * into v_row from public.forge_dot_company_drivers where personnel_id = p_personnel_id;

  if v_row.id is null then
    return;
  end if;

  v_new := public.forge_dot_company_driver_fill_values(v_row);

  if (v_new.employee_number, v_new.date_of_birth, v_new.license_number, v_new.license_state, v_new.license_expires_on,
      v_new.mvr_consent_on, v_new.initial_mvr_on, v_new.last_mvr_on, v_new.next_mvr_due_on)
     is distinct from
     (v_row.employee_number, v_row.date_of_birth, v_row.license_number, v_row.license_state, v_row.license_expires_on,
      v_row.mvr_consent_on, v_row.initial_mvr_on, v_row.last_mvr_on, v_row.next_mvr_due_on) then
    update public.forge_dot_company_drivers
    set employee_number = v_new.employee_number,
        date_of_birth = v_new.date_of_birth,
        license_number = v_new.license_number,
        license_state = v_new.license_state,
        license_expires_on = v_new.license_expires_on,
        mvr_consent_on = v_new.mvr_consent_on,
        initial_mvr_on = v_new.initial_mvr_on,
        last_mvr_on = v_new.last_mvr_on,
        next_mvr_due_on = v_new.next_mvr_due_on
    where id = v_row.id;
  end if;
end;
$$;

-- DQF saved: its license and MVR dates fill the roster blanks.
create or replace function public.forge_dot_driver_files_fill_roster()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if new.archived_at is null then
    perform public.forge_dot_company_driver_refill(new.personnel_id);
  end if;

  return null;
end;
$$;

drop trigger if exists forge_dot_driver_files_fill_roster on public.forge_dot_driver_files;
create trigger forge_dot_driver_files_fill_roster
after insert or update of license_number, license_state, license_expires_on, mvr_completed_on, mvr_expires_on, archived_at
on public.forge_dot_driver_files
for each row execute function public.forge_dot_driver_files_fill_roster();

-- DQF MVR consent placed: dates the roster's consent if it has none.
create or replace function public.forge_dot_documents_fill_roster()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  v_personnel uuid;
begin
  if new.document_type = 'mvr_consent' and new.placed_on is not null then
    select personnel_id into v_personnel from public.forge_dot_driver_files where id = new.driver_file_id and archived_at is null;

    if v_personnel is not null then
      perform public.forge_dot_company_driver_refill(v_personnel);
    end if;
  end if;

  return null;
end;
$$;

drop trigger if exists forge_dot_documents_fill_roster on public.forge_dot_dqf_documents;
create trigger forge_dot_documents_fill_roster
after insert or update of placed_on, on_file on public.forge_dot_dqf_documents
for each row execute function public.forge_dot_documents_fill_roster();

revoke all on function public.forge_dot_company_driver_fill_values(public.forge_dot_company_drivers) from public, anon, authenticated;
revoke all on function public.forge_dot_company_driver_refill(uuid) from public, anon, authenticated;
revoke all on function public.forge_dot_company_drivers_fill() from public, anon, authenticated;
revoke all on function public.forge_dot_driver_files_fill_roster() from public, anon, authenticated;
revoke all on function public.forge_dot_documents_fill_roster() from public, anon, authenticated;

-- Backfill every roster row linked to a person.
do $$
declare
  v_personnel uuid;
begin
  for v_personnel in select personnel_id from public.forge_dot_company_drivers where personnel_id is not null loop
    perform public.forge_dot_company_driver_refill(v_personnel);
  end loop;
end;
$$;
