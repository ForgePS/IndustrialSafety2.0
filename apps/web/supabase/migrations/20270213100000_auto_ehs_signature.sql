-- Automatic EHS Director signature on a form (Forge 1.0's autoEhsSignature form setting).
--
-- * forge_saved_signatures: a person's own saved signature, one per user and company, drawn on their profile (or copied
--   from 1.0's personnel signature). Only the server reads or writes it.
-- * forge_form_templates.auto_signature: { user_id, enabled_at, include_supervisor } when the form signs itself with
--   that EHS Director's saved signature once the employee has signed (and, with include_supervisor, the Supervisor's
--   signature too, as 1.0 allowed). Only that director turns it on, for their own signature
--   (apps/web/src/lib/forgeFormAutoSign.ts); it is used only while they still hold forms.sign_director company-wide and
--   have a saved signature. Every change is in the audit log.

create table if not exists public.forge_saved_signatures (
  organization_id uuid not null references public.organizations(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  image text not null check (image ~ '^data:image/(png|jpeg);base64,[A-Za-z0-9+/=]+$' and char_length(image) <= 300000),
  -- drawn: on the profile page. forge_1x: copied from the person's 1.0 record.
  source text not null default 'drawn' check (source in ('drawn', 'forge_1x')),
  updated_at timestamptz not null default now(),
  primary key (organization_id, user_id)
);

alter table public.forge_saved_signatures enable row level security;
revoke all on public.forge_saved_signatures from anon, authenticated;
grant all on public.forge_saved_signatures to service_role;

alter table public.forge_form_templates add column if not exists auto_signature jsonb;

alter table public.forge_form_templates drop constraint if exists forge_form_templates_auto_signature_check;
alter table public.forge_form_templates
  add constraint forge_form_templates_auto_signature_check check (
    auto_signature is null
    or (
      jsonb_typeof(auto_signature) = 'object'
      and coalesce(auto_signature->>'user_id', '') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      and coalesce(auto_signature->>'enabled_at', '') <> ''
      and jsonb_typeof(coalesce(auto_signature->'include_supervisor', 'false'::jsonb)) = 'boolean'
    )
  );
