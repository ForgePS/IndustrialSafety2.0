-- Employee kiosk forms (policy acknowledgments).
--
-- A published form template marked kiosk_enabled is offered on the employee kiosk (/training-portal/<token>):
-- the employee signs in with their employee number, reads the form, agrees, types their name and signs.
-- The result is an ordinary forge_form_submissions row whose subject_personnel_id is the employee, so it shows
-- in Form Submissions and on the employee's personnel file. Kiosk submissions have no app user, so created_by
-- and submitted_by stay null; the kiosk link and personnel id are kept in the activity metadata and audit log.

alter table public.forge_form_templates
  add column if not exists kiosk_enabled boolean not null default false;

comment on column public.forge_form_templates.kiosk_enabled is
  'Offered to employees on the employee (training) kiosk after they sign in with their employee number.';

create index if not exists forge_form_templates_kiosk_idx
  on public.forge_form_templates (organization_id)
  where kiosk_enabled and status = 'active';
